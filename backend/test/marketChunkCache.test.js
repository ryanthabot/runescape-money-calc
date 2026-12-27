const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePricesMock = require('./livePricesMock');
const marketSignals = require('../src/services/marketSignals');
const { getDatabase } = require('../src/models/database');
const { settleStatsRebuild } = require('./statsSettle');

// Issue #876: the Screener and High Alch routes rank the WHOLE catalogue on
// every request. The frontend asks for one 200-row chunk per scroll, so a
// full scroll repeats the identical pass (rebuild the records, compute every
// signal, sort) ~37 times for the same query. These tests pin the fix: a
// later chunk of the same query is served from the ranked list, so the pass
// runs once per query (and once more only when an input changes).
//
// The cached list's stats epoch is the map marketStore SERVES: after a write
// to stored history it keeps handing out the previous map and rebuilds out of
// band (issue #874), so every measured request here is preceded by
// settleStatsRebuild — a rebuild an earlier test scheduled must not land
// mid-test (the same pattern marketStatsCache.test.js follows).

const CATALOGUE_SIZE = 500;

// One catalogue whose items count how often a route reads them. The ranked
// pass reads every item's highalch; a page view reads only its 200 rows.
function buildCountedCatalogue() {
  const reads = { highalch: 0 };
  const items = Array.from({ length: CATALOGUE_SIZE }, (_, i) => {
    const item = {
      id: 100000 + i,
      name: `Counted item ${i}`,
      examine: 'fixture',
      members: i % 3 === 0,
      icon: null,
      lowalch: 50,
      limit: 100,
      value: 200,
      price: 10 + (i % 90),
      volume: 100 + i
    };
    let highalch = 100 + i;
    Object.defineProperty(item, 'highalch', {
      enumerable: true,
      get() {
        reads.highalch += 1;
        return highalch;
      },
      set(value) {
        highalch = value;
      }
    });
    return item;
  });
  // The alch runes ride along in every mapping (see market.test.js).
  items.push(
    { id: 562, name: 'Nature rune', examine: 'fixture', members: false, icon: null, highalch: 214, lowalch: 144, limit: 25000, value: 432, price: 214, volume: 5000 },
    { id: 554, name: 'Fire rune', examine: 'fixture', members: false, icon: null, highalch: 4, lowalch: 1, limit: 25000, value: 4, price: 4, volume: 9000 }
  );
  return { items, reads };
}

async function get(path, query) {
  const res = await request(app).get(path).query(query);
  expect(res.status).toBe(200);
  return res;
}

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedHistory(itemId, prices, volume = 10) {
  const db = getDatabase();
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  prices.forEach((price, i) => {
    stmt.run(itemId, dayOffset(prices.length - 1 - i), price, volume);
  });
}

