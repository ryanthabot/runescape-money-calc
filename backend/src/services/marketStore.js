const weirdgloop = require('./weirdgloop');
const { median } = require('./chartStats');
const { inBatches, yieldToEventLoop } = require('./boundedWrite');

// Full-market price history store. The hourly item catalogue already contains
// a price + daily volume for EVERY item, so snapshotting it once per day (and
// refreshing today's row hourly) accumulates market-wide history from a
// single upstream refresh.

const BACKFILL_MIN_ROWS = 5;
const BACKFILL_RATE_LIMIT_MS = 6 * 60 * 60 * 1000; // one upstream pull per item per 6h

// Invalidation state for the buildStatsMap cache (below): a monotonic epoch
// bumped by every price_history write through this module. In-place REPLACEs
// (the hourly refresh of today's snapshot row) never move row counts, so
// write tracking here is what lets the cache notice them.
let statsWriteEpoch = 0;

function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

// Write one price_history row per item that actually trades (volume > 0 or
// price > 0) for today's UTC day. INSERT OR REPLACE means the hourly poller
// refreshes today's row in place instead of duplicating it. The write is split
// into bounded transactions with an event-loop yield between them (the vision
// budgets 100 ms of blocking for the hourly snapshot); the last_snapshot stamp
// is written once, after every batch. Returns the number of rows written.
async function snapshotMarket(db) {
  const items = await weirdgloop.getItemMapping();
  const day = utcDay();

  const rows = [];
  for (const item of items) {
    const price = item.price || 0;
    const volume = item.volume || 0;
    if (price > 0 || volume > 0) {
      rows.push([item.id, day, price, volume]);
    }
  }

  const insert = db.prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  const upsertMeta = db.prepare('INSERT OR REPLACE INTO market_meta (key, value) VALUES (?, ?)');
  await inBatches(rows, (batch) => {
    db.transaction(() => {
      for (const row of batch) insert.run(row);
    })();
    // Every batch's write invalidates the stats cache; bumping per batch also
    // covers a later batch failing after earlier ones committed.
    statsWriteEpoch += 1;
  });
  upsertMeta.run('last_snapshot', new Date().toISOString());

  return rows.length;
}

// When the last snapshot was stored (an ISO time), or null before the first
// one. A plain read of market_meta for the status endpoint
// (GET /api/market/status): it never snapshots.
function getLastSnapshot(db) {
  const row = db.prepare("SELECT value FROM market_meta WHERE key = 'last_snapshot'").get();
  return row ? row.value : null;
}

// True number of stored days for one item — a plain indexed COUNT(*) that
// ignores any series window, so "how much history backs this chart" is the
// real stored count, never the cap of a series read.
function countStoredDays(db, itemId) {
  return db
    .prepare('SELECT COUNT(*) AS n FROM price_history WHERE item_id = ?')
    .get(itemId).n;
}

// Stored history for one item, ascending by day, newest `limitDays` rows.
function getHistory(db, itemId, limitDays = 90) {
  const rows = db
    .prepare('SELECT day, price, volume FROM price_history WHERE item_id = ? ORDER BY day DESC LIMIT ?')
    .all(itemId, limitDays);
  return rows.reverse();
}

// Normalize one upstream history point to {day, price, volume} or null.
// The live API sends {id, price, volume, timestamp} objects; tuple arrays
// [ts, price, volume] are accepted too. Timestamps may be seconds or ms.
function normalizePoint(point) {
  let ts;
  let price;
  let volume;
  if (Array.isArray(point)) {
    [ts, price, volume] = point;
  } else if (point && typeof point === 'object') {
    ts = point.timestamp;
    price = point.price;
    volume = point.volume;
  }
  if (!Number.isFinite(ts) || !Number.isFinite(price)) return null;
  if (ts < 1e12) ts *= 1000; // seconds -> ms
  return { day: utcDay(new Date(ts)), price, volume: Number.isFinite(volume) ? volume : 0 };
}

// Items with a backfill in flight in this process. The persisted marker only
// exists after a successful pull now, so it can't be what keeps two
// concurrent calls from hammering the same item.
const inFlight = new Set();

