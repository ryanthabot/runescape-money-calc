const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const { getDatabase } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');

// Issue #1028: warmStatsMap kicks the 90-day aggregate scan at startup, off
// the request path. A market view that arrives before that scan finishes must
// join the one in-flight scan (buildStatsMap's cold branch) instead of
// starting a second one, and must still answer from the completed map.

const ITEMS = 500; // 500 items x 90 days = 45,000 rows: several chunks
const DAYS = 90;
const STATS_SCAN_REGEX =
  /^SELECT item_id, day, price, volume FROM price_history WHERE day >= /;
const STATS_SCAN_FIRST_CHUNK_SQL =
  'SELECT item_id, day, price, volume FROM price_history WHERE day >= ? ORDER BY item_id, day ASC LIMIT ?';

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedCatalogue(db) {
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  db.transaction(() => {
    for (let item = 0; item < ITEMS; item += 1) {
      for (let day = 0; day < DAYS; day += 1) {
        // Oldest day 189 ... today 100, the same shape the market snapshot
        // writes; item 1044 straddles the 4,000-row chunk boundary.
        stmt.run(1000 + item, dayOffset(day), 100 + day, 10);
      }
    }
  })();
}

// Count executions of the aggregate scan's chunk statements while shadowed.
function trackStatsScan(db) {
  const hadOwn = Object.prototype.hasOwnProperty.call(db, 'prepare');
  const prevPrepare = db.prepare;
  const orig = db.prepare.bind(db);
  const state = { chunks: 0, scans: 0 };
  db.prepare = (sql, ...args) => {
    const stmt = orig(sql, ...args);
    if (STATS_SCAN_REGEX.test(sql)) {
      const origAll = stmt.all.bind(stmt);
      stmt.all = (...a) => {
        state.chunks += 1;
        if (sql === STATS_SCAN_FIRST_CHUNK_SQL) state.scans += 1;
        return origAll(...a);
      };
    }
    return stmt;
  };
  return {
    state,
    stop() {
      if (hadOwn) db.prepare = prevPrepare;
      else delete db.prepare; // drop the shadow, restore the prototype method
    }
  };
}

function flushTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('marketStore.warmStatsMap (issue #1028)', () => {
  it('a view arriving mid-warm-up joins the one scan and answers from its map', async () => {
    const db = getDatabase();
    seedCatalogue(db);

    const scan = trackStatsScan(db);
    try {
      marketStore.warmStatsMap(db);
      // One turn: the warm kick runs and its scan reads its first chunk, then
      // yields. The view below arrives while that scan is in flight.
      await flushTurn();

      const map = await marketStore.buildStatsMap(db);

      expect(scan.state.scans).toBe(1); // joined, never a second scan
      expect(scan.state.chunks).toBeGreaterThanOrEqual(2); // the shared scan was chunked
      const split = map.get(1044); // the item a chunk boundary splits
      expect(split.days).toBe(DAYS);
      expect(split.avg30d).toBe(114.5); // mean of the last 30 stored days (100..129)
      expect(split.firstPrice).toBe(189); // oldest stored day
      expect(split.lastPrice).toBe(100); // today
    } finally {
      scan.stop();
    }
  });
});
