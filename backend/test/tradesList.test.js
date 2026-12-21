const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');

// Insert straight into the table: these tests are about the read side, and
// one row per request would only slow them down.
function addTrade(itemId, tradedAt, name = 'Test item') {
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES (?, ?, 'buy', 1, 100, ?)`,
    [name, String(itemId), tradedAt]
  );
}

// 55 rows for the default-page bound, 4 for slicing, 3 for the date range.
for (let i = 0; i < 55; i++) {
  addTrade(1001, `2025-01-01T00:${String(i).padStart(2, '0')}:00Z`);
}
addTrade(3003, '2026-04-01T10:00:00Z');
addTrade(3003, '2026-04-02T10:00:00Z');
addTrade(3003, '2026-04-03T10:00:00Z');
addTrade(3003, '2026-04-04T10:00:00Z');
addTrade(2002, '2026-02-01T10:00:00Z');
addTrade(2002, '2026-02-15T10:00:00Z');
addTrade(2002, '2026-03-01T10:00:00Z');

const TOTAL = 62;

describe('GET /api/trades pagination', () => {
  it('returns one bounded page and the matching total by default', async () => {
    const res = await request(app).get('/api/trades');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(TOTAL);
    expect(res.body.trades).toHaveLength(50);
    // Newest first.
    expect(res.body.trades[0].api_item_id).toBe('3003');
    expect(res.body.trades[0].traded_at).toBe('2026-04-04T10:00:00Z');
  });

  it('slices the page with limit and offset while count stays the total', async () => {
    const res = await request(app).get('/api/trades?api_item_id=3003&limit=2&offset=2');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(4);
    expect(res.body.trades.map((t) => t.traded_at)).toEqual([
      '2026-04-02T10:00:00Z',
      '2026-04-01T10:00:00Z'
    ]);
  });

  it('caps limit at 200', async () => {
    const res = await request(app).get('/api/trades?limit=200');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(TOTAL);
    expect(res.body.trades).toHaveLength(TOTAL);
  });

  it.each([
    ['limit=0', /limit/],
    ['limit=201', /limit/],
    ['limit=abc', /limit/],
    ['limit=1.5', /limit/],
    ['offset=-1', /offset/],
    ['offset=abc', /offset/],
    ['limit=1&limit=2', /limit/]
  ])('rejects %s with 422', async (query, field) => {
    const res = await request(app).get(`/api/trades?${query}`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(field);
  });
});

describe('GET /api/trades filters', () => {
  it('filters by api_item_id exactly', async () => {
    const res = await request(app).get('/api/trades?api_item_id=2002');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(3);
    expect(res.body.trades).toHaveLength(3);
    expect(res.body.trades.every((t) => t.api_item_id === '2002')).toBe(true);
  });

  it('returns an empty page for an item with no trades', async () => {
    const res = await request(app).get('/api/trades?api_item_id=999999');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 0, trades: [], non_iso_count: 0 });
  });

  it('rejects an empty or repeated api_item_id with 422', async () => {
    for (const query of ['api_item_id=', 'api_item_id=1&api_item_id=2']) {
      const res = await request(app).get(`/api/trades?${query}`);
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/api_item_id/);
    }
  });

  it('filters an inclusive from/to range', async () => {
    const res = await request(app).get('/api/trades?api_item_id=2002&from=2026-02-01&to=2026-02-28');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.trades.map((t) => t.traded_at)).toEqual([
      '2026-02-15T10:00:00Z',
      '2026-02-01T10:00:00Z'
    ]);
  });

  it('treats a date-only to as the whole day', async () => {
    const res = await request(app).get('/api/trades?api_item_id=2002&to=2026-02-15');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.trades.map((t) => t.traded_at)).toContain('2026-02-15T10:00:00Z');
  });

  it('keeps a full-timestamp to exact', async () => {
    const res = await request(app).get('/api/trades?api_item_id=2002&to=2026-02-15T10:00:00Z');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
  });

  it('combines from with the item filter', async () => {
    const res = await request(app).get('/api/trades?api_item_id=2002&from=2026-02-15T10:00:01Z');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.trades[0].traded_at).toBe('2026-03-01T10:00:00Z');
  });

  it('pages a date-filtered set with limit and offset', async () => {
    const res = await request(app).get(
      '/api/trades?api_item_id=2002&from=2026-02-01&to=2026-03-01&limit=1&offset=1'
    );
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(3);
    expect(res.body.trades.map((t) => t.traded_at)).toEqual(['2026-02-15T10:00:00Z']);
  });

  it('rejects repeated from values with 422', async () => {
    const res = await request(app).get('/api/trades?from=2026-01-01&from=2026-02-01');
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/from/);
  });
});

// Legacy rows written before the id was canonicalized stay exactly as stored
// ('0453'); the filter compares canonical forms, it never rewrites the data.
describe('GET /api/trades api_item_id spelling', () => {
  let countBefore;

  beforeAll(async () => {
    const res = await request(app).get('/api/trades?limit=200');
    countBefore = res.body.count;
    addTrade('0453', '2026-05-01T10:00:00Z', 'Zero-padded legacy');
    addTrade('453', '2026-05-02T10:00:00Z', 'Plain');
    addTrade('abc', '2026-05-03T10:00:00Z', 'Non-numeric');
  });

  it('matches a legacy leading-zero row under the plain spelling', async () => {
    const res = await request(app).get('/api/trades?api_item_id=453');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.trades.map((t) => t.item_name).sort()).toEqual(['Plain', 'Zero-padded legacy']);
  });

  it('matches the same rows under the leading-zero spelling of the filter', async () => {
    const res = await request(app).get('/api/trades?api_item_id=0453');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.trades.map((t) => t.item_name).sort()).toEqual(['Plain', 'Zero-padded legacy']);
  });

  it('matches a non-numeric id exactly, never its leading-zero spelling', async () => {
    const exact = await request(app).get('/api/trades?api_item_id=abc');
    expect(exact.status).toBe(200);
    expect(exact.body.count).toBe(1);
    expect(exact.body.trades[0].item_name).toBe('Non-numeric');

    const padded = await request(app).get('/api/trades?api_item_id=0abc');
    expect(padded.status).toBe(200);
    expect(padded.body.count).toBe(0);
  });

  it('leaves the unfiltered list serving every row', async () => {
    const res = await request(app).get('/api/trades?limit=200');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(countBefore + 3);
    expect(res.body.trades.map((t) => t.item_name)).toEqual(
      expect.arrayContaining(['Zero-padded legacy', 'Plain', 'Non-numeric'])
    );
  });
});

describe('api_item_id writes are canonical', () => {
  it('stores the canonical spelling on create', async () => {
    const res = await request(app)
      .post('/api/trades')
      .send({ item_name: 'Coal', api_item_id: '000453', direction: 'buy', price_each: 100 });
    expect(res.status).toBe(201);
    expect(res.body.trade.api_item_id).toBe('453');
  });

  it('stores the canonical spelling on update', async () => {
    const created = await request(app)
      .post('/api/trades')
      .send({ item_name: 'Coal', api_item_id: 1, direction: 'buy', price_each: 100 });
    const res = await request(app)
      .put(`/api/trades/${created.body.trade.id}`)
      .send({ api_item_id: '000453' });
    expect(res.status).toBe(200);
    expect(res.body.trade.api_item_id).toBe('453');
  });
});
