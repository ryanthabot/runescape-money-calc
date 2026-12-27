const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const Database = require('better-sqlite3');
const { performance } = require('perf_hooks');
const weirdgloop = require('../src/services/weirdgloop');
const livePrices = require('../src/services/livePrices');
const { loadSchema } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');
const liveArchive = require('../src/services/liveArchive');
const { BATCH_SIZE, inBatches } = require('../src/services/boundedWrite');

// Issues #878/#893: the hourly tick's two writes each ran as ONE synchronous
// SQLite transaction, blocking the event loop for the whole write - well past
// the vision's 100 ms ceiling at a full catalogue. The fix writes in bounded
// batches with an event-loop yield between them. These tests pin that shape
// deterministically (issue #927: the earlier wall-clock budgets red under
// load, because a busy machine's stall - disk and scheduler - was measured as
// the app's):
//
// - The measurements run on an IN-MEMORY database (the real schema over
//   `:memory:`), so no disk I/O enters a measured stall: the instrument sees
//   the per-row cost `withRowCost` injects, however busy the disk is.
// - The batch shape is pinned structurally and cannot flake: one transaction
//   per batch, one event-loop turn between batches, and the batch size the
//   budget analysis assumed.
// - The one wall-clock ceiling that remains catches only the regression class
//   the budget exists for - the whole catalogue back in one transaction. It
//   sits at HALF the unbounded total: 48-60x one batch's INJECTED cost (the
//   exact multiple the fixtures' sizes give). The instrument's one-batch
//   reading is larger and machine-dependent - injected cost, plus the
//   statements' real share, plus the first batch's interpreter tier-up
//   (a withRowCost shadow is fresh per test, so each test's longest stall is
//   its FIRST batch; issue #974) - and the measured ratios span ~20x (a
//   loaded laptop) to ~54x (an idle machine). The #993 review added the
//   saturated-machine reading: at 88% CPU the snapshot one-batch stall read
//   84 ms against the 300 ms ceiling. The ~20x ratio is about 2x the 11x
//   inflation the #927 verification measured on a saturated 16-core box, so
//   load inflating a reading has not red it, while the regression misses it
//   by 2x. `longestStall` readings only inflate under load, which is why the
//   demonstrator asserts a LOWER bound: it cannot red because the machine
//   was busy - a red there means the instrument or the shape changed, never
//   flake.
// - Every wall clock the tests themselves run on is named and generous. The
//   injected-cost tests burn several hundred ms of real busy-wait by
//   construction and load inflates a test's wall time 2-4.3x, so each carries
//   an explicit 60 s Jest timeout: Jest's implicit 5000 ms is itself a
//   wall-clock ceiling (the first revision of this suite red on "Exceeded
//   timeout of 5000 ms" under saturation - the #927 review caught it).

// The stall cost each wrapped row write burns: one fixed slice of wall time,
// so the measurement is the write's shape and not this machine's speed. Small
// by design - each injected-cost test alone must stay a few hundred ms, far
// under any timeout, however loaded the box.
const ROW_COST_MS = 0.02;

// Jest's timeout for the four injected-cost tests (see the header above).
const TEST_TIMEOUT_MS = 60000;

// The vision's ceiling for the hourly tick. No batched-write test asserts it
// directly - it is what the demonstrator shows the unbounded shape violating.
const BUDGET_MS = 100;

// Snapshot fixture: 30000 rows = 120 batches of 250. One batch's injected
// cost is 250 x 0.02 ms = 5 ms; the whole catalogue in one transaction costs
// ~600 ms of injected stall. The size is headroom, not realism: the ceiling
// sits at half the unbounded total - 60x one batch's injected cost, and
// ~20-54x the instrument's actual one-batch reading across the machines it
// has been measured on (the reading adds the statements' real share and the
// first batch's tier-up to the injected 5 ms; issue #974); at 88% CPU the
// snapshot one-batch stall read 84 ms against the 300 ms ceiling (#993
// review). The ~20x ratio is about 2x the 6-11x inflation the #927
// verification measured on a saturated 16-core box, while a lost batching
// still misses it by 2x.
const SNAPSHOT_ROWS = 30000;
const SNAPSHOT_UNBOUNDED_MS = SNAPSHOT_ROWS * ROW_COST_MS;

