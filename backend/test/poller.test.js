// The hourly poller tick also captures the live reported-trade feed into the
// change-only archive and keeps the market indexes warm. Everything the tick
// touches is mocked; timers are Jest's fake ones, no wait is real.
jest.mock('../src/models/database', () => ({ getDatabase: jest.fn(() => ({})) }));
jest.mock('../src/services/marketStore', () => ({ snapshotMarket: jest.fn() }));
jest.mock('../src/services/backfill', () => ({ notifySnapshotComplete: jest.fn() }));
jest.mock('../src/services/marketIndexes', () => ({ refreshIndexes: jest.fn() }));
jest.mock('../src/services/liveArchive', () => ({ capture: jest.fn() }));
jest.mock('../src/services/priceAlerts', () => ({ runAlerts: jest.fn() }));

const HOUR_MS = 60 * 60 * 1000;

function setup() {
  jest.clearAllMocks();
  jest.useFakeTimers();
  let poller;
  let marketStore;
  let marketIndexes;
  let liveArchive;
  let priceAlerts;
  jest.isolateModules(() => {
    marketStore = require('../src/services/marketStore');
    marketIndexes = require('../src/services/marketIndexes');
    liveArchive = require('../src/services/liveArchive');
    priceAlerts = require('../src/services/priceAlerts');
    poller = require('../src/services/poller');
  });
  marketStore.snapshotMarket.mockResolvedValue(3);
  marketIndexes.refreshIndexes.mockResolvedValue();
  liveArchive.capture.mockResolvedValue(0);
  priceAlerts.runAlerts.mockResolvedValue(0);
  return { poller, marketStore, marketIndexes, liveArchive, priceAlerts };
}

afterEach(() => {
  jest.useRealTimers();
});

test('refreshes the indexes on the same hourly tick as the market snapshot', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const { poller, marketStore, marketIndexes } = setup();
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(1);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(2);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(2);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
  }
});

test('captures the live feed into the change-only archive on the same hourly tick', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const { poller, liveArchive } = setup();
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(liveArchive.capture).toHaveBeenCalledTimes(1);
    expect(liveArchive.capture).toHaveBeenCalledWith(expect.anything()); // the database handle

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(liveArchive.capture).toHaveBeenCalledTimes(2);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
  }
});

test('an archive failure never stops the snapshot or the indexes', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { poller, marketStore, marketIndexes, liveArchive } = setup();
    liveArchive.capture.mockRejectedValue(new Error('archive down'));
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(1);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(2);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(2);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
});

test('an index failure never stops the snapshot, and a snapshot failure never skips the indexes', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { poller, marketStore, marketIndexes } = setup();
    marketIndexes.refreshIndexes.mockRejectedValue(new Error('index down'));
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(1);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(1);

    marketStore.snapshotMarket.mockRejectedValueOnce(new Error('snapshot down'));
    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(2);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
});

// The status endpoint (GET /api/market/status) answers from what the poller
// recorded about its last tick. A failure stays on record until the next
// success clears it; reading the record never runs a tick.
test('records the outcome of its last tick, and reading it never ticks', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { poller, marketStore, marketIndexes } = setup();
    const clean = { snapshot_failed_at: null, indexes_failed_at: null, in_flight: false };
    expect(poller.getStatus()).toEqual(clean);

    poller.startPoller();
    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(poller.getStatus()).toEqual(clean);

    // A failed snapshot is on record until a later tick stores one.
    marketStore.snapshotMarket.mockRejectedValueOnce(new Error('snapshot down'));
    await jest.advanceTimersByTimeAsync(HOUR_MS);
    const afterSnapshotFailure = poller.getStatus();
    expect(Number.isNaN(Date.parse(afterSnapshotFailure.snapshot_failed_at))).toBe(false);
    expect(afterSnapshotFailure.indexes_failed_at).toBeNull();

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(poller.getStatus()).toEqual(clean);

    // The indexes have their own record: one failure, cleared by the next.
    marketIndexes.refreshIndexes.mockRejectedValueOnce(new Error('index down'));
    await jest.advanceTimersByTimeAsync(HOUR_MS);
    const afterIndexFailure = poller.getStatus();
    expect(Number.isNaN(Date.parse(afterIndexFailure.indexes_failed_at))).toBe(false);
    expect(afterIndexFailure.snapshot_failed_at).toBeNull();

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(poller.getStatus()).toEqual(clean);

    // Reading the record is not a tick.
    const snapshots = marketStore.snapshotMarket.mock.calls.length;
    const refreshes = marketIndexes.refreshIndexes.mock.calls.length;
    poller.getStatus();
    poller.getStatus();
    expect(marketStore.snapshotMarket.mock.calls.length).toBe(snapshots);
    expect(marketIndexes.refreshIndexes.mock.calls.length).toBe(refreshes);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
});

test('evaluates the price alerts after a successful snapshot on the same tick', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const { poller, priceAlerts } = setup();
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(priceAlerts.runAlerts).toHaveBeenCalledTimes(1);
    expect(priceAlerts.runAlerts).toHaveBeenCalledWith(expect.anything()); // the database handle

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(priceAlerts.runAlerts).toHaveBeenCalledTimes(2);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
  }
});

test('a failing alert evaluation is logged and never stops the tick (and rejects nothing)', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { poller, marketStore, marketIndexes, priceAlerts } = setup();
    priceAlerts.runAlerts.mockRejectedValue(new Error('alerts down'));
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(1);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(2);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(2);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
});

test('a failed snapshot skips the alert evaluation for that tick', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { poller, marketStore, priceAlerts } = setup();
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(priceAlerts.runAlerts).toHaveBeenCalledTimes(1);

    marketStore.snapshotMarket.mockRejectedValueOnce(new Error('snapshot down'));
    await jest.advanceTimersByTimeAsync(HOUR_MS);
    // Stale prices are no basis for firing: no evaluation this tick.
    expect(priceAlerts.runAlerts).toHaveBeenCalledTimes(1);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
});

test('says a snapshot is in flight only while one is running', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const { poller, marketStore } = setup();
    let release;
    marketStore.snapshotMarket.mockImplementationOnce(
      () => new Promise((resolve) => { release = resolve; })
    );
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(poller.getStatus().in_flight).toBe(true);

    release(3);
    await jest.advanceTimersByTimeAsync(0);
    expect(poller.getStatus().in_flight).toBe(false);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
  }
});
