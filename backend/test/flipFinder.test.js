// Unit tests for services/flipFinder.js — the flip finder's pure per-item
// evaluation (issue #282, Goal 6 part 1). No HTTP, no network: the evaluator
// takes the livePrices.js snapshot shapes directly. The thresholds and the
// rate rule are pinned here; the route tests in marketFlips.test.js cover the
// endpoint wiring.

const flipFinder = require('../src/services/flipFinder');

const NOW = Date.parse('2026-12-20T12:00:00.000Z');

const BASE_ITEM = { id: 1, name: 'Test blade', members: true, icon: null, limit: 10 };

// A fresh two-sided quote: buy (instant-buy) 10,000, sell (instant-sell)
// 8,000, both traded `age` seconds ago.
function latestEntry({ buy = 10000, sell = 8000, buyAge = 60, sellAge = 60 } = {}) {
  return {
    buy,
    sell,
    buyTime: new Date(NOW - buyAge * 1000).toISOString(),
    sellTime: new Date(NOW - sellAge * 1000).toISOString()
  };
}

function avgEntry({ buy = null, sell = null, buyVolume = 0, sellVolume = 0 } = {}) {
  return { buy, sell, buyVolume, sellVolume };
}

// Busy blocks so nothing is thin by default: both sides clear far more than
// any test limit within the 4-hour window.
const BUSY_5M = avgEntry({ buy: 10000, sell: 8000, buyVolume: 100000, sellVolume: 100000 });
const BUSY_1H = avgEntry({ buy: 10000, sell: 8000, buyVolume: 100000, sellVolume: 100000 });

function evaluate({ item, latest, avg5m = BUSY_5M, avg1h = BUSY_1H } = {}) {
  return flipFinder.evaluateFlip(item === undefined ? BASE_ITEM : item, {
    latestEntry: latest === undefined ? latestEntry() : latest,
    avg5mEntry: avg5m,
    avg1hEntry: avg1h,
    now: NOW
  });
}

describe('flipFinder.evaluateFlip — arithmetic', () => {
  it('computes margin after the sale tax, margin_pct, quantity and window profit', () => {
    const { ok, record } = evaluate();
    expect(ok).toBe(true);
    // tax on 10,000 = floor(10,000 × 0.02) = 200
    // margin = 10,000 − 200 − 8,000 = 1,800; window = 1,800 × limit 10
    expect(record.margin_per_item).toBe(1800);
    expect(record.tax).toEqual({ per_item: 200, exempt: false, kind: 'live-computed' });
    expect(record.margin_pct).toBe(22.5); // 1800 / 8000 × 100
    expect(record.quantity).toBe(10);
    expect(record.window_profit).toBe(18000);
  });

  it('keeps the feed sides feed-named: instant_buy is the buy side, instant_sell the sell side', () => {
    const { record } = evaluate({ latest: latestEntry({ buyAge: 120, sellAge: 30 }) });
    // instant_buy = the feed's buy (instant-buy) price — where the flip sells.
    expect(record.instant_buy).toEqual({
      price: 10000,
      time: new Date(NOW - 120 * 1000).toISOString(),
      age_seconds: 120,
      kind: 'reported-trade'
    });
    // instant_sell = the feed's sell (instant-sell) price — where the flip buys.
    expect(record.instant_sell).toEqual({
      price: 8000,
      time: new Date(NOW - 30 * 1000).toISOString(),
      age_seconds: 30,
      kind: 'reported-trade'
    });
  });

  it('carries the wiki-stated buy limit with its kind', () => {
    const { record } = evaluate();
    expect(record.buy_limit).toEqual({
      value: 10,
      kind: 'wiki-stated',
      source: 'RuneScape Wiki item mapping'
    });
  });

  it('answers no tax for sub-50 gp items and exempt bonds', () => {
    const cheap = evaluate({
      latest: latestEntry({ buy: 45, sell: 30 })
    });
    expect(cheap.record.tax).toEqual({ per_item: 0, exempt: true, kind: 'live-computed' });
    expect(cheap.record.margin_per_item).toBe(15);

    const bond = flipFinder.evaluateFlip(
      { ...BASE_ITEM, name: 'Bond' },
      { latestEntry: latestEntry(), avg5mEntry: BUSY_5M, avg1hEntry: BUSY_1H, now: NOW }
    );
    expect(bond.record.tax.exempt).toBe(true);
    expect(bond.record.tax.per_item).toBe(0);
    expect(bond.record.margin_per_item).toBe(2000); // 10,000 − 0 − 8,000
  });

  it('floors the per-item tax (2% rounded down), never taxing the window total', () => {
    // tax on 736 = floor(14.72) = 14; margin = 736 − 14 − 721 = 1
    const { record } = evaluate({ latest: latestEntry({ buy: 736, sell: 721 }) });
    expect(record.tax.per_item).toBe(14);
    expect(record.margin_per_item).toBe(1);
    expect(record.window_profit).toBe(10); // 1 × limit 10
  });
});