// If an item has almost no stored history (< 5 rows), pull its 90-day
// upstream series and insert the missing days (never overwriting our own
// snapshots). Rate-limited to one successful pull per item per 6 hours via
// market_meta: a failed pull writes no marker, so it keeps its retry window.
async function backfillItem(db, itemId) {
  const stored = countStoredDays(db, itemId);
  if (stored >= BACKFILL_MIN_ROWS) return false;

  const metaKey = `backfill:${itemId}`;
  const last = db.prepare('SELECT value FROM market_meta WHERE key = ?').get(metaKey);
  if (last && Date.now() - Date.parse(last.value) < BACKFILL_RATE_LIMIT_MS) {
    return false;
  }
  if (inFlight.has(itemId)) return false;

  inFlight.add(itemId);
  try {
    const points = await weirdgloop.getLast90d(itemId);
    if (!Array.isArray(points)) return false;

    const insert = db.prepare(
      'INSERT OR IGNORE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
    );
    let inserted = 0;
    db.transaction(() => {
      for (const point of points) {
        const normalized = normalizePoint(point);
        if (normalized) {
          // changes is 0 when INSERT OR IGNORE skips an already-stored day
          const info = insert.run(itemId, normalized.day, normalized.price, normalized.volume);
          if (info.changes > 0) inserted += 1;
        }
      }
    })();
    if (inserted > 0) statsWriteEpoch += 1;
    // Mark only once the series is stored: a marker for a pull that never
    // happened would forfeit this item's next 6 hours of retries.
    db.prepare('INSERT OR REPLACE INTO market_meta (key, value) VALUES (?, ?)')
      .run(metaKey, new Date().toISOString());
    return true;
  } finally {
    inFlight.delete(itemId);
  }
}

// Statistics over an ascending {day, price, volume} series: averages, 30d
// range and how far the latest price sits from the 7d/30d average (percent),
// plus the market-signal inputs (services/marketSignals.js): the median of the
// stored window (up to 90 days), the mean daily volume, the mean of the days
// before the latest one, and the latest day's volume and day. Shared by
// computeStats and the screener so the math is identical everywhere.
//
// A Grand Exchange price is never really 0: snapshotMarket stores price 0 for
// a day the catalogue had volume but no price for (a price-module outage, an
// item missing from GEPricesByIDs), and backfill's INSERT OR IGNORE never
// overwrites that day. The price figures therefore treat a stored non-positive
// price as unknown — the averages, the 30d range, the median and the window
// end prices read only priced rows — while volume and day counts keep every
// stored row. Otherwise a 0 drags each baseline down, makes min30d 0, and
// turns the deviations into fake surge/dump readings.
function statsFromSeries(seriesAsc) {
  const base = {
    avg7d: null,
    avg30d: null,
    min30d: null,
    max30d: null,
    deviation7dPct: null,
    deviation30dPct: null,
    median90: null,
    avgVolume: null,
    priorAvgVolume: null,
    latestVolume: null,
    latestDay: null,
    days: seriesAsc.length,
    totalVolume: null,
    firstDay: null,
    firstPrice: null,
    firstPriceDay: null,
    lastPrice: null,
    lastPriceDay: null
  };
  if (seriesAsc.length < 2) return base;

  const isPriced = (row) => Number.isFinite(row.price) && row.price > 0;
  const priced = seriesAsc.filter(isPriced);
  const priced7 = seriesAsc.slice(-7).filter(isPriced);
  const priced30 = seriesAsc.slice(-30).filter(isPriced);
  const meanPrice = (rows) => rows.reduce((sum, r) => sum + r.price, 0) / rows.length;
  const meanVolume = (rows) =>
    rows.reduce((sum, r) => sum + (Number.isFinite(r.volume) ? r.volume : 0), 0) / rows.length;
  const avg7d = priced7.length > 0 ? meanPrice(priced7) : null;
  const avg30d = priced30.length > 0 ? meanPrice(priced30) : null;
  const latest = seriesAsc[seriesAsc.length - 1];
  // The latest day's own quote: unknown when that day stored no price, so an
  // unpriced latest day is never read as a 100% dump.
  const latestPrice = isPriced(latest) ? latest.price : null;

  return {
    avg7d,
    avg30d,
    min30d: priced30.length > 0 ? Math.min(...priced30.map((r) => r.price)) : null,
    max30d: priced30.length > 0 ? Math.max(...priced30.map((r) => r.price)) : null,
    deviation7dPct: latestPrice !== null && avg7d > 0 ? ((latestPrice - avg7d) / avg7d) * 100 : null,
    deviation30dPct:
      latestPrice !== null && avg30d > 0 ? ((latestPrice - avg30d) / avg30d) * 100 : null,
    median90: median(priced.map((r) => r.price)),
    avgVolume: meanVolume(seriesAsc),
    priorAvgVolume: meanVolume(seriesAsc.slice(0, -1)),
    latestVolume: Number.isFinite(latest.volume) ? latest.volume : 0,
    latestDay: latest.day || null,
    // The stored window's ends and accumulated volume, for the summary's
    // movers and most-traded lists: one scan already has the whole series.
    // The end prices are the nearest real quotes past any stored 0s — the
    // ends' own days are unknown-price days, not 0-price days.
    days: seriesAsc.length,
    totalVolume: seriesAsc.reduce(
      (sum, row) => sum + (Number.isFinite(row.volume) ? row.volume : 0),
      0
    ),
    firstDay: seriesAsc[0].day || null,
    firstPrice: priced.length > 0 ? priced[0].price : null,
    // The end prices' own days: where each end quote was actually stored, so
    // a consumer never dates a walked-back price with the window's (possibly
    // unpriced) end day.
    firstPriceDay: priced.length > 0 ? priced[0].day || null : null,
    lastPrice: priced.length > 0 ? priced[priced.length - 1].price : null,
    lastPriceDay: priced.length > 0 ? priced[priced.length - 1].day || null : null
  };
}