// Capture fixture: 24000 entries, each a first capture = one change-only read
// plus one row write, both per-row statements of one batch transaction and
// both costed (issue #974's read twin) = 96 batches. One batch's injected
// cost is 250 x (0.02 read + 0.02 write) = 10 ms; the whole feed unbounded
// costs ~960 ms, so the ceiling - half the unbounded total - is 48x that
// injected cost and ~28-44x the instrument's measured one-batch reading
// (issue #974), the same margin story as the snapshot fixture above.
const CAPTURE_ENTRIES = 24000;
const CAPTURE_UNBOUNDED_MS = CAPTURE_ENTRIES * 2 * ROW_COST_MS;

// The demonstrator's own fixture: 15000 rows in ONE transaction costs ~300 ms.
const DEMO_ROWS = 15000;
const DEMO_UNBOUNDED_MS = DEMO_ROWS * ROW_COST_MS;

// The longest stretch, in ms, with no event-loop turn while `fn()` runs. A
// setImmediate heartbeat marks every turn; the time between two marks is
// exactly how long a request would have waited.
async function longestStall(fn) {
  let last = performance.now();
  let longest = 0;
  let running = true;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  try {
    await fn();
  } finally {
    running = false;
    longest = Math.max(longest, performance.now() - last);
  }
  return longest;
}

// Cost each row written through one statement a fixed slice of time, so the
// measured stall is the shape of the write and not this machine's speed: one
// unbounded transaction blocks for rows x cost however fast the machine is,
// while a batch of a few hundred blocks for a few ms. `sqlPrefix` is one SQL
// prefix or a list of them, so one shadow can cost a table's writes and its
// reads together. The read twin (issue #974): a costed statement's get() and
// all() burn the same slice as its run(), so the change-only lookup
// captureOnce runs per entry — or any future read pre-pass — is measured by
// the same instrument instead of passing for free. iterate() stays
// unwrapped: no measured path streams rows, and wrapping a generator buys
// nothing this suite pins.
async function withRowCost(db, sqlPrefix, ms, fn) {
  const prefixes = Array.isArray(sqlPrefix) ? sqlPrefix : [sqlPrefix];
  const realPrepare = db.prepare.bind(db);
  const wrapped = [];
  db.prepare = (sql, ...args) => {
    const stmt = realPrepare(sql, ...args);
    if (!prefixes.some((prefix) => sql.startsWith(prefix))) return stmt;
    const burn = () => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        // the simulated slow row statement
      }
    };
    const realRun = stmt.run.bind(stmt);
    stmt.run = (...runArgs) => {
      burn();
      return realRun(...runArgs);
    };
    const realGet = stmt.get.bind(stmt);
    stmt.get = (...getArgs) => {
      burn();
      return realGet(...getArgs);
    };
    const realAll = stmt.all.bind(stmt);
    stmt.all = (...allArgs) => {
      burn();
      return realAll(...allArgs);
    };
    wrapped.push(stmt);
    return stmt;
  };
  try {
    return await fn();
  } finally {
    delete db.prepare; // drop the shadow, restore the prototype method
    for (const stmt of wrapped) {
      delete stmt.run;
      delete stmt.get;
      delete stmt.all;
    }
  }
}

let db;

beforeEach(() => {
  // A fresh in-memory database per test: the real schema, no disk (issue
  // #927 - the file-backed throwaway database let disk I/O into the stall).
  db = new Database(':memory:');
  loadSchema(db);
});

afterEach(() => {
  db.close();
});

