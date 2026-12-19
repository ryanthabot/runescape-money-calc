// The hourly poller tick also keeps the market indexes warm. Everything the
// tick touches is mocked; timers are Jest's fake ones, no wait is real.
jest.mock('../src/models/database', () => ({ getDatabase: jest.fn(() => ({})) }));
jest.mock('../src/services/marketStore', () => ({ snapshotMarket: jest.fn() }));
jest.mock('../src/services/backfill', () => ({ notifySnapshotComplete: jest.fn() }));
jest.mock('../src/services/marketIndexes', () => ({ refreshIndexes: jest.fn() }));
jest.mock('../src/services/marketArchive', () => ({ captureLiveArchive: jest.fn() }));

const HOUR_MS = 60 * 60 * 1000;

function setup() {
  jest.clearAllMocks();
  jest.useFakeTimers();
  let poller;
  let marketStore;
  let marketIndexes;
  let marketArchive;
  jest.isolateModules(() => {
    marketStore = require('../src/services/marketStore');
    marketIndexes = require('../src/services/marketIndexes');
    marketArchive = require('../src/services/marketArchive');
    poller = require('../src/services/poller');
  });
  marketStore.snapshotMarket.mockResolvedValue(3);
  marketIndexes.refreshIndexes.mockResolvedValue();
  marketArchive.captureLiveArchive.mockResolvedValue({ written: 0, pruned: 0, capturedAt: null });
  return { poller, marketStore, marketIndexes, marketArchive };
}

afterEach(() => {
  jest.useRealTimers();
});

test('refreshes the indexes on the same hourly tick as the market snapshot', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const { poller, marketStore, marketIndexes, marketArchive } = setup();
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(1);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(1);
    expect(marketArchive.captureLiveArchive).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(2);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(2);
    expect(marketArchive.captureLiveArchive).toHaveBeenCalledTimes(2);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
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

test('an archive failure never stops the snapshot or the next tick', async () => {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { poller, marketStore, marketIndexes, marketArchive } = setup();
    marketArchive.captureLiveArchive.mockRejectedValueOnce(new Error('archive down'));
    poller.startPoller();

    await jest.advanceTimersByTimeAsync(10 * 1000);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(1);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(HOUR_MS);
    expect(marketStore.snapshotMarket).toHaveBeenCalledTimes(2);
    expect(marketIndexes.refreshIndexes).toHaveBeenCalledTimes(2);
    expect(marketArchive.captureLiveArchive).toHaveBeenCalledTimes(2);
    poller.stopPoller();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
});
