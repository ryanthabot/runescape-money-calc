// Route tests for GET /api/market/indexes: cold-cache refresh, warm-cache
// serving and the upstream-down error. Each test gets a fresh module registry
// so the service's cache starts empty.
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

function latestEntries() {
  const entries = {};
  INDEX_IDS.forEach((id, i) => {
    entries[id] = { price: 100 + i, volume: null, timestamp: TIMESTAMP };
  });
  entries['GE Metal Index'] = { price: 298, volume: null, timestamp: TIMESTAMP };
  return entries;
}

function setup() {
  jest.clearAllMocks();
  let app;
  let weirdgloop;
  jest.isolateModules(() => {
    weirdgloop = require('../src/services/weirdgloop');
    app = require('../src/index');
  });
  weirdgloop.getLatestEntries.mockResolvedValue(latestEntries());
  // Index points are objects; the last two are 293 then 298.
  weirdgloop.getLast90d.mockResolvedValue([
    { id: 'index', price: 290, volume: null, timestamp: 1 },
    { id: 'index', price: 293, volume: null, timestamp: 2 },
    { id: 'index', price: 298, volume: null, timestamp: 3 }
  ]);
  return { app, weirdgloop };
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
});