describe('flipFinder.evaluateFlip — exclusions', () => {
  it('excludes items without a usable stored buy limit', () => {
    expect(evaluate({ item: { ...BASE_ITEM, limit: null } })).toEqual({ ok: false, reason: 'no_limit' });
    expect(evaluate({ item: { ...BASE_ITEM, limit: 0 } })).toEqual({ ok: false, reason: 'no_limit' });
    expect(evaluate({ item: { ...BASE_ITEM, limit: undefined } })).toEqual({
      ok: false,
      reason: 'no_limit'
    });
  });

  it('excludes a missing instant-buy side, including a wholly absent latest entry', () => {
    expect(
      evaluate({ latest: { buy: null, buyTime: null, sell: 8000, sellTime: 'x' } })
    ).toEqual({ ok: false, reason: 'no_buy_quote' });
    expect(evaluate({ latest: null })).toEqual({ ok: false, reason: 'no_buy_quote' });
  });

  it('excludes a missing instant-sell side', () => {
    expect(
      evaluate({ latest: { buy: 10000, buyTime: 'x', sell: null, sellTime: null } })
    ).toEqual({ ok: false, reason: 'no_sell_quote' });
  });

  it('excludes non-positive quote prices as no_known_price', () => {
    expect(evaluate({ latest: latestEntry({ sell: 0 }) })).toEqual({ ok: false, reason: 'no_known_price' });
    expect(evaluate({ latest: latestEntry({ buy: -5 }) })).toEqual({ ok: false, reason: 'no_known_price' });
  });

  it('exports the exclusion reasons in evaluation order', () => {
    expect(flipFinder.EXCLUSION_REASONS).toEqual(['no_limit', 'no_buy_quote', 'no_sell_quote', 'no_known_price']);
  });
});

describe('flipFinder.evaluateFlip — fill time', () => {
  it('uses the higher of the 5m volume scaled to an hour and the 1h volume, per side', () => {
    const { record } = evaluate({
      avg5m: avgEntry({ buyVolume: 10, sellVolume: 60 }), // scaled: buy 120, sell 720
      avg1h: avgEntry({ buyVolume: 400, sellVolume: 300 }) // 1h: buy 400, sell 300
    });
    // Buying fills at the sellers' rate: max(60×12=720, 300) = 720.
    expect(record.fill.buy).toEqual({ hours: expect.closeTo(10 / 720, 2), per_hour: 720 });
    // Selling fills at the buyers' rate: max(10×12=120, 400) = 400.
    expect(record.fill.sell).toEqual({ hours: expect.closeTo(10 / 400, 2), per_hour: 400 });
  });

  it('answers null hours and rate with no volume evidence, and labels the item thin', () => {
    const { record } = evaluate({ avg5m: null, avg1h: null });
    expect(record.fill).toEqual({
      buy: { hours: null, per_hour: null },
      sell: { hours: null, per_hour: null }
    });
    expect(record.risks).toContain('thin');
  });

  it('ignores zero-volume blocks when picking the rate', () => {
    const { record } = evaluate({
      avg5m: avgEntry({ buyVolume: 0, sellVolume: 0 }),
      avg1h: avgEntry({ buyVolume: 400, sellVolume: 300 })
    });
    expect(record.fill.buy.per_hour).toBe(300);
    expect(record.fill.sell.per_hour).toBe(400);
  });
});

