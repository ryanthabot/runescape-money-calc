const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');

// Frequent items are seeded by opening an item and recording the view (the
// tracking contract: the detail GET is read-only, the POST records the view).
async function seedAndList() {
  await request(app).get('/api/search/4151');
  await request(app).post('/api/frequent_items/4151/view');
  await request(app).get('/api/search/995');
  await request(app).post('/api/frequent_items/995/view');
  return request(app).get('/api/frequent_items');
}

describe('frequent items', () => {
  it('tracks viewed items', async () => {
    const res = await seedAndList();
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.items.map((i) => i.api_item_id).sort()).toEqual(['4151', '995']);
  });

  it('toggles pin on', async () => {
    const list = await request(app).get('/api/frequent_items');
    const whip = list.body.items.find((i) => i.api_item_id === '4151');

    const res = await request(app)
      .put(`/api/frequent_items/${whip.id}/pin`)
      .send({ is_pinned: true });
    expect(res.status).toBe(200);
    expect(res.body.item.is_pinned).toBe(true);
  });

  it('rejects non-boolean is_pinned with 422', async () => {
    const list = await request(app).get('/api/frequent_items');
    const whip = list.body.items.find((i) => i.api_item_id === '4151');

    const res = await request(app)
      .put(`/api/frequent_items/${whip.id}/pin`)
      .send({ is_pinned: 'yes' });
    expect(res.status).toBe(422);
    expect(res.body.error.status).toBe(422);
  });

  it('sorts pinned items first', async () => {
    const res = await request(app).get('/api/frequent_items');
    expect(res.body.items[0].api_item_id).toBe('4151');
    expect(res.body.items[0].is_pinned).toBe(true);
  });

  it('clear-unpinned keeps pinned items', async () => {
    const res = await request(app).delete('/api/frequent_items');
    expect(res.status).toBe(200);
    expect(res.body.deleted_count).toBe(1);

    const after = await request(app).get('/api/frequent_items');
    expect(after.body.count).toBe(1);
    expect(after.body.items[0].api_item_id).toBe('4151');
    expect(after.body.items[0].is_pinned).toBe(true);
  });

  it('deletes a frequent item', async () => {
    const list = await request(app).get('/api/frequent_items');
    const whip = list.body.items.find((i) => i.api_item_id === '4151');

    const res = await request(app).delete(`/api/frequent_items/${whip.id}`);
    expect(res.status).toBe(200);

    const after = await request(app).get('/api/frequent_items');
    expect(after.body.count).toBe(0);
  });

  it('returns 404 pinning an unknown id', async () => {
    const res = await request(app)
      .put('/api/frequent_items/999999/pin')
      .send({ is_pinned: true });
    expect(res.status).toBe(404);
  });
});
