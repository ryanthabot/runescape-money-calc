const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { offerDedupeKey } = require('../src/services/tradeIngest');

async function postTrade(body) {
  return request(app).post('/api/trades').send(body);
}

async function tradeCount() {
  const res = await request(app).get('/api/trades');
  return res.body.count;
}

// Regression suite for issue #384. parseTradedAt guarded traded_at with
// Date.parse alone, whose host-locale parsing accepts 'December 19, 2026' and
// ambiguous '01/02/2026'. SQLite's date() reads neither, so a row stored with
// such a spelling fell silently out of every from/to filter, and the
// offer-reader ingest accepted locale-dependent spellings into a dedupe key
// that must be deterministic. The grammar is strict ISO-8601 at every call
// site: POST/PUT traded_at, the list's and export's from/to, ingest's
// offer_placed_at, and offerDedupeKey's own guard.
describe('POST /api/trades traded_at grammar', () => {
  const base = { item_name: 'Coal', api_item_id: 38401, direction: 'buy', price_each: 100 };

  it.each([
    'December 19, 2026',
    '01/02/2026',
    '19 December 2026',
    'Dec 19, 2026',
    '2026/12/19',
    '2026-12-19 14:30:00', // space separator: not ISO-8601
    '2026-12-19T14:30', // minute precision: seconds are required
    '2026-02-30', // V8 rolls this to March 2; it is not an ISO date
    '2026-02-29', // 2026 is not a leap year
    '2100-02-29', // century years leap only every 400
    '2026-13-01',
    '2026-01-32',
    '2026-01-01T24:00:00Z', // V8 rolls hour 24 to the next day
    '2026-12-19T14:60:00Z',
    '2026-12-19T14:30:60Z',
    '2026-12-19T14:30:00+24:00'
  ])('rejects %j with 422', async (bad) => {
    const res = await postTrade({ ...base, traded_at: bad });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe('traded_at must be an ISO-8601 date or date-time');
  });

  it.each([
    ['2026-12-19', '2026-12-19'],
    ['2026-12-19T14:30:00Z', '2026-12-19T14:30:00Z'],
    ['2026-12-19T14:30:00+01:00', '2026-12-19T14:30:00+01:00'],
    ['2026-12-19T14:30:00.123Z', '2026-12-19T14:30:00.123Z'],
    ['2026-12-19T14:30:00', '2026-12-19T14:30:00'],
    ['2028-02-29', '2028-02-29']
  ])('accepts %j and stores it verbatim', async (good, stored) => {
    const res = await postTrade({ ...base, traded_at: good });
    expect(res.status).toBe(201);
    expect(res.body.trade.traded_at).toBe(stored);
  });
});

