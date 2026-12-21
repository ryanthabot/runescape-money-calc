const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');
const backfill = require('../src/services/backfill');

// Millisecond timings so a full 3-item run finishes in tens of ms.
const FAST = { startDelayMs: 5, itemIntervalMs: 5 };

function tsDaysAgo(n) {
  return Date.now() - n * 86400000;
}

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedHistory(itemId, days) {
  const stmt = getDatabase().prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  for (let i = 0; i < days; i++) {
    stmt.run(itemId, dayOffset(i), 100 + i, 5);
  }
}

function setMeta(key, value) {
  getDatabase()
    .prepare('INSERT OR REPLACE INTO market_meta (key, value) VALUES (?, ?)')
    .run(key, String(value));
}

function getMeta(key) {
  const row = getDatabase().prepare('SELECT value FROM market_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function storedDays(itemId) {
  return getDatabase()
    .prepare('SELECT COUNT(*) AS n FROM price_history WHERE item_id = ?')
    .get(itemId).n;
}

// A single wait can take up to 4 s; under parallel load Jest's default 5 s
// test timeout can fire first and surface a bare timeout instead of this
// helper's message. Give the suite room beyond its longest wait.
const WAIT_TIMEOUT_MS = 4000;
jest.setTimeout(4 * WAIT_TIMEOUT_MS);

function waitFor(condition, timeoutMs = WAIT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      try {
        if (condition()) return resolve();
      } catch (err) {
        return reject(err);
      }
      if (Date.now() - started > timeoutMs) {
        return reject(new Error('waitFor timed out'));
      }
      setTimeout(check, 10);
    };
    check();
  });
}

// A valid 10-day upstream series (tuple form [ts, price, volume]).
function tenDaySeries() {
  return Array.from({ length: 10 }, (_, i) => [tsDaysAgo(9 - i), 100 + i, 7]);
}

// The throwaway database is shared by every test in this file, so reset the
// backfill's meta/rows (and the accumulated mock calls) between tests.
beforeEach(() => {
  jest.clearAllMocks();
  const db = getDatabase();
  db.prepare("DELETE FROM market_meta WHERE key LIKE 'backfill%'").run();
  db.prepare('DELETE FROM price_history').run();
  backfill.startBackfill(FAST);
});

afterEach(() => {
  backfill.stopBackfill();
});

