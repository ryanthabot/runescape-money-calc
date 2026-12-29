// Route tests for GET /api/market/status: its shape, the failed-refresh flag
// from each source, and the pin that a read never starts a refresh. Each test
// gets a fresh module registry (every cache cold) and the suite a throwaway
// data directory. axios is mocked so the live client's state can be set
// through its own door; anything else outbound fails in the offline guard.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The poller tick also captures the live feed into the change-only archive
// (services/liveArchive.js) through the same shared live client these tests
// drive through its own door. Stub the capture so a tick records no live
// client failures of its own: this suite pins the status flag per source, and
// which door set that source is the poller suite's business (poller.test.js).
jest.mock('../src/services/liveArchive', () => ({
  capture: jest.fn(),
  getStatus: jest.fn(() => ({ lastAttemptAt: null, lastSuccessAt: null, failedAt: null })),
  // The coverage readout (issue #1475): the route passes whatever the store
  // answers through, so the mock answers the empty archive's shape by
  // default. The seeded shape is getCoverage's own business, pinned on the
  // real store in liveArchive.test.js.
  getCoverage: jest.fn(() => ({
    rows: 0,
    items: 0,
    first_captured_at: null,
    last_captured_at: null,
    span_days: 0
  }))
}));
// The live client calls axios.get; the app's other clients build an instance
// with axios.create at load, so the mock answers both with the same spy.
jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get }));
  return { __esModule: true, default: { get, create }, get, create };
});

const request = require('supertest');

const LATEST = require('./fixtures/rs-live-latest.json');
const HOUR_MS = 60 * 60 * 1000;

// The catalogue mock's fixed fetch time (weirdgloopMock.CATALOG_FETCHED_AT).
const GUIDE_PRICES_AT = '2026-12-18T00:00:00.000Z';

// The mocked coverage the status route answers unless a test overrides it:
// the empty archive's shape (getCoverage's own suite seeds the real store).
const EMPTY_COVERAGE = Object.freeze({
  rows: 0,
  items: 0,
  first_captured_at: null,
  last_captured_at: null,
  span_days: 0
});

const SNAPSHOT_ITEMS = [
  { id: 100, name: 'Traded sword', members: false, icon: null, highalch: 10, lowalch: 5, limit: 100, value: 20, price: 150, volume: 40 }
];

const INDEX_IDS = [
  'GE Common Trade Index',
  'GE Food Index',
  'GE Herb Index',
  'GE Log Index',
  'GE Metal Index',
  'GE Rune Index'
];

// One /latest answer with all six index prices, and a three-point series per
// index: enough for the real index service to complete a refresh.
function answerIndexes(weirdgloop) {
  const entries = {};
  INDEX_IDS.forEach((id, i) => {
    entries[id] = { price: 100 + i, volume: null, timestamp: '2026-12-17T03:23:59.000Z' };
  });
  weirdgloop.getLatestEntries.mockResolvedValue(entries);
  weirdgloop.getLast90d.mockResolvedValue([
    { id: 'index', price: 290, volume: null, timestamp: 1 },
    { id: 'index', price: 293, volume: null, timestamp: 2 },
    { id: 'index', price: 298, volume: null, timestamp: 3 }
  ]);
}

// Every door a refresh could leave by. The clients are watched on the
// functions the services call through; a status read must open none of them.
function watchRefreshDoors(context) {
  return {
    axiosGet: context.axiosMock.get,
    itemMapping: context.weirdgloop.getItemMapping,
    latestEntries: context.weirdgloop.getLatestEntries,
    last90d: context.weirdgloop.getLast90d,
    getLatest: jest.spyOn(context.livePrices, 'getLatest'),
    getAverages: jest.spyOn(context.livePrices, 'getAverages'),
    refreshIndexes: jest.spyOn(context.marketIndexes, 'refreshIndexes'),
    snapshotMarket: jest.spyOn(context.marketStore, 'snapshotMarket'),
    archiveCapture: context.liveArchive.capture
  };
}

