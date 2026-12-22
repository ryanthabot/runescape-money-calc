// Direct suite for the shared trade replay (services/positions.js), the one
// implementation behind GET /api/portfolio and GET /api/portfolio/networth.
// It pins the replay's conventions - especially the oversell ones no route test
// exercised - and its ordering rule.

const { newState, applyTrade, investedOf, byTradedAt, replayTrades } = require('../src/services/positions');

function trade(id, traded_at, direction, quantity, price_each, item_name = 'Coal') {
  return { id, traded_at, direction, quantity, price_each, item_name };
}

describe('applyTrade', () => {
  it('averages the cost basis over every buy', () => {
    const state = replayTrades([trade(1, '2026-01-01T00:00:00Z', 'buy', 10, 100), trade(2, '2026-01-02T00:00:00Z', 'buy', 10, 200)]);
    expect(state).toMatchObject({ boughtQty: 20, boughtCost: 3000, heldQty: 20, avgCost: 150 });
    expect(investedOf(state)).toBe(3000);
  });

  it('realizes a sale as proceeds minus tax minus qty x average cost', () => {
    const state = replayTrades([trade(1, '2026-01-01T00:00:00Z', 'buy', 10, 100), trade(2, '2026-01-02T00:00:00Z', 'sell', 5, 300)]);
    // 5 * 300 = 1500 proceeds, 5 * floor(300 * 2%) = 30 tax, 5 * 100 = 500 basis.
    expect(state.realizedPnl).toBe(970);
    expect(state.heldQty).toBe(5);
    expect(state.avgCost).toBe(100);
  });

  it('keeps the average cost unchanged by a sale', () => {
    const state = replayTrades([trade(1, '2026-01-01T00:00:00Z', 'buy', 10, 100), trade(2, '2026-01-02T00:00:00Z', 'sell', 5, 300)]);
    expect(state.avgCost).toBe(100);
    // The sold 5 retired their 500 basis with them.
    expect(state.boughtQty).toBe(5);
    expect(state.boughtCost).toBe(500);
  });

  it("retires a sale's basis so a later buy averages the remaining holding plus it", () => {
    const state = replayTrades([
      trade(1, '2026-01-01T00:00:00Z', 'buy', 10, 100),
      trade(2, '2026-01-02T00:00:00Z', 'sell', 5, 300),
      trade(3, '2026-01-03T00:00:00Z', 'buy', 10, 200)
    ]);
    // 5 units at 100 remain after the sale; the buy adds 10 at 200.
    expect(state.heldQty).toBe(15);
    expect(state.avgCost).toBeCloseTo(2500 / 15, 10);
    expect(investedOf(state)).toBe(2500);
    // At a 100 gp price the holding is worth 1500 against its 2500 basis.
    expect(15 * 100 - investedOf(state)).toBe(-1000);
  });

  it('starts a re-buy after a full exit from the new buy alone', () => {
    const state = replayTrades([
      trade(1, '2026-01-01T00:00:00Z', 'buy', 10, 100),
      trade(2, '2026-01-02T00:00:00Z', 'sell', 10, 300),
      trade(3, '2026-01-03T00:00:00Z', 'buy', 10, 200)
    ]);
    expect(state.avgCost).toBe(200);
    expect(investedOf(state)).toBe(2000);
  });

  it('exempts a bond sale from tax by the sale row\'s own stored name', () => {
    const bond = replayTrades([trade(1, '2026-01-01T00:00:00Z', 'buy', 5, 100, 'Bond'), trade(2, '2026-01-02T00:00:00Z', 'sell', 5, 300, 'Bond')]);
    const taxed = replayTrades([trade(1, '2026-01-01T00:00:00Z', 'buy', 5, 100, 'Coal'), trade(2, '2026-01-02T00:00:00Z', 'sell', 5, 300, 'Coal')]);
    expect(bond.realizedPnl).toBe(1000);
    expect(taxed.realizedPnl).toBe(970);
  });

  it('coerces a missing or non-numeric quantity/price to 0', () => {
    const state = applyTrade(newState(), { direction: 'buy', quantity: null, price_each: 'x', item_name: 'Coal' });
    expect(state).toMatchObject({ boughtQty: 0, boughtCost: 0, heldQty: 0, avgCost: 0 });
  });
});

