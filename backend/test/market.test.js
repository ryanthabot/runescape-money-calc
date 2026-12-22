const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePricesMock = require('./livePricesMock');
const { getDatabase } = require('../src/models/database');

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

// Every mapping override includes the alch runes (562 @214, 554 @4) so
// rune-price lookups resolve; with the default min_volume=0 they appear in
// listings too.
const SCREENER_ITEMS = [
  { id: 101, name: 'Beta blade', examine: 'fixture', members: false, icon: null, highalch: 100, lowalch: 50, limit: 10, value: 200, price: 300, volume: 500 },
  { id: 102, name: 'Alpha amulet', examine: 'fixture', members: true, icon: null, highalch: 50, lowalch: 25, limit: 5, value: 100, price: 3000, volume: 5000 },
  { id: 103, name: 'Gamma bow', examine: 'fixture', members: false, icon: null, highalch: 5, lowalch: 2, limit: 100, value: 10, price: 10, volume: 50 },
  { id: 104, name: 'Delta shard', examine: 'fixture', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 1, price: 0, volume: null },
  { id: 105, name: 'Alpha ring', examine: 'fixture', members: false, icon: null, highalch: 40, lowalch: 20, limit: 8, value: 80, price: 50000, volume: 800 },
  { id: 562, name: 'Nature rune', examine: 'fixture', members: false, icon: null, highalch: 216, lowalch: 144, limit: 25000, value: 432, price: 214, volume: 50 },
  { id: 554, name: 'Fire rune', examine: 'fixture', members: false, icon: null, highalch: 2, lowalch: 1, limit: 25000, value: 4, price: 4, volume: 40 }
];

const ALCH_ITEMS = [
  { id: 201, name: 'Alch rod', examine: 'fixture', members: false, icon: null, highalch: 400, lowalch: 200, limit: 100, value: 800, price: 100, volume: 200 },
  { id: 202, name: 'Alch staff', examine: 'fixture', members: true, icon: null, highalch: 5000, lowalch: 2500, limit: 50, value: 10000, price: 1000, volume: 300 },
  { id: 203, name: 'Junk shard', examine: 'fixture', members: false, icon: null, highalch: 0, lowalch: 0, limit: 100, value: 10, price: 10, volume: 500 },
  { id: 204, name: 'Bare wand', examine: 'fixture', members: false, icon: null, highalch: 400, lowalch: 200, limit: 100, value: 800, price: 50, volume: 200 },
  { id: 205, name: 'Rare visa', examine: 'fixture', members: true, icon: null, highalch: 5000, lowalch: 2500, limit: 10, value: 10000, price: 10, volume: 10 },
  { id: 206, name: 'No price relic', examine: 'fixture', members: false, icon: null, highalch: 900, lowalch: 450, limit: 5, value: 1800, price: null, volume: 500 },
  { id: 562, name: 'Nature rune', examine: 'fixture', members: false, icon: null, highalch: 216, lowalch: 144, limit: 25000, value: 432, price: 214, volume: 5000 },
  { id: 554, name: 'Fire rune', examine: 'fixture', members: false, icon: null, highalch: 2, lowalch: 1, limit: 25000, value: 4, price: 4, volume: 9000 }
];

const SUMMARY_ITEMS = [
  { id: 301, name: 'Busiest', examine: 'fixture', members: false, icon: null, highalch: 10, lowalch: 5, limit: 100, value: 20, price: 120, volume: 900 },
  { id: 302, name: 'Second', examine: 'fixture', members: false, icon: null, highalch: 10, lowalch: 5, limit: 100, value: 20, price: 100, volume: 800 },
  { id: 303, name: 'Third', examine: 'fixture', members: true, icon: null, highalch: 10, lowalch: 5, limit: 100, value: 20, price: 300, volume: 700 },
  { id: 304, name: 'Fourth', examine: 'fixture', members: true, icon: null, highalch: 10, lowalch: 5, limit: 100, value: 20, price: 100, volume: 600 },
  { id: 305, name: 'Fifth', examine: 'fixture', members: false, icon: null, highalch: 10, lowalch: 5, limit: 100, value: 20, price: 50, volume: 500 },
  { id: 306, name: 'Quiet', examine: 'fixture', members: false, icon: null, highalch: 10, lowalch: 5, limit: 100, value: 20, price: 100, volume: 10 }
];

