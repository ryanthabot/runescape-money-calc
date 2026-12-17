const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');

describe('GET /api/search/:itemId', () => {
  it('returns item detail with live latest price and history', async () => {
    const res = await request(app).get('/api/search/4151');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(4151);
    expect(res.body.name).toBe('Abyssal whip');
    expect(res.body.current.price).toBe(1600000); // /latest preferred over dump 1523456
    expect(res.body.highAlch).toBe(72000);
    expect(res.body.buyLimit).toBe(4);
    expect(res.body.wiki_url).toBe('https://runescape.wiki/w/Abyssal%20whip');
    expect(Array.isArray(res.body.priceHistory)).toBe(true);
    expect(res.body.priceHistory).toHaveLength(3);
  });

  it('falls back to the dump price when no latest price exists', async () => {
    const res = await request(app).get('/api/search/995');
    expect(res.status).toBe(200);
    expect(res.body.current.price).toBe(1);
  });

  it('returns 404 for an unknown numeric id', async () => {
    const res = await request(app).get('/api/search/999999');
    expect(res.status).toBe(404);
    expect(res.body.error.status).toBe(404);
  });

  it('returns 404 for a non-numeric id', async () => {
    const res = await request(app).get('/api/search/abc');
    expect(res.status).toBe(404);
  });

  it('upserts frequent_items for the viewed item and increments on repeat views', async () => {
    await request(app).get('/api/search/4151');
    await request(app).get('/api/search/4151');

    const res = await request(app).get('/api/frequent_items');
    expect(res.status).toBe(200);
    // 4151 (viewed three times) + 995 (viewed once by the dump-fallback test)
    expect(res.body.count).toBe(2);

    const entry = res.body.items.find((i) => i.api_item_id === '4151');
    expect(entry).toBeDefined();
    expect(entry.item_name).toBe('Abyssal whip');
    expect(entry.search_count).toBe(3); // one view from the first test + two here
    expect(entry.is_pinned).toBe(false);
  });

  it('does not reset pin state when re-viewing an item', async () => {
    const list1 = await request(app).get('/api/frequent_items');
    const entry = list1.body.items.find((i) => i.api_item_id === '4151');

    await request(app).put(`/api/frequent_items/${entry.id}/pin`).send({ is_pinned: true });
    await request(app).get('/api/search/4151');

    const list2 = await request(app).get('/api/frequent_items');
    const updated = list2.body.items.find((i) => i.api_item_id === '4151');
    expect(updated.is_pinned).toBe(true);
    expect(updated.search_count).toBe(entry.search_count + 1);
  });
});
