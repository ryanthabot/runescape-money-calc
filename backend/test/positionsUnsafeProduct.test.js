// Regression suite for issue #999: the portfolio replay must consume
// unsafe_product — a flagged trade's cost comes from quantity_times_price,
// the exact product the API derives with BigInt, not from the float product
// of the stored fields.
//
// #991 served the flag and the exact string on every trade the API answers,
// but nothing consumed them: services/positions.js (the one replay behind
// GET /api/portfolio and GET /api/portfolio/networth) still multiplies
// quantity by price_each in float, so a legacy row's basis silently loses
// the digits past Number.MAX_SAFE_INTEGER — the skew the review named.
//
// The rows below are stored data, not API answers: both pass today's
// per-field caps' ancestors (the caps only bound new writes; a pre-cap row
// can hold price_each up to what SQLite's INTEGER takes), so the replay
// derives the same flag the API serves and takes the cost from the exact
// product — from the served string when the row carries it, else from the
// same BigInt rule.

const { newState, applyTrade, replayTrades, investedOf } = require('../src/services/positions');

// Both fields pass today's write caps (1..1,000,000,000) but their true
// product, 999999998000000001, exceeds Number.MAX_SAFE_INTEGER — and being
// odd it is not even representable as a double: the float product rounds to
// 999999998000000000, a full unit off the stored truth.
const LEGACY_QUANTITY = 999999999;
const LEGACY_PRICE_EACH = 999999999;
const LEGACY_TRUE_PRODUCT = 999999998000000001n;

// A legacy row can hold a price_each far above the write caps. Its own
// product (1 × itself) stays safe, but added to the flagged trade's basis
// the true total, 1009007197254740928, is past the safe integer — where the
// float sum rounds and the exact one does not. The quotients differ:
// the exact average is 1009007197.254741, the float path's 1009007197.2547408.
const HUGE_PRICE = 9007199254740927;
const TWO_BUY_TRUE_TOTAL = 1009007197254740928n;
const TWO_BUY_EXACT_AVERAGE = Number(TWO_BUY_TRUE_TOTAL) / 1000000000;

function trade(id, direction, quantity, price_each, extra = {}) {
  return {
    id,
    traded_at: `2026-01-0${id}T00:00:00Z`,
    direction,
    quantity,
    price_each,
    item_name: 'Legacy haul',
    ...extra
  };
}

// The row as GET /api/trades serves it: the decorator's flag and exact string.
const FLAGGED_BUY = trade(1, 'buy', LEGACY_QUANTITY, LEGACY_PRICE_EACH, {
  unsafe_product: true,
  quantity_times_price: '999999998000000001'
});

const HUGE_PRICE_BUY = trade(2, 'buy', 1, HUGE_PRICE);

