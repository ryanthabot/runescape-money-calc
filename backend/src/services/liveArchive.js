const livePrices = require('./livePrices');
const { inBatches } = require('./boundedWrite');

// The app's own live-price archive (Vision Goal 9, part 1). The livePrices
// service refreshes the wiki's reported-trade feed (about a minute for the
// instant snapshot while the app is in use, 15 minutes idle) and serves
// the current snapshot; nothing kept the past. This store captures that feed's
// /latest instant buy/sell prices on the hourly poller tick, CHANGE-ONLY: a
// row is written only when an item's buy or sell differs from its last stored
// row. That is the compression that keeps a year of market-wide history to a
// size an average laptop's SQLite handles — idle items (most of the catalogue)
// never write, and even a violently moving item adds at most one row per
// hourly tick. Rows older than RETENTION_DAYS are pruned on every capture,
// which outlives the wiki's longest series (one year) — the point of Goal 9:
// local history that does not depend on the wiki's window.
//
// The capture runs no request schedule of its own: it reads the same shared
// snapshot a page view gets (getLatest), so it draws on the politeness budget
// exactly like every other caller, and at boot the poller's first tick warms
// the feed through the same door.

// Keep at least this many days of captured history. The wiki's longest series
// is a year; 400 days outlives it with headroom.
const RETENTION_DAYS = 400;

// What the last capture did, for the read-only status endpoint
// (GET /api/market/status). A failure stays recorded until the next success
// clears it, so a read between the two can say the capture is dead instead of
// quietly showing an old success. Like the poller's own outcome this is this
// process's memory: a restart begins a fresh capture ten seconds in, so nothing
// from the previous run is worth keeping here.
const outcome = {
  lastAttemptAt: null,
  lastSuccessAt: null,
  failedAt: null
};

function pruneCutoff(now = Date.now()) {
  return new Date(now - RETENTION_DAYS * 86400000).toISOString();
}

// One capture pass. Returns the number of rows written. Rejects when the live
// feed read fails — the caller (the poller tick) logs and moves on; nothing
// here swallows the error, so callers and tests see the failure.
async function capture(db) {
  outcome.lastAttemptAt = new Date().toISOString();
  try {
    return await captureOnce(db);
  } catch (err) {
    outcome.failedAt = new Date().toISOString();
    throw err;
  }
}

async function captureOnce(db) {
  const snapshot = await livePrices.getLatest();
  const entries = (snapshot && snapshot.items) || {};

  // Prune before the change-only pass: an item whose only rows have expired
  // then reads as having no stored row, so the next capture re-stores its
  // current figures (with the feed's own trade times) instead of leaving a
  // silent hole while the feed still knows the item.
  db.prepare('DELETE FROM live_price_archive WHERE captured_at < ?').run(pruneCutoff());

  const lastStmt = db.prepare(
    'SELECT buy, sell FROM live_price_archive WHERE item_id = ? ORDER BY captured_at DESC LIMIT 1'
  );
  const insertStmt = db.prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );

  const capturedAt = new Date().toISOString();
  let written = 0;

  // One side of a parsed entry: undefined becomes null; everything else
  // (including a literal 0, odd as that trade would be) passes through as the
  // feed reported it. A null side stays null — never folded into 0.
  const side = (value) => (value === undefined ? null : value);

  // Bounded transactions with an event-loop yield between them: the hourly
  // tick must never block a request for more than 100 ms, and one transaction
  // over the whole feed would block for its entire duration. One capture runs
  // at a time (the poller's own guard), so the change-only comparisons are
  // never racing another capture.
  await inBatches(Object.entries(entries), (batch) => {
    db.transaction(() => {
      for (const [id, entry] of batch) {
        const buy = entry ? side(entry.buy) : null;
        const sell = entry ? side(entry.sell) : null;
        // An entry the feed knows no price for on either side stores nothing.
        if (buy === null && sell === null) continue;
        // Change-only: compare with the item's last stored row. A re-trade at
        // the same prices (times refreshed) is not a change — the ages already
        // stored with that row remain the honest ones.
        const last = lastStmt.get(Number(id));
        if (last && last.buy === buy && last.sell === sell) continue;
        insertStmt.run(
          Number(id),
          capturedAt,
          buy,
          entry ? side(entry.buyTime) : null,
          sell,
          entry ? side(entry.sellTime) : null
        );
        written += 1;
      }
    })();
  });

  outcome.lastSuccessAt = new Date().toISOString();
  outcome.failedAt = null;
  return written;
}

// A plain read of the outcome above: it never captures, reads the feed or
// touches the database.
function getStatus() {
  return {
    lastAttemptAt: outcome.lastAttemptAt,
    lastSuccessAt: outcome.lastSuccessAt,
    failedAt: outcome.failedAt
  };
}

