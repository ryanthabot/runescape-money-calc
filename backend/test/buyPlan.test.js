const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloopMock = require('./weirdgloopMock');

// Deterministic clock: the catalogue mock was fetched at 00:00, the request
// runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');

describe('GET /api/buy_plan', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('splits a multi-window purchase across the item’s buy limit', async () => {
    // Rune sword: limit 70, guide price 18,724; 1,000 needs 15 windows of 70.
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 1342, quantity: 1000 })
      .expect(200);

    expect(res.body.item).toMatchObject({ id: 1342, name: 'Rune sword' });
    expect(res.body.target_quantity).toBe(1000);
    expect(res.body.buy_limit).toEqual({
      value: 70,
      kind: 'wiki-stated',
      source: 'RuneScape Wiki item mapping'
    });
    expect(res.body.price).toMatchObject({
      value: 18724,
      kind: 'guide price (daily)',
      age_seconds: 300
    });
    expect(res.body.plan).toEqual({
      buy_now: 70,
      per_window: 70,
      windows: 15,
      last_window_quantity: 20, // 14 full windows of 70, then 20
      estimated_cost_per_window: 70 * 18724,
      estimated_total_cost: 1000 * 18724,
      cost_kind: 'live-computed'
    });
  });

  it('answers a single-window plan for a target within one limit', async () => {
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 1342, quantity: 50 })
      .expect(200);

    expect(res.body.plan).toMatchObject({
      buy_now: 50,
      per_window: 70,
      windows: 1,
      last_window_quantity: 50
    });
  });

  it('answers full last windows for an exact multiple, with no empty trailing window', async () => {
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 1342, quantity: 140 })
      .expect(200);

    expect(res.body.plan).toMatchObject({ windows: 2, last_window_quantity: 70 });
  });

  it('answers an explicit unknown-limit error instead of assuming a limit', async () => {
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 995, quantity: 100 }) // Coins: no stored limit
      .expect(422);

    expect(res.body.error.status).toBe(422);
    expect(res.body.error.message).toMatch(/Coins/);
    expect(res.body.error.message).toMatch(/limit of Coins is unknown/i);
    expect(res.body.plan).toBeUndefined();
    expect(res.body.buy_limit).toBeUndefined();
  });

  it('rejects a malformed or missing itemId with 400', async () => {
    for (const query of [{ quantity: 10 }, { itemId: 'abc', quantity: 10 }, { itemId: '1.5', quantity: 10 }, { itemId: '0', quantity: 10 }]) {
      const res = await request(app).get('/api/buy_plan').query(query).expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('rejects a malformed, missing or oversized quantity with 400', async () => {
    for (const query of [
      { itemId: 1342 },
      { itemId: 1342, quantity: 'abc' },
      { itemId: 1342, quantity: '0' },
      { itemId: 1342, quantity: '-3' },
      { itemId: 1342, quantity: '1000000001' }
    ]) {
      const res = await request(app).get('/api/buy_plan').query(query).expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('answers 404 for an item the catalogue does not know', async () => {
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 999999, quantity: 10 })
      .expect(404);
    expect(res.body.error.status).toBe(404);
  });

  it('answers 422 when the item has no Grand Exchange price', async () => {
    const catalogue = [
      ...weirdgloopMock.FIXTURE_ITEMS,
      { id: 1, name: 'Unpriced plan item', limit: 10, price: null, members: false }
    ];
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(catalogue);
    weirdgloopMock.getItemIndexCached.mockReturnValueOnce(weirdgloopMock.buildIndex(catalogue));
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 1, quantity: 10 })
      .expect(422);
    expect(res.body.error.message).toMatch(/price/i);
  });

  it('refuses a plan whose cost cannot be represented exactly', async () => {
    const catalogue = [
      ...weirdgloopMock.FIXTURE_ITEMS,
      { id: 2, name: 'Pricy plan item', limit: 10, price: 1000000000, members: false }
    ];
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(catalogue);
    weirdgloopMock.getItemIndexCached.mockReturnValueOnce(weirdgloopMock.buildIndex(catalogue));
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 2, quantity: 1000000000 })
      .expect(422);
    expect(res.body.error.message).toMatch(/too large/i);
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloopMock.getItemMapping.mockRejectedValueOnce(upstreamError);
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 1342, quantity: 10 })
      .expect(502);
    expect(res.body.error.status).toBe(502);
  });

  it('does no upstream work beyond the catalogue lookup', async () => {
    await request(app).get('/api/buy_plan').query({ itemId: 1342, quantity: 10 }).expect(200);

    expect(weirdgloopMock.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloopMock.getLatestPrices).not.toHaveBeenCalled();
    expect(weirdgloopMock.getLast90d).not.toHaveBeenCalled();
    expect(weirdgloopMock.getLatestEntries).not.toHaveBeenCalled();
  });

  it('states that no Grand Exchange tax applies to a purchase', async () => {
    const res = await request(app)
      .get('/api/buy_plan')
      .query({ itemId: 1342, quantity: 10 })
      .expect(200);
    expect(res.body.assumptions.tax).toMatch(/none/);
    expect(res.body.assumptions.tax).toMatch(/sales, not purchases/);
  });
});
