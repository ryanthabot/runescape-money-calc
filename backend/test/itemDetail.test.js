const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { getDatabase } = require('../src/models/database');

const SWEEP_AT = '2026-12-19T00:00:00.000Z';

function seedExchangeStatuses() {
  const db = getDatabase();
  db.exec('DELETE FROM item_exchange_status;');
  const insert = db.prepare(
    'INSERT INTO item_exchange_status (item_id, status, reason, sweep_at) VALUES (?, ?, ?, ?)'
  );
  insert.run(4151, 'removed', `absent from Jagex's catalogue walk of ${SWEEP_AT}`, SWEEP_AT);
  insert.run(1342, 'active', null, SWEEP_AT);
}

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

describe('GET /api/search/:itemId exchange_status labelling', () => {
  beforeEach(seedExchangeStatuses);

  it('a removed item carries its status, stated reason and sweep age', async () => {
    const res = await request(app).get('/api/search/4151');
    expect(res.status).toBe(200);
    expect(res.body.exchange_status).toEqual({
      status: 'removed',
      reason: `absent from Jagex's catalogue walk of ${SWEEP_AT}`,
      sweep_at: SWEEP_AT
    });
  });

  it("an active item carries status 'active'; an uncovered item answers null", async () => {
    const active = await request(app).get('/api/search/1342');
    expect(active.body.exchange_status).toEqual({
      status: 'active',
      reason: null,
      sweep_at: SWEEP_AT
    });

    const uncovered = await request(app).get('/api/search/995');
    expect(uncovered.body.exchange_status).toBeNull();
  });
});