describe('market list chunks reuse the ranked list (issue #876)', () => {
  it('computes every screener signal once per query, not once per chunk', async () => {
    const spy = jest.spyOn(marketSignals, 'computeSignals');
    const { items } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    try {
      const first = await get('/api/market/screener', { limit: 200, offset: 0 });
      expect(first.body.total).toBe(items.length);
      expect(first.body.items).toHaveLength(200);
      expect(spy).toHaveBeenCalledTimes(items.length); // the whole catalogue was screened
      await settleStatsRebuild(getDatabase()); // settle the warm-up's rebuild, if any

      spy.mockClear();
      const second = await get('/api/market/screener', { limit: 200, offset: 200 });
      expect(second.body.total).toBe(first.body.total);
      expect(second.body.limit).toBe(200);
      expect(second.body.offset).toBe(200);
      expect(second.body.items).toHaveLength(200);
      // The failure of issue #876: the second chunk recomputes all N signals.
      expect(spy).toHaveBeenCalledTimes(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('ranks the alch list once per query, not once per chunk', async () => {
    const { items, reads } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);

    const first = await get('/api/market/alch', { limit: 200, offset: 0 });
    expect(first.body.total).toBe(items.length);
    expect(first.body.items).toHaveLength(200);
    expect(reads.highalch).toBeGreaterThanOrEqual(CATALOGUE_SIZE); // the whole catalogue was ranked

    reads.highalch = 0;
    const second = await get('/api/market/alch', { limit: 200, offset: 200 });
    expect(second.body.total).toBe(first.body.total);
    expect(second.body.items).toHaveLength(200);
    // The failure of issue #876: the second chunk re-reads the whole
    // catalogue to rebuild and re-sort it. Only its 200 page views may read.
    expect(reads.highalch).toBeLessThan(CATALOGUE_SIZE / 2);
  });

  it('re-ranks when the catalogue changes, and keeps a separate list per query', async () => {
    const spy = jest.spyOn(marketSignals, 'computeSignals');
    const { items } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce([...items]); // replaced array
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    try {
      await get('/api/market/screener', { limit: 200, offset: 0 });
      await settleStatsRebuild(getDatabase()); // settle the warm-up's rebuild, if any
      spy.mockClear();
      // A replaced catalogue is a new epoch: the pass runs again.
      await get('/api/market/screener', { limit: 200, offset: 200 });
      expect(spy).toHaveBeenCalledTimes(items.length);

      spy.mockClear();
      // A different sort is a different query: its own pass, not the old list.
      const byVolume = await get('/api/market/screener', { sort: 'volume', limit: 200, offset: 0 });
      expect(spy).toHaveBeenCalledTimes(items.length);
      const busiest = Math.max(...items.map((item) => item.volume));
      expect(byVolume.body.items[0].volume).toBe(busiest);
    } finally {
      spy.mockRestore();
    }
  });

  it('re-ranks when stored history changes', async () => {
    const spy = jest.spyOn(marketSignals, 'computeSignals');
    const { items } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    try {
      await get('/api/market/screener', { limit: 200, offset: 0 });
      await settleStatsRebuild(getDatabase()); // settle the warm-up's rebuild, if any
      spy.mockClear();
      seedHistory(items[0].id, [10, 20, 30]); // the stats map is rebuilt
      // marketStore serves the previous map and rebuilds out of band: settle,
      // so the served map (and with it the ranked list's stats epoch) is the
      // rebuilt one before the next chunk asks for it.
      await settleStatsRebuild(getDatabase());
      await get('/api/market/screener', { limit: 200, offset: 200 });
      expect(spy).toHaveBeenCalledTimes(items.length);
    } finally {
      spy.mockRestore();
    }
  });

  it('re-ranks when the live quotes change', async () => {
    const spy = jest.spyOn(marketSignals, 'computeSignals');
    const { items } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    livePricesMock.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-21T00:00:00.000Z',
      items: {
        [items[0].id]: {
          buy: 500,
          buyTime: '2026-12-20T23:00:00.000Z',
          sell: 100,
          sellTime: '2026-12-20T22:00:00.000Z'
        }
      }
    });
    try {
      await get('/api/market/screener', { limit: 200, offset: 0 });
      await settleStatsRebuild(getDatabase()); // settle the warm-up's rebuild, if any
      spy.mockClear();
      await get('/api/market/screener', { limit: 200, offset: 200 });
      expect(spy).toHaveBeenCalledTimes(items.length);
    } finally {
      spy.mockRestore();
    }
  });

  it('serves a cached screener chunk identical to a freshly ranked one', async () => {
    const warm = buildCountedCatalogue().items;
    weirdgloop.getItemMapping.mockResolvedValueOnce(warm);
    weirdgloop.getItemMapping.mockResolvedValueOnce(warm); // cache hit
    weirdgloop.getItemMapping.mockResolvedValueOnce([...warm]); // fresh pass
    const page = { limit: 200, offset: 200 };
    await get('/api/market/screener', { limit: 200, offset: 0 });
    await settleStatsRebuild(getDatabase()); // settle the warm-up's rebuild, if any
    const cached = await get('/api/market/screener', page);
    const fresh = await get('/api/market/screener', page);
    expect(cached.body).toEqual(fresh.body);
  });

  it('serves a cached alch chunk identical to a freshly ranked one', async () => {
    const warm = buildCountedCatalogue().items;
    weirdgloop.getItemMapping.mockResolvedValueOnce(warm);
    weirdgloop.getItemMapping.mockResolvedValueOnce(warm); // cache hit
    weirdgloop.getItemMapping.mockResolvedValueOnce([...warm]); // fresh pass
    const page = { limit: 200, offset: 200 };
    await get('/api/market/alch', { limit: 200, offset: 0 });
    const cached = await get('/api/market/alch', page);
    const fresh = await get('/api/market/alch', page);
    expect(cached.body).toEqual(fresh.body);
  });

  it('re-ranks the alch list when the catalogue is replaced', async () => {
    const { items, reads } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce([...items]); // replaced array

    await get('/api/market/alch', { limit: 200, offset: 0 });
    reads.highalch = 0;
    const second = await get('/api/market/alch', { limit: 200, offset: 200 });
    expect(second.body.total).toBe(items.length);
    // A replaced catalogue is a new epoch for the alch list too: the whole
    // catalogue is ranked again, not just the served page's 200 views.
    expect(reads.highalch).toBeGreaterThanOrEqual(CATALOGUE_SIZE);
  });

  it('re-ranks the alch list when a parameter changes', async () => {
    const { items, reads } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);

    const first = await get('/api/market/alch', { limit: 200, offset: 0 });
    reads.highalch = 0;
    const second = await get('/api/market/alch', { fire_runes: 1, limit: 200, offset: 0 });
    // A different fire_runes count is a different query: the pass runs again.
    expect(reads.highalch).toBeGreaterThanOrEqual(CATALOGUE_SIZE);
    // …and the served ranking is the NEW query's: one fire rune dearer.
    expect(second.body.items[0].id).toBe(first.body.items[0].id);
    expect(second.body.items[0].profit).toBe(first.body.items[0].profit - 4);
  });

  it('re-ranks the screener list when a parameter changes', async () => {
    const spy = jest.spyOn(marketSignals, 'computeSignals');
    const { items } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    try {
      const first = await get('/api/market/screener', { sort: 'price', limit: 200, offset: 0 });
      await settleStatsRebuild(getDatabase()); // settle the warm-up's rebuild, if any
      spy.mockClear();
      const asc = await get('/api/market/screener', {
        sort: 'price',
        direction: 'asc',
        limit: 200,
        offset: 0
      });
      // A different direction is a different ranking: the pass runs again…
      expect(spy).toHaveBeenCalledTimes(items.length);
      // …and the served page is the NEW ranking's, not the cached page.
      expect(asc.body.items[0].id).not.toBe(first.body.items[0].id);
    } finally {
      spy.mockRestore();
    }
  });

  it('serves limit=100 then limit=200 at one offset from the same ranked list', async () => {
    const spy = jest.spyOn(marketSignals, 'computeSignals');
    const { items } = buildCountedCatalogue();
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    try {
      const warm = await get('/api/market/screener', { limit: 100, offset: 0 });
      await settleStatsRebuild(getDatabase()); // settle the warm-up's rebuild, if any
      spy.mockClear();
      const narrow = await get('/api/market/screener', { limit: 100, offset: 100 });
      const wide = await get('/api/market/screener', { limit: 200, offset: 100 });
      // limit only slices the cached list: neither chunk re-runs the pass.
      expect(spy).toHaveBeenCalledTimes(0);
      expect(narrow.body.limit).toBe(100);
      expect(wide.body.limit).toBe(200);
      expect(narrow.body.total).toBe(warm.body.total);
      // Both chunks start at the same offset of the one ranking.
      expect(wide.body.items.slice(0, 100)).toEqual(narrow.body.items);
    } finally {
      spy.mockRestore();
    }
  });
});