test('snapshotMarket: a full-catalogue snapshot stalls for one batch, never for the whole catalogue', async () => {
  const items = Array.from({ length: SNAPSHOT_ROWS }, (_, i) => ({
    id: 100000 + i,
    price: 10 + i,
    volume: 1
  }));
  weirdgloop.getItemMapping.mockResolvedValueOnce(items);

  // 0.02 ms a row: ~600 ms of injected stall if the whole catalogue is one
  // transaction, 5 ms of it at 250 rows a batch (the instrument reads more -
  // the statements' real share plus the first batch's tier-up, issue #974).
  // The ceiling is half the unbounded total: a batched write reaches it only
  // if load inflates a ~6-15 ms reading 20-50-fold - the lowest measured
  // ratio, ~20x, is about 2x the 6-11x inflation the #927 verification
  // measured on a saturated 16-core box, disk included in the old suite's
  // readings - while the unbounded regression misses it by 2x.
  const stall = await withRowCost(db, 'INSERT OR REPLACE INTO price_history', ROW_COST_MS, () =>
    longestStall(() => marketStore.snapshotMarket(db))
  );

  expect(stall).toBeLessThan(SNAPSHOT_UNBOUNDED_MS / 2);
  // The same final rows and stamp as before any batching.
  expect(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n).toBe(SNAPSHOT_ROWS);
  expect(Number.isNaN(Date.parse(marketStore.getLastSnapshot(db)))).toBe(false);
}, TEST_TIMEOUT_MS);

test('liveArchive.capture: a market-wide capture stalls for one batch, never for the whole feed', async () => {
  const items = {};
  for (let i = 0; i < CAPTURE_ENTRIES; i++) {
    items[100000 + i] = {
      buy: 10 + i,
      buyTime: '2026-12-17T22:00:00.000Z',
      sell: 20 + i,
      sellTime: '2026-12-17T22:00:00.000Z'
    };
  }
  livePrices.getLatest.mockResolvedValueOnce({ fetchedAt: '2026-12-17T22:00:00.000Z', items });

  // Every entry is a first capture: one change-only read and one row write,
  // both per-row statements inside the same batch transaction. Both are
  // costed (issue #974's read twin), 0.02 ms each: ~10 ms of injected cost
  // at 250 entries a batch, ~960 ms if the whole feed were one transaction.
  // The ceiling is half the unbounded total - 48x one batch's injected cost,
  // and ~28-44x the instrument's measured one-batch reading across machines
  // (issue #974), well past the 6-11x load inflation the #927 verification
  // measured - for the same reason as the snapshot test above.
  const stall = await withRowCost(
    db,
    ['INSERT OR REPLACE INTO live_price_archive', 'SELECT buy, sell FROM live_price_archive'],
    ROW_COST_MS,
    () => longestStall(() => liveArchive.capture(db))
  );

  expect(stall).toBeLessThan(CAPTURE_UNBOUNDED_MS / 2);
  expect(db.prepare('SELECT COUNT(*) AS n FROM live_price_archive').get().n).toBe(CAPTURE_ENTRIES);
}, TEST_TIMEOUT_MS);

test('withRowCost costs reads as well as writes: a read pre-pass is measured (issue #974)', async () => {
  // captureOnce reads each item's last stored row (the change-only lookup)
  // inside the same batch transaction that writes. The read twin makes that
  // half of the per-row work visible: BATCH_SIZE costed reads stall for
  // their injected total, lower bound only, since load can only inflate a
  // reading. On the insert-only harness this measured 0.3-0.9 ms - the
  // blind spot this pin closes.
  const capturedAt = '2026-12-17T22:00:00.000Z';
  const insert = db.prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  const ids = Array.from({ length: BATCH_SIZE }, (_, i) => 300000 + i);
  db.transaction(() => {
    for (const id of ids) insert.run(id, capturedAt, 10, null, 20, null);
  })();

  const stall = await withRowCost(db, 'SELECT buy, sell FROM live_price_archive', ROW_COST_MS, () => {
    // Prepared under the shadow, exactly as captureOnce prepares it.
    const lastStmt = db.prepare(
      'SELECT buy, sell FROM live_price_archive WHERE item_id = ? ORDER BY captured_at DESC LIMIT 1'
    );
    return longestStall(() => {
      db.transaction(() => {
        for (const id of ids) lastStmt.get(id);
      })();
    });
  });

  expect(stall).toBeGreaterThan((BATCH_SIZE * ROW_COST_MS) / 2);
}, TEST_TIMEOUT_MS);

