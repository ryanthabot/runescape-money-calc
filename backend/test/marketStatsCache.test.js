const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');

// Issue #260: buildStatsMap's 90-day aggregate is request-independent — it
// depends only on the stored price_history rows — yet both hot routes
// (GET /api/market/screener, GET /api/market/summary) re-run its full table
// scan on every request (~100 ms on a realistic store). These tests pin the
// fix: the scan runs once per data change, never once per view.

// The exact SQL of the aggregate scan, so the count cannot be inflated or
// hidden by any other statement.
const STATS_SCAN_SQL =
  'SELECT item_id, day, price, volume FROM price_history WHERE day >= ? ORDER BY item_id, day ASC';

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

// Count executions of the aggregate scan while `fn` runs, by shadowing the
// database instance's prepare() for the duration.
async function countStatsScans(fn) {
  const db = getDatabase();
  const orig = db.prepare.bind(db);
  let count = 0;
  db.prepare = (sql, ...args) => {
    if (sql === STATS_SCAN_SQL) count += 1;
    return orig(sql, ...args);
  };
  try {
    const result = await fn();
    return { count, result }; // built after fn, so count is final
  } finally {
    delete db.prepare; // drop the shadow, restore the prototype method
  }
}

describe('marketStore.buildStatsMap caching', () => {
  it('answers repeated calls from one scan while the stored rows are unchanged', async () => {
    seedHistory(4151, [10, 20, 30]);
    const db = getDatabase();

    const first = marketStore.buildStatsMap(db);
    const { count, result: second } = await countStatsScans(() =>
      marketStore.buildStatsMap(db)
    );

    expect(count).toBe(0); // second call must hit the cache, not the table
    expect(second.get(4151)).toEqual(first.get(4151));
    expect(first.get(4151).avg30d).toBe(20);
  });

  it('rebuilds when rows are added without going through marketStore writers', async () => {
    const db = getDatabase();
    seedHistory(2603, [10, 20, 30]);
    marketStore.buildStatsMap(db); // warm the cache
    await new Promise((resolve) => setImmediate(resolve)); // settle any rebuild

    seedHistory(2604, [70, 80, 90]); // raw SQL insert — an external writer
    const { count } = await countStatsScans(() => marketStore.buildStatsMap(db));

    expect(count).toBe(0); // the change is noticed, not paid inside the call
    await new Promise((resolve) => setImmediate(resolve)); // the rebuild runs
    expect(marketStore.buildStatsMap(db).get(2604).avg30d).toBe(80);
  });
});

// Issue #874: every marketStore write (the hourly snapshot, each backfilled
// item) bumps the epoch, so during the history backfill every Screener poll
// after a write paid the whole 90-day scan synchronously and blocked the event
// loop. A marker change must keep serving the previous map and schedule one
// coalesced rebuild out of band instead.
describe('marketStore.buildStatsMap out-of-band rebuild (issue #874)', () => {
  const flushImmediates = () => new Promise((resolve) => setImmediate(resolve));

  it('serves the previous map after a write and rebuilds once, out of band', async () => {
    const db = getDatabase();
    seedHistory(4151, [100, 100, 100]);
    await marketStore.snapshotMarket(db);
    marketStore.buildStatsMap(db);
    await flushImmediates(); // settle any rebuild an earlier test scheduled
    const warm = marketStore.buildStatsMap(db); // the settled map

    const repriced = weirdgloop.FIXTURE_ITEMS.map((item) =>
      item.id === 4151 ? { ...item, price: 1600000 } : item
    );
    weirdgloop.getItemMapping.mockResolvedValueOnce(repriced);
    await marketStore.snapshotMarket(db); // in-place write: the epoch bumps, rows don't

    const { count, result: served } = await countStatsScans(() =>
      marketStore.buildStatsMap(db)
    );
    expect(count).toBe(0); // the request never pays the scan
    expect(served).toBe(warm); // it keeps serving the previous map

    await flushImmediates(); // the scheduled rebuild runs

    const { count: afterRebuildCount, result: rebuilt } = await countStatsScans(() =>
      marketStore.buildStatsMap(db)
    );
    expect(afterRebuildCount).toBe(0); // the rebuild already paid it
    expect(rebuilt).not.toBe(warm);
    expect(rebuilt.get(4151).avg7d).toBeCloseTo((100 + 100 + 1600000) / 3, 6);
  });

  it('coalesces a burst of calls after one change into one rebuild', async () => {
    const db = getDatabase();
    seedHistory(4152, [10, 20, 30]);
    marketStore.buildStatsMap(db);
    await flushImmediates();

    seedHistory(4153, [70, 80, 90]); // external write changes the marker

    const { count } = await countStatsScans(async () => {
      marketStore.buildStatsMap(db);
      marketStore.buildStatsMap(db);
      marketStore.buildStatsMap(db);
    });
    expect(count).toBe(0); // none of the three pays the scan

    const { count: rebuildCount } = await countStatsScans(() => flushImmediates());
    expect(rebuildCount).toBe(1); // one coalesced rebuild, not three

    const { count: nextCount, result } = await countStatsScans(() =>
      marketStore.buildStatsMap(db)
    );
    expect(nextCount).toBe(0); // a plain cache hit afterwards
    expect(result.get(4153).avg30d).toBe(80);
  });

  it('rebuilds on the rows as they are when it runs, not when it was scheduled', async () => {
    const db = getDatabase();
    seedHistory(4154, [10, 20, 30]);
    marketStore.buildStatsMap(db);
    await flushImmediates();

    seedHistory(4155, [10, 20, 30]);
    marketStore.buildStatsMap(db); // schedules the rebuild
    seedHistory(4156, [40, 50, 60]); // a second write lands before it runs
    await flushImmediates();

    const { count, result } = await countStatsScans(() => marketStore.buildStatsMap(db));
    expect(count).toBe(0); // the rebuild stored the marker it actually scanned
    expect(result.get(4155).avg30d).toBe(20);
    expect(result.get(4156).avg30d).toBe(50);
  });
});