describe('PUT /api/trades/:id traded_at grammar', () => {
  async function create() {
    const res = await postTrade({
      item_name: 'Coal',
      api_item_id: 38402,
      direction: 'buy',
      price_each: 100,
      traded_at: '2026-01-01T00:00:00Z'
    });
    return res.body.trade.id;
  }

  it('rejects a loose spelling with 422 and leaves the row unchanged', async () => {
    const id = await create();
    const res = await request(app).put(`/api/trades/${id}`).send({ traded_at: 'December 19, 2026' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe('traded_at must be an ISO-8601 date or date-time');
    const after = await request(app).get('/api/trades?api_item_id=38402');
    expect(after.body.trades[0].traded_at).toBe('2026-01-01T00:00:00Z');
  });

  it('accepts an ISO spelling', async () => {
    const id = await create();
    const res = await request(app).put(`/api/trades/${id}`).send({ traded_at: '2026-07-04T09:00:00Z' });
    expect(res.status).toBe(200);
    expect(res.body.trade.traded_at).toBe('2026-07-04T09:00:00Z');
  });
});

describe('GET /api/trades from/to grammar', () => {
  it.each([
    ['from', 'December 19, 2026'],
    ['to', '01/02/2026'],
    ['to', '2026-02-30'],
    ['from', '2026-13-01']
  ])('rejects %s=%j with 422', async (param, bad) => {
    const res = await request(app).get(`/api/trades?${param}=${encodeURIComponent(bad)}`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe(`${param} must be an ISO-8601 date or date-time`);
  });

  it('still filters ISO rows over an inclusive date range', async () => {
    for (const tradedAt of ['2026-02-01T10:00:00Z', '2026-02-15T10:00:00Z', '2026-03-01T10:00:00Z']) {
      const res = await postTrade({ item_name: 'Coal', api_item_id: 38403, direction: 'buy', price_each: 100, traded_at: tradedAt });
      expect(res.status).toBe(201);
    }
    const res = await request(app).get('/api/trades?api_item_id=38403&from=2026-02-01&to=2026-02-28');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.trades.map((t) => t.traded_at)).toEqual(['2026-02-15T10:00:00Z', '2026-02-01T10:00:00Z']);
  });
});

describe('GET /api/trades/export.csv from/to grammar', () => {
  it.each([
    ['from', 'December 19, 2026'],
    ['to', '01/02/2026']
  ])('rejects %s=%j with 422', async (param, bad) => {
    const res = await request(app).get(`/api/trades/export.csv?${param}=${encodeURIComponent(bad)}`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe(`${param} must be an ISO-8601 date or date-time`);
  });
});

describe('ISO rows stay visible through the filters they must survive', () => {
  it('a date-only range finds the row in both the list and the export', async () => {
    const created = await postTrade({ item_name: 'Coal', api_item_id: 38404, direction: 'buy', price_each: 100, traded_at: '2026-12-19T14:30:00Z' });
    expect(created.status).toBe(201);

    const list = await request(app).get('/api/trades?api_item_id=38404&from=2026-12-19&to=2026-12-19');
    expect(list.status).toBe(200);
    expect(list.body.count).toBe(1);
    expect(list.body.trades[0].id).toBe(created.body.trade.id);

    const csv = await request(app).get('/api/trades/export.csv?api_item_id=38404&from=2026-12-19&to=2026-12-19');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('2026-12-19T14:30:00Z');
  });

  it('a non-ISO spelling never enters the table to fall out later', async () => {
    const res = await postTrade({ item_name: 'Coal', api_item_id: 38405, direction: 'buy', price_each: 100, traded_at: 'December 19, 2026' });
    expect(res.status).toBe(422);
    const list = await request(app).get('/api/trades?api_item_id=38405&from=2026-12-01&to=2026-12-31');
    expect(list.body.count).toBe(0);
  });
});

describe('POST /api/trades/ingest offer_placed_at grammar', () => {
  const OFFER = { api_item_id: 4151, direction: 'buy', quantity: 2, price_each: 1500000 };

  function postIngest(body) {
    return request(app).post('/api/trades/ingest').send(body);
  }

  it.each(['December 19, 2026', '01/02/2026', '2026-02-30', '2026-12-19 14:30:00'])(
    'rejects %j with 422 and writes nothing',
    async (bad) => {
      const before = await tradeCount();
      const res = await postIngest({ ...OFFER, offer_placed_at: bad });
      expect(res.status).toBe(422);
      expect(res.body.error.message).toBe('offer_placed_at must be an ISO-8601 date or date-time');
      expect(await tradeCount()).toBe(before);
    }
  );

  it('still records an ISO offer and normalizes the instant to UTC', async () => {
    const res = await postIngest({ ...OFFER, offer_placed_at: '2026-03-01T13:00:00+01:00' });
    expect(res.status).toBe(201);
    expect(res.body.trade.traded_at).toBe('2026-03-01T12:00:00.000Z');
  });
});

describe('offerDedupeKey grammar guard', () => {
  const KEY_OFFER = {
    api_item_id: 4151,
    direction: 'buy',
    quantity: 2,
    price_each: 1500000,
    offer_placed_at: '2026-03-01T12:00:00Z'
  };

  it.each(['December 19, 2026', '01/02/2026', '2026-02-30', 'junk', 1797656400000, null, undefined])(
    'throws a TypeError on %j',
    (bad) => {
      expect(() => offerDedupeKey({ ...KEY_OFFER, offer_placed_at: bad })).toThrow(TypeError);
    }
  );

  it('still reduces equivalent ISO spellings to one key', () => {
    expect(offerDedupeKey({ ...KEY_OFFER, offer_placed_at: '2026-03-01T13:00:00+01:00' })).toBe(
      offerDedupeKey(KEY_OFFER)
    );
  });

  it('accepts date-only and offset-less ISO spellings', () => {
    expect(offerDedupeKey({ ...KEY_OFFER, offer_placed_at: '2026-03-01' })).toMatch(/^offer_reader:/);
    expect(offerDedupeKey({ ...KEY_OFFER, offer_placed_at: '2026-03-01T12:00:00' })).toMatch(/^offer_reader:/);
  });
});