beforeAll(() => {
  // The history read resolves the display name from the warm catalogue
  // (getItemMappingCached), which in the real service holds the same array
  // getItemMapping serves when healthy — warm it for these suites' default
  // mapping. The screener/alch/summary routes below keep using getItemMapping
  // with their own per-test overrides.
  weirdgloop.getItemMappingCached.mockReturnValue(weirdgloop.FIXTURE_ITEMS);

  // Screener stats seeds (3 stored days each)
  seedHistory(101, [100, 100, 300]); // avg7d 166.67, deviation7d 80.00
  seedHistory(102, [1000, 1000, 4000]); // avg7d 2000, deviation7d 100.00
  seedHistory(105, [500, 500, 505]); // avg7d 501.67, deviation7d 0.66

  // Summary seeds
  seedHistory(301, [100, 100, 120]); // deviation30d 12.50
  seedHistory(303, [100, 100, 300]); // deviation30d 80.00
  seedHistory(305, [50, 50, 50]); // deviation30d 0.00

  // History endpoint seeds
  seedHistory(4151, [100, 200], 25);
  seedHistory(1342, [300]);
});

describe('GET /api/market/screener', () => {
  it('defaults to deviation_7d desc with min_volume 0 (full market) and returns full item shape', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener');
    expect(res.status).toBe(200);

    expect(res.body.total).toBe(7); // every named item, zero-volume included
    expect(res.body.limit).toBe(50);
    expect(res.body.offset).toBe(0);
    expect(res.body.history_coverage).toBe(3); // three distinct seeded days

    // Known deviations first, then cold-start items by id
    expect(res.body.items.map((i) => i.id)).toEqual([102, 101, 105, 103, 104, 554, 562]);
    expect(res.body.items[0]).toMatchObject({
      id: 102,
      name: 'Alpha amulet',
      price: 3000,
      volume: 5000,
      highalch: 50,
      limit: 5,
      members: true,
      avg7d: 2000,
      avg30d: 2000,
      deviation7dPct: 100,
      deviation30dPct: 100,
      alchSpread: 50 - 3000 - 214,
      wiki_url: 'https://runescape.wiki/w/Alpha%20amulet'
    });
  });

  it('filters by min_volume', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener').query({ min_volume: 40 });
    expect(res.status).toBe(200);
    // 101, 102, 105, 103 (50), 554 (40), 562 (50) all pass min_volume=40
    expect(res.body.items.map((i) => i.id).sort((a, b) => a - b)).toEqual([101, 102, 103, 105, 554, 562]);
  });

  it('filters by search substring (case-insensitive)', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener').query({ search: 'ALPHA' });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.id)).toEqual([102, 105]);
  });

  it('filters by members', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const f2p = await request(app).get('/api/market/screener').query({ members: 'f2p', min_volume: 40 });
    expect(f2p.body.items.map((i) => i.id).sort((a, b) => a - b)).toEqual([101, 103, 105, 554, 562]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const members = await request(app).get('/api/market/screener').query({ members: 'members' });
    expect(members.body.items.map((i) => i.id)).toEqual([102, 104]); // 104: zero-volume member item, included
  });

  it('filters by max_price', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener').query({ max_price: 400 });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.id)).toEqual([101, 103, 104, 554, 562]);
  });

  it('includes cold-start items with null deviations, sorted last for deviation sorts', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener').query({ min_volume: 0 });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(7);

    const ids = res.body.items.map((i) => i.id);
    expect(ids.slice(0, 3)).toEqual([102, 101, 105]); // known deviations first
    expect(ids).toContain(104); // never traded, still listed
    for (const item of res.body.items.slice(3)) {
      expect(item.deviation7dPct).toBeNull();
      expect(item.avg7d).toBeNull();
    }
  });

  it('sorts ascending on request', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener').query({ direction: 'asc' });
    expect(res.body.items.slice(0, 3).map((i) => i.id)).toEqual([105, 101, 102]);
    expect(res.body.items[3].deviation7dPct).toBeNull(); // nulls still sink in asc
  });

  it('sorts by volume and by price', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const byVolume = await request(app).get('/api/market/screener').query({ sort: 'volume' });
    expect(byVolume.body.items.map((i) => i.id)).toEqual([102, 105, 101, 103, 562, 554, 104]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const byPrice = await request(app).get('/api/market/screener').query({ sort: 'price' });
    expect(byPrice.body.items.map((i) => i.id)).toEqual([105, 102, 101, 562, 103, 554, 104]);
  });

  it('paginates with limit and offset', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener').query({ limit: 1, offset: 1 });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.id)).toEqual([101]);
    expect(res.body.total).toBe(7);
    expect(res.body.limit).toBe(1);
    expect(res.body.offset).toBe(1);
  });

  it('decorates every row with its signals', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener');
    expect(res.status).toBe(200);

    for (const row of res.body.items) {
      expect(Array.isArray(row.signals)).toBe(true);
    }
    // 101: price 300 against a 166.67 average, on 10-volume days.
    const beta = res.body.items.find((i) => i.id === 101);
    expect(beta.signals.map((s) => s.label)).toEqual(['surge', 'thin']);
    expect(beta.signals[0]).toMatchObject({
      label: 'surge',
      kind: 'stored-history',
      figure: { name: 'deviation7dPct', threshold: 10 }
    });
    // Never traded, no price: no inputs, no signal.
    expect(res.body.items.find((i) => i.id === 104).signals).toEqual([]);
  });

  it('names the labels signal= accepts, so a screen offers only what the server filters by', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener');
    expect(res.status).toBe(200);
    expect(res.body.signal_labels).toEqual([
      'surge',
      'dump',
      'accumulation',
      'wide_spread',
      'thin',
      'alch',
      'overpriced'
    ]);
    // The service's own list, by reference of content: a label added there
    // is served here without this route changing.
    expect(res.body.signal_labels).toEqual(require('../src/services/marketSignals').SIGNAL_LABELS);
    // Every row's signals are drawn from it.
    for (const row of res.body.items) {
      for (const signal of row.signals) expect(res.body.signal_labels).toContain(signal.label);
    }
    // An answer with no rows still names them: the filter is offered before anything matches.
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const none = await request(app).get('/api/market/screener').query({ signal: 'alch' });
    expect(none.body.items).toEqual([]);
    expect(none.body.signal_labels).toEqual(res.body.signal_labels);
  });

  it('filters by signal and composes with sort, direction and other filters', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const sorted = await request(app)
      .get('/api/market/screener')
      .query({ signal: 'surge', sort: 'price', direction: 'asc' });
    expect(sorted.status).toBe(200);
    expect(sorted.body.items.map((i) => i.id)).toEqual([101, 102, 105]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const composed = await request(app)
      .get('/api/market/screener')
      .query({ signal: 'surge', members: 'members', sort: 'price' });
    expect(composed.body.items.map((i) => i.id)).toEqual([102]); // only 102 is a member

    // Comma-separated labels are an OR: no item is alchable here, three are thin.
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const or = await request(app).get('/api/market/screener').query({ signal: 'alch,thin' });
    expect(or.body.items.map((i) => i.id).sort((a, b) => a - b)).toEqual([101, 102, 105]);
  });

  it('derives wide_spread from live quotes and drops live signals when the feed fails', async () => {
    livePricesMock.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-20T03:00:00.000Z',
      items: {
        '101': {
          buy: 120,
          buyTime: '2026-12-20T02:00:00.000Z',
          sell: 80,
          sellTime: '2026-12-20T01:00:00.000Z'
        }
      }
    });
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const spread = await request(app).get('/api/market/screener').query({ signal: 'wide_spread' });
    expect(spread.status).toBe(200);
    expect(spread.body.items.map((i) => i.id)).toEqual([101]);
    expect(spread.body.items[0].signals.find((s) => s.label === 'wide_spread')).toMatchObject({
      kind: 'reported-trades',
      age: '2026-12-20T01:00:00.000Z', // the older side
      figure: { name: 'spreadPct', value: 40, threshold: 5 }
    });

    livePricesMock.getLatest.mockRejectedValueOnce(new Error('upstream down'));
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const failed = await request(app).get('/api/market/screener');
    expect(failed.status).toBe(200);
    expect(
      failed.body.items.every((i) => !i.signals.some((s) => s.label === 'wide_spread'))
    ).toBe(true);
  });

  it('rejects invalid params with 400', async () => {
    for (const bad of [
      { sort: 'nope' },
      { direction: 'up' },
      { limit: 201 },
      { limit: 0 },
      { offset: -1 },
      { min_volume: 'abc' },
      { max_price: '-5' },
      { members: 'pwotp' },
      { signal: 'nope' },
      { signal: 'surge,nope' }
    ]) {
      const res = await request(app).get('/api/market/screener').query(bad);
      expect(res.status).toBe(400);
      expect(res.body.error.status).toBe(400);
    }
  });
});