describe('GET /api/market routes with the stats cache', () => {
  it('rebuilds after an in-place refresh of today\'s snapshot rows, out of band', async () => {
    seedHistory(4151, [100, 100, 300]);
    // First snapshot: every fixture item gets today's row (whip: 1523456).
    await marketStore.snapshotMarket(getDatabase());

    await request(app).get('/api/market/screener'); // warm: aggregate computed
    await new Promise((resolve) => setImmediate(resolve)); // settle its rebuild

    // Second snapshot: same day, same rows — only prices move (whip 1600000).
    // A pure in-place REPLACE: row count and day set stay identical, so the
    // cache must catch it through the store's own write tracking.
    const repriced = weirdgloop.FIXTURE_ITEMS.map((item) =>
      item.id === 4151 ? { ...item, price: 1600000 } : item
    );
    weirdgloop.getItemMapping.mockResolvedValueOnce(repriced);
    await marketStore.snapshotMarket(getDatabase());

    // The request after the write serves the previous map: the figures are
    // still the old snapshot's, and the rebuild runs off the request's stack.
    const before = await request(app).get('/api/market/screener');
    expect(before.status).toBe(200);
    const staleWhip = before.body.items.find((i) => i.id === 4151);
    expect(staleWhip.avg7d).toBeCloseTo((100 + 100 + 1523456) / 3, 2);
    await new Promise((resolve) => setImmediate(resolve)); // the rebuild runs

    // …and the next view reflects the new rows, not the pre-change cache.
    const result = await request(app).get('/api/market/screener');
    expect(result.status).toBe(200);
    const whip = result.body.items.find((i) => i.id === 4151);
    expect(whip.avg7d).toBeCloseTo((100 + 100 + 1600000) / 3, 6); // 533400
    expect(whip.deviation7dPct).not.toBeNull();
  });

  it('answers back-to-back screener and summary requests without rescanning', async () => {
    await request(app).get('/api/market/screener'); // warm: mapping + aggregate

    const { count, result } = await countStatsScans(async () => {
      const screener = await request(app).get('/api/market/screener');
      expect(screener.status).toBe(200);
      const summary = await request(app).get('/api/market/summary');
      expect(summary.status).toBe(200);
      return screener;
    });

    expect(count).toBe(0); // two more views of unchanged data: zero rescans
    // The served numbers still match the stored history.
    const whip = result.body.items.find((i) => i.id === 4151);
    expect(whip.avg7d).toBeCloseTo((100 + 100 + 1600000) / 3, 6);
  });
});
