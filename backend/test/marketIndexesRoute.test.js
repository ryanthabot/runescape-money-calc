// Route tests for GET /api/market/indexes: cold-cache refresh, warm-cache
// serving, the upstream-down error, and reads racing a refresh in flight.
// Each test gets a fresh module registry so the service's cache starts empty.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');

// Each test boots a fresh module registry (the service cache must start
// cold), so give the suite room beyond Jest's 5 s default under load.
jest.setTimeout(15000);

const TIMESTAMP = '2026-12-17T03:23:59.000Z';
const INDEX_IDS = [
  'GE Common Trade Index',
  'GE Food Index',
  'GE Herb Index',
  'GE Log Index',
  'GE Metal Index',
  'GE Rune Index'
];

function latestEntries(excludeId = null) {
  const entries = {};
  INDEX_IDS.forEach((id, i) => {
    if (id === excludeId) return;
    entries[id] = { price: 100 + i, volume: null, timestamp: TIMESTAMP };
  });
  entries['GE Metal Index'] = { price: 298, volume: null, timestamp: TIMESTAMP };
  return entries;
}

function setup() {
  jest.clearAllMocks();
  let app;
  let weirdgloop;
  let service;
  jest.isolateModules(() => {
    weirdgloop = require('../src/services/weirdgloop');
    service = require('../src/services/marketIndexes');
    app = require('../src/index');
  });
  weirdgloop.getLatestEntries.mockResolvedValue(latestEntries());
  // Index points are objects; the last two are 293 then 298.
  weirdgloop.getLast90d.mockResolvedValue([
    { id: 'index', price: 290, volume: null, timestamp: 1 },
    { id: 'index', price: 293, volume: null, timestamp: 2 },
    { id: 'index', price: 298, volume: null, timestamp: 3 }
  ]);
  return { app, weirdgloop, service };
}

