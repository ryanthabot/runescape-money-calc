const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => ({
  ...require('./livePricesMock'),
  startLiveRefresh: jest.fn()
}));
// The startup wiki refresh is separate background machinery with its own
// suite; no-op it here so this file is only about the stats-map warm-up.
jest.mock('../src/services/wikiRefresh', () => ({ startWikiRefresh: jest.fn() }));
// The market poller/backfill are separate background machinery too: no-op
// them so their timers cannot touch the throwaway database after the test.
jest.mock('../src/services/poller', () => ({
  startPoller: jest.fn(),
  stopPoller: jest.fn(),
  getStatus: jest.fn(() => ({}))
}));
jest.mock('../src/services/backfill', () => ({
  startBackfill: jest.fn(),
  stopBackfill: jest.fn(),
  notifySnapshotComplete: jest.fn(),
  getProgress: jest.fn(() => ({ state: null, done: 0, total: 0 }))
}));

const request = require('supertest');
const app = require('../src/index');
const { startServer } = app;
const { getDatabase } = require('../src/models/database');

// Issue #1028: buildStatsMap already rebuilds off the request's stack when its
// marker goes stale (#874/#959), but the FIRST view after a restart or a fresh
// install still paid the whole 90-day aggregate scan on its own request
// (scanStatsMap inline in buildStatsMap). The fix is to kick the same scan at
// startup, so the first Screener/High Alch/summary view finds it warm (or joins
// the in-flight scan) instead of paying it.
//
// This test pins the behaviour end to end, not the hook's location: start the
// real server on a cold-but-populated store, give any startup scan time to
// finish, then count the aggregate scan's chunk reads inside the first market
// view. Before the fix that request runs the whole scan itself; after it, the
// startup scan already did.

const ITEMS = 500; // 500 items x 90 days = 45,000 rows: several chunks
const DAYS = 90;
const STATS_SCAN_REGEX =
  /^SELECT item_id, day, price, volume FROM price_history WHERE day >= /;
const STATS_SCAN_FIRST_CHUNK_SQL =
  'SELECT item_id, day, price, volume FROM price_history WHERE day >= ? ORDER BY item_id, day ASC LIMIT ?';

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedHistory(db, itemId, prices, volume = 10) {
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  prices.forEach((price, i) => {
    stmt.run(itemId, dayOffset(prices.length - 1 - i), price, volume);
  });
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

// Count executions of the aggregate scan's chunk statements while shadowed:
// every chunk read of the scan, first or next.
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
    reset() {
      state.chunks = 0;
      state.scans = 0;
    },
    stop() {
      if (hadOwn) db.prepare = prevPrepare;
      else delete db.prepare; // drop the shadow, restore the prototype method
    }
  };
}

function flushTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

let server;

afterEach(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
});

describe('market stats map warm-up at startup (issue #1028)', () => {
  it('does not pay the cold stats scan on the first market view after startup', async () => {
    const db = getDatabase();
    // A cold store that already holds history: every restart and every fresh
    // install's first view used to scan all of it.
    seedCatalogue(db);
    seedHistory(db, 4151, Array.from({ length: DAYS }, (_, day) => 100 + day));

    server = await startServer({ port: 0 }); // the real server, random port

    // Give a startup scan the turns it needs (one chunk per turn): 200 turns
    // is far more than the 45,000-row window's dozen chunks. No request runs
    // here, so any chunks in this window are the startup warm-up's.
    for (let i = 0; i < 200; i += 1) await flushTurn();

    const scan = trackStatsScan(db);
    try {
      const res = await request(app).get('/api/market/screener');
      expect(res.status).toBe(200);
      // The first view pays no part of the aggregate scan: the startup warm-up
      // (or its finished map) served it.
      expect(scan.state.chunks).toBe(0);

      // …and it is the real warmed map, not an empty one: the whip's 30-day
      // average is the mean of its last 30 stored days (160..189 -> 174.5).
      const whip = res.body.items.find((item) => item.id === 4151);
      expect(whip.avg30d).toBeCloseTo(174.5, 6);
    } finally {
      scan.stop();
    }
  });
});
