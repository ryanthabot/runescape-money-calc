const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');

// Regression suite for issue #1041. Every trade the JSON routes serve is
// decorated with unsafe_product (and, when the product can be known exactly,
// quantity_times_price), but the CSV export re-read the raw columns: a
// spreadsheet multiplying quantity by price_each gets a float product with no
// marker that it lost precision. And for a legacy row whose stored quantity
// or price_each is not a whole number, unsafe_product was true while
// quantity_times_price was simply absent - the same shape as an older
// response that predates the field - so a consumer could not tell "the exact
// product is unavailable" from "this server is old".

const LEGACY_QUANTITY = 999999999;
const LEGACY_PRICE_EACH = 999999999;
const LEGACY_TRUE_PRODUCT = '999999998000000001';

function addTrade({ itemId = '7101', quantity = 2, priceEach = 100, tradedAt = '2026-01-01T10:00:00Z' } = {}) {
  const result = run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES (?, ?, 'buy', ?, ?, ?)`,
    ['Legacy haul', itemId, quantity, priceEach, tradedAt]
  );
  return Number(result.lastInsertRowid);
}

// The CSV records as column-name -> cell objects. These rows carry no note,
// so no cell needs RFC 4180 unquoting.
function csvRecords(text) {
  const [header, ...rows] = text.trimEnd().split('\r\n');
  const columns = header.split(',');
  return rows.map((row) =>
    Object.fromEntries(row.split(',').map((cell, index) => [columns[index], cell]))
  );
}

describe('the trade CSV export carries the unsafe-product flag', () => {
  it('names the derived columns in its header', async () => {
    const res = await request(app).get('/api/trades/export.csv');
    expect(res.text.split('\r\n')[0].split(',')).toEqual(
      expect.arrayContaining(['unsafe_product', 'quantity_times_price'])
    );
  });

  it('exports a legacy row with the flag and the exact product', async () => {
    addTrade({ itemId: '7102', quantity: LEGACY_QUANTITY, priceEach: LEGACY_PRICE_EACH });
    const res = await request(app).get('/api/trades/export.csv?api_item_id=7102');
    const [row] = csvRecords(res.text);
    expect(row.unsafe_product).toBe('true');
    expect(row.quantity_times_price).toBe(LEGACY_TRUE_PRODUCT);
  });

  it('exports a safe row unflagged with an empty exact product', async () => {
    addTrade({ itemId: '7103', quantity: 2, priceEach: 1000 });
    const res = await request(app).get('/api/trades/export.csv?api_item_id=7103');
    const [row] = csvRecords(res.text);
    expect(row.unsafe_product).toBe('false');
    expect(row.quantity_times_price).toBe('');
  });
});

describe('a trade whose exact product cannot be known says so', () => {
  // A row written before the validators can hold a REAL in quantity or
  // price_each; 2.5 x 9007199254740991 passes no whole-number check but its
  // float product exceeds Number.MAX_SAFE_INTEGER. The flag is still total,
  // yet no exact decimal product is derivable from the stored (rounded)
  // fields: quantity_times_price is omitted, never approximated, and
  // unsafe_product true without it is how a consumer reads "unavailable".
  const NON_WHOLE = { quantity: 2.5, priceEach: 9007199254740991 };

  it('serves unsafe_product true and no quantity_times_price, never a float guess', async () => {
    const id = addTrade({ itemId: '7104', ...NON_WHOLE });
    const res = await request(app).get('/api/trades?api_item_id=7104');
    const trade = res.body.trades.find((t) => t.id === id);
    expect(trade.unsafe_product).toBe(true);
    expect(trade.quantity_times_price).toBeUndefined();
  });

  it('exports that row flagged with an empty exact product', async () => {
    addTrade({ itemId: '7105', ...NON_WHOLE });
    const res = await request(app).get('/api/trades/export.csv?api_item_id=7105');
    const [row] = csvRecords(res.text);
    expect(row.unsafe_product).toBe('true');
    expect(row.quantity_times_price).toBe('');
  });
});