describe('GET /api/market/alch', () => {
  it('ranks every alchable item by profit with default nature-rune cost', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const res = await request(app).get('/api/market/alch');
    expect(res.status).toBe(200);

    expect(res.body.natureRunePrice).toBe(214);
    expect(res.body.fireRunePrice).toBe(4);
    expect(res.body.fireRunes).toBe(0);
    expect(res.body.sort).toBe('profit');
    expect(res.body.direction).toBe('desc');
    // 203 has no highalch; everything else shows (no default profit floor),
    // including 206 which has no GE price (profit null, sorted last) and the
    // rune items themselves (negative profit but still alchable).
    expect(res.body.total).toBe(7);

    expect(res.body.items.map((i) => i.id)).toEqual([205, 202, 204, 201, 562, 554, 206]);
    expect(res.body.items[1]).toMatchObject({
      id: 202,
      name: 'Alch staff',
      price: 1000,
      highalch: 5000,
      runeCost: 214,
      profit: 5000 - 1000 - 214, // 3786
      profitPct: 378.6,
      volume: 300,
      limit: 50,
      members: true,
      wiki_url: 'https://runescape.wiki/w/Alch%20staff'
    });
    expect(res.body.items[3].profit).toBe(400 - 100 - 214); // 86
    // 205 (volume 10) passes the default min_volume=0
    expect(res.body.items[0]).toMatchObject({ id: 205, profit: 5000 - 10 - 214 });
    // 206 has no GE price: price/profit/profitPct null but the item + alch value show
    expect(res.body.items[6]).toMatchObject({
      id: 206,
      price: null,
      profit: null,
      profitPct: null,
      highalch: 900
    });
  });

  it('filters by min_profit and min_volume', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const byProfit = await request(app).get('/api/market/alch').query({ min_profit: 1000 });
    // a profit floor drops null-profit (no-GE-price) items too
    expect(byProfit.body.items.map((i) => i.id)).toEqual([205, 202]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const byVolume = await request(app).get('/api/market/alch').query({ min_volume: 100 });
    expect(byVolume.body.items.map((i) => i.id)).toEqual([202, 204, 201, 562, 554, 206]);
  });

  it('sorts by highalch, price, and direction', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const byAlch = await request(app).get('/api/market/alch').query({ sort: 'highalch' });
    expect(byAlch.body.sort).toBe('highalch');
    // highalch desc, ties broken by id asc, nullless here — 206 (900) ranks below the 5000s
    expect(byAlch.body.items.map((i) => i.id)).toEqual([202, 205, 206, 201, 204, 562, 554]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const byAlchAsc = await request(app).get('/api/market/alch').query({ sort: 'highalch', direction: 'asc' });
    expect(byAlchAsc.body.items.map((i) => i.id)).toEqual([554, 562, 201, 204, 206, 202, 205]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const byPrice = await request(app).get('/api/market/alch').query({ sort: 'price' });
    // no-GE-price 206 sorts last for numeric sorts
    expect(byPrice.body.items.map((i) => i.id)).toEqual([202, 562, 201, 204, 205, 554, 206]);
  });

  it('combines multiple sort keys in click order with ties broken by later keys', async () => {
    // Every fixture item with highalch 400: 201 and 204. Give the combined
    // sort a primary key with ties (highalch) and a secondary (profit).
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const res = await request(app).get('/api/market/alch').query({ sort: 'highalch,profit' });
    expect(res.status).toBe(200);
    expect(res.body.sort).toBe('highalch,profit');
    // highalch desc first: 5000-tie (205/202) breaks by profit desc (4776 >
    // 3786), 206 (900), 400-tie breaks by profit desc (204's 136 > 201's 86)
    expect(res.body.items.map((i) => i.id)).toEqual([205, 202, 206, 204, 201, 562, 554]);

    // Same combination, secondary flipped ascending via '-' prefix
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const mixed = await request(app).get('/api/market/alch').query({ sort: 'highalch,-profit' });
    expect(mixed.body.items.map((i) => i.id)).toEqual([202, 205, 206, 201, 204, 562, 554]);

    // Primary volume desc, secondary profit desc: volume ties (201/204 at
    // 200, 562 at 5000 vs 206 at 500) resolve by profit
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const volProfit = await request(app).get('/api/market/alch').query({ sort: 'volume,profit' });
    expect(volProfit.body.sort).toBe('volume,profit');
    expect(volProfit.body.items.map((i) => i.id)).toEqual([554, 562, 206, 202, 204, 201, 205]);
  });

  it('dedupes sort keys, caps at four, and rejects unknown keys', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const deduped = await request(app).get('/api/market/alch').query({ sort: 'profit,profit,highalch' });
    expect(deduped.body.sort).toBe('profit,highalch');

    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const capped = await request(app)
      .get('/api/market/alch')
      .query({ sort: 'volume,price,highalch,profit,profit_pct' });
    expect(capped.body.sort).toBe('volume,price,highalch,profit');

    // (no service mocks queued — invalid sorts 400 before the mapping fetch)
    for (const bad of ['nonsense', 'profit,nonsense', '-']) {
      const res = await request(app).get('/api/market/alch').query({ sort: bad });
      expect(res.status).toBe(400);
    }
  });

  it('adds fire rune costs via fire_runes', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const res = await request(app).get('/api/market/alch').query({ fire_runes: 100 });
    expect(res.status).toBe(200);
    expect(res.body.fireRunes).toBe(100);
    // no default profit floor: all items still listed, now with bigger runeCost
    expect(res.body.items.map((i) => i.id)).toEqual([205, 202, 204, 201, 562, 554, 206]);
    expect(res.body.items[1].runeCost).toBe(214 + 4 * 100);
    expect(res.body.items[1].profit).toBe(5000 - 1000 - 614);
  });

  it('filters by search and members', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const bySearch = await request(app).get('/api/market/alch').query({ search: 'rod' });
    expect(bySearch.body.items.map((i) => i.id)).toEqual([201]);

    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const byMembers = await request(app).get('/api/market/alch').query({ members: 'members' });
    // members items: 205, 202 (206 is f2p in this fixture)
    expect(byMembers.body.items.map((i) => i.id)).toEqual([205, 202]);
  });

  it('rejects Object.prototype names in every sort position', async () => {
    // The allow-list was checked with `in`, so inherited names passed and the
    // route answered 200 (or threw) instead of naming the allowed sorts.
    for (const bad of [
      'constructor',
      'toString',
      'hasOwnProperty',
      'valueOf',
      'isPrototypeOf',
      'profit,constructor',
      'toString,profit',
      'highalch,-valueOf',
      '__proto__'
    ]) {
      const res = await request(app).get('/api/market/alch').query({ sort: bad });
      expect(res.status).toBe(400);
    }
  });

  it('rejects invalid params with 400', async () => {
    // Invalid params are rejected before the upstream service is called —
    // do NOT queue service mocks here, unconsumed once-mocks leak into the
    // tests that rely on the default mapping fixture.
    for (const bad of [
      { fire_runes: '-1' },
      { fire_runes: 2.5 },
      { min_profit: 'x' },
      { limit: 0 },
      { sort: 'nonsense' },
      { sort: 'profit,nonsense' },
      { sort: '-' }
    ]) {
      const res = await request(app).get('/api/market/alch').query(bad);
      expect(res.status).toBe(400);
    }
  });
});

