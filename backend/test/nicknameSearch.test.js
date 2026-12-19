const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');

const GODSWORD = {
  id: 11698,
  name: 'Saradomin godsword',
  examine: 'A gracious, heavy sword.',
  members: true,
  icon: null,
  highalch: 750000,
  lowalch: 500000,
  limit: 10,
  value: 1250000,
  price: 1963476,
  volume: 63
};

const search = (query) => request(app).get('/api/search').query({ query });
const searchAll = (query) => request(app).get('/api/search/all').query({ query });

describe('GET /api/search nickname resolution', () => {
  it('answers an exact community nickname first and marks matched_by', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce([...weirdgloop.FIXTURE_ITEMS, GODSWORD]);

    const res = await search('sgs');
    expect(res.status).toBe(200);
    expect(res.body.items[0].name).toBe('Saradomin godsword');
    expect(res.body.items[0].matched_by).toBe('nickname');
  });

  it('matches a nickname case-insensitively', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce([...weirdgloop.FIXTURE_ITEMS, GODSWORD]);

    const res = await search('SGS');
    expect(res.status).toBe(200);
    expect(res.body.items[0].name).toBe('Saradomin godsword');
    expect(res.body.items[0].matched_by).toBe('nickname');
  });

  it('answers the shipped whip nickname before the name matches', async () => {
    const res = await search('whip');
    expect(res.status).toBe(200);
    expect(res.body.items[0].name).toBe('Abyssal whip');
    expect(res.body.items[0].matched_by).toBe('nickname');
  });

  it('accepts q as the query parameter', async () => {
    const res = await request(app).get('/api/search').query({ q: 'whip' });
    expect(res.status).toBe(200);
    expect(res.body.query).toBe('whip');
    expect(res.body.items[0].name).toBe('Abyssal whip');
  });

  it('makes a nickname added at runtime searchable immediately', async () => {
    const created = await request(app)
      .post('/api/nicknames')
      .send({ api_item_id: 4151, nickname: 'whipster' });
    expect(created.status).toBe(201);

    const res = await search('whipster');
    expect(res.status).toBe(200);
    expect(res.body.items[0].id).toBe(4151);
    expect(res.body.items[0].matched_by).toBe('nickname');
  });

  it('makes no extra upstream call for a nickname search', async () => {
    weirdgloop.getItemMapping.mockClear();

    const res = await search('whip');
    expect(res.status).toBe(200);
    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
  });

  it('resolves nicknames in the Ctrl+K palette too', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce([...weirdgloop.FIXTURE_ITEMS, GODSWORD]);

    const res = await searchAll('sgs');
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toEqual(
      expect.objectContaining({ name: 'Saradomin godsword', matched_by: 'nickname' })
    );
  });
});
