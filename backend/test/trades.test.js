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

describe('no upstream', () => {
  it('does not call weirdgloop', () => {
    const weirdgloop = require('../src/services/weirdgloop');
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });
});