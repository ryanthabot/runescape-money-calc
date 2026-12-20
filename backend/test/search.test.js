const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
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

describe('GET /api/search', () => {
  it('returns 400 when query is missing', async () => {
    const res = await request(app).get('/api/search');
    expect(res.status).toBe(400);
    expect(res.body.error.status).toBe(400);
  });

  it('returns 400 when query is only whitespace', async () => {
    const res = await request(app).get('/api/search').query({ query: '   ' });
    expect(res.status).toBe(400);
    expect(res.body.error.status).toBe(400);
  });

  it('returns 400 when query is a repeated param (array)', async () => {
    const res = await request(app).get('/api/search?query=whip&query=coal');
    expect(res.status).toBe(400);
  });

  it('returns mapped items with dump prices', async () => {
    const res = await request(app).get('/api/search').query({ query: 'whip' });
    expect(res.status).toBe(200);
    expect(res.body.query).toBe('whip');
    expect(res.body.count).toBe(1);

    const item = res.body.items[0];
    expect(item.id).toBe(4151);
    expect(item.name).toBe('Abyssal whip');
    expect(item.description).toBe('A weapon from the abyss.');
    expect(item.members).toBe(true);
    expect(item.current.price).toBe(1523456); // dump price
    expect(item.current.trend).toBe('neutral');
    expect(item.highAlch).toBe(72000);
    expect(item.lowAlch).toBe(48000);
    expect(item.buyLimit).toBe(4);
    expect(item.volume).toBe(1234);
    expect(item.wiki_url).toBe('https://runescape.wiki/w/Abyssal%20whip');
  });

  it('is case-insensitive', async () => {
    const res = await request(app).get('/api/search').query({ query: 'WHIP' });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
  });

  it('returns {count: 0} for nonsense queries', async () => {
    const res = await request(app).get('/api/search').query({ query: 'zzzznope' });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(0);
    expect(res.body.items).toEqual([]);
  });

  it('caps results at 50', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      id: 100000 + i,
      name: `Test rune blade ${i}`,
      examine: 'fixture',
      members: true,
      icon: null,
      highalch: 1,
      lowalch: 0,
      limit: 5,
      value: 10,
      price: 10 + i,
      volume: 1
    }));
    weirdgloop.getItemMapping.mockResolvedValueOnce(many);

    const res = await request(app).get('/api/search').query({ query: 'test rune' });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(50);
    expect(res.body.items).toHaveLength(50);
  });

  it('does NOT create frequent items (search is read-only)', async () => {
    await request(app).get('/api/search').query({ query: 'rune' }); // multiple results

    const res = await request(app).get('/api/frequent_items');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(0);
  });
});

describe('GET /api/search exchange_status labelling', () => {
  beforeEach(seedExchangeStatuses);

  it('a removed item carries its status, stated reason and sweep age', async () => {
    const res = await request(app).get('/api/search').query({ query: 'whip' });
    expect(res.status).toBe(200);
    expect(res.body.items[0].exchange_status).toEqual({
      status: 'removed',
      reason: `absent from Jagex's catalogue walk of ${SWEEP_AT}`,
      sweep_at: SWEEP_AT
    });
  });

  it("an active item carries status 'active' with a null reason", async () => {
    const res = await request(app).get('/api/search').query({ query: 'rune sword' });
    expect(res.status).toBe(200);
    expect(res.body.items[0].id).toBe(1342);
    expect(res.body.items[0].exchange_status).toEqual({
      status: 'active',
      reason: null,
      sweep_at: SWEEP_AT
    });
  });

  it('an item no successful sweep ever covered answers null — never a guess', async () => {
    const res = await request(app).get('/api/search').query({ query: 'coins' });
    expect(res.status).toBe(200);
    expect(res.body.items[0].id).toBe(995);
    expect(res.body.items[0].exchange_status).toBeNull();
  });

  it('every listed item carries the field (additive, no shape change otherwise)', async () => {
    const res = await request(app).get('/api/search').query({ query: 'rune' });
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(1);
    for (const item of res.body.items) {
      expect(item).toHaveProperty('exchange_status');
    }
  });
});