describe('GET /api/market/history/:itemId', () => {
  it('returns stored points for a known item', async () => {
    const res = await request(app).get('/api/market/history/4151');
    expect(res.status).toBe(200);
    expect(res.body.itemId).toBe(4151);
    expect(res.body.name).toBe('Abyssal whip');
    expect(res.body.days).toBe(2);
    expect(res.body.points).toEqual([
      { day: dayOffset(1), price: 100, volume: 25 },
      { day: dayOffset(0), price: 200, volume: 25 }
    ]);
  });

  it('returns 404 for unknown or non-numeric ids', async () => {
    const unknown = await request(app).get('/api/market/history/999999');
    expect(unknown.status).toBe(404);

    const nonNumeric = await request(app).get('/api/market/history/abc');
    expect(nonNumeric.status).toBe(404);
  });

  it('responds immediately and backfills missing history in the background', async () => {
    weirdgloop.getLast90d.mockResolvedValueOnce([
      [Date.now() - 3 * 86400000, 555, 77]
    ]);

    const res = await request(app).get('/api/market/history/1342');
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(1); // only the seeded row — not blocked on backfill

    // Fire-and-forget backfill lands shortly after
    const db = getDatabase();
    let rows = [];
    for (let i = 0; i < 100; i++) {
      rows = db.prepare('SELECT day, price FROM price_history WHERE item_id = ?').all(1342);
      if (rows.length >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(rows.map((r) => r.price).sort()).toEqual([300, 555]);
  });

  it('reports days_stored and overlays aligned with points for 40 stored days', async () => {
    const prices = Array.from({ length: 40 }, (_, i) => i + 1);
    seedHistory(1513, prices);
    // The read names the item from the warm catalogue (FIXTURE_ITEMS) and
    // never queues a per-test mapping override: the route consumes no
    // getItemMapping call, so a queued Once-mock would leak into later tests.
    const res = await request(app).get('/api/market/history/1513');
    expect(res.status).toBe(200);
    expect(res.body.days_stored).toBe(40);
    expect(res.body.points).toHaveLength(40);
    expect(res.body.overlays.ma30).toHaveLength(40);
    expect(res.body.overlays.ma90).toHaveLength(40);
    expect(res.body.overlays.ma200).toHaveLength(40);
    expect(res.body.overlays.median90).toHaveLength(40);
    // ma30 non-null on last 11 points
    expect(res.body.overlays.ma30.filter((v) => v !== null).length).toBe(11);
    expect(res.body.overlays.ma90.every((v) => v === null)).toBe(true);
    expect(res.body.overlays.ma200.every((v) => v === null)).toBe(true);
    expect(res.body.overlays.median90.every((v) => v === null)).toBe(true);
  });

  it('reports days_stored and overlays aligned with points for 200 stored days', async () => {
    const prices = Array.from({ length: 200 }, (_, i) => (i % 7) + 1);
    seedHistory(1517, prices);
    const res = await request(app).get('/api/market/history/1517');
    expect(res.status).toBe(200);
    expect(res.body.days_stored).toBe(200);
    expect(res.body.points).toHaveLength(90);
    expect(res.body.overlays.ma30).toHaveLength(90);
    expect(res.body.overlays.ma90).toHaveLength(90);
    expect(res.body.overlays.ma200).toHaveLength(90);
    expect(res.body.overlays.median90).toHaveLength(90);
    expect(res.body.overlays.ma30.at(-1)).not.toBeNull();
    expect(res.body.overlays.ma90.at(-1)).not.toBeNull();
    expect(res.body.overlays.ma200.at(-1)).not.toBeNull();
    expect(res.body.overlays.median90.at(-1)).not.toBeNull();
  });

  it('reports the true stored-day count beyond the 289-day series cap', async () => {
    // 300 stored days: the chart window stays capped (289-day series read,
    // newest 90 points) but days_stored must report every stored row, not
    // the cap of the series it happened to read.
    const prices = Array.from({ length: 300 }, (_, i) => (i % 11) + 1);
    seedHistory(1515, prices);
    // 1515 is not in the fixture catalogue: the read serves the stored rows
    // with the name left null, exactly the #562 behaviour.
    const res = await request(app).get('/api/market/history/1515');
    expect(res.status).toBe(200);
    expect(res.body.days_stored).toBe(300); // true stored count, not the 289 cap
    expect(res.body.days).toBe(90);
    expect(res.body.points).toHaveLength(90);
    expect(res.body.overlays.ma30).toHaveLength(90);
    expect(res.body.overlays.ma90).toHaveLength(90);
    expect(res.body.overlays.ma200).toHaveLength(90);
    expect(res.body.overlays.median90).toHaveLength(90);
  });
});

describe('GET /api/market/summary', () => {
  it('returns most active items, potential deals and the refresh timestamp', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SUMMARY_ITEMS);
    const res = await request(app).get('/api/market/summary');
    expect(res.status).toBe(200);

    expect(res.body.most_active.map((i) => i.id)).toEqual([301, 302, 303, 304, 305]);
    expect(res.body.most_active[0]).toMatchObject({ id: 301, name: 'Busiest', volume: 900, price: 120 });

    expect(res.body.potential_deals.map((i) => i.id)).toEqual([303, 301, 305]);
    for (const deal of res.body.potential_deals) {
      expect(deal.volume).toBeGreaterThanOrEqual(500);
      expect(deal.deviation30dPct).not.toBeNull();
    }
    expect(res.body.potential_deals[0].deviation30dPct).toBe(80);

    expect(res.body.refresh).toBeNull(); // no snapshot has run in this database
    expect(res.body.backfill).toEqual({ state: null, done: 0, total: 0 });
  });

  it('reports the last snapshot time once one exists', async () => {
    const iso = new Date('2026-10-06T12:00:00Z').toISOString();
    getDatabase()
      .prepare("INSERT OR REPLACE INTO market_meta (key, value) VALUES ('last_snapshot', ?)")
      .run(iso);

    weirdgloop.getItemMapping.mockResolvedValueOnce(SUMMARY_ITEMS);
    const res = await request(app).get('/api/market/summary');
    expect(res.body.refresh).toBe(iso);
  });

  it('reports bootstrap backfill progress from market_meta', async () => {
    const upsert = getDatabase().prepare(
      'INSERT OR REPLACE INTO market_meta (key, value) VALUES (?, ?)'
    );
    upsert.run('backfill_ids', JSON.stringify([11, 22, 33]));
    upsert.run('backfill_cursor', '2');
    upsert.run('backfill_state', 'running');

    weirdgloop.getItemMapping.mockResolvedValueOnce(SUMMARY_ITEMS);
    const res = await request(app).get('/api/market/summary');
    expect(res.status).toBe(200);
    expect(res.body.backfill).toEqual({ state: 'running', done: 2, total: 3 });
  });
});