describe('GET /api/market/indexes', () => {
  it('cold cache: one refresh, then six indexes in fixed order with their change', async () => {
    const { app, weirdgloop } = setup();
    const res = await request(app).get('/api/market/indexes');

    expect(res.status).toBe(200);
    expect(res.body.source).toBe('RuneScape Wiki: Grand Exchange Market Watch');
    expect(res.body.kind).toBe('wiki index (daily guide prices)');
    expect(res.body.fetched_at).toBeTruthy();
    expect(res.body.indexes.map((index) => index.id)).toEqual(INDEX_IDS);

    expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);

    const metal = res.body.indexes.find((index) => index.id === 'GE Metal Index');
    expect(metal).toMatchObject({
      name: 'Metal Index',
      price: 298,
      updated_at: TIMESTAMP,
      previous: 293,
      change: 5,
      change_pct: 1.71
    });
    // The day change carries its own fetch age (#931), not the run's stamp.
    expect(metal.series_fetched_at).toBeTruthy();
    expect(metal.wiki_url).toBe(
      'https://runescape.wiki/w/RuneScape:Grand%20Exchange%20Market%20Watch/Metal%20Index'
    );
  });

  it('a second request is answered from the warm cache with no upstream call', async () => {
    const { app, weirdgloop } = setup();
    await request(app).get('/api/market/indexes');
    const latestCalls = weirdgloop.getLatestEntries.mock.calls.length;
    const seriesCalls = weirdgloop.getLast90d.mock.calls.length;

    const res = await request(app).get('/api/market/indexes');
    expect(res.status).toBe(200);
    expect(res.body.indexes).toHaveLength(6);
    expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(latestCalls);
    expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(seriesCalls);
  });

  // Regression test for #1238 at the route: a 0-priced index — the client
  // hands the entry over with price null — must not turn every page view
  // into a fresh /latest read. The first read pays one; the second is
  // answered from the cache that run warmed, unchanged.
  it('a null-priced index does not re-read /latest on every read', async () => {
    const { app, weirdgloop } = setup();
    const entries = latestEntries();
    entries['GE Metal Index'] = { price: null, volume: null, timestamp: TIMESTAMP };
    weirdgloop.getLatestEntries.mockResolvedValue(entries);

    const first = await request(app).get('/api/market/indexes');
    expect(first.status).toBe(200);
    expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
    const metal = first.body.indexes.find((index) => index.id === 'GE Metal Index');
    expect(metal.price).toBeNull();

    const second = await request(app).get('/api/market/indexes');
    expect(second.status).toBe(200);
    expect(second.body.indexes).toHaveLength(6);
    expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
    expect(second.body.fetched_at).toBe(first.body.fetched_at);
  });

  it('upstream down with no cache answers 502', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { app, weirdgloop } = setup();
      weirdgloop.getLatestEntries.mockRejectedValueOnce(
        Object.assign(new Error('upstream down'), { request: {} })
      );
      const res = await request(app).get('/api/market/indexes');
      expect(res.status).toBe(502);
      expect(res.body.error.message).toBe('Upstream service unavailable');
    } finally {
      errorSpy.mockRestore();
    }
  });

  // Regression test for #149: a read landing while a refresh is still
  // filling the cache (the poller's or another read's) must wait for the
  // fully warmed cache, not answer the partly filled one as final. The
  // refresh fills the day changes one index at a time as each 90-day series
  // lands, so mid-refresh answers render '— (—)' — the e2e flake.
  it('a read racing an in-flight refresh waits for the fully warmed cache', async () => {
    const { app, weirdgloop, service } = setup();
    // Hold every 90-day series behind its own gate so a poller-style
    // background refresh is provably still running when the read lands.
    // Each gate resolves with that index's three-point series (previous 293).
    const seriesFor = (id) => [
      { id, price: 290, volume: null, timestamp: 1 },
      { id, price: 293, volume: null, timestamp: 2 },
      { id, price: 298, volume: null, timestamp: 3 }
    ];
    const gates = INDEX_IDS.map(() => {});
    const releasers = gates.map((_, i) => {
      let release;
      gates[i] = new Promise((resolve) => {
        release = () => resolve(seriesFor(INDEX_IDS[i]));
      });
      return release;
    });
    weirdgloop.getLast90d.mockImplementation((id) => gates[INDEX_IDS.indexOf(id)]);

    // The poller starts a refresh in the background. The first series lands;
    // the bulk /latest response has already filled all six entries, so the
    // cache counts as "warm" while five day changes are still missing.
    const refresh = service.refreshIndexes();
    releasers[0]();
    await new Promise((resolve) => setImmediate(resolve));

    let settled = false;
    const pending = request(app).get('/api/market/indexes').then((response) => {
      settled = true;
      return response;
    });
    // Give the read every chance to answer from the partly warmed cache: the
    // buggy route settles as soon as its handler runs, here a few event-loop
    // beats at most. The fixed route waits for the in-flight refresh, whose
    // remaining series are still held behind their gates.
    for (let i = 0; i < 100 && !settled; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(settled).toBe(false);

    // Only now do the remaining series land, completing the refresh.
    releasers.slice(1).forEach((release) => release());
    const res = await pending;

    expect(res.status).toBe(200);
    expect(res.body.indexes).toHaveLength(6);
    for (const index of res.body.indexes) {
      expect(index.price).not.toBeNull();
      expect(index.previous).toBe(293);
      expect(index.change).not.toBeNull();
    }
    // The read joined the refresh already in flight; it never started a second.
    expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
    await refresh;
  });

  // Regression test for #168: one index's /history series failing for good
  // must mark that index stale, not poison every read. The other five cached
  // indexes keep being served, no upstream refresh runs per read, and a later
  // /latest failure does not turn the endpoint into a 502.
  it('one unavailable series does not re-refresh or fail every read', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { app, weirdgloop } = setup();
      const series = [
        { id: 'index', price: 290, volume: null, timestamp: 1 },
        { id: 'index', price: 293, volume: null, timestamp: 2 },
        { id: 'index', price: 298, volume: null, timestamp: 3 }
      ];
      weirdgloop.getLast90d.mockImplementation((id) =>
        id === 'GE Rune Index' ? Promise.reject(new Error('rune history down')) : Promise.resolve(series)
      );

      const first = await request(app).get('/api/market/indexes');
      expect(first.status).toBe(200);
      expect(first.body.indexes.filter((index) => index.price !== null)).toHaveLength(6);
      const latestCalls = weirdgloop.getLatestEntries.mock.calls.length;
      const seriesCalls = weirdgloop.getLast90d.mock.calls.length;

      // A flaky /latest on the next read must not take the five healthy
      // indexes down: they are cached, one series short.
      weirdgloop.getLatestEntries.mockRejectedValueOnce(
        Object.assign(new Error('upstream down'), { request: {} })
      );
      const second = await request(app).get('/api/market/indexes');
      expect(second.status).toBe(200);
      expect(second.body.indexes.filter((index) => index.previous !== null)).toHaveLength(5);

      // A read within the retry window must not hit the upstream again.
      const third = await request(app).get('/api/market/indexes');
      expect(third.status).toBe(200);
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(latestCalls);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(seriesCalls);
    } finally {
      errorSpy.mockRestore();
    }
  });

  // Regression test for #149, reshaped by #1238: a /latest response that
  // omits an index leaves that index answered-as-null, and the answer holds
  // — a read within the refresh interval re-reads nothing (one probe per
  // interval, never per read), and past the interval the next read re-probes
  // once and the index comes back. The upstream gap heals without costing a
  // request per read, and the held index is never served as final prices.
  it('an omitted index holds for the refresh interval, then the next read re-probes and it heals', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { app, weirdgloop } = setup();
      // The first /latest response omits one index; by the next probe it is
      // back (an upstream gap, not a permanent one).
      weirdgloop.getLatestEntries
        .mockResolvedValueOnce(latestEntries('GE Rune Index'))
        .mockResolvedValue(latestEntries());

      const first = await request(app).get('/api/market/indexes');
      expect(first.status).toBe(200);
      const runeFirst = first.body.indexes.find((index) => index.id === 'GE Rune Index');
      expect(runeFirst.price).toBeNull();

      // Within the refresh interval the read is answered from the cache the
      // first run warmed: no upstream call, unchanged answer.
      const held = await request(app).get('/api/market/indexes');
      expect(held.status).toBe(200);
      expect(held.body.fetched_at).toBe(first.body.fetched_at);
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);

      // Past the interval the read re-probes once and the index comes back.
      clock += 5 * 60 * 1000 + 1;
      const res = await request(app).get('/api/market/indexes');
      expect(res.status).toBe(200);
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
      const rune = res.body.indexes.find((index) => index.id === 'GE Rune Index');
      expect(rune.price).not.toBeNull();
      expect(rune.change).not.toBeNull();
      for (const index of res.body.indexes) {
        expect(index.change).not.toBeNull();
      }
    } finally {
      nowSpy.mockRestore();
    }
  });
});
