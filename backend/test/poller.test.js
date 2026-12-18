// The hourly poller tick also keeps the market indexes warm. Everything the
// tick touches is mocked; timers are Jest's fake ones, no wait is real.
jest.mock('../src/models/database', () => ({ getDatabase: jest.fn(() => ({})) }));
jest.mock('../src/services/marketStore', () => ({ snapshotMarket: jest.fn() }));
jest.mock('../src/services/backfill', () => ({ notifySnapshotComplete: jest.fn() }));
jest.mock('../src/services/marketIndexes', () => ({ refreshIndexes: jest.fn() }));

const HOUR_MS = 60 * 60 * 1000;

function setup() {
  jest.clearAllMocks();
  jest.useFakeTimers();
  let poller;
  let marketStore;
  let marketIndexes;
  jest.isolateModules(() => {
    marketStore = require('../src/services/marketStore');
    marketIndexes = require('../src/services/marketIndexes');
    poller = require('../src/services/poller');
  });
  marketStore.snapshotMarket.mockResolvedValue(3);
  marketIndexes.refreshIndexes.mockResolvedValue();
  return { poller, marketStore, marketIndexes };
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