describe('market item views exchange_status labelling', () => {
  const SWEEP_AT = '2026-12-19T00:00:00.000Z';

  beforeEach(() => {
    const db = getDatabase();
    db.exec('DELETE FROM item_exchange_status;');
    const insert = db.prepare(
      'INSERT INTO item_exchange_status (item_id, status, reason, sweep_at) VALUES (?, ?, ?, ?)'
    );
    insert.run(102, 'removed', `absent from Jagex's catalogue walk of ${SWEEP_AT}`, SWEEP_AT);
    insert.run(201, 'active', null, SWEEP_AT);
    insert.run(301, 'removed', `absent from Jagex's catalogue walk of ${SWEEP_AT}`, SWEEP_AT);
  });

  it('screener items carry their stored status; uncovered items answer null', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SCREENER_ITEMS);
    const res = await request(app).get('/api/market/screener');
    expect(res.status).toBe(200);
    const byId = new Map(res.body.items.map((item) => [item.id, item]));
    expect(byId.get(102).exchange_status).toEqual({
      status: 'removed',
      reason: `absent from Jagex's catalogue walk of ${SWEEP_AT}`,
      sweep_at: SWEEP_AT
    });
    expect(byId.get(101).exchange_status).toBeNull();
  });

  it('alch rows carry the same additive field', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(ALCH_ITEMS);
    const res = await request(app).get('/api/market/alch');
    expect(res.status).toBe(200);
    const byId = new Map(res.body.items.map((item) => [item.id, item]));
    expect(byId.get(201).exchange_status).toEqual({
      status: 'active',
      reason: null,
      sweep_at: SWEEP_AT
    });
    expect(byId.get(202).exchange_status).toBeNull();
  });

  it('summary lists carry it on both most_active and potential_deals', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SUMMARY_ITEMS);
    const res = await request(app).get('/api/market/summary');
    expect(res.status).toBe(200);
    expect(res.body.most_active.find((i) => i.id === 301).exchange_status).toEqual({
      status: 'removed',
      reason: `absent from Jagex's catalogue walk of ${SWEEP_AT}`,
      sweep_at: SWEEP_AT
    });
    expect(res.body.most_active.find((i) => i.id === 302).exchange_status).toBeNull();
    expect(res.body.potential_deals.find((i) => i.id === 301).exchange_status.status).toBe('removed');
  });
});
