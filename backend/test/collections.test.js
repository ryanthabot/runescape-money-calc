const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');

let collectionId;
let firstItemId;
let secondItemId;

describe('collections CRUD', () => {
  it('creates a collection (201)', async () => {
    const res = await request(app)
      .post('/api/collections')
      .send({ collection_name: 'Whip gear', notes: 'stuff I want' });
    expect(res.status).toBe(201);
    collectionId = res.body.collection.id;
    expect(res.body.collection.collection_name).toBe('Whip gear');
    expect(res.body.collection.notes).toBe('stuff I want');
    expect(res.body.collection.items).toEqual([]);
  });

  it('rejects non-string collection_name with 422 (was a 500)', async () => {
    const res = await request(app)
      .post('/api/collections')
      .send({ collection_name: 12345 });
    expect(res.status).toBe(422);
    expect(res.body.error.status).toBe(422);
  });

  it('rejects a rename to a non-string name with 422 (was a 500 at .trim())', async () => {
    const res = await request(app)
      .put(`/api/collections/${collectionId}`)
      .send({ collection_name: { evil: true } });
    expect(res.status).toBe(422);
    expect(res.body.error.status).toBe(422);
  });

  it('rejects notes over 5000 chars with 422', async () => {
    const res = await request(app)
      .put(`/api/collections/${collectionId}`)
      .send({ notes: 'x'.repeat(5001) });
    expect(res.status).toBe(422);
  });

  it('renames a collection with a valid name', async () => {
    const res = await request(app)
      .put(`/api/collections/${collectionId}`)
      .send({ collection_name: 'Whip gear v2' });
    expect(res.status).toBe(200);
    expect(res.body.collection.collection_name).toBe('Whip gear v2');
  });

  it('lists collections with item counts', async () => {
    const res = await request(app).get('/api/collections');
    expect(res.status).toBe(200);
    const mine = res.body.collections.find((c) => c.id === collectionId);
    expect(mine).toBeDefined();
    expect(mine.item_count).toBe(0);
  });

  it('adds items with auto-incrementing sort_order', async () => {
    const first = await request(app)
      .post(`/api/collections/${collectionId}/items`)
      .send({ item_name: 'Abyssal whip', api_item_id: 4151, quantity: 1 });
    expect(first.status).toBe(201);
    expect(first.body.item.sort_order).toBe(1);
    firstItemId = first.body.item.id;

    const second = await request(app)
      .post(`/api/collections/${collectionId}/items`)
      .send({ item_name: 'Coal', api_item_id: 453, quantity: 25 });
    expect(second.status).toBe(201);
    expect(second.body.item.sort_order).toBe(2);
    secondItemId = second.body.item.id;
  });

  it('rejects invalid quantity on item add with 422', async () => {
    const res = await request(app)
      .post(`/api/collections/${collectionId}/items`)
      .send({ item_name: 'Coal', api_item_id: 453, quantity: 'lots' });
    expect(res.status).toBe(422);
  });

  it('updates an item quantity', async () => {
    const res = await request(app)
      .put(`/api/collections/${collectionId}/items/${firstItemId}`)
      .send({ quantity: 7 });
    expect(res.status).toBe(200);
    expect(res.body.item.quantity).toBe(7);
  });

  it('lists each collection’s items (id and quantity) with its count, so a page can price them once', async () => {
    const res = await request(app).get('/api/collections');
    expect(res.status).toBe(200);
    const mine = res.body.collections.find((c) => c.id === collectionId);
    expect(mine.item_count).toBe(2);
    // The stored order (sort_order), the id as stored (text), and the
    // quantity the update above wrote.
    expect(mine.items).toEqual([
      { api_item_id: '4151', quantity: 7 },
      { api_item_id: '453', quantity: 25 }
    ]);
    // A collection with nothing in it answers an empty list, never nothing.
    const created = await request(app)
      .post('/api/collections')
      .send({ collection_name: 'Empty on purpose' });
    const listed = await request(app).get('/api/collections');
    const empty = listed.body.collections.find((c) => c.id === created.body.collection.id);
    expect(empty.item_count).toBe(0);
    expect(empty.items).toEqual([]);
    await request(app).delete(`/api/collections/${created.body.collection.id}`);
  });

  it('rejects invalid sort_order on item update with 422', async () => {
    const res = await request(app)
      .put(`/api/collections/${collectionId}/items/${firstItemId}`)
      .send({ sort_order: 1.5 });
    expect(res.status).toBe(422);
  });

  it('rejects a reorder with a malformed array element with 422 and writes nothing (was a mid-loop 500 + partial write)', async () => {
    const res = await request(app)
      .put(`/api/collections/${collectionId}/reorder`)
      .send({
        item_orders: [
          { item_id: secondItemId, sort_order: 1 },
          null, // malformed element mid-array
          { item_id: 'not-an-int', sort_order: 3 }
        ]
      });
    expect(res.status).toBe(422);
    expect(res.body.error.status).toBe(422);

    // No partial write: the first (valid-looking) entry must NOT have applied
    const detail = await request(app).get(`/api/collections/${collectionId}`);
    const orders = {};
    for (const item of detail.body.items) orders[item.id] = item.sort_order;
    expect(orders[firstItemId]).toBe(1);
    expect(orders[secondItemId]).toBe(2);
  });

  it('rejects a reorder with a float sort_order with 422', async () => {
    const res = await request(app)
      .put(`/api/collections/${collectionId}/reorder`)
      .send({ item_orders: [{ item_id: firstItemId, sort_order: 2.5 }] });
    expect(res.status).toBe(422);
  });

  it('applies a valid reorder', async () => {
    const res = await request(app)
      .put(`/api/collections/${collectionId}/reorder`)
      .send({
        item_orders: [
          { item_id: secondItemId, sort_order: 1 },
          { item_id: firstItemId, sort_order: 2 }
        ]
      });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Items reordered successfully');

    const detail = await request(app).get(`/api/collections/${collectionId}`);
    expect(detail.body.items.map((i) => i.id)).toEqual([secondItemId, firstItemId]);
  });

  it('removes an item from a collection', async () => {
    const res = await request(app)
      .delete(`/api/collections/${collectionId}/items/${secondItemId}`);
    expect(res.status).toBe(200);

    const detail = await request(app).get(`/api/collections/${collectionId}`);
    expect(detail.body.items).toHaveLength(1);
  });

  it('deletes a collection (and its items)', async () => {
    const res = await request(app).delete(`/api/collections/${collectionId}`);
    expect(res.status).toBe(200);

    const detail = await request(app).get(`/api/collections/${collectionId}`);
    expect(detail.status).toBe(404);
  });

  it('returns 404 updating an unknown collection', async () => {
    const res = await request(app)
      .put('/api/collections/999999')
      .send({ collection_name: 'nope' });
    expect(res.status).toBe(404);
  });
});

