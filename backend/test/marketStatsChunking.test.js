const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const { getDatabase } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');
const { settleStatsRebuild } = require('./statsSettle');

// Issue #925: buildStatsMap's 90-day aggregate (scanStatsMap) was one
// unbounded synchronous block. On a cold cache it ran on the request's own
// stack; the off-stack setImmediate rebuild was a single full-window scan
// (~100 ms on the full catalogue, 231 ms measured at 210k rows) that stalled
// whatever was on the event loop when it fired — the hourly tick and any
// in-flight request included. The vision budgets "the hourly market snapshot
// never blocking a request for more than 100 ms", so the scan runs in
// bounded chunks with an event-loop yield between them (the shape #893 gave
// the snapshot writes).
//
// These tests pin the chunking structurally, not by wall clock (a timing
// assertion would flake on a fast or a loaded machine):
// - no single execution of the aggregate scan may materialise more than a
//   few thousand price_history rows,
// - no single event-loop turn may carry more than one chunk read — the
//   per-hop bound: a scan that yielded once and then ran its remaining
//   chunks in one synchronous block fails this, not just one that never
//   yielded at all,
// - concurrent first views share one scan, and calls arriving during a
//   rebuild neither pay a scan of their own nor queue a second one, and
// - the chunked map equals the single-statement scan master ran, figure for
//   figure and item for item — the items a chunk boundary splits included.

const ITEMS = 500; // 500 items x 90 days = 45,000 rows: far more than one chunk
const DAYS = 90;
const MAX_CHUNK_ROWS = 5000; // the issue's "a few thousand rows per chunk"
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
        stmt.run(1000 + item, dayOffset(day), 100 + day, 10);
      }
    }
  })();
}

// The single-statement scan master ran before this fix, folded exactly as
// master folded it through the exported statsFromSeries: the reference the
// chunked map must reproduce figure for figure.
function referenceStatsMap(db) {
  const cutoff = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const rows = db
    .prepare(
      'SELECT item_id, day, price, volume FROM price_history WHERE day >= ? ORDER BY item_id, day ASC'
    )
    .all(cutoff);
  const statsById = new Map();
  let currentId = null;
  let series = [];
  for (const row of rows) {
    if (row.item_id !== currentId) {
      if (currentId !== null) statsById.set(currentId, marketStore.statsFromSeries(series));
      currentId = row.item_id;
      series = [];
    }
    series.push(row);
  }
  if (currentId !== null) statsById.set(currentId, marketStore.statsFromSeries(series));
  return statsById;
}

// One event-loop turn counter: the heartbeat's ticks only run when the
// current synchronous block ends, so the ticks recorded across a scan count
// the event-loop turns the scan spans.
function trackTurns() {
  let turns = 0;
  let live = true;
  (function tick() {
    if (!live) return;
    turns += 1;
    setImmediate(tick);
  })();
  return {
    count: () => turns,
    stop() {
      live = false;
    }
  };
}

// Record every execution of the aggregate scan (its chunk queries) while
// shadowed: how many rows each execution materialised, the heartbeat turn it
// ran on, and how many scans started (first-chunk reads).
function trackScanReads(db, turns) {
  const reads = [];
  let scans = 0;
  const hadOwn = Object.prototype.hasOwnProperty.call(db, 'prepare');
  const prevPrepare = db.prepare;
  const orig = db.prepare.bind(db);
  db.prepare = (sql, ...args) => {
    const stmt = orig(sql, ...args);
    if (/^SELECT item_id, day, price, volume FROM price_history WHERE day >= /.test(sql)) {
      if (sql === STATS_SCAN_FIRST_CHUNK_SQL) scans += 1;
      const origAll = stmt.all.bind(stmt);
      stmt.all = (...a) => {
        const rows = origAll(...a);
        reads.push({ rows: rows.length, turn: turns.count() });
        return rows;
      };
    }
    return stmt;
  };
  return {
    reads,
    scansStarted: () => scans,
    stop() {
      if (hadOwn) db.prepare = prevPrepare;
      else delete db.prepare; // drop the shadow, restore the prototype method
    }
  };
}

function expectBoundedChunks(reads) {
  // The scan ran in chunks: no single execution materialised the whole
  // 45,000-row window.
  expect(reads.length).toBeGreaterThanOrEqual(2);
  const biggest = Math.max(...reads.map((r) => r.rows));
  expect(biggest).toBeLessThanOrEqual(MAX_CHUNK_ROWS);
  // The per-hop bound: one chunk read per event-loop turn — no turn carried
  // two chunks' work, so no synchronous hop grew past one chunk. (A scan
  // that yielded once and then ran its remaining chunks in one block puts
  // two-plus reads on one turn and fails here.)
  expect(new Set(reads.map((r) => r.turn)).size).toBe(reads.length);
  // …and the chunks yielded between themselves: the scan spans one turn per
  // chunk (plus any idle turns).
  const span = reads[reads.length - 1].turn - reads[0].turn;
  expect(span).toBeGreaterThanOrEqual(reads.length - 1);
}

