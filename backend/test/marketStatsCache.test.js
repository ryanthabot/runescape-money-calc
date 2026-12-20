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

  it('recomputes when rows are added without going through marketStore writers', async () => {
    const db = getDatabase();
    seedHistory(2603, [10, 20, 30]);
    marketStore.buildStatsMap(db); // warm the cache

    seedHistory(2604, [70, 80, 90]); // raw SQL insert — an external writer
    const { count, result: after } = await countStatsScans(() =>
      marketStore.buildStatsMap(db)
    );

    expect(count).toBe(1); // the change must be noticed
    expect(after.get(2604).avg30d).toBe(80);
  });
});

describe('GET /api/market routes with the stats cache', () => {
  it('recomputes once after an in-place refresh of today\'s snapshot rows', async () => {
    seedHistory(4151, [100, 100, 300]);
    // First snapshot: every fixture item gets today's row (whip: 1523456).
    await marketStore.snapshotMarket(getDatabase());

    await request(app).get('/api/market/screener'); // warm: aggregate computed

    // Second snapshot: same day, same rows — only prices move (whip 1600000).
    // A pure in-place REPLACE: row count and day set stay identical, so the
    // cache must catch it through the store's own write tracking.
    const repriced = weirdgloop.FIXTURE_ITEMS.map((item) =>
      item.id === 4151 ? { ...item, price: 1600000 } : item
    );
    weirdgloop.getItemMapping.mockResolvedValueOnce(repriced);
    await marketStore.snapshotMarket(getDatabase());

    const { count, result } = await countStatsScans(() =>
      request(app).get('/api/market/screener')
    );
    expect(result.status).toBe(200);
    expect(count).toBe(1); // exactly one recompute for the change

    // …and the recompute reflects the new rows, not the pre-change cache.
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
