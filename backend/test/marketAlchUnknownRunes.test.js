const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');

// The catalogue lists a rune but the exchange has no price for it: that 0 is
// an unknown price, never a free rune (#1130). Each mapping is a whole
// catalogue, so it repeats the items and only the runes under test change.
const ALCH_ITEMS = [
  { id: 801, name: 'Cheap alch', examine: 'fixture', members: false, icon: null, highalch: 100, lowalch: 50, limit: 100, value: 200, price: 90, volume: 10 },
  { id: 802, name: 'Rich alch', examine: 'fixture', members: false, icon: null, highalch: 50, lowalch: 25, limit: 100, value: 100, price: 10, volume: 10 }
];
// Their own highalch is 0 so the runes are not rows of the alch list.
const rune = (id, name, price) => ({
  id, name, examine: 'fixture', members: false, icon: null, highalch: 0, lowalch: 0,
  limit: 25000, value: 1, price, volume: 5000
});
const mapping = (naturePrice, firePrice) => [
  ...ALCH_ITEMS,
  rune(562, 'Nature rune', naturePrice),
  rune(554, 'Fire rune', firePrice)
];

// The rune prices are cached for five minutes; move the clock past that
// between tests so each request resolves its own catalogue.
let clock = Date.parse('2026-12-23T00:00:00Z');
let now;
beforeEach(() => {
  clock += 6 * 60 * 1000;
  now = jest.spyOn(Date, 'now').mockReturnValue(clock);
});
afterEach(() => now.mockRestore());

describe('GET /api/market/alch with an unpriced rune', () => {
  it('answers an unknown rune cost and profit, not free runes', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(mapping(null, null));
    const res = await request(app).get('/api/market/alch').query({ fire_runes: 2 });
    expect(res.status).toBe(200);
    expect(res.body.fireRunes).toBe(2);
    // Both rune prices are unknown, so is every figure built from them.
    expect(res.body.natureRunePrice).toBeNull();
    expect(res.body.fireRunePrice).toBeNull();
    expect(res.body.items).toHaveLength(2);
    for (const item of res.body.items) {
      expect(item.runeCost).toBeNull();
      expect(item.profit).toBeNull();
      expect(item.profitPct).toBeNull();
    }
    // The default profit sort has nothing to rank by: every row is unknown,
    // so they keep the id order rather than ranking by an inflated profit.
    expect(res.body.items.map((i) => i.id)).toEqual([801, 802]);
  });

  it('drops rows from a min_profit filter when the profit is unknown', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(mapping(null, null));
    const res = await request(app).get('/api/market/alch').query({ min_profit: 0 });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
    expect(res.body.items).toEqual([]);
  });

  it('keeps the profit when the uncounted fire rune has no price', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(mapping(214, null));
    const res = await request(app).get('/api/market/alch');
    expect(res.status).toBe(200);
    expect(res.body.natureRunePrice).toBe(214);
    expect(res.body.fireRunePrice).toBeNull();
    const cheap = res.body.items.find((i) => i.id === 801);
    expect(cheap.runeCost).toBe(214);
    expect(cheap.profit).toBe(100 - 90 - 214);
  });

  it('answers an unknown profit when a counted fire rune has no price', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(mapping(214, null));
    const res = await request(app).get('/api/market/alch').query({ fire_runes: 2 });
    expect(res.status).toBe(200);
    expect(res.body.items[0].runeCost).toBeNull();
    expect(res.body.items[0].profit).toBeNull();
  });

  it('answers an unknown profit when the nature rune has no price', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(mapping(null, 4));
    const res = await request(app).get('/api/market/alch');
    expect(res.status).toBe(200);
    expect(res.body.natureRunePrice).toBeNull();
    expect(res.body.fireRunePrice).toBe(4);
    expect(res.body.items[0].runeCost).toBeNull();
    expect(res.body.items[0].profit).toBeNull();
  });
});

// The screener's alchSpread is the no-fire-rune alch margin (highalch - GE
// price - one nature rune), so the nature rune is the one price it needs: an
// unpriced nature rune leaves it unknown, an unpriced fire rune does not
// touch it (the same resolveRunePrices the alch route reads).
describe('GET /api/market/screener with an unpriced rune', () => {
  it('answers an unknown alchSpread when the nature rune has no price', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(mapping(null, 4));
    const res = await request(app).get('/api/market/screener');
    expect(res.status).toBe(200);
    // Row 801 has a highalch and a price, so the spread is well-defined but
    // for the rune: without this rule it would read 100 - 90 - 0 = 10.
    const cheap = res.body.items.find((i) => i.id === 801);
    expect(cheap.alchSpread).toBeNull();
  });

  it('keeps the alchSpread when only the fire rune has no price', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(mapping(214, null));
    const res = await request(app).get('/api/market/screener');
    expect(res.status).toBe(200);
    const cheap = res.body.items.find((i) => i.id === 801);
    expect(cheap.alchSpread).toBe(100 - 90 - 214);
  });
});
