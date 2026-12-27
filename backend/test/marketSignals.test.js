const {
  SIGNAL_LABELS,
  THRESHOLDS,
  computeSignals,
  matchesSignalFilter
} = require('../src/services/marketSignals');

// A complete stored-history stats row; each test overrides what it needs.
function stats(overrides = {}) {
  return {
    avg7d: 100,
    avg30d: 100,
    min30d: 90,
    max30d: 110,
    deviation7dPct: 0,
    deviation30dPct: 0,
    median90: 100,
    avgVolume: 1000,
    priorAvgVolume: 1000,
    latestVolume: 1000,
    latestDay: '2026-12-19',
    ...overrides
  };
}

function labels(signals) {
  return signals.map((signal) => signal.label);
}

describe('marketSignals.computeSignals', () => {
  it('returns no signal without any input, never a guess', () => {
    expect(computeSignals()).toEqual([]);
    expect(computeSignals({})).toEqual([]);
    expect(computeSignals({ price: 0, stats: {}, live: null })).toEqual([]);
  });

  it('surge fires at exactly the threshold above both baselines', () => {
    const at = computeSignals({ price: 110, stats: stats({ avg7d: 100, avg30d: 100 }) });
    expect(labels(at)).toEqual(['surge']);
    expect(at[0]).toEqual({
      label: 'surge',
      kind: 'stored-history',
      age: '2026-12-19',
      figure: { name: 'deviation7dPct', value: 10, threshold: THRESHOLDS.SURGE_PCT }
    });

    const below = computeSignals({ price: 109.99, stats: stats() });
    expect(labels(below)).toEqual([]);

    // Above the 7d baseline only: not a surge.
    const oneBaseline = computeSignals({
      price: 120,
      stats: stats({ avg7d: 100, avg30d: 110 })
    });
    expect(labels(oneBaseline)).toEqual([]);

    // Missing baselines: no signal.
    expect(labels(computeSignals({ price: 120, stats: stats({ avg7d: null }) }))).toEqual([]);
    expect(labels(computeSignals({ price: 120, stats: stats({ avg30d: 0 }) }))).toEqual([]);
  });

  it('dump is the mirror at exactly the threshold below both baselines', () => {
    const at = computeSignals({ price: 90, stats: stats({ avg7d: 100, avg30d: 100 }) });
    expect(labels(at)).toEqual(['dump']);
    expect(at[0].figure).toEqual({
      name: 'deviation7dPct',
      value: -10,
      threshold: THRESHOLDS.DUMP_PCT
    });
    expect(at[0].kind).toBe('stored-history');

    expect(labels(computeSignals({ price: 90.01, stats: stats() }))).toEqual([]);
    // Only below one baseline: no dump.
    expect(
      labels(computeSignals({ price: 95, stats: stats({ avg7d: 100, avg30d: 90 }) }))
    ).toEqual([]);
  });

  it('accumulation needs the volume ratio inside the price band', () => {
    const at = computeSignals({
      stats: stats({ latestVolume: 200, priorAvgVolume: 100, deviation30dPct: 5 })
    });
    expect(labels(at)).toEqual(['accumulation']);
    expect(at[0].figure).toEqual({
      name: 'volumeRatio',
      value: THRESHOLDS.ACCUMULATION_VOLUME_RATIO,
      threshold: THRESHOLDS.ACCUMULATION_VOLUME_RATIO
    });

    expect(
      labels(computeSignals({ stats: stats({ latestVolume: 199, priorAvgVolume: 100 }) }))
    ).toEqual([]);
    // Outside the band: the price is moving, so it is not accumulation.
    expect(
      labels(
        computeSignals({
          stats: stats({ latestVolume: 500, priorAvgVolume: 100, deviation30dPct: 5.01 })
        })
      )
    ).toEqual([]);
    // No earlier day to average against.
    expect(
      labels(computeSignals({ stats: stats({ latestVolume: 500, priorAvgVolume: null }) }))
    ).toEqual([]);
  });

  it('wide_spread needs both live sides and reports the older trade time', () => {
    const at = computeSignals({
      live: {
        buy: 105,
        buyTime: '2026-12-20T10:00:00.000Z',
        sell: 95,
        sellTime: '2026-12-20T09:00:00.000Z'
      }
    });
    expect(labels(at)).toEqual(['wide_spread']);
    expect(at[0]).toEqual({
      label: 'wide_spread',
      kind: 'reported-trades',
      age: '2026-12-20T09:00:00.000Z',
      figure: { name: 'spreadPct', value: 10, threshold: THRESHOLDS.WIDE_SPREAD_PCT }
    });

    // 5% is the threshold: buy 102.5 / sell 97.5 around mid 100.
    const exactly = computeSignals({
      live: { buy: 102.5, buyTime: '2026-12-20T10:00:00.000Z', sell: 97.5, sellTime: '2026-12-20T09:00:00.000Z' }
    });
    expect(labels(exactly)).toEqual(['wide_spread']);

    expect(
      labels(computeSignals({ live: { buy: 101, sell: 99, buyTime: null, sellTime: null } }))
    ).toEqual([]);
    // One side unknown: no spread.
    expect(
      labels(computeSignals({ live: { buy: 200, sell: null, buyTime: null, sellTime: null } }))
    ).toEqual([]);
    // A non-positive side is no quote (#1164): a 0 sell against a real buy
    // is not a 200% spread — the guard needs the price positive, not merely
    // numeric.
    expect(
      labels(
        computeSignals({
          live: { buy: 100, sell: 0, buyTime: '2026-12-20T10:00:00.000Z', sellTime: '2026-12-20T09:00:00.000Z' }
        })
      )
    ).toEqual([]);
    expect(labels(computeSignals({ live: null }))).toEqual([]);
  });

  it('thin fires only below the volume floor', () => {
    const at = computeSignals({ stats: stats({ avgVolume: 99.99 }) });
    expect(labels(at)).toEqual(['thin']);
    expect(at[0].figure).toEqual({
      name: 'avgVolume',
      value: 99.99,
      threshold: THRESHOLDS.THIN_VOLUME_FLOOR
    });
    expect(labels(computeSignals({ stats: stats({ avgVolume: 100 }) }))).toEqual([]);
    expect(labels(computeSignals({ stats: stats({ avgVolume: null }) }))).toEqual([]);
  });

  it('alch fires on a non-negative profit after the nature rune', () => {
    const at = computeSignals({ price: 100, highalch: 200, natureRunePrice: 100, priceAge: '2026-12-20T00:00:00.000Z' });
    expect(labels(at)).toEqual(['alch']);
    expect(at[0]).toEqual({
      label: 'alch',
      kind: 'catalogue',
      age: '2026-12-20T00:00:00.000Z',
      figure: { name: 'alchProfit', value: 0, threshold: THRESHOLDS.ALCH_PROFIT_MIN }
    });

    expect(labels(computeSignals({ price: 101, highalch: 200, natureRunePrice: 100 }))).toEqual([]);
    expect(labels(computeSignals({ price: 100, highalch: 200, natureRunePrice: null }))).toEqual([]);
    expect(labels(computeSignals({ price: 0, highalch: 200, natureRunePrice: 100 }))).toEqual([]);
    expect(labels(computeSignals({ price: 100, highalch: 0, natureRunePrice: 100 }))).toEqual([]);
  });

  it('overpriced needs the median, the stretch and weak volume', () => {
    const at = computeSignals({
      price: 120,
      stats: stats({ median90: 100, latestVolume: 5, priorAvgVolume: 10 })
    });
    const overpriced = at.find((signal) => signal.label === 'overpriced');
    expect(overpriced).toBeDefined();
    expect(overpriced.figure).toEqual({
      name: 'priceVsMedian90Pct',
      value: 20,
      threshold: THRESHOLDS.OVERPRICED_PCT
    });

    expect(
      labels(
        computeSignals({
          price: 119.99,
          stats: stats({ median90: 100, latestVolume: 5, priorAvgVolume: 10 })
        })
      )
    ).not.toContain('overpriced');
    // Volume at or above its average: the price is supported, not overpriced.
    expect(
      labels(
        computeSignals({
          price: 200,
          stats: stats({ median90: 100, latestVolume: 10, priorAvgVolume: 10 })
        })
      )
    ).not.toContain('overpriced');
    expect(
      labels(
        computeSignals({
          price: 200,
          stats: stats({ median90: null, latestVolume: 1, priorAvgVolume: 10 })
        })
      )
    ).not.toContain('overpriced');
  });

  it('keeps the label order and gives every signal a kind, an age and a figure', () => {
    const signals = computeSignals({
      price: 120,
      stats: stats({
        avg7d: 100,
        avg30d: 100,
        latestVolume: 300,
        priorAvgVolume: 100,
        avgVolume: 50,
        median90: 100
      }),
      live: {
        buy: 110,
        buyTime: '2026-12-20T10:00:00.000Z',
        sell: 90,
        sellTime: '2026-12-20T09:00:00.000Z'
      },
      highalch: 500,
      natureRunePrice: 100,
      priceAge: '2026-12-20T00:00:00.000Z'
    });

    // overpriced is excluded on purpose: it needs weak volume, accumulation
    // needs strong volume, so one item never carries both.
    expect(labels(signals)).toEqual(['surge', 'accumulation', 'wide_spread', 'thin', 'alch']);
    for (const signal of signals) {
      expect(SIGNAL_LABELS).toContain(signal.label);
      expect(['stored-history', 'reported-trades', 'catalogue']).toContain(signal.kind);
      expect(signal).toHaveProperty('age');
      expect(typeof signal.figure.name).toBe('string');
      expect(Number.isFinite(signal.figure.value)).toBe(true);
      expect(Number.isFinite(signal.figure.threshold)).toBe(true);
    }
  });
});

describe('marketSignals.matchesSignalFilter', () => {
  const signals = [{ label: 'surge' }, { label: 'thin' }];

  it('passes everything without a filter and matches any requested label', () => {
    expect(matchesSignalFilter(signals, [])).toBe(true);
    expect(matchesSignalFilter(signals, ['surge'])).toBe(true);
    expect(matchesSignalFilter(signals, ['thin', 'alch'])).toBe(true);
    expect(matchesSignalFilter(signals, ['dump'])).toBe(false);
    expect(matchesSignalFilter([], ['surge'])).toBe(false);
  });
});