describe('collection item api_item_id validation', () => {
  let cid;
  beforeAll(async () => {
    const res = await request(app).post('/api/collections').send({ collection_name: 'Api id test' });
    cid = res.body.collection.id;
  });

  for (const bad of [{}, [], 2.7, -5, '12abc']) {
    it(`rejects ${JSON.stringify(bad)} with 422`, async () => {
      const res = await request(app)
        .post(`/api/collections/${cid}/items`)
        .send({ item_name: 'Coal', api_item_id: bad });
      expect(res.status).toBe(422);
    });
  }
  it('rejects 0 with 422', async () => {
    const res = await request(app)
      .post(`/api/collections/${cid}/items`)
      .send({ item_name: 'Coal', api_item_id: 0 });
    expect(res.status).toBe(422);
  });
  it('accepts number and stores string', async () => {
    const res = await request(app)
      .post(`/api/collections/${cid}/items`)
      .send({ item_name: 'Coal', api_item_id: 453 });
    expect(res.status).toBe(201);
    expect(res.body.item.api_item_id).toBe('453');
  });
  it('accepts numeric string', async () => {
    const res = await request(app)
      .post(`/api/collections/${cid}/items`)
      .send({ item_name: 'Coal', api_item_id: '453' });
    expect(res.status).toBe(201);
    expect(res.body.item.api_item_id).toBe('453');
  });
});
