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

  it('does not write frequent_items (the view is recorded by the view endpoint)', async () => {
    const before = await request(app).get('/api/frequent_items');
    await request(app).get('/api/search/4151');
    const after = await request(app).get('/api/frequent_items');
    expect(after.body.count).toBe(before.body.count);
  });
});
