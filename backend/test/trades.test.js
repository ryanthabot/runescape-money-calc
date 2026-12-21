const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');

async function postTrade(body) {
  return request(app).post('/api/trades').send(body);
}

describe('POST /api/trades', () => {
  it('creates a trade (201)', async () => {
    const res = await postTrade({
      item_name: 'Abyssal whip',
      api_item_id: 4151,
      direction: 'buy',
      quantity: 2,
      price_each: 1000000,
      traded_at: '2026-01-01T00:00:00Z',
      note: 'test'
    });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Trade recorded successfully');
    expect(res.body.trade.item_name).toBe('Abyssal whip');
    expect(res.body.trade.api_item_id).toBe('4151');
    expect(res.body.trade.direction).toBe('buy');
    expect(res.body.trade.quantity).toBe(2);
    expect(res.body.trade.price_each).toBe(1000000);
    expect(res.body.trade.traded_at).toBe('2026-01-01T00:00:00Z');
    expect(res.body.trade.note).toBe('test');
    expect(res.body.trade.id).toBeDefined();
  });

  it('defaults quantity to 1 and traded_at to now', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'sell', price_each: 100 });
    expect(res.status).toBe(201);
    expect(res.body.trade.quantity).toBe(1);
    expect(res.body.trade.traded_at).toBeTruthy();
  });

  it('rejects invalid direction with 422', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'hold', price_each: 100 });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/direction/);
  });

  it('rejects missing api_item_id with 400', async () => {
    const res = await postTrade({ item_name: 'Coal', direction: 'buy', price_each: 100 });
    expect(res.status).toBe(400);
  });

  it('rejects missing price_each with 400', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy' });
    expect(res.status).toBe(400);
  });

  it('rejects bad quantity with 422', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100, quantity: 'abc' });
    expect(res.status).toBe(422);
  });

  it('rejects bad price_each with 422', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 1.5 });
    expect(res.status).toBe(422);
  });

  it('rejects empty item_name with 422', async () => {
    const res = await postTrade({ item_name: '   ', api_item_id: 453, direction: 'buy', price_each: 100 });
    expect(res.status).toBe(422);
  });
});

describe('GET /api/trades', () => {
  it('lists trades', async () => {
    const res = await request(app).get('/api/trades');
    expect(res.status).toBe(200);
    expect(res.body.count).toBeGreaterThanOrEqual(2);
    expect(Array.isArray(res.body.trades)).toBe(true);
  });
});

