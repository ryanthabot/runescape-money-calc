const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run } = require('../src/models/database');

async function postTrade(body) {
  return request(app).post('/api/trades').send(body);
}

describe('GET /api/portfolio', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  });

  it('computes mixed buys and sells to exact numbers', async () => {
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 200, traded_at: '2026-01-02T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-03T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '453');
    expect(pos.quantity_held).toBe(15);
    expect(pos.average_cost_basis).toBe(150);
    expect(pos.realized_pnl).toBe(1500 - 30 - 750);
    expect(pos.price).toBe(167);
    expect(pos.unrealized_value).toBe(15 * 167);
    expect(pos.unrealized_pnl).toBe(15 * 167 - 15 * 150);
    expect(pos.prices_known).toBe(true);
    expect(res.body.totals.invested).toBe(15 * 150);
    expect(res.body.totals.realized).toBe(1500 - 30 - 750);
    expect(res.body.totals.unrealized).toBe(15 * 167 - 15 * 150);
    expect(res.body.totals.net_worth).toBe((1500 - 30 - 750) + (15 * 167 - 15 * 150));
  });

  it('deducts tax on a taxable sale and none on an exempt (bond) sale', async () => {
    // The exemption resolves through the item id (#1001), so the bond needs a
    // catalogue identity of its own: a stored 'Bond' name on a non-bond id is
    // taxed by that id's catalogue name.
    const bondItem = { id: 13131, name: 'Bond', examine: '', members: false, icon: null, highalch: null, lowalch: null, limit: null, value: 1_000_000, price: 1_000_000, volume: null };
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS, bondItem]);

    // taxable
    await postTrade({ item_name: 'Coal', api_item_id: 1342, direction: 'buy', quantity: 5, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 1342, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-02T00:00:00Z' });

    // exempt bond, same price and cost, different item id
    await postTrade({ item_name: 'Bond', api_item_id: 13131, direction: 'buy', quantity: 5, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Bond', api_item_id: 13131, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const coal = res.body.positions.find((p) => p.api_item_id === '1342');
    const bond = res.body.positions.find((p) => p.api_item_id === '13131');
    expect(coal.realized_pnl).toBe(970);
    expect(bond.realized_pnl).toBe(1000);
    expect(bond.realized_pnl - coal.realized_pnl).toBe(30);
  });

  it('unknown price answers prices_known false with null figures', async () => {
    await postTrade({ item_name: 'Unpriced relic', api_item_id: 901, direction: 'buy', quantity: 2, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '901');
    expect(pos.prices_known).toBe(false);
    expect(pos.price).toBeNull();
    expect(pos.unrealized_value).toBeNull();
    expect(pos.unrealized_pnl).toBeNull();
    expect(pos.break_even_price).toBeNull();
  });

  it('serves the stored positions with unknown prices when the catalogue read rejects (no 502) (#1165)', async () => {
    run('DELETE FROM trades', []);
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });

    // Cold catalogue outage: the real service's cold-failure error, nothing
    // speaks a price, and no catalogue was ever fetched this process. The
    // stored trades are the whole portfolio here, so the route must serve
    // them with unknown prices (#1165), not a 502.
    const outage = Object.assign(
      new Error('Item data unavailable (upstream failed recently)'),
      { status: 502 }
    );
    weirdgloop.getItemMapping.mockRejectedValue(outage);
    weirdgloop.getLatestPrices.mockClear();
    weirdgloop.getLatestTimestamps.mockClear();
    weirdgloop.getCatalogueFetchedAt.mockReturnValueOnce(null);

    const res = await request(app).get('/api/portfolio');
    expect(res.status).toBe(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '453');
    // The stored row is served under its stored name with the whole
    // trade-derived half intact; only the priced side is unknown.
    expect(pos.item_name).toBe('Coal');
    expect(pos.quantity_held).toBe(10);
    expect(pos.average_cost_basis).toBe(100);
    expect(pos.cost_basis).toBe(1000);
    expect(pos.realized_pnl).toBe(0);
    expect(pos.current_price).toEqual({ value: null, kind: 'unknown', fetched_at: null, age_seconds: null });
    expect(pos.prices_known).toBe(false);
    expect(pos.price).toBeNull();
    expect(pos.unrealized_value).toBeNull();
    expect(pos.unrealized_pnl).toBeNull();
    expect(pos.break_even_price).toBeNull();
    expect(res.body.totals).toEqual({ invested: 1000, realized: 0, unrealized: 0, net_worth: 0 });
    // With the mapping read failed, every quote would be discarded at the
    // unknown-price branch — it precedes the live-quote branch — so the
    // snapshot must skip the /latest fetch and its timestamps read instead of
    // waiting out their request timeout over prices it throws away (#1197).
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestTimestamps).not.toHaveBeenCalled();
    // No held position was priced, so nothing named a guide price: the
    // summary reads the honest unknown (GET /api/prices' shape for one),
    // never 'guide price (daily)' over a catalogue nothing could read (#1197).
    expect(res.body.price).toEqual({ kind: 'unknown', fetched_at: null, age_seconds: null });
  });

  it('names no source for an empty book: the summary reads unknown with null/null (#1197)', async () => {
    run('DELETE FROM trades', []);
    const res = await request(app).get('/api/portfolio').expect(200);
    expect(res.body.positions).toEqual([]);
    // No held position, so nothing priced anything: 'guide price (daily)'
    // with the catalogue's instant would claim a source the answer never
    // used. The honest summary is the unknown shape (#1197).
    expect(res.body.price).toEqual({ kind: 'unknown', fetched_at: null, age_seconds: null });
  });

  it('uses catalogue prices when the /latest read rejects — a warm catalogue still prices (no 502) (#1165)', async () => {
    run('DELETE FROM trades', []);
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });

    // getLatestPrices never rejects in the real service — its failures mean
    // "use catalogue prices" — so a failed /latest read is no quotes: the
    // snapshot serves the catalogue's dump price, never a 502 (#1165).
    weirdgloop.getLatestPrices.mockRejectedValueOnce(new Error('latest feed down'));

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '453');
    expect(pos.price).toBe(167);
    // The catalogue dump price with the catalogue's own fetch time (this
    // suite runs no fixed clock, so only the instant is pinned exactly).
    expect(pos.current_price.value).toBe(167);
    expect(pos.current_price.kind).toBe('dump');
    expect(pos.current_price.fetched_at).toBe('2026-12-18T00:00:00.000Z');
    expect(typeof pos.current_price.age_seconds).toBe('number');
    expect(pos.prices_known).toBe(true);
  });

  it('GET starts no harvest and no extra upstream calls', async () => {
    const before = weirdgloop.getItemMapping.mock.calls.length;
    await request(app).get('/api/portfolio').expect(200);
    await request(app).get('/api/portfolio').expect(200);
    expect(weirdgloop.getItemMapping.mock.calls.length).toBe(before + 2);
  });

  it('pins an oversold holding\'s figures end to end', async () => {
    run('DELETE FROM trades', []);
    await postTrade({ item_name: 'Magic logs', api_item_id: 1513, direction: 'buy', quantity: 5, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Magic logs', api_item_id: 1513, direction: 'sell', quantity: 8, price_each: 300, traded_at: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '1513');

    // The sale realizes every sold unit against the 100 gp average:
    // 2400 proceeds - 48 tax - 800 basis. The holding is -3, so nothing is
    // invested and its unrealized figure is the negative holding at 211 gp.
    expect(pos.quantity_held).toBe(-3);
    expect(pos.average_cost_basis).toBe(100);
    expect(pos.realized_pnl).toBe(1552);
    expect(pos.cost_basis).toBe(0);
    expect(pos.unrealized_value).toBe(-633);
    expect(pos.unrealized_pnl).toBe(-633);
    expect(pos.break_even_price).toBeNull();
    expect(res.body.totals).toMatchObject({ invested: 0, realized: 1552, unrealized: -633, net_worth: 919 });
  });

  it('a legacy row above the safe-integer product is replayed from its exact product, not the float', async () => {
    // Pre-cap rows the write paths can no longer produce (issue #999): the
    // flagged pair 999999999 × 999999999 — true product 999999998000000001,
    // float product 999999998000000000, a full unit off — plus a second
    // legacy buy whose 1 × 9007199254740927 is safe alone but pushes the
    // basis's true total, 1009007197254740928, past the safe integer.
    run(
      `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
       VALUES ('Legacy haul', '7001', 'buy', 999999999, 999999999, '2026-01-01T00:00:00Z')`,
      []
    );
    run(
      `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
       VALUES ('Legacy haul', '7001', 'buy', 1, 9007199254740927, '2026-01-02T00:00:00Z')`,
      []
    );

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '7001');
    expect(pos.quantity_held).toBe(1000000000);
    // The exact total divided once: 1009007197.254741. The float chain —
    // round the flagged product, float-add the second, then divide — answers
    // 1009007197.2547408, one double-ulp off the stored truth.
    expect(pos.average_cost_basis).toBe(Number(1009007197254740928n) / 1000000000);
    // invested rides on the same average.
    expect(res.body.totals.invested).toBe(1000000000 * pos.average_cost_basis);
  });
});


