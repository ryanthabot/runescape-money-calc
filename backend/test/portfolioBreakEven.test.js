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

// Issue #969: the exemption keys on the same resolved name the served label
// carries - the catalogue's current name for a resolved api_item_id, the
// stored trade name only the fallback for an unresolved or legacy name-only
// group (#948's rule). A bond logged under an old name or a typo keeps its
// exemption; a non-bond whose stored name says Bond gains none. Since #1001
// the replay's sale tax resolves each row the same way, so realized P/L agrees
// with the break-even pinned here; a row with no resolvable id still keeps its
// own stored name, per trade.
describe('break-even bond exemption by resolved identity (#969)', () => {
  // A bond as the catalogue knows it, priced so the snapshot serves a
  // break-even at all (an unknown price leaves the figure null).
  const BOND = {
    id: 13131,
    name: 'Bond',
    examine: 'Good for one month of membership.',
    members: false,
    icon: null,
    highalch: null,
    lowalch: null,
    limit: null,
    value: 1_000_000,
    price: 1_000_000,
    volume: null
  };

  function seedHolding(name, rawId, priceEach) {
    run(
      `INSERT INTO trades (api_item_id, item_name, direction, quantity, price_each, traded_at)
       VALUES (?, ?, 'buy', 1, ?, '2026-01-01T00:00:00Z')`,
      [String(rawId), name, priceEach]
    );
  }

  async function positionFor(id) {
    const res = await request(app).get('/api/portfolio').expect(200);
    return res.body.positions.find((p) => p.api_item_id === id);
  }

  it('exempts a bond whose id resolves in the catalogue even though the trade was logged under a stale name', async () => {
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS, BOND]);
    seedHolding('Grand Exchange voucher', 13131, 1_000_000);

    const pos = await positionFor('13131');
    // The served label is the catalogue's current name - the name the
    // exemption now reads too, so the two agree.
    expect(pos.item_name).toBe('Bond');
    expect(pos.break_even_price).toBe(1_000_000); // untaxed: the cost itself
  });

  it('does not exempt a taxable item whose stored trade name says Bond but whose id resolves to one', async () => {
    // 453 is 'Coal' in the fixture catalogue: taxable above 50 gp.
    seedHolding('Bond', 453, 1_000_000);

    const pos = await positionFor('453');
    expect(pos.item_name).toBe('Coal');
    // The smallest p with p - floor(p / 50) >= 1,000,000.
    expect(pos.break_even_price).toBe(1_020_408);
  });

  it('falls back to the stored trade name when the catalogue entry carries no name', async () => {
    // The only route-reachable fallback: the id resolves to a catalogue entry
    // whose name is empty (an id the catalogue lacks entirely is never priced,
    // so its served break-even is null whatever the exemption read). The
    // stored trade name then keys the exemption, as the label already does.
    weirdgloop.getItemMapping.mockResolvedValue([
      ...weirdgloop.FIXTURE_ITEMS,
      {
        id: 13131,
        name: '',
        examine: '',
        members: false,
        icon: null,
        highalch: null,
        lowalch: null,
        limit: null,
        value: 1_000_000,
        price: 1_000_000,
        volume: null
      }
    ]);
    seedHolding('Bond', 13131, 1_000_000);

    const pos = await positionFor('13131');
    expect(pos.item_name).toBe('Bond');
    expect(pos.break_even_price).toBe(1_000_000); // untaxed: the cost itself
  });
});