describe('the portfolio replay consumes unsafe_product', () => {
  it("computes a flagged buy's cost from quantity_times_price, not the float product", () => {
    const state = replayTrades([FLAGGED_BUY]);
    // The basis carries the stored truth exactly, not the float product that
    // is a full unit off.
    expect(state.boughtCostExact).toBe(LEGACY_TRUE_PRODUCT);
    expect(state.boughtQty).toBe(LEGACY_QUANTITY);
    expect(state.avgCost).toBe(Number(LEGACY_TRUE_PRODUCT) / LEGACY_QUANTITY);
  });

  it('keeps the whole basis exact across a second buy, so the average is the exact total divided once', () => {
    const state = replayTrades([FLAGGED_BUY, HUGE_PRICE_BUY]);
    expect(state.boughtCostExact).toBe(TWO_BUY_TRUE_TOTAL);
    // The float path's answer — round(flagged product) + safe product, then
    // divide — is 1009007197.2547408; the exact total divided once is
    // 1009007197.254741. The served average_cost_basis is the exact one.
    expect(state.avgCost).toBe(TWO_BUY_EXACT_AVERAGE);
  });

  it('derives the same exactness for rows that carry no served string', () => {
    // An undecorated row (a direct unit-test trade, or any caller that has
    // not run the decorator) must reach the same basis: the replay recognises
    // the flag by the same rule that sets it.
    const bare = trade(1, 'buy', LEGACY_QUANTITY, LEGACY_PRICE_EACH);
    const state = replayTrades([bare]);
    expect(state.boughtCostExact).toBe(LEGACY_TRUE_PRODUCT);
    expect(state.avgCost).toBe(Number(LEGACY_TRUE_PRODUCT) / LEGACY_QUANTITY);
  });

  it('pays the covering units out of the exact product, not the whole string', () => {
    // Sell 8 after buying 5 leaves the holding at -3; a flagged re-buy of 4
    // at the legacy price covers the short unit first, and only the 3 units
    // beyond the cover carry basis: 3 × 999999999 = 2999999997, not the
    // trade's full product 3999999996. The subtraction happens before the carry.
    const state = replayTrades([
      trade(1, 'buy', 5, 100),
      trade(2, 'sell', 8, 300),
      trade(3, 'buy', 2, 150),
      trade(4, 'buy', 4, 999999999, {
        unsafe_product: true,
        quantity_times_price: '3999999996'
      })
    ]);
    expect(state.heldQty).toBe(3);
    expect(state.boughtQty).toBe(3);
    expect(state.boughtCostExact).toBe(2999999997n);
    expect(state.avgCost).toBe(999999999);
    expect(investedOf(state)).toBe(2999999997);
  });

  it('a sale retires from the exact twin, not the drifted float sum', () => {
    // The float sum accumulates each trade's rounded product: after the two
    // buys it is 1009007197254740900 while the exact twin is
    // 1009007197254740928 (Number(): 1009007197254741000). The sale retires
    // its units from the best value known - the exact twin - so the basis it
    // leaves behind is that value less the retired average, not the drifted
    // sum less it (128 lower).
    const buys = replayTrades([FLAGGED_BUY, HUGE_PRICE_BUY]);
    const state = replayTrades([FLAGGED_BUY, HUGE_PRICE_BUY, trade(3, 'sell', 1, 2000000000)]);
    expect(buys.boughtCost).not.toBe(Number(TWO_BUY_TRUE_TOTAL));
    expect(state.boughtCostExact).toBeNull();
    expect(state.boughtCost).toBe(Number(TWO_BUY_TRUE_TOTAL) - buys.avgCost);
  });

  it('a sale retires basis in float and the exact carry yields to it', () => {
    // The retirement subtracts retired × average, and the average is a
    // quotient: after a partial sale the remaining basis is float-derived,
    // and pretending otherwise would fabricate exactness.
    const state = replayTrades([
      trade(1, 'buy', 10, 100),
      trade(2, 'sell', 5, 300)
    ]);
    expect(state.boughtCostExact).toBeNull();
    expect(state.boughtCost).toBe(500);
    expect(state.avgCost).toBe(100);
  });

  it('an oversell’s zeroed basis restarts exact at zero', () => {
    const state = replayTrades([
      trade(1, 'buy', 10, 100),
      trade(2, 'sell', 15, 300)
    ]);
    expect(state.heldQty).toBe(-5);
    expect(state.boughtCost).toBe(0);
    expect(state.boughtCostExact).toBe(0n);
    // A sale leaves the average unchanged (the pinned convention); the next
    // buy's exactness restarts from itself alone.
    expect(state.avgCost).toBe(100);
  });

  it('fields that are not whole numbers take the float path, exactly as before', () => {
    const state = replayTrades([trade(1, 'buy', 2.5, 100.5)]);
    expect(state.boughtCostExact).toBeNull();
    expect(state.boughtCost).toBe(2.5 * 100.5);
    expect(state.avgCost).toBe((2.5 * 100.5) / 2.5);
  });

  it('a flagged trade among small trades moves nothing the float path got right', () => {
    const state = replayTrades([
      trade(1, 'buy', 10, 100),
      trade(2, 'buy', 10, 200)
    ]);
    expect(state.boughtCostExact).toBe(3000n);
    expect(state).toMatchObject({ boughtQty: 20, boughtCost: 3000, avgCost: 150, heldQty: 20 });
    expect(investedOf(state)).toBe(3000);
  });

  it('newState starts exact at zero', () => {
    expect(newState().boughtCostExact).toBe(0n);
    expect(applyTrade(newState(), trade(1, 'sell', 5, 300)).boughtCostExact).toBe(0n);
  });
});