function callsOf(doors) {
  return Object.fromEntries(Object.entries(doors).map(([name, fn]) => [name, fn.mock.calls.length]));
}

function expectNoCalls(doors) {
  expect(
    Object.fromEntries(Object.entries(doors).map(([door, fn]) => [door, fn.mock.calls.length]))
  ).toEqual(Object.fromEntries(Object.keys(doors).map((door) => [door, 0])));
}

function setup() {
  jest.clearAllMocks();
  const context = {};
  jest.isolateModules(() => {
    context.axiosMock = require('axios').default;
    context.weirdgloop = require('../src/services/weirdgloop');
    context.livePrices = require('../src/services/livePrices');
    context.liveArchive = require('../src/services/liveArchive');
    context.poller = require('../src/services/poller');
    context.marketIndexes = require('../src/services/marketIndexes');
    context.marketStore = require('../src/services/marketStore');
    context.getDatabase = require('../src/models/database').getDatabase;
    context.app = require('../src/index');
  });
  return context;
}

// Run the poller's first tick (ten seconds in) on fake timers, then stop it
// and put the real clock back, so the request that follows runs for real.
async function runOneTick(poller) {
  jest.useFakeTimers();
  try {
    poller.startPoller();
    await jest.advanceTimersByTimeAsync(10 * 1000);
    poller.stopPoller();
  } finally {
    jest.useRealTimers();
  }
}

// Give the suite room beyond Jest's 5 s default under load (a fresh registry
// per test re-opens the database).
jest.setTimeout(15000);