test('snapshotMarket commits one bounded transaction per batch, writing every row', async () => {
  // The budget analysis rests on this batch size: 250 rows a transaction keeps
  // one synchronous block a few ms wide at real row costs. Changing it is a
  // deliberate act - update this pin and the stall fixtures' sizes with it.
  expect(BATCH_SIZE).toBe(250);

  const total = 1000;
  const items = Array.from({ length: total }, (_, i) => ({ id: 200000 + i, price: 5, volume: 1 }));
  weirdgloop.getItemMapping.mockResolvedValueOnce(items);

  const realTransaction = db.transaction.bind(db);
  let transactions = 0;
  db.transaction = (fn) => {
    transactions += 1;
    return realTransaction(fn);
  };
  try {
    await marketStore.snapshotMarket(db);
  } finally {
    delete db.transaction; // drop the shadow, restore the prototype method
  }

  expect(transactions).toBe(Math.ceil(total / BATCH_SIZE));
  expect(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n).toBe(total);
});

test('inBatches yields between batches: interleaved work runs before the next batch', async () => {
  const events = [];
  let running = true;
  const heartbeat = () => {
    events.push('turn');
    if (running) setImmediate(heartbeat);
  };
  setImmediate(heartbeat);

  // Exactly three batches at the real batch size.
  const rows = Array.from({ length: BATCH_SIZE * 3 }, (_, i) => i);
  await inBatches(rows, (batch) => events.push(`batch:${batch[0]}`));

  running = false;
  // A turn of the event loop between each pair, and none after the last batch.
  expect(events).toEqual(['batch:0', 'turn', `batch:${BATCH_SIZE}`, 'turn', `batch:${2 * BATCH_SIZE}`]);
});

test('the unbounded-write demonstrator: one transaction over the whole catalogue stalls for its full cost, intentionally over the 100 ms budget', async () => {
  // The shape the batching exists to prevent: every row of a full catalogue
  // inside ONE synchronous transaction - the pre-#893 write (issue #878). The
  // same instrument as the tests above measures it at its full injected cost
  // (~300 ms: 60x one batch's injected cost, ~20-54x its measured reading
  // across machines, far past the vision's 100 ms budget - issue #974),
  // which is what makes those tests' ceilings meaningful. The assertions are
  // LOWER bounds on wall time: load can only inflate the reading, so this
  // test never reds because the machine was busy (issue #927). A red here
  // means the instrument or the injection changed - never read it as flake.
  const rows = Array.from(
    { length: DEMO_ROWS },
    (_, i) => [300000 + i, '2026-12-22', 10 + i, 1]
  );

  const stall = await withRowCost(db, 'INSERT OR REPLACE INTO price_history', ROW_COST_MS, () => {
    // Prepared inside the shadow so this statement's runs are the ones costed.
    const insert = db.prepare(
      'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
    );
    return longestStall(() => {
      db.transaction(() => {
        for (const row of rows) insert.run(row);
      })();
    });
  });

  expect(stall).toBeGreaterThan(BUDGET_MS); // the budget violation itself ...
  // ... seen at full magnitude, with a 2x margin under the injected total.
  expect(stall).toBeGreaterThan(DEMO_UNBOUNDED_MS / 2);
}, TEST_TIMEOUT_MS);
