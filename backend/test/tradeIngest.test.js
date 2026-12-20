const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const {
  offerDedupeKey,
  ensureTradeIngestColumns
} = require('../src/services/tradeIngest');

const OFFER = {
  api_item_id: 4151,
  direction: 'buy',
  quantity: 2,
  price_each: 1500000,
  offer_placed_at: '2026-03-01T12:00:00Z'
};

function postIngest(body) {
  return request(app).post('/api/trades/ingest').send(body);
}

async function tradeCount() {
  const res = await request(app).get('/api/trades');
  return res.body.count;
}

beforeEach(() => {
  weirdgloop.getItemMappingCached.mockReturnValue(null);
});

describe('offerDedupeKey', () => {
  it('is deterministic for the same parsed offer', () => {
    expect(offerDedupeKey(OFFER)).toBe(offerDedupeKey({ ...OFFER }));
    expect(offerDedupeKey(OFFER)).toMatch(/^offer_reader:4151:buy:2:1500000:\d+$/);
  });

  it('reduces timestamps to the instant they mean', () => {
    expect(offerDedupeKey({ ...OFFER, offer_placed_at: '2026-03-01T13:00:00+01:00' })).toBe(
      offerDedupeKey(OFFER)
    );
  });

  it('separates every parsed field', () => {
    const base = offerDedupeKey(OFFER);
    expect(offerDedupeKey({ ...OFFER, api_item_id: 4152 })).not.toBe(base);
    expect(offerDedupeKey({ ...OFFER, direction: 'sell' })).not.toBe(base);
    expect(offerDedupeKey({ ...OFFER, quantity: 3 })).not.toBe(base);
    expect(offerDedupeKey({ ...OFFER, price_each: 1500001 })).not.toBe(base);
    expect(offerDedupeKey({ ...OFFER, offer_placed_at: '2026-03-01T12:00:01Z' })).not.toBe(base);
  });

  it('rejects an unparseable offer time', () => {
    expect(() => offerDedupeKey({ ...OFFER, offer_placed_at: 'junk' })).toThrow(TypeError);
  });
});