describe('GET /api/market/status', () => {
  it('answers its three facts, null before anything was fetched, from a cold app', async () => {
    const context = setup();
    context.weirdgloop.getCatalogueState.mockReturnValue({ fetchedAt: null, failed: false });
    const doors = watchRefreshDoors(context);

    const res = await request(context.app).get('/api/market/status');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      last_snapshot: null,
      last_live_prices: null,
      last_guide_prices: null,
      last_archive_capture_attempt: null,
      last_archive_capture: null,
      archive_capture_failed_at: null,
      archive: EMPTY_COVERAGE,
      last_refresh_failed: false
    });
    // Nothing was fetched to answer: every cache is still cold.
    expectNoCalls(doors);
    expect(context.livePrices.getStatus()).toEqual({ lastFetchAt: null, failed: [] });
  });

  it("reports the time of the last snapshot, of the last live-price fetch and of the catalogue's last fetch", async () => {
    const context = setup();
    context.weirdgloop.getItemMapping.mockResolvedValueOnce(SNAPSHOT_ITEMS);
    await context.marketStore.snapshotMarket(context.getDatabase());
    context.axiosMock.get.mockResolvedValueOnce({ data: LATEST });
    const live = await context.livePrices.getLatest();
    const doors = watchRefreshDoors(context);
    const before = callsOf(doors);

    const res = await request(context.app).get('/api/market/status');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      last_snapshot: context.marketStore.getLastSnapshot(context.getDatabase()),
      last_live_prices: live.fetchedAt,
      last_guide_prices: GUIDE_PRICES_AT,
      last_archive_capture_attempt: null,
      last_archive_capture: null,
      archive_capture_failed_at: null,
      archive: EMPTY_COVERAGE,
      last_refresh_failed: false
    });
    // Each time is an ISO moment a client can age.
    expect(
      Object.fromEntries(
        ['last_snapshot', 'last_live_prices', 'last_guide_prices'].map((field) => [
          field,
          Number.isNaN(Date.parse(res.body[field]))
        ])
      )
    ).toEqual({ last_snapshot: false, last_live_prices: false, last_guide_prices: false });
    // The read re-fetched nothing.
    expect(callsOf(doors)).toEqual(before);
  });

  it('never starts a refresh: a read with every cache expired calls no upstream client', async () => {
    const context = setup();
    context.weirdgloop.getItemMapping.mockResolvedValueOnce(SNAPSHOT_ITEMS);
    await context.marketStore.snapshotMarket(context.getDatabase());
    context.axiosMock.get.mockResolvedValue({ data: LATEST });
    await context.livePrices.getLatest();
    const doors = watchRefreshDoors(context);
    const storedSnapshot = context.marketStore.getLastSnapshot(context.getDatabase());
    const before = callsOf(doors);

    // Long past every interval: the hourly catalogue, the live snapshots
    // (15 min) and the index series (30 min) are all due. A read through any
    // of the usual getters would refresh here; the status must not.
    const clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock + 7 * 24 * HOUR_MS);
    try {
      const res = await request(context.app).get('/api/market/status');
      expect(res.status).toBe(200);
      expect(res.body.last_refresh_failed).toBe(false);
      expect(res.body.last_snapshot).toBe(storedSnapshot);
    } finally {
      nowSpy.mockRestore();
    }

    // Through any of these doors a read would have refreshed. None was used.
    expect(callsOf(doors)).toEqual(before);
    // Nor did a snapshot run behind the read.
    expect(context.marketStore.getLastSnapshot(context.getDatabase())).toBe(storedSnapshot);
  });

  it("sets the failed flag while a live endpoint's latest attempt failed, and clears it after its next success", async () => {
    const context = setup();
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      context.axiosMock.get.mockResolvedValue({ data: LATEST });
      const first = await context.livePrices.getLatest();
      const healthy = await request(context.app).get('/api/market/status');
      expect(healthy.body.last_refresh_failed).toBe(false);

      // Past the interval the next refresh fails; the old snapshot keeps
      // being served, so the time stays where the last success left it.
      clock += context.livePrices.IN_USE_INTERVAL_MS.latest + 1;
      context.axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
      await context.livePrices.getLatest();

      const failed = await request(context.app).get('/api/market/status');
      expect(failed.status).toBe(200);
      expect(failed.body.last_refresh_failed).toBe(true);
      expect(failed.body.last_live_prices).toBe(first.fetchedAt);

      // Past the hold-off the client tries again and succeeds.
      clock += context.livePrices.FAILURE_TTL_MS;
      const second = await context.livePrices.getLatest();
      expect(second.fetchedAt).not.toBe(first.fetchedAt);

      const recovered = await request(context.app).get('/api/market/status');
      expect(recovered.status).toBe(200);
      expect(recovered.body.last_refresh_failed).toBe(false);
      expect(recovered.body.last_live_prices).toBe(second.fetchedAt);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('sets the failed flag while the catalogue refresh has failed, keeping the age of the last success', async () => {
    const context = setup();
    context.weirdgloop.getCatalogueState.mockReturnValue({
      fetchedAt: Date.parse(GUIDE_PRICES_AT),
      failed: true
    });

    const res = await request(context.app).get('/api/market/status');

    expect(res.status).toBe(200);
    expect(res.body.last_refresh_failed).toBe(true);
    expect(res.body.last_guide_prices).toBe(GUIDE_PRICES_AT);
    expect(context.axiosMock.get).not.toHaveBeenCalled();
  });

  it('sets the failed flag after a failed poller tick, until a later tick succeeds', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const context = setup();
      const storedBefore = (await request(context.app).get('/api/market/status')).body.last_snapshot;

      // A tick while the catalogue is down: the snapshot fails and stores
      // nothing new, and the indexes have no prices to refresh from.
      context.weirdgloop.getItemMapping.mockRejectedValueOnce(
        Object.assign(new Error('Item data unavailable'), { status: 502 })
      );
      await runOneTick(context.poller);

      const failed = await request(context.app).get('/api/market/status');
      expect(failed.status).toBe(200);
      expect(failed.body.last_refresh_failed).toBe(true);
      expect(failed.body.last_snapshot).toBe(storedBefore);

      // A later tick with the catalogue back: both refreshes succeed.
      context.weirdgloop.getItemMapping.mockResolvedValue(SNAPSHOT_ITEMS);
      answerIndexes(context.weirdgloop);
      await runOneTick(context.poller);

      const recovered = await request(context.app).get('/api/market/status');
      expect(recovered.status).toBe(200);
      expect(recovered.body.last_refresh_failed).toBe(false);
      expect(recovered.body.last_snapshot).toBe(
        context.marketStore.getLastSnapshot(context.getDatabase())
      );
      expect(recovered.body.last_snapshot).not.toBe(storedBefore);
      expect(Number.isNaN(Date.parse(recovered.body.last_snapshot))).toBe(false);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("reports the archive capture's last outcome, folding its failure into the failed flag until a later success", async () => {
    const context = setup();
    const firstSuccess = '2026-12-18T01:00:02.000Z';
    const failure = '2026-12-18T02:00:02.000Z';
    const recovery = '2026-12-18T03:00:02.000Z';

    context.liveArchive.getStatus.mockReturnValueOnce({
      lastAttemptAt: firstSuccess,
      lastSuccessAt: firstSuccess,
      failedAt: null
    });
    const healthy = await request(context.app).get('/api/market/status');
    expect(healthy.body.last_archive_capture_attempt).toBe(firstSuccess);
    expect(healthy.body.last_archive_capture).toBe(firstSuccess);
    expect(healthy.body.archive_capture_failed_at).toBeNull();
    expect(healthy.body.last_refresh_failed).toBe(false);

    // A dead capture: the attempt and the failure move, the last success stays.
    context.liveArchive.getStatus.mockReturnValueOnce({
      lastAttemptAt: failure,
      lastSuccessAt: firstSuccess,
      failedAt: failure
    });
    const broken = await request(context.app).get('/api/market/status');
    expect(broken.body.last_archive_capture_attempt).toBe(failure);
    expect(broken.body.last_archive_capture).toBe(firstSuccess);
    expect(broken.body.archive_capture_failed_at).toBe(failure);
    expect(broken.body.last_refresh_failed).toBe(true);

    // The next capture succeeds and clears the failure stamp.
    context.liveArchive.getStatus.mockReturnValueOnce({
      lastAttemptAt: recovery,
      lastSuccessAt: recovery,
      failedAt: null
    });
    const recovered = await request(context.app).get('/api/market/status');
    expect(recovered.body.last_archive_capture_attempt).toBe(recovery);
    expect(recovered.body.last_archive_capture).toBe(recovery);
    expect(recovered.body.archive_capture_failed_at).toBeNull();
    expect(recovered.body.last_refresh_failed).toBe(false);
    // Reading the status never runs a capture.
    expect(context.liveArchive.capture).not.toHaveBeenCalled();
  });

  it('answers the archive’s coverage beside the capture stamps, passing the store’s object through', async () => {
    const context = setup();
    const seeded = {
      rows: 42,
      items: 7,
      first_captured_at: '2026-11-29T01:00:02.000Z',
      last_captured_at: '2026-12-29T01:00:02.000Z',
      span_days: 30
    };
    context.liveArchive.getCoverage.mockReturnValueOnce(seeded);

    const res = await request(context.app).get('/api/market/status');

    expect(res.status).toBe(200);
    expect(res.body.archive).toEqual(seeded);
    // One coverage read per status read, over the app's own database — the
    // upstream doors stay shut (the no-refresh pins above cover them).
    expect(context.liveArchive.getCoverage).toHaveBeenCalledTimes(1);
  });

  it('passes an error to the shared handler, which answers the fixed 500', async () => {
    const context = setup();
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      jest.spyOn(context.marketStore, 'getLastSnapshot').mockImplementation(() => {
        throw new Error('disk gone');
      });

      const res = await request(context.app).get('/api/market/status');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: { message: 'Internal server error', status: 500 } });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('is a read: no other method is routed', async () => {
    const context = setup();
    const post = await request(context.app).post('/api/market/status');
    expect(post.status).toBe(404);
  });
});