function computeStats(db, itemId) {
  const series = getHistory(db, itemId, 90);
  return { ...statsFromSeries(series), daysStored: countStoredDays(db, itemId) };
}

// Aggregate stored history for every item over the last 90 days into a
// Map(itemId -> stats), so the screener can decorate ~7k items without a
// per-item query. The 7d/30d fields still use only their own windows; the
// extra 60 days feed the market signals' 90-day median and volume history.
//
// The result is request-independent — it depends only on the stored rows —
// so it is cached and both hot callers (GET /api/market/screener,
// GET /api/market/summary) share one scan per data change instead of paying
// the full-window scan on every view. Invalidation marker, cheapest parts
// first: the UTC day (the 30-day window itself shifts at midnight), the
// write epoch above (catches in-place REPLACEs of today's row), and a plain
// COUNT(*) — an index-only scan, ~0.04 ms at 210k rows — that also catches
// row adds/removes by writers outside this module.
//
// A changed marker never triggers the scan inside the request: during the
// history backfill every item writes, and each Screener poll after a write
// would otherwise block the event loop for the whole aggregate. Instead the
// previous map keeps being served and one coalesced rebuild runs on the next
// turn of the event loop (setImmediate).
//
// The scan itself is bounded (issue #925): the whole 90-day window is
// ~210k rows, and materialising it in one statement — on the first view's
// stack, or as one block inside the rebuild — held the event loop for well
// over the vision's 100 ms budget. scanStatsMap therefore reads the window
// in keyset-paginated chunks of a few thousand rows (the (item_id, day)
// primary key serves both the range and the ordering, so the chunks
// concatenate into exactly the ordered stream the single scan read) and
// yields to the event loop between chunks — the shape #893 gave the
// snapshot writes. The first view still waits for its map (there is no
// previous one to serve), but no longer holds the loop for the whole
// window; the rebuild is the same chunked scan.
let statsCache = { db: null, marker: null, map: null };
let statsRebuildScheduled = false;
let statsScanInFlight = null; // { db, promise } — concurrent first views share one scan

// Rows per bounded read of the window: a few thousand keeps one chunk's
// synchronous work in the low single-digit milliseconds, far under the
// 100 ms budget, while the whole scan still needs only a handful of turns.
const STATS_SCAN_CHUNK_ROWS = 4000;

const STATS_SCAN_FIRST_CHUNK_SQL =
  'SELECT item_id, day, price, volume FROM price_history WHERE day >= ? ORDER BY item_id, day ASC LIMIT ?';
const STATS_SCAN_NEXT_CHUNK_SQL =
  'SELECT item_id, day, price, volume FROM price_history WHERE day >= ? AND (item_id, day) > (?, ?) ORDER BY item_id, day ASC LIMIT ?';