describe('POST /api/trades/ingest', () => {
  it('logs a parsed offer with the source marker and its dedupe key', async () => {
    const res = await postIngest(OFFER);
    expect(res.status).toBe(201);
    expect(res.body.duplicate).toBe(false);
    expect(res.body.trade.source).toBe('offer_reader');
    expect(res.body.trade.dedupe_key).toBe(offerDedupeKey(OFFER));
    expect(res.body.trade.api_item_id).toBe('4151');
    expect(res.body.trade.direction).toBe('buy');
    expect(res.body.trade.quantity).toBe(2);
    expect(res.body.trade.price_each).toBe(1500000);
    // Canonical spelling of the instant, not the request's own string.
    expect(res.body.trade.traded_at).toBe('2026-03-01T12:00:00.000Z');
  });

  it('answers the existing row on a re-read and never double-counts', async () => {
    const first = await postIngest(OFFER);
    const before = await tradeCount();

    const second = await postIngest(OFFER);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.trade.id).toBe(first.body.trade.id);
    expect(await tradeCount()).toBe(before);
  });

  it('dedupes two spellings of the same offer instant', async () => {
    const first = await postIngest({ ...OFFER, offer_placed_at: '2026-04-01T00:00:00Z' });
    const second = await postIngest({ ...OFFER, offer_placed_at: '2026-04-01T02:00:00+02:00' });
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.trade.id).toBe(first.body.trade.id);
  });

  it('logs distinct offers separately', async () => {
    const variants = [
      { ...OFFER, offer_placed_at: '2026-05-01T00:00:00Z' },
      { ...OFFER, offer_placed_at: '2026-05-01T00:00:00Z', price_each: 1400000 },
      { ...OFFER, offer_placed_at: '2026-05-01T00:00:00Z', quantity: 5 },
      { ...OFFER, offer_placed_at: '2026-05-01T00:00:00Z', direction: 'sell' },
      { ...OFFER, offer_placed_at: '2026-05-01T00:00:00Z', api_item_id: 453 },
      { ...OFFER, offer_placed_at: '2026-05-01T00:00:01Z' }
    ];
    const ids = new Set();
    for (const variant of variants) {
      const res = await postIngest(variant);
      expect(res.status).toBe(201);
      ids.add(res.body.trade.id);
    }
    expect(ids.size).toBe(variants.length);
  });

  it('keeps hand-entered trades out of the partial unique index', async () => {
    const post = () =>
      request(app).post('/api/trades').send({
        item_name: 'Coal',
        api_item_id: 453,
        direction: 'buy',
        quantity: 1,
        price_each: 100
      });
    const first = await post();
    const second = await post();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.trade.dedupe_key).toBeNull();
    expect(second.body.trade.dedupe_key).toBeNull();
  });

  it('lets the database reject a second row with the same key', () => {
    const db = require('../src/models/database').getDatabase();
    ensureTradeIngestColumns(db);
    const key = offerDedupeKey({ ...OFFER, offer_placed_at: '2026-06-01T00:00:00Z' });
    const insert = (dedupeKey) =>
      require('../src/models/database').run(
        `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, source, dedupe_key)
         VALUES ('x', '4151', 'buy', 1, 1, '2026-06-01T00:00:00Z', 'offer_reader', ?)`,
        [dedupeKey]
      );
    insert(key);
    expect(() => insert(key)).toThrow(/UNIQUE/);
    // NULL keys stay unconstrained.
    expect(() => insert(null)).not.toThrow();
    expect(() => insert(null)).not.toThrow();
  });

  it('re-runs the idempotent column step without error', () => {
    const db = require('../src/models/database').getDatabase();
    expect(() => {
      ensureTradeIngestColumns(db);
      ensureTradeIngestColumns(db);
    }).not.toThrow();
    const columns = db.pragma('table_info(trades)').map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(['source', 'dedupe_key']));
  });

  it('resolves a display name: explicit, then the warm catalogue, then the id', async () => {
    const explicit = await postIngest({ ...OFFER, offer_placed_at: '2026-07-01T00:00:00Z', item_name: 'My whip' });
    expect(explicit.body.trade.item_name).toBe('My whip');

    weirdgloop.getItemMappingCached.mockReturnValue(weirdgloop.FIXTURE_ITEMS);
    const cached = await postIngest({ ...OFFER, offer_placed_at: '2026-07-01T00:00:01Z' });
    expect(cached.body.trade.item_name).toBe('Abyssal whip');

    weirdgloop.getItemMappingCached.mockReturnValue(null);
    const unknown = await postIngest({ ...OFFER, api_item_id: 999999, offer_placed_at: '2026-07-01T00:00:02Z' });
    expect(unknown.body.trade.item_name).toBe('999999');
  });

  it('never starts an upstream fetch while ingesting', async () => {
    await postIngest({ ...OFFER, offer_placed_at: '2026-08-01T00:00:00Z' });
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
  });

  it('leaves the existing list shape unchanged', async () => {
    await postIngest({ ...OFFER, offer_placed_at: '2026-09-01T00:00:00Z' });
    const res = await request(app).get('/api/trades');
    expect(res.status).toBe(200);
    expect(res.body.trades[0]).not.toHaveProperty('source');
    expect(res.body.trades[0]).not.toHaveProperty('dedupe_key');
  });

  describe('validation', () => {
    it.each([
      ['api_item_id', 400, { ...OFFER, api_item_id: undefined }],
      ['price_each', 400, { ...OFFER, price_each: undefined }],
      ['offer_placed_at', 400, { ...OFFER, offer_placed_at: undefined }]
    ])('rejects a missing %s with %i', async (_field, status, body) => {
      const res = await postIngest(body);
      expect(res.status).toBe(status);
    });

    it.each([
      ['api_item_id', { ...OFFER, api_item_id: 'abc' }],
      ['direction', { ...OFFER, direction: 'hold' }],
      ['quantity', { ...OFFER, quantity: 0 }],
      ['price_each', { ...OFFER, price_each: 1.5 }],
      ['offer_placed_at', { ...OFFER, offer_placed_at: 'junk' }]
    ])('rejects a bad %s with 422 and writes nothing', async (field, body) => {
      const before = await tradeCount();
      const res = await postIngest(body);
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(new RegExp(field));
      expect(await tradeCount()).toBe(before);
    });
  });
});
