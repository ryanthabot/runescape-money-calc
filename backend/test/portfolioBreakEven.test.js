// The break-even price is the smallest integer sale price whose net (after
// the Grand Exchange tax) clears the average cost. It is computed on every
// GET /api/portfolio and /api/portfolio/export, so its search must be bounded,
// not a scan from floor(avgCost) by 1 gp: at rare/dye prices that is tens of
// millions of tax computations per holding.

const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// Count the tax computations without changing the tax itself.
jest.mock('../src/services/geTax', () => {
  const actual = jest.requireActual('../src/services/geTax');
  return { ...actual, taxOnSale: jest.fn(actual.taxOnSale) };
});

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const geTax = require('../src/services/geTax');
const { breakEvenPrice } = require('../src/services/portfolioSnapshot');
const { run } = require('../src/models/database');

// Brute force, for small costs only: the smallest p whose net clears the cost.
function bruteForceBreakEven(avgCost, name) {
  for (let p = 0; p < 1_000_000; p += 1) {
    const sale = geTax.taxOnSale({ unitPrice: p, quantity: 1, name });
    const net = sale.net == null ? p : sale.net;
    if (net >= avgCost) return p;
  }
  return null;
}

async function breakEvenFor(price, name = 'Coal') {
  run('DELETE FROM trades', []);
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES (?, '453', 'buy', 1, ?, '2026-01-01T00:00:00Z')`,
    [name, price]
  );
  geTax.taxOnSale.mockClear();
  const res = await request(app).get('/api/portfolio').expect(200);
  const position = res.body.positions.find((p) => p.api_item_id === '453');
  return { breakEven: position.break_even_price, calls: geTax.taxOnSale.mock.calls.length };
}

beforeEach(() => {
  jest.clearAllMocks();
  weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  run('DELETE FROM trades', []);
});

describe('break-even price', () => {
  it.each([0, 1, 49, 50, 51, 100, 999, 1234, 50000])('is the smallest net-clearing price for a %i gp cost', async (price) => {
    const { breakEven } = await breakEvenFor(price);
    expect(breakEven).toBe(bruteForceBreakEven(price, 'Coal'));
  });

  it('starts at the tax ceiling and steps up a bounded few times, not millions', async () => {
    // 10m gp: a one-gp scan needs about 204k tax computations. The answer is
    // the smallest p with p - floor(p / 50) >= 10,000,000: 10,204,081.
    const { breakEven, calls } = await breakEvenFor(10_000_000);
    expect(breakEven).toBe(10_204_081);
    expect(calls).toBeLessThanOrEqual(4);
  });

  it('answers a rare/dye-priced cost promptly, at the smallest clearing price', () => {
    geTax.taxOnSale.mockClear();
    // The smallest p with p - floor(p / 50) >= 2,100,000,000 is 2,142,857,142
    // (net exactly 2.1b); one gp lower nets 2,099,999,999.
    expect(breakEvenPrice(2_100_000_000, 'Coal')).toBe(2_142_857_142);
    expect(geTax.taxOnSale.mock.calls.length).toBeLessThanOrEqual(6);
    expect(geTax.taxOnSale({ unitPrice: 2_142_857_141, quantity: 1, name: 'Coal' }).net).toBeLessThan(
      2_100_000_000
    );
  });

  it('stops instead of scanning forever once p + 1 === p (a cost at 2^53)', () => {
    // At 2^53 and above consecutive integers are no longer representable, so
    // p += 1 is a no-op and the scan would never advance. The tax step throws
    // after a bounded number of calls so the pre-fix infinite loop fails fast
    // instead of hanging the suite.
    const realTax = jest.requireActual('../src/services/geTax').taxOnSale;
    let calls = 0;
    geTax.taxOnSale.mockImplementation((sale) => {
      calls += 1;
      if (calls > 100) throw new Error('break-even scan never advanced its counter');
      return realTax(sale);
    });
    try {
      // The first p already nets 2^53 - 1, one gp short, and cannot advance.
      expect(breakEvenPrice(2 ** 53, 'Coal')).toBeNull();
      expect(calls).toBeLessThanOrEqual(100);
    } finally {
      geTax.taxOnSale.mockImplementation(realTax);
    }
  });
});
