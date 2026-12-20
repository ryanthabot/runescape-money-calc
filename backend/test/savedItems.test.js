const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');

async function postItem(body) {
  return request(app).post('/api/saved_items').send(body);
}

describe('POST /api/saved_items', () => {
  it('creates a saved item (201)', async () => {
    const res = await postItem({ item_name: 'Abyssal whip', api_item_id: 4151, quantity: 2, group_name: 'Gear' });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Item saved successfully');
    expect(res.body.item.item_name).toBe('Abyssal whip');
    expect(res.body.item.api_item_id).toBe('4151');
    expect(res.body.item.quantity).toBe(2);
    expect(res.body.item.group_name).toBe('Gear');
    expect(res.body.item.id).toBeDefined();
  });

  it('allows duplicate items (201)', async () => {
    const res = await postItem({ item_name: 'Abyssal whip', api_item_id: 4151 });
    expect(res.status).toBe(201);
  });

  it('defaults quantity to 1', async () => {
    const res = await postItem({ item_name: 'Coal', api_item_id: 453 });
    expect(res.status).toBe(201);
    expect(res.body.item.quantity).toBe(1);
  });

  it('coerces numeric string quantities', async () => {
    const res = await postItem({ item_name: 'Coal', api_item_id: 453, quantity: '5' });
    expect(res.status).toBe(201);
    expect(res.body.item.quantity).toBe(5);
  });

  it('rejects quantity "abc" with 422', async () => {
    const res = await postItem({ item_name: 'Coal', api_item_id: 453, quantity: 'abc' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/quantity/);
  });

  it('rejects float quantity with 422', async () => {
    const res = await postItem({ item_name: 'Coal', api_item_id: 453, quantity: 2.7 });
    expect(res.status).toBe(422);
  });

  it('rejects negative and zero quantity with 422', async () => {
    expect((await postItem({ item_name: 'Coal', api_item_id: 453, quantity: -5 })).status).toBe(422);
    expect((await postItem({ item_name: 'Coal', api_item_id: 453, quantity: 0 })).status).toBe(422);
  });

  it('rejects non-string item_name with 422', async () => {
    const res = await postItem({ item_name: 12345, api_item_id: 453 });
    expect(res.status).toBe(422);
  });

  it('rejects empty item_name with 422', async () => {
    const res = await postItem({ item_name: '   ', api_item_id: 453 });
    expect(res.status).toBe(422);
  });

  it('rejects item_name over 200 chars with 422', async () => {
    const res = await postItem({ item_name: 'x'.repeat(201), api_item_id: 453 });
    expect(res.status).toBe(422);
  });

  it('returns 400 when api_item_id is missing', async () => {
    const res = await postItem({ item_name: 'Coal' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/saved_items', () => {
  it('lists saved items', async () => {
    const res = await request(app).get('/api/saved_items');
    expect(res.status).toBe(200);
    expect(res.body.count).toBeGreaterThanOrEqual(3);
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it('lists groups', async () => {
    const res = await request(app).get('/api/saved_items/groups');
    expect(res.status).toBe(200);
    expect(res.body.groups).toContain('Gear');
  });
});

describe('PUT /api/saved_items/:id', () => {
  it('updates quantity and group_name', async () => {
    const list = await request(app).get('/api/saved_items');
    const target = list.body.items[0];

    const res = await request(app).put(`/api/saved_items/${target.id}`).send({ quantity: 10, group_name: 'Flipping' });
    expect(res.status).toBe(200);
    expect(res.body.item.quantity).toBe(10);
    expect(res.body.item.group_name).toBe('Flipping');
  });

  it('rejects invalid quantity with 422', async () => {
    const list = await request(app).get('/api/saved_items');
    const target = list.body.items[0];

    const res = await request(app).put(`/api/saved_items/${target.id}`).send({ quantity: 'abc' });
    expect(res.status).toBe(422);
  });

  it('rejects non-string group_name with 422', async () => {
    const list = await request(app).get('/api/saved_items');
    const target = list.body.items[0];

    const res = await request(app).put(`/api/saved_items/${target.id}`).send({ group_name: 42 });
    expect(res.status).toBe(422);
  });

  it('returns 404 for unknown id', async () => {
    const res = await request(app).put('/api/saved_items/999999').send({ quantity: 5 });
    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/saved_items/:id', () => {
  it('deletes a saved item', async () => {
    const before = await request(app).get('/api/saved_items');
    const target = before.body.items[0];

    const res = await request(app).delete(`/api/saved_items/${target.id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(target.id);

    const after = await request(app).get('/api/saved_items');
    expect(after.body.count).toBe(before.body.count - 1);
  });

  it('returns 404 for unknown id', async () => {
    const res = await request(app).delete('/api/saved_items/999999');
    expect(res.status).toBe(404);
  });
});

describe('POST /api/saved_items api_item_id validation', () => {
  for (const bad of [{}, [], 2.7, -5, '12abc']) {
    it(`rejects ${JSON.stringify(bad)} with 422`, async () => {
      const res = await postItem({ item_name: 'Coal', api_item_id: bad });
      expect(res.status).toBe(422);
    });
  }
  it('rejects 0 with 422', async () => {
    const res = await postItem({ item_name: 'Coal', api_item_id: 0 });
    expect(res.status).toBe(422);
  });
  it('accepts number and stores string', async () => {
    const res = await postItem({ item_name: 'Coal', api_item_id: 453 });
    expect(res.status).toBe(201);
    expect(res.body.item.api_item_id).toBe('453');
  });
  it('accepts numeric string', async () => {
    const res = await postItem({ item_name: 'Coal', api_item_id: '453' });
    expect(res.status).toBe(201);
    expect(res.body.item.api_item_id).toBe('453');
  });
});