describe('backfill service', () => {
  it('computes the top list by dump volume, backfills each item and marks done', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce([
      { id: 100, volume: 50 },
      { id: 200, volume: 500 },
      { id: 300, volume: 200 },
      { id: 400, volume: 0 } // zero-volume items never make the list
    ]);
    weirdgloop.getLast90d.mockResolvedValue(tenDaySeries());

    backfill.notifySnapshotComplete();

    await waitFor(() => getMeta('backfill_state') === 'done');

    expect(JSON.parse(getMeta('backfill_ids'))).toEqual([200, 300, 100]); // volume desc
    expect(getMeta('backfill_cursor')).toBe('3');
    expect(
      weirdgloop.getLast90d.mock.calls.map((call) => call[0]).sort((a, b) => a - b)
    ).toEqual([100, 200, 300]);
    for (const id of [100, 200, 300]) {
      expect(storedDays(id)).toBe(10);
    }
    expect(backfill.getProgress()).toEqual({ state: 'done', done: 3, total: 3 });
  });

  it('skips items that already have 5+ stored history days', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce([
      { id: 500, volume: 900 },
      { id: 600, volume: 100 }
    ]);
    weirdgloop.getLast90d.mockResolvedValue(tenDaySeries());
    seedHistory(500, 5); // already covered — no upstream call allowed

    backfill.notifySnapshotComplete();

    await waitFor(() => getMeta('backfill_state') === 'done');

    expect(weirdgloop.getLast90d.mock.calls.map((call) => call[0])).toEqual([600]);
    expect(getMeta('backfill_cursor')).toBe('2'); // cursor still advanced past 500
  });

  it('resumes from the persisted cursor and list after a restart', async () => {
    seedHistory(7001, 10); // 7001 already done before the restart
    setMeta('backfill_ids', JSON.stringify([7001, 7002, 7003]));
    setMeta('backfill_cursor', '1');
    setMeta('backfill_state', 'running');
    weirdgloop.getLast90d.mockResolvedValue(tenDaySeries());

    backfill.notifySnapshotComplete();

    await waitFor(() => getMeta('backfill_state') === 'done');

    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled(); // list reused, not recomputed
    expect(weirdgloop.getLast90d.mock.calls.map((call) => call[0])).toEqual([7002, 7003]);
    expect(backfill.getProgress()).toEqual({ state: 'done', done: 3, total: 3 });
  });

  it('does not double-start when the snapshot signal fires twice', async () => {
    weirdgloop.getItemMapping.mockResolvedValue([
      { id: 800, volume: 10 },
      { id: 801, volume: 9 },
      { id: 802, volume: 8 }
    ]);
    weirdgloop.getLast90d.mockResolvedValue(tenDaySeries());

    backfill.notifySnapshotComplete();
    backfill.notifySnapshotComplete(); // duplicate signal must be a no-op

    await waitFor(() => getMeta('backfill_state') === 'done');

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(getMeta('backfill_cursor')).toBe('3');
  });

  it('stays done when the snapshot signal fires on a finished database', async () => {
    setMeta('backfill_ids', JSON.stringify([9001]));
    setMeta('backfill_cursor', '1');
    setMeta('backfill_state', 'done');

    backfill.notifySnapshotComplete();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    expect(weirdgloop.getLast90d).not.toHaveBeenCalled();
    expect(backfill.getProgress()).toEqual({ state: 'done', done: 1, total: 1 });
  });

  it('reports empty progress on a database that never started', () => {
    expect(backfill.getProgress()).toEqual({ state: null, done: 0, total: 0 });
  });

  it('counts stored days through marketStore.countStoredDays, not a private copy', async () => {
    // The skip check must read the one shared stored-day count (the helper
    // added so the true stored-day count lives in one place), not a second
    // private query that can drift from it.
    const countSpy = jest.spyOn(marketStore, 'countStoredDays');
    try {
      weirdgloop.getItemMapping.mockResolvedValueOnce([
        { id: 510, volume: 20 },
        { id: 511, volume: 10 }
      ]);
      weirdgloop.getLast90d.mockResolvedValue(tenDaySeries());
      seedHistory(510, 5); // 5+ stored days: skipped without an upstream call

      backfill.notifySnapshotComplete();

      await waitFor(() => getMeta('backfill_state') === 'done');

      // The pass consults the shared helper per item (the end-of-pass
      // sparseness accounting may consult it again).
      expect(countSpy.mock.calls.slice(0, 2).map((call) => call[1])).toEqual([510, 511]);
      expect(weirdgloop.getLast90d.mock.calls.map((call) => call[0])).toEqual([511]); // the skip itself still works
    } finally {
      countSpy.mockRestore();
    }
  });

  it('retries an item whose upstream fetch failed instead of declaring done', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce([
      { id: 7101, volume: 2 },
      { id: 7102, volume: 1 }
    ]);
    weirdgloop.getLast90d
      .mockRejectedValueOnce(new Error('transient blip'))
      .mockResolvedValue(tenDaySeries());

    backfill.notifySnapshotComplete();

    await waitFor(() => getMeta('backfill_state') === 'done');

    expect(storedDays(7101)).toBe(10); // the failed item was swept again
    expect(storedDays(7102)).toBe(10);
    expect(getMeta('backfill_sparse')).toBe('0');
  });

  it('does not declare done while items stay sparse, and reports them', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce([{ id: 7201, volume: 5 }]);
    weirdgloop.getLast90d.mockRejectedValue(new Error('upstream down'));

    backfill.notifySnapshotComplete();

    await waitFor(() => getMeta('backfill_state') === 'incomplete', 1500);

    expect(storedDays(7201)).toBe(0);
    expect(getMeta('backfill_sparse')).toBe('1'); // holes are recorded, not silently done
  });

  it('retries an incomplete pass on the next snapshot signal', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce([{ id: 7301, volume: 5 }]);
    weirdgloop.getLast90d.mockRejectedValue(new Error('upstream down'));

    backfill.notifySnapshotComplete();
    await waitFor(() => getMeta('backfill_state') === 'incomplete', 1500);

    weirdgloop.getLast90d.mockResolvedValue(tenDaySeries());
    backfill.notifySnapshotComplete(); // the next scheduled snapshot

    await waitFor(() => getMeta('backfill_state') === 'done');
    expect(storedDays(7301)).toBe(10);
    expect(getMeta('backfill_sparse')).toBe('0');
    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1); // the persisted list is reused
  });
});
