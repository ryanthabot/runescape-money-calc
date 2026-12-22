const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const { performance } = require('perf_hooks');
const weirdgloop = require('../src/services/weirdgloop');
const livePrices = require('../src/services/livePrices');
const { getDatabase } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');
const liveArchive = require('../src/services/liveArchive');
const { BATCH_SIZE, inBatches } = require('../src/services/boundedWrite');

// Issue #878: the hourly tick's two writes each ran as ONE synchronous SQLite
// transaction. better-sqlite3 is synchronous, so the event loop was blocked for
// the whole write - well past the vision's 100 ms ceiling at a full catalogue.
// These tests measure the longest event-loop stall during each write and pin
// it under the ceiling.

const BUDGET_MS = 100;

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
// while a batch of a few hundred blocks for a few ms.
async function withRowCost(db, sqlPrefix, ms, fn) {
  const realPrepare = db.prepare.bind(db);
  const wrapped = [];
  db.prepare = (sql, ...args) => {
    const stmt = realPrepare(sql, ...args);
    if (!sql.startsWith(sqlPrefix)) return stmt;
    const realRun = stmt.run.bind(stmt);
    stmt.run = (...runArgs) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        // the simulated slow disk
      }
      return realRun(...runArgs);
    };
    wrapped.push(stmt);
    return stmt;
  };
  try {
    return await fn();
  } finally {
    delete db.prepare; // drop the shadow, restore the prototype method
    for (const stmt of wrapped) delete stmt.run;
  }
}

beforeEach(() => {
  const db = getDatabase();
  db.prepare('DELETE FROM price_history').run();
  db.prepare('DELETE FROM live_price_archive').run();
  db.prepare('DELETE FROM market_meta').run();
});

test('snapshotMarket: a 15k-row snapshot never blocks the event loop past the 100 ms budget', async () => {
  const items = Array.from({ length: 15000 }, (_, i) => ({
    id: 100000 + i,
    price: 10 + i,
    volume: 1
  }));
  weirdgloop.getItemMapping.mockResolvedValueOnce(items);
  const db = getDatabase();

  // 0.05 ms a row: 750 ms if the whole catalogue is one transaction, 12.5 ms
  // at 250 rows a batch.
  const stall = await withRowCost(db, 'INSERT OR REPLACE INTO price_history', 0.05, () =>
    longestStall(() => marketStore.snapshotMarket(db))
  );

  expect(stall).toBeLessThan(BUDGET_MS);
  // The same final rows and stamp as before any batching.
  expect(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n).toBe(15000);
  expect(Number.isNaN(Date.parse(marketStore.getLastSnapshot(db)))).toBe(false);
});

test('liveArchive.capture: a full feed capture never blocks the event loop past the 100 ms budget', async () => {
  const items = {};
  for (let i = 0; i < 4000; i++) {
    items[100000 + i] = {
      buy: 10 + i,
      buyTime: '2026-12-17T22:00:00.000Z',
      sell: 20 + i,
      sellTime: '2026-12-17T22:00:00.000Z'
    };
  }
  livePrices.getLatest.mockResolvedValueOnce({ fetchedAt: '2026-12-17T22:00:00.000Z', items });
  const db = getDatabase();

  // Every entry is a first capture (one stored read and one row write), 0.05 ms
  // a write: 200 ms if they are one transaction, 12.5 ms at 250 a batch.
  const stall = await withRowCost(db, 'INSERT OR REPLACE INTO live_price_archive', 0.05, () =>
    longestStall(() => liveArchive.capture(db))
  );

  expect(stall).toBeLessThan(BUDGET_MS);
  expect(db.prepare('SELECT COUNT(*) AS n FROM live_price_archive').get().n).toBe(4000);
});

test('snapshotMarket commits one bounded transaction per batch, writing every row', async () => {
  const total = 1000;
  const items = Array.from({ length: total }, (_, i) => ({ id: 200000 + i, price: 5, volume: 1 }));
  weirdgloop.getItemMapping.mockResolvedValueOnce(items);
  const db = getDatabase();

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
