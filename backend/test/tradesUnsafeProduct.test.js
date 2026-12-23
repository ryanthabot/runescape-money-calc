const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run, getOne } = require('../src/models/database');

// Regression suite for issue #933. #836 (pull request #829) capped the trade
// writes at a safe-integer quantity × price_each product, but rows written
// before that cap still exist and were served silently: the list read and the
// portfolio replay both multiply the pair in float, so one legacy trade
// quietly skews a holding's average cost and realized P/L. The stored rows
// are never rewritten; like the list's legacy traded_at spellings
// (traded_at_iso), the reads surface them with a derived flag —
// unsafe_product, true when the stored product exceeds Number.MAX_SAFE_INTEGER,
// plus the exact product as a decimal string (quantity_times_price) so no
// consumer has to trust the float product.

// Both fields pass today's per-field caps (1..1,000,000,000) but their true
// product, 999999998000000001, exceeds Number.MAX_SAFE_INTEGER — and being
// odd it is not even representable as a double: the float product rounds to
// 999999998000000000, a full unit off the stored truth.
const LEGACY_QUANTITY = 999999999;
const LEGACY_PRICE_EACH = 999999999;
const LEGACY_TRUE_PRODUCT = '999999998000000001';

// The largest product the safe-integer cap allows, exactly.
const AT_LIMIT = { quantity: 20394401, price_each: 441650591 };

function addLegacyTrade({ quantity = LEGACY_QUANTITY, priceEach = LEGACY_PRICE_EACH, tradedAt = '2026-01-01T10:00:00Z' } = {}) {
  const result = run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES (?, ?, 'buy', ?, ?, ?)`,
    ['Legacy haul', '7001', quantity, priceEach, tradedAt]
  );
  return Number(result.lastInsertRowid);
}

async function listTrade(id) {
  const res = await request(app).get('/api/trades?limit=200');
  return res.body.trades.find((trade) => trade.id === id);
}

describe('GET /api/trades surfaces legacy rows whose product exceeds the safe integer', () => {
  it('flags the stored row and carries the exact product the float product loses', async () => {
    const id = addLegacyTrade();
    const res = await request(app).get('/api/trades?api_item_id=7001');
    expect(res.status).toBe(200);

    const trade = res.body.trades.find((t) => t.id === id);
    expect(trade.quantity).toBe(LEGACY_QUANTITY);
    expect(trade.price_each).toBe(LEGACY_PRICE_EACH);
    expect(trade.unsafe_product).toBe(true);
    expect(trade.quantity_times_price).toBe(LEGACY_TRUE_PRODUCT);

    // Why the flag exists: the float product of the stored fields is a full
    // unit off the stored truth — the true product cannot even be written as
    // a JS number (the literal 999999998000000001 parses back to ...000) —
    // and the float product is what the portfolio replay sums.
    expect(trade.quantity * trade.price_each).toBe(999999998000000000);
    expect(BigInt(trade.quantity) * BigInt(trade.price_each)).toBe(999999998000000001n);
  });

  it('serves safe trades unflagged, without the exact-product string', async () => {
    const res = await request(app).post('/api/trades').send({
      item_name: 'Coal',
      api_item_id: 7002,
      direction: 'buy',
      quantity: 2,
      price_each: 1000
    });
    expect(res.status).toBe(201);

    const trade = await listTrade(res.body.trade.id);
    expect(trade.unsafe_product).toBe(false);
    expect(trade.quantity_times_price).toBeUndefined();
  });

  it('keeps a product of exactly Number.MAX_SAFE_INTEGER unflagged', async () => {
    const id = addLegacyTrade({ quantity: AT_LIMIT.quantity, priceEach: AT_LIMIT.price_each });
    const trade = await listTrade(id);
    expect(trade.quantity * trade.price_each).toBe(Number.MAX_SAFE_INTEGER);
    expect(trade.unsafe_product).toBe(false);
    expect(trade.quantity_times_price).toBeUndefined();
  });

  it('flags through the legacy non-ISO branch of the page too', async () => {
    const id = addLegacyTrade({ tradedAt: 'December 19, 2026' });
    const trade = await listTrade(id);
    expect(trade.traded_at_iso).toBe(false);
    expect(trade.unsafe_product).toBe(true);
    expect(trade.quantity_times_price).toBe(LEGACY_TRUE_PRODUCT);
  });

  it('never rewrites the stored row', async () => {
    const id = addLegacyTrade();
    await listTrade(id);
    const row = getOne('SELECT quantity, price_each FROM trades WHERE id = ?', [id]);
    expect(row.quantity).toBe(LEGACY_QUANTITY);
    expect(row.price_each).toBe(LEGACY_PRICE_EACH);
  });
});

describe('single-trade responses carry the same unsafe-product flag', () => {
  it('a note-only edit serves the still-unsafe legacy row flagged', async () => {
    const id = addLegacyTrade();
    const res = await request(app).put(`/api/trades/${id}`).send({ note: 'legacy row, note only' });
    expect(res.status).toBe(200);
    expect(res.body.trade.unsafe_product).toBe(true);
    expect(res.body.trade.quantity_times_price).toBe(LEGACY_TRUE_PRODUCT);
  });

  it('a PUT that brings the pair back under the cap serves it unflagged', async () => {
    const id = addLegacyTrade();
    const res = await request(app).put(`/api/trades/${id}`).send({ quantity: 1 });
    expect(res.status).toBe(200);
    expect(res.body.trade.unsafe_product).toBe(false);
    expect(res.body.trade.quantity_times_price).toBeUndefined();
  });

  it('a created trade answers unsafe_product false', async () => {
    const res = await request(app).post('/api/trades').send({
      item_name: 'Coal',
      api_item_id: 7002,
      direction: 'buy',
      quantity: 1,
      price_each: 100
    });
    expect(res.status).toBe(201);
    expect(res.body.trade.unsafe_product).toBe(false);
    expect(res.body.trade.quantity_times_price).toBeUndefined();
  });

  it('an ingest answer carries the flag too', async () => {
    const res = await request(app).post('/api/trades/ingest').send({
      api_item_id: 4151,
      direction: 'buy',
      quantity: 2,
      price_each: 100000,
      offer_placed_at: '2026-03-01T12:00:00Z'
    });
    expect(res.status).toBe(201);
    expect(res.body.trade.unsafe_product).toBe(false);
    expect(res.body.trade.quantity_times_price).toBeUndefined();
  });
});