describe('PUT /api/trades/:id', () => {
  it('updates fields', async () => {
    const list = await request(app).get('/api/trades');
    const target = list.body.trades[0];
    const res = await request(app).put(`/api/trades/${target.id}`).send({ quantity: 5, note: 'updated' });
    expect(res.status).toBe(200);
    expect(res.body.trade.quantity).toBe(5);
    expect(res.body.trade.note).toBe('updated');
  });

  it('returns 404 for unknown id', async () => {
    const res = await request(app).put('/api/trades/999999').send({ quantity: 5 });
    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/trades/:id', () => {
  it('deletes a trade', async () => {
    const before = await request(app).get('/api/trades');
    const target = before.body.trades[0];
    const res = await request(app).delete(`/api/trades/${target.id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(target.id);
    const after = await request(app).get('/api/trades');
    expect(after.body.count).toBe(before.body.count - 1);
  });

  it('returns 404 for unknown id', async () => {
    const res = await request(app).delete('/api/trades/999999');
    expect(res.status).toBe(404);
  });
});

describe('POST /api/trades api_item_id validation', () => {
  for (const bad of [{}, [], 2.7, -5, '12abc']) {
    it(`rejects ${JSON.stringify(bad)} with 422`, async () => {
      const res = await postTrade({ item_name: 'Coal', api_item_id: bad, direction: 'buy', price_each: 100 });
      expect(res.status).toBe(422);
    });
  }
  it('rejects 0 with 422', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 0, direction: 'buy', price_each: 100 });
    expect(res.status).toBe(422);
  });
  it('accepts number and stores string', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100 });
    expect(res.status).toBe(201);
    expect(res.body.trade.api_item_id).toBe('453');
  });
  it('accepts numeric string', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: '453', direction: 'buy', price_each: 100 });
    expect(res.status).toBe(201);
    expect(res.body.trade.api_item_id).toBe('453');
  });
});

describe('POST /api/trades traded_at validation', () => {
  it('accepts ISO string', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    expect(res.status).toBe(201);
    expect(res.body.trade.traded_at).toBe('2026-01-01T00:00:00Z');
  });
  it('defaults null to now', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100, traded_at: null });
    expect(res.status).toBe(201);
    expect(res.body.trade.traded_at).toBeTruthy();
  });
  it('rejects junk string', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100, traded_at: 'junk' });
    expect(res.status).toBe(422);
  });
});

describe('PUT /api/trades traded_at and api_item_id validation', () => {
  it('rejects bad api_item_id', async () => {
    const t = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100 });
    const res = await request(app).put(`/api/trades/${t.body.trade.id}`).send({ api_item_id: {} });
    expect(res.status).toBe(422);
  });
  it('rejects 0 api_item_id with 422', async () => {
    const t = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100 });
    const res = await request(app).put(`/api/trades/${t.body.trade.id}`).send({ api_item_id: 0 });
    expect(res.status).toBe(422);
  });
  it('accepts ISO traded_at on PUT', async () => {
    const t = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100 });
    const res = await request(app).put(`/api/trades/${t.body.trade.id}`).send({ traded_at: '2025-06-01T12:00:00Z' });
    expect(res.status).toBe(200);
    expect(res.body.trade.traded_at).toBe('2025-06-01T12:00:00Z');
  });
  it('rejects junk traded_at on PUT', async () => {
    const t = await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100 });
    const res = await request(app).put(`/api/trades/${t.body.trade.id}`).send({ traded_at: 'junk' });
    expect(res.status).toBe(422);
  });
  it('orders by traded_at DESC, id DESC', async () => {
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100, traded_at: '2020-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100, traded_at: '2024-01-01T00:00:00Z' });
    const res = await request(app).get('/api/trades');
    expect(res.status).toBe(200);
    const dates = res.body.trades.map((t) => t.traded_at);
    const sorted = [...dates].sort().reverse();
    expect(dates).toEqual(sorted);
  });
});

describe('trade product stays a safe integer', () => {
  const MAX_SAFE = Number.MAX_SAFE_INTEGER;
  // The largest product the portfolio replay can multiply and divide without
  // losing precision, and the first one it cannot (2^53).
  const AT_LIMIT = { quantity: 20394401, price_each: 441650591 };
  const ABOVE_LIMIT = { quantity: 16777216, price_each: 536870912 };

  async function tradeCount() {
    const res = await request(app).get('/api/trades');
    return res.body.count;
  }

  async function tradeById(id) {
    const res = await request(app).get('/api/trades?limit=200');
    return res.body.trades.find((trade) => trade.id === id);
  }

  function postIngest(body) {
    return request(app).post('/api/trades/ingest').send({
      api_item_id: 4151,
      direction: 'buy',
      offer_placed_at: '2026-03-01T12:00:00Z',
      ...body
    });
  }

  it('pins the boundary arithmetic', () => {
    expect(AT_LIMIT.quantity * AT_LIMIT.price_each).toBe(MAX_SAFE);
    expect(ABOVE_LIMIT.quantity * ABOVE_LIMIT.price_each).toBe(MAX_SAFE + 1);
  });

  it('rejects a 1e9 x 1e9 trade with 422 and stores nothing', async () => {
    const before = await tradeCount();
    const res = await postTrade({
      item_name: 'Coal',
      api_item_id: 453,
      direction: 'buy',
      quantity: 1000000000,
      price_each: 1000000000
    });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/9007199254740991/);
    expect(await tradeCount()).toBe(before);
  });

  it('accepts a product of exactly Number.MAX_SAFE_INTEGER', async () => {
    const res = await postTrade({
      item_name: 'Coal',
      api_item_id: 453,
      direction: 'buy',
      ...AT_LIMIT
    });
    expect(res.status).toBe(201);
    expect(res.body.trade.quantity * res.body.trade.price_each).toBe(MAX_SAFE);
  });

  it('rejects one above Number.MAX_SAFE_INTEGER', async () => {
    const before = await tradeCount();
    const res = await postTrade({
      item_name: 'Coal',
      api_item_id: 453,
      direction: 'buy',
      ...ABOVE_LIMIT
    });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/9007199254740991/);
    expect(await tradeCount()).toBe(before);
  });

  it('applies the same rule to POST /api/trades/ingest', async () => {
    const before = await tradeCount();
    const res = await postIngest({ quantity: 1000000000, price_each: 1000000000 });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/9007199254740991/);
    expect(await tradeCount()).toBe(before);
  });

  it('accepts the boundary on ingest', async () => {
    const res = await postIngest(AT_LIMIT);
    expect(res.status).toBe(201);
  });

  it('rejects a PUT whose effective row exceeds the limit', async () => {
    const created = await postTrade({
      item_name: 'Coal',
      api_item_id: 453,
      direction: 'buy',
      quantity: 2,
      price_each: 1000000000
    });
    expect(created.status).toBe(201);
    const id = created.body.trade.id;

    // Each field alone is under the cap; merged with the stored other one it is not.
    const byQuantity = await request(app).put(`/api/trades/${id}`).send({ quantity: 1000000000 });
    expect(byQuantity.status).toBe(422);
    expect(byQuantity.body.error.message).toMatch(/9007199254740991/);

    const priceRow = await postTrade({
      item_name: 'Coal',
      api_item_id: 453,
      direction: 'buy',
      quantity: 1000000000,
      price_each: 2
    });
    expect(priceRow.status).toBe(201);
    const byPrice = await request(app)
      .put(`/api/trades/${priceRow.body.trade.id}`)
      .send({ price_each: 1000000000 });
    expect(byPrice.status).toBe(422);

    const row = await tradeById(id);
    expect(row.quantity).toBe(2);
    expect(row.price_each).toBe(1000000000);
    const priceUnchanged = await tradeById(priceRow.body.trade.id);
    expect(priceUnchanged.quantity).toBe(1000000000);
    expect(priceUnchanged.price_each).toBe(2);
  });

  it('accepts a PUT that lands exactly on the boundary', async () => {
    const created = await postTrade({
      item_name: 'Coal',
      api_item_id: 453,
      direction: 'buy',
      quantity: AT_LIMIT.quantity,
      price_each: 1
    });
    expect(created.status).toBe(201);
    const res = await request(app)
      .put(`/api/trades/${created.body.trade.id}`)
      .send({ price_each: AT_LIMIT.price_each });
    expect(res.status).toBe(200);
    expect(res.body.trade.quantity * res.body.trade.price_each).toBe(MAX_SAFE);
  });
});

describe('no upstream', () => {
  it('does not call weirdgloop', () => {
    const weirdgloop = require('../src/services/weirdgloop');
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });
});