describe('flipFinder.evaluateFlip — risk labels', () => {
  it('is not thin when both sides fill within the 4-hour window', () => {
    const { record } = evaluate(); // busy blocks, limit 10
    expect(record.risks).not.toContain('thin');
  });

  it('is thin at the boundary: exactly 4 hours passes, more than 4 fails', () => {
    // limit 4 at 1/hour fills in exactly 4 hours → not thin.
    const exact = evaluate({
      item: { ...BASE_ITEM, limit: 4 },
      avg5m: null,
      avg1h: avgEntry({ buyVolume: 1, sellVolume: 1 })
    });
    expect(exact.record.fill.buy.hours).toBe(4);
    expect(exact.record.risks).not.toContain('thin');

    // limit 5 at 1/hour needs 5 hours → thin.
    const over = evaluate({
      item: { ...BASE_ITEM, limit: 5 },
      avg5m: null,
      avg1h: avgEntry({ buyVolume: 1, sellVolume: 1 })
    });
    expect(over.record.risks).toContain('thin');
  });

  it('is erratic when a volume-bearing block average deviates more than 20%', () => {
    const { record } = evaluate({
      avg5m: avgEntry({ buy: 10000, sell: 8000, buyVolume: 100000, sellVolume: 100000 }),
      avg1h: avgEntry({ buy: 14000, sell: 8000, buyVolume: 100000, sellVolume: 100000 })
    });
    // |14,000 − 10,000| / 10,000 = 40% on the buy side
    expect(record.risks).toContain('erratic');
  });

  it('holds the erratic boundary at exactly 20% and ignores zero-volume averages', () => {
    const boundary = evaluate({
      avg5m: BUSY_5M,
      avg1h: avgEntry({ buy: 12000, sell: 8000, buyVolume: 100000, sellVolume: 100000 })
    });
    expect(boundary.record.risks).not.toContain('erratic');

    const noVolume = evaluate({
      avg5m: BUSY_5M,
      avg1h: avgEntry({ buy: 99000, sell: 1000, buyVolume: 0, sellVolume: 0 })
    });
    expect(noVolume.record.risks).not.toContain('erratic');
  });

  it('holds the stale boundary at 15 minutes: exactly passes, one second over fails', () => {
    const exact = evaluate({ latest: latestEntry({ buyAge: flipFinder.STALE_SECONDS, sellAge: 60 }) });
    expect(exact.record.risks).not.toContain('stale');

    const over = evaluate({
      latest: latestEntry({ buyAge: flipFinder.STALE_SECONDS + 1, sellAge: 60 })
    });
    expect(over.record.risks).toContain('stale');

    const otherSide = evaluate({
      latest: latestEntry({ buyAge: 60, sellAge: flipFinder.STALE_SECONDS + 1 })
    });
    expect(otherSide.record.risks).toContain('stale');
  });

  it('treats an unprovable age (missing trade time) as stale', () => {
    const { record } = evaluate({
      latest: { buy: 10000, buyTime: null, sell: 8000, sellTime: new Date(NOW - 60000).toISOString() }
    });
    expect(record.instant_buy.age_seconds).toBeNull();
    expect(record.risks).toContain('stale');
  });

  it('lists risks in the canonical order thin, erratic, stale when all three apply', () => {
    const { record } = evaluate({
      latest: latestEntry({
        buy: 10000,
        sell: 8000,
        buyAge: flipFinder.STALE_SECONDS + 60,
        sellAge: flipFinder.STALE_SECONDS + 60
      }),
      avg5m: null,
      avg1h: avgEntry({ buy: 20000, sell: 3000, buyVolume: 1, sellVolume: 1 }) // slow → thin, 100% off → erratic
    });
    expect(record.risks).toEqual(['thin', 'erratic', 'stale']);
  });

  it('exports the canonical risk order', () => {
    expect(flipFinder.RISKS).toEqual(['thin', 'erratic', 'stale']);
  });
});
