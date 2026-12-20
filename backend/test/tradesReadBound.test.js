const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { getDatabase } = require('../src/models/database');

// Regression suite for #604. GET /api/trades serves one bounded page, so the
// rows it materialises from SQLite must be bounded too: the read may not grow
// with the trade log. The route used to SELECT every row matching the item
// filter, classify the traded_at grammar in JS and only then slice the page,
// which made every page view O(all filtered rows).
//
// The probe wraps the database's own prepare() and records how many rows each
// trade SELECT returns, then asks the same page size from a small and a large
// item. A bounded read answers the same figure for both; the unbounded one
// answers the whole filtered set.

const db = getDatabase();
const originalPrepare = db.prepare.bind(db);
let tradeRowReads = [];

db.prepare = (sql) => {
  const stmt = originalPrepare(sql);
  if (/\bFROM trades\b/i.test(sql) && /\bSELECT\b/i.test(sql)) {
    const originalAll = stmt.all.bind(stmt);
    stmt.all = (...args) => {
      const rows = originalAll(...args);
      tradeRowReads.push(rows.length);
      return rows;
    };
  }
  return stmt;
};

// Mixed grammar on purpose: the read classifies strict-ISO rows from legacy
// spellings, and both have to stay bounded.
function addTrades(itemId, count) {
  const insert = db.prepare(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES (?, ?, 'buy', 1, 100, ?)`
  );
  const many = db.transaction((n) => {
    for (let i = 0; i < n; i++) {
      const tradedAt =
        i % 10 === 0
          ? 'December 19, 2026'
          : new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
      insert.run('Test item', String(itemId), tradedAt);
    }
  });
  many(count);
}

async function maxRowsReadForPage(itemId) {
  tradeRowReads = [];
  const res = await request(app).get(`/api/trades?api_item_id=${itemId}&limit=2`);
  expect(res.status).toBe(200);
  expect(res.body.trades).toHaveLength(2);
  return tradeRowReads.length ? Math.max(...tradeRowReads) : 0;
}

it('materialises a bounded number of rows, independent of the trade log size', async () => {
  addTrades(9001, 200);
  const small = await maxRowsReadForPage(9001);

  addTrades(9002, 2000);
  const large = await maxRowsReadForPage(9002);

  expect(large).toBe(small);
  // A page of two rows plus its bounded legacy slice and count aggregates,
  // never hundreds.
  expect(large).toBeLessThanOrEqual(10);
});