describe('oversell conventions (pinned)', () => {
  it('lets heldQty go negative and ties up no cost for a non-positive holding', () => {
    const state = replayTrades([trade(1, '2026-01-01T00:00:00Z', 'buy', 10, 100), trade(2, '2026-01-02T00:00:00Z', 'sell', 15, 300)]);
    expect(state.heldQty).toBe(-5);
    expect(investedOf(state)).toBe(0);
    // The basis is the whole sold quantity at the average (15 * 100), not the
    // 10 actually held: 4500 - 90 - 1500.
    expect(state.realizedPnl).toBe(2910);
  });

  it('treats a sale from an empty position as zero basis', () => {
    const state = replayTrades([trade(1, '2026-01-01T00:00:00Z', 'sell', 5, 300)]);
    expect(state.avgCost).toBe(0);
    expect(state.heldQty).toBe(-5);
    expect(investedOf(state)).toBe(0);
    // 1500 proceeds - 30 tax - 0 basis.
    expect(state.realizedPnl).toBe(1470);
  });

  it('a later buy averages on bought quantities only, over the negative holding', () => {
    const state = replayTrades([
      trade(1, '2026-01-01T00:00:00Z', 'sell', 5, 300),
      trade(2, '2026-01-02T00:00:00Z', 'buy', 10, 100)
    ]);
    expect(state.avgCost).toBe(100);
    expect(state.heldQty).toBe(5);
    expect(investedOf(state)).toBe(500);
  });

  it('a buy after an oversell starts from the new buy alone', () => {
    const state = replayTrades([
      trade(1, '2026-01-01T00:00:00Z', 'buy', 5, 100),
      trade(2, '2026-01-02T00:00:00Z', 'sell', 8, 300),
      trade(3, '2026-01-03T00:00:00Z', 'buy', 10, 200)
    ]);
    // The oversold sale left no basis to average the 200 gp buy against.
    expect(state.avgCost).toBe(200);
    expect(state.heldQty).toBe(7);
    expect(investedOf(state)).toBe(1400);
  });

  it('investedOf is 0 for an exactly closed position', () => {
    const state = replayTrades([trade(1, '2026-01-01T00:00:00Z', 'buy', 5, 100), trade(2, '2026-01-02T00:00:00Z', 'sell', 5, 300)]);
    expect(state.heldQty).toBe(0);
    expect(investedOf(state)).toBe(0);
  });
});

describe('byTradedAt', () => {
  it('orders by the instant, not by the text of the timestamp', () => {
    // 23:00+02:00 is 21:00Z, an hour BEFORE 22:00Z, though its text sorts after.
    const trades = [
      trade(2, '2026-03-25T23:00:00+02:00', 'buy', 1, 1000),
      trade(1, '2026-03-25T22:00:00Z', 'sell', 1, 2000)
    ];
    expect([...trades].sort(byTradedAt).map((t) => t.id)).toEqual([2, 1]);
  });

  it('keeps id order for two spellings of one instant', () => {
    const trades = [
      trade(9, '2026-01-01T01:00:00+01:00', 'sell', 1, 2000),
      trade(4, '2026-01-01T00:00:00Z', 'buy', 1, 1000)
    ];
    expect([...trades].sort(byTradedAt).map((t) => t.id)).toEqual([4, 9]);
  });

  it('is deterministic when a legacy timestamp cannot be parsed', () => {
    const trades = [
      trade(3, 'December 19, 2026', 'sell', 1, 2000),
      trade(1, '2026-01-01T00:00:00Z', 'buy', 1, 1000),
      trade(2, '01/02/2026', 'buy', 1, 1000)
    ];
    const first = [...trades].sort(byTradedAt).map((t) => t.id);
    const second = [...trades].reverse().sort(byTradedAt).map((t) => t.id);
    expect(first).toEqual(second);
  });
});
