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
    // taxable
    await postTrade({ item_name: 'Coal', api_item_id: 1342, direction: 'buy', quantity: 5, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 1342, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-02T00:00:00Z' });

    // exempt bond, same price and cost, different item id
    await postTrade({ item_name: 'Bond', api_item_id: 4151, direction: 'buy', quantity: 5, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Bond', api_item_id: 4151, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const coal = res.body.positions.find((p) => p.api_item_id === '1342');
    const bond = res.body.positions.find((p) => p.api_item_id === '4151');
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
});