// The series row a reader returns: the stored figures verbatim, camelCased.
// Both readers below map rows through this one shape.
function toSeriesRow(row) {
  return {
    capturedAt: row.captured_at,
    kind: row.kind,
    buy: row.buy,
    buyTime: row.buy_time,
    sell: row.sell,
    sellTime: row.sell_time
  };
}

// One item's stored series, ascending, the newest `limit` rows of the window.
// Every point carries its kind (the feed endpoint the figures came from) and
// the per-side ages the feed itself reported — never a bare number. from/to
// (optional, normalized UTC ISO) bound the window by captured_at, inclusive on
// both ends; the window applies first and the limit takes the newest rows of
// what remains. Comparison is lexicographic on the stored ISO strings, which
// is chronological for this one format.
function getSeries(db, itemId, { from, to, limit } = {}) {
  let sql =
    'SELECT captured_at, kind, buy, buy_time, sell, sell_time FROM live_price_archive WHERE item_id = ?';
  const params = [itemId];
  if (from !== undefined) {
    sql += ' AND captured_at >= ?';
    params.push(from);
  }
  if (to !== undefined) {
    sql += ' AND captured_at <= ?';
    params.push(to);
  }
  sql += ' ORDER BY captured_at DESC';
  if (limit !== undefined) {
    sql += ' LIMIT ?';
    params.push(limit);
  }
  const rows = db.prepare(sql).all(...params);
  return rows.reverse().map(toSeriesRow);
}

// One point per UTC day: each day's newest captured row in the window,
// ascending, the same row shape as getSeries. This is the long-range reader
// the market-history range path uses (issue #573): a long window of the hourly
// capture can hold ~24 rows per item per day, and serving them all made every
// long-range chart read unbounded. Downsampling per day keeps the answer
// truthful — every covered day stays covered, kind and ages stay the stored
// ones, so gap labels and the overlay series are unchanged — with fewer,
// coarser points the only visible difference. The read itself stays bounded:
// one row per day can be at most the retention window's day count, and the
// LIMIT guard below pins that even if retention ever grew.
function getSeriesPerDay(db, itemId, { from, to } = {}) {
  // SQLite's bare-column rule: with exactly one min()/max() aggregate, bare
  // columns take their values from the row that holds the aggregate — here
  // the day's newest captured_at.
  let sql =
    "SELECT substr(captured_at, 1, 10) AS day, max(captured_at) AS captured_at, kind, buy, buy_time, sell, sell_time FROM live_price_archive WHERE item_id = ?";
  const params = [itemId];
  if (from !== undefined) {
    sql += ' AND captured_at >= ?';
    params.push(from);
  }
  if (to !== undefined) {
    sql += ' AND captured_at <= ?';
    params.push(to);
  }
  sql += ' GROUP BY substr(captured_at, 1, 10) ORDER BY captured_at DESC LIMIT ?';
  params.push(RETENTION_DAYS + 1);
  const rows = db.prepare(sql).all(...params);
  return rows.reverse().map(toSeriesRow);
}

// Whether the archive holds any captured row for the item — the cheap
// indexed existence check the market-history read route uses to decide
// answerability from the app's own stores before any window shaping
// (issue #562: the store, not the wiki mapping, decides what is held).
function hasRows(db, itemId) {
  return (
    db
      .prepare('SELECT EXISTS (SELECT 1 FROM live_price_archive WHERE item_id = ?) AS present')
      .get(itemId).present === 1
  );
}

// The archive's coverage (issue #1475): how far back it reaches and how much
// it holds, for the read-only status route (GET /api/market/status), so Goal
// 9's done-when — the archive covers at least the wiki's window after a month
// of use — can be read off the app. Four reads, each answered from an index
// and none touching the table's rows (the plans are pinned in test): the two
// counts walk covering indexes, COUNT(DISTINCT item_id) riding the primary
// key's item_id prefix which hands it the dedup for free, and MIN/MAX
// captured_at each take their own statement so both are single index
// searches — combined into one SELECT, SQLite would scan the whole index for
// the pair. An empty archive answers rows 0, items 0, null dates and a
// span of 0.
function getCoverage(db) {
  const rows = db.prepare('SELECT COUNT(*) AS n FROM live_price_archive').get().n;
  const items = db.prepare('SELECT COUNT(DISTINCT item_id) AS n FROM live_price_archive').get().n;
  const first = db.prepare('SELECT MIN(captured_at) AS t FROM live_price_archive').get().t;
  const last = db.prepare('SELECT MAX(captured_at) AS t FROM live_price_archive').get().t;
  const spanDays =
    first !== null && last !== null
      ? Math.max(0, Math.floor((Date.parse(last) - Date.parse(first)) / 86400000))
      : 0;
  return {
    rows,
    items,
    first_captured_at: first,
    last_captured_at: last,
    span_days: spanDays
  };
}

module.exports = {
  capture,
  getStatus,
  getCoverage,
  getSeries,
  getSeriesPerDay,
  hasRows,
  pruneCutoff,
  RETENTION_DAYS
};