function statsMarker(db) {
  return `${utcDay()}|${statsWriteEpoch}|${db
    .prepare('SELECT COUNT(*) AS n FROM price_history')
    .get().n}`;
}

async function scanStatsMap(db, marker) {
  const cutoff = utcDay(new Date(Date.now() - 90 * 86400000));
  const statsById = new Map();
  let currentId = null;
  let series = [];

  const firstChunk = db.prepare(STATS_SCAN_FIRST_CHUNK_SQL);
  const nextChunk = db.prepare(STATS_SCAN_NEXT_CHUNK_SQL);
  let cursor = null; // last (item_id, day) of the previous chunk
  while (true) {
    const rows =
      cursor === null
        ? firstChunk.all(cutoff, STATS_SCAN_CHUNK_ROWS)
        : nextChunk.all(cutoff, cursor[0], cursor[1], STATS_SCAN_CHUNK_ROWS);
    for (const row of rows) {
      if (row.item_id !== currentId) {
        if (currentId !== null) statsById.set(currentId, statsFromSeries(series));
        currentId = row.item_id;
        series = [];
      }
      series.push(row);
    }
    if (rows.length < STATS_SCAN_CHUNK_ROWS) break; // the window is exhausted
    const last = rows[rows.length - 1];
    cursor = [last.item_id, last.day];
    await yieldToEventLoop(); // one turn between chunks: pending work gets served
  }
  if (currentId !== null) statsById.set(currentId, statsFromSeries(series));

  statsCache = { db, marker, map: statsById };
  return statsById;
}

async function buildStatsMap(db) {
  const marker = statsMarker(db);
  if (statsCache.db === db && statsCache.marker === marker) {
    return statsCache.map;
  }

  // Nothing cached for this database yet: the first view pays the scan —
  // chunked and yielding, per the comment above — and concurrent first
  // views share the one in-flight scan instead of racing two of them.
  if (statsCache.db !== db || !statsCache.map) {
    if (statsScanInFlight && statsScanInFlight.db === db) {
      return statsScanInFlight.promise;
    }
    const promise = scanStatsMap(db, marker).finally(() => {
      if (statsScanInFlight && statsScanInFlight.promise === promise) {
        statsScanInFlight = null;
      }
    });
    statsScanInFlight = { db, promise };
    return promise;
  }

  // Stored rows changed: serve the previous map and rebuild once, off the
  // request's stack. The rebuild re-reads the marker when it starts, so a
  // write that lands while it waits is not missed; the marker it stores is
  // the one it started from, so a write that lands DURING the chunked scan
  // — between two chunks' yields, which is now possible — still leaves the
  // cache's marker behind the live one, and the next request schedules
  // another rebuild that includes it. The coalescing flag stays held until
  // the scan finishes, so calls that arrive during a rebuild neither pay a
  // scan of their own nor queue a second one behind the running scan.
  if (!statsRebuildScheduled) {
    statsRebuildScheduled = true;
    setImmediate(async () => {
      if (statsCache.db !== db) {
        // another database replaced the cache
        statsRebuildScheduled = false;
        return;
      }
      try {
        await scanStatsMap(db, statsMarker(db));
      } catch (err) {
        // The next request sees the stale marker and schedules another try.
        console.error('[market-store] stats rebuild failed:', err.message);
      } finally {
        statsRebuildScheduled = false;
      }
    });
  }
  return statsCache.map;
}

// Warm the aggregate at startup, off the request path: the first market view
// after a restart or a fresh install would otherwise start (and wait out) the
// whole cold scan on its own stack. Same shape as the stale-marker rebuild
// above: the scan is kicked on a later turn of the event loop, a view that
// arrives meanwhile joins the in-flight scan in buildStatsMap, and a write
// that lands during the scan leaves the cache's marker behind the live one, so
// the next request rebuilds through the existing path.
function warmStatsMap(db) {
  setImmediate(() => {
    buildStatsMap(db).catch((err) => {
      // The next view's cold path retries the scan and reports its own error.
      console.error('[market-store] stats warm-up failed:', err.message);
    });
  });
}

module.exports = {
  snapshotMarket,
  getLastSnapshot,
  getHistory,
  countStoredDays,
  backfillItem,
  computeStats,
  statsFromSeries,
  buildStatsMap,
  warmStatsMap
};
