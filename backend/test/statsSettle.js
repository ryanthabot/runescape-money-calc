const marketStore = require('../src/services/marketStore');

// Shared by the stats-cache suites (marketStatsCache, marketSummary,
// marketStatsChunking): flush until every pending chunked scan (issue #925)
// has finished — a call with no chunk of the aggregate scan in it and a
// flush turn with no chunk in it, back to back. Serve-stale calls are free
// by design, so the flush half is what observes a mid-flight rebuild; one
// flush turn runs exactly one chunk of a running scan. The prepare shadow
// is restore-safe, so an outer counter's shadow composes and unwinds
// correctly.
const STATS_SCAN_REGEX = /^SELECT item_id, day, price, volume FROM price_history WHERE day >= /;

async function settleStatsRebuild(db) {
  const hadOwn = Object.prototype.hasOwnProperty.call(db, 'prepare');
  const prevPrepare = db.prepare;
  const orig = db.prepare.bind(db);
  let chunks = 0;
  db.prepare = (sql, ...args) => {
    const stmt = orig(sql, ...args);
    if (STATS_SCAN_REGEX.test(sql)) {
      const origAll = stmt.all.bind(stmt);
      stmt.all = (...a) => {
        chunks += 1;
        return origAll(...a);
      };
    }
    return stmt;
  };
  try {
    for (let i = 0; i < 500; i += 1) {
      chunks = 0;
      await marketStore.buildStatsMap(db);
      const inCall = chunks;
      chunks = 0;
      await new Promise((resolve) => setImmediate(resolve));
      if (inCall === 0 && chunks === 0) return;
    }
    throw new Error('stats rebuild did not settle within 500 flush turns');
  } finally {
    if (hadOwn) db.prepare = prevPrepare;
    else delete db.prepare; // drop the shadow, restore the prototype method
  }
}

module.exports = { settleStatsRebuild };
