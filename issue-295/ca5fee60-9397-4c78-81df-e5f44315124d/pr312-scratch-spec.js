const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');

const NOW = Date.parse('2026-12-18T00:05:00Z');

describe('SCRATCH: GET /api/calculators/machines/:machine', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('plank-maker: 11 conversions, ranked by profit_per_hour', async () => {
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    expect(res.body.machine).toBe('plank-maker');
    expect(res.body.conversions).toHaveLength(11);
    const vals = res.body.conversions.map((c) => c.profit_per_hour);
    expect(vals.filter((v) => v !== null).length).toBe(0); // mock catalogue has no log+plank pairs
    const maple = res.body.conversions.find((c) => c.input && c.input.name === 'Maple logs');
    expect(maple.input).toMatchObject({ id: 1517, price: 327, kind: 'guide price (daily)' });
    expect(maple.output).toBe(null);
    expect(maple.profit_per_item).toBe(null);
  });

  it('hide-tanner: 11 conversions', async () => {
    const res = await request(app).get('/api/calculators/machines/hide-tanner').expect(200);
    expect(res.body.conversions).toHaveLength(11);
    expect(res.body.name).toBe('Automatic hide tanner');
    expect(res.body.invention_level).toBe(93);
    expect(res.body.items_per_hour).toBe(45);
    expect(res.body.secondary_input).toBe(null);
    const hard = res.body.conversions.find((c) => c.output && c.output.id === 1743);
    expect(hard.output.price).toBe(793);
    expect(hard.input).toBe(null); // Cowhide not in mock
  });

  it('partial-potion-producer: 19 conversions, vial priced, sorted', async () => {
    const res = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .expect(200);
    expect(res.body.conversions).toHaveLength(19);
    expect(res.body.conversions.map((c) => c.profit_per_hour).filter((v) => v === null).length).toBe(16);
    expect(res.body.conversions.slice(0, 3).map((c) => c.input.name)).toEqual([
      'Clean irit',
      'Clean ranarr',
      'Clean guam'
    ]);
    const irit = res.body.conversions[0];
    expect(irit.secondary_input).toMatchObject({ id: 227, name: 'Vial of water', price: 20 });
    expect(irit.costs).toEqual({ input: 784, secondary: 20, charges: 115.38, total: 919.38 });
    expect(irit.profit_per_item).toBe(1050.62);
    expect(irit.profit_per_hour).toBe(13658); // (1970-784-20)*13 - 75*20
    expect(irit.profit_kind).toBe('live-computed');
    expect(res.body.conversions.slice(3).every((c) => c.profit_per_hour === null)).toBe(true);
  });

  it('charge_cost: default wiki-stated, supplied user-entered, malformed 400', async () => {
    const def = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .expect(200);
    expect(def.body.charge_cost).toBe(20);
    expect(def.body.conversions[0].charges.cost_kind).toBe('wiki-stated');
    expect(def.body.conversions[0].charges.per_item).toBeCloseTo(75 / 13, 10);

    const sup = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .query({ charge_cost: '0' })
      .expect(200);
    expect(sup.body.charge_cost).toBe(0);
    expect(sup.body.conversions[0].charges.cost_kind).toBe('user-entered');
    expect(sup.body.conversions[0].profit_per_item).toBe(1166);

    for (const cc of ['abc', '-1', '1.2.3']) {
      const res = await request(app)
        .get('/api/calculators/machines/partial-potion-producer')
        .query({ charge_cost: cc })
        .expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('unknown machine 404; slug normalization', async () => {
    const res = await request(app).get('/api/calculators/machines/nope').expect(404);
    expect(res.body.error.status).toBe(404);
    await request(app).get('/api/calculators/machines/Plank Maker').expect(200);
    await request(app).get('/api/calculators/machines/partial_potion_producer').expect(200);
    const alch = await request(app).get('/api/calculators/machines/alchemiser').expect(200);
    expect(alch.body.conversions).toEqual([]);
  });

  it('secondary price missing: cost folded as 0 (defect check)', async () => {
    const weirdgloopMock = require('./weirdgloopMock');
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(
      weirdgloopMock.FIXTURE_ITEMS.filter((i) => i.id !== 227)
    );
    const res = await request(app)
      .get('/api/calculators/machines/partial-potion-producer')
      .expect(200);
    const irit = res.body.conversions.find((c) => c.input && c.input.name === 'Clean irit');
    expect(irit.secondary_input).toBe(null);
    expect(irit.costs.secondary).toBe(0);
    expect(irit.profit_per_item).toBe(1970 - 784 - 115.38);
  });

  it('maps an upstream failure to 502', async () => {
    const weirdgloopMock = require('./weirdgloopMock');
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloopMock.getItemMapping.mockRejectedValueOnce(upstreamError);
    const res = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .expect(502);
    expect(res.body.error.status).toBe(502);
  });
});
