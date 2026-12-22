const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const { getDatabase } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');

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
// - the scan must span more than one event-loop turn — the yields between
//   chunks — measured with a setImmediate heartbeat, and
// - concurrent first views share one scan, and calls arriving during a
//   rebuild neither pay a scan of their own nor queue a second one.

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
  // 45,000-row window, and the chunks yielded to the event loop between
  // themselves — the scan spans more than one heartbeat turn.
  expect(reads.length).toBeGreaterThanOrEqual(2);
  const biggest = Math.max(...reads.map((r) => r.rows));
  expect(biggest).toBeLessThanOrEqual(MAX_CHUNK_ROWS);
  const span = reads[reads.length - 1].turn - reads[0].turn;
  expect(span).toBeGreaterThanOrEqual(1);
}

describe('marketStore.buildStatsMap chunked 90-day scan (issue #925)', () => {
  it('builds the cold map in bounded chunks that yield to the event loop, shared by concurrent first views', async () => {
    const db = getDatabase();
    seedCatalogue(db);

    const turns = trackTurns();
    const scan = trackScanReads(db, turns);
    try {
      // Two first views in the same turn share the one in-flight scan.
      const [map, mapAgain] = await Promise.all([
        marketStore.buildStatsMap(db),
        marketStore.buildStatsMap(db)
      ]);

      // Correctness is unchanged: every item is in the map with the same
      // figures a per-item computeStats would give — chunk boundaries
      // included (a boundary may split an item's series).
      expect(map.size).toBe(ITEMS);
      for (const id of [1000, 1250, 1499]) {
        expect(map.get(id).avg30d).toBe(marketStore.computeStats(db, id).avg30d);
      }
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
    try {
      // Settle whatever the previous test left: a call and a flush turn with
      // no chunk of the aggregate scan in either.
      let quiet = false;
      for (let i = 0; i < 500 && !quiet; i += 1) {
        await marketStore.buildStatsMap(db);
        const before = scan.reads.length;
        await new Promise((resolve) => setImmediate(resolve));
        quiet = scan.reads.length === before;
      }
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
    } finally {
      scan.stop();
      turns.stop();
    }
  });

  it('does not lose a write that lands between two chunks of a running rebuild', async () => {
    const db = getDatabase();
    await marketStore.buildStatsMap(db); // warm: the 45,000-row window
    const turns = trackTurns();
    const scan = trackScanReads(db, turns);
    try {
      let quiet = false;
      for (let i = 0; i < 500 && !quiet; i += 1) {
        await marketStore.buildStatsMap(db);
        const before = scan.reads.length;
        await new Promise((resolve) => setImmediate(resolve));
        quiet = scan.reads.length === before;
      }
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

        const final = await marketStore.buildStatsMap(db);
        expect(final.get(500).lastPrice).toBe(400); // the mid-scan write is served
        expect(final.get(1002).days).toBe(DAYS + 1); // the write that scheduled it, too
      } finally {
        if (hadOwn) db.prepare = prevPrepare;
        else delete db.prepare; // drop this test's shadow, restore the prototype method
      }
    } finally {
      scan.stop();
      turns.stop();
    }
  });
});