describe('marketStore.buildStatsMap chunked 90-day scan (issue #925)', () => {
  it('builds the cold map in bounded chunks that yield to the event loop, shared by concurrent first views', async () => {
    const db = getDatabase();
    seedCatalogue(db);

    // The whole-figure reference, computed before any instrumentation: the
    // single-statement scan master ran, folded as master folded it.
    const reference = referenceStatsMap(db);

    const turns = trackTurns();
    const scan = trackScanReads(db, turns);
    try {
      // Two first views in the same turn share the one in-flight scan.
      const [map, mapAgain] = await Promise.all([
        marketStore.buildStatsMap(db),
        marketStore.buildStatsMap(db)
      ]);

      // Every figure of every item is unchanged by the chunking — the items
      // a chunk boundary splits included.
      expect(map).toEqual(reference);

      // Readable failure at the first boundary: item 1044 straddles the
      // 4,000-row chunk 1/2 boundary, so its series head (the oldest days)
      // is only right if the fold carried the accumulators across chunks.
      const split = map.get(1044);
      expect(split.days).toBe(DAYS);
      expect(split.firstDay).toBe(dayOffset(DAYS - 1));
      expect(split.firstPrice).toBe(100 + (DAYS - 1)); // 189, the oldest day
      expect(split.lastPrice).toBe(100); // today
      expect(split.totalVolume).toBe(10 * DAYS); // 900
      expect(split.median90).toBe(144.5); // median of 100..189
      expect(split.avg30d).toBe(114.5); // mean of 100..129

      expect(mapAgain).toBe(map); // one map, one scan
      expect(scan.scansStarted()).toBe(1);

      expectBoundedChunks(scan.reads);
    } finally {
      scan.stop();
      turns.stop();
    }
  });

  it('runs the scheduled off-stack rebuild in the same bounded chunks, without queuing more', async () => {
    const db = getDatabase();
    await marketStore.buildStatsMap(db); // warm: the previous test's rows
    const turns = trackTurns();
    const scan = trackScanReads(db, turns);
    let settledMap = null;
    try {
      await settleStatsRebuild(db); // settle whatever the previous test left
      scan.reads.length = 0;

      const stmt = db.prepare(
        'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
      );
      stmt.run(1001, dayOffset(DAYS), 777, 10); // a 91st day for one item

      marketStore.buildStatsMap(db); // schedules the rebuild

      // Flush until the map reflects the write. The polling calls in this
      // loop arrive DURING the chunked rebuild; they must be served the
      // stale map without paying a scan or queuing a second rebuild.
      let settled = false;
      for (let i = 0; i < 500 && !settled; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        const map = await marketStore.buildStatsMap(db);
        settled = map.get(1001).days === DAYS + 1;
      }
      expect(settled).toBe(true);

      // One rebuild served the whole window — the polling calls queued none.
      expect(scan.scansStarted()).toBe(1);
      expectBoundedChunks(scan.reads);
      settledMap = await marketStore.buildStatsMap(db);
    } finally {
      scan.stop();
      turns.stop();
    }
    // Outside the instrumented window: the rebuilt map matches the
    // single-statement reference, 91st day included.
    expect(settledMap).toEqual(referenceStatsMap(db));
  });

  it('does not lose a write that lands between two chunks of a running rebuild', async () => {
    const db = getDatabase();
    await marketStore.buildStatsMap(db); // warm: the 45,000-row window
    const turns = trackTurns();
    const scan = trackScanReads(db, turns);
    let finalMap = null;
    try {
      await settleStatsRebuild(db); // settle whatever the previous test left
      scan.reads.length = 0;

      const stmt = db.prepare(
        'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
      );
      stmt.run(1002, dayOffset(DAYS), 55, 10); // changes the marker
      marketStore.buildStatsMap(db); // schedules the rebuild

      // Instrument the rebuild's chunk reads: a further write lands right
      // after the second chunk executes — mid-scan, inside a yield gap. The
      // written item's id sorts before the cursor, so the running scan has
      // already walked past where its rows would sit and cannot include
      // them.
      const origPrepare = db.prepare.bind(db);
      const hadOwn = Object.prototype.hasOwnProperty.call(db, 'prepare');
      const prevPrepare = db.prepare;
      let chunkReads = 0;
      let wrote = false;
      db.prepare = (sql, ...args) => {
        const inner = origPrepare(sql, ...args);
        if (/^SELECT item_id, day, price, volume FROM price_history WHERE day >= /.test(sql)) {
          const innerAll = inner.all.bind(inner);
          inner.all = (...a) => {
            chunkReads += 1;
            const rows = innerAll(...a);
            if (chunkReads === 2 && !wrote) {
              wrote = true;
              // Two days, so the series has priced ends to read (a 1-row
              // series keeps every figure unknown by design).
              stmt.run(500, dayOffset(1), 300, 10);
              stmt.run(500, dayOffset(0), 400, 10); // mid-scan write, behind the cursor
            }
            return rows;
          };
        }
        return inner;
      };

      try {
        // The rebuild lands its (incomplete) map with the marker it started
        // from; the mid-scan write leaves the live marker ahead of it, so
        // the next call schedules another rebuild that includes the write.
        let settled = false;
        for (let i = 0; i < 500 && !settled; i += 1) {
          await new Promise((resolve) => setImmediate(resolve));
          const map = await marketStore.buildStatsMap(db);
          settled = map.get(500) !== undefined && map.get(1002).days === DAYS + 1;
        }
        expect(settled).toBe(true);
        expect(wrote).toBe(true); // the write really landed mid-scan
        expect(chunkReads).toBeGreaterThanOrEqual(3); // the rebuild really was chunked

        finalMap = await marketStore.buildStatsMap(db);
        expect(finalMap.get(500).lastPrice).toBe(400); // the mid-scan write is served
        expect(finalMap.get(1002).days).toBe(DAYS + 1); // the write that scheduled it, too
      } finally {
        if (hadOwn) db.prepare = prevPrepare;
        else delete db.prepare; // drop this test's shadow, restore the prototype method
      }
    } finally {
      scan.stop();
      turns.stop();
    }
    // Outside the instrumented window: the converged map matches the
    // single-statement reference — nothing written mid-rebuild was lost.
    expect(finalMap).toEqual(referenceStatsMap(db));
  });
});
