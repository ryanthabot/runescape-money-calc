// Per-item market signals: labels computed from figures the app already
// holds, never from a guess.
// - stored daily history (marketStore.buildStatsMap): the 7d/30d averages and
//   deviations, the up-to-90-day median and the daily volume history.
// - the live reported-trade feed (livePrices.js): the instant-buy/instant-sell
//   quotes and when each side last traded.
// - the item catalogue and the high-alch cost model: highalch, the guide
//   price and the nature-rune price.
//
// Every signal states the figure that triggered it, its kind (which source
// family) and its age (the source's own timestamp: an ISO time for live and
// catalogue figures, the stored UTC day for daily history). A signal whose
// inputs are absent is simply not emitted - unknown is never folded in as 0.

const SIGNAL_LABELS = [
  'surge',
  'dump',
  'accumulation',
  'wide_spread',
  'thin',
  'alch',
  'overpriced'
];

// First-cut thresholds, named so they are easy to tune later. Each is pinned
// by the signal tests.
const THRESHOLDS = {
  SURGE_PCT: 10, // price this far above both the 7d and 30d averages
  DUMP_PCT: 10, // ...or this far below both
  ACCUMULATION_VOLUME_RATIO: 2, // latest day's volume vs the earlier days' mean
  ACCUMULATION_BAND_PCT: 5, // price stays this close to its 30d average
  WIDE_SPREAD_PCT: 5, // instant buy/sell gap as a percent of mid
  THIN_VOLUME_FLOOR: 100, // mean daily volume below this is thin
  ALCH_PROFIT_MIN: 0, // high-alch profit after one nature rune at least this
  OVERPRICED_PCT: 20 // price this far above the 90-day median
};

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

// The earlier of two ISO trade times; a missing side leaves the age unknown.
function olderTradeTime(a, b) {
  if (!a || !b) return null;
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

function computeSignals(input = {}) {
  const { price, stats, live, highalch, natureRunePrice, priceAge } = input || {};
  const s = stats || {};
  const signals = [];

  // The catalogue uses 0 for "no price": that is an absent input, not a
  // real quote 100% below every baseline.
  const currentPrice = isNumber(price) && price > 0 ? price : null;
  const historyAge = s.latestDay || null;

  // surge / dump: the current price against BOTH stored baselines.
  if (
    currentPrice !== null &&
    isNumber(s.avg7d) &&
    isNumber(s.avg30d) &&
    s.avg7d > 0 &&
    s.avg30d > 0
  ) {
    const deviation7dPct = ((currentPrice - s.avg7d) / s.avg7d) * 100;
    const deviation30dPct = ((currentPrice - s.avg30d) / s.avg30d) * 100;
    if (deviation7dPct >= THRESHOLDS.SURGE_PCT && deviation30dPct >= THRESHOLDS.SURGE_PCT) {
      signals.push({
        label: 'surge',
        kind: 'stored-history',
        age: historyAge,
        figure: {
          name: 'deviation7dPct',
          value: round2(deviation7dPct),
          threshold: THRESHOLDS.SURGE_PCT
        }
      });
    } else if (
      deviation7dPct <= -THRESHOLDS.DUMP_PCT &&
      deviation30dPct <= -THRESHOLDS.DUMP_PCT
    ) {
      signals.push({
        label: 'dump',
        kind: 'stored-history',
        age: historyAge,
        figure: {
          name: 'deviation7dPct',
          value: round2(deviation7dPct),
          threshold: THRESHOLDS.DUMP_PCT
        }
      });
    }
  }

  // accumulation: volume building while the price stays in its band.
  if (
    isNumber(s.latestVolume) &&
    isNumber(s.priorAvgVolume) &&
    s.priorAvgVolume > 0 &&
    isNumber(s.deviation30dPct) &&
    Math.abs(s.deviation30dPct) <= THRESHOLDS.ACCUMULATION_BAND_PCT
  ) {
    const volumeRatio = s.latestVolume / s.priorAvgVolume;
    if (volumeRatio >= THRESHOLDS.ACCUMULATION_VOLUME_RATIO) {
      signals.push({
        label: 'accumulation',
        kind: 'stored-history',
        age: historyAge,
        figure: {
          name: 'volumeRatio',
          value: round2(volumeRatio),
          threshold: THRESHOLDS.ACCUMULATION_VOLUME_RATIO
        }
      });
    }
  }

  // wide spread: the live instant-buy/instant-sell gap around the mid price.
  if (live && isNumber(live.buy) && isNumber(live.sell) && live.buy > 0 && live.sell > 0) {
    const mid = (live.buy + live.sell) / 2;
    if (mid > 0) {
      const spreadPct = ((live.buy - live.sell) / mid) * 100;
      if (spreadPct >= THRESHOLDS.WIDE_SPREAD_PCT) {
        signals.push({
          label: 'wide_spread',
          kind: 'reported-trades',
          age: olderTradeTime(live.buyTime, live.sellTime),
          figure: {
            name: 'spreadPct',
            value: round2(spreadPct),
            threshold: THRESHOLDS.WIDE_SPREAD_PCT
          }
        });
      }
    }
  }

  // thin: the stored daily volume is too small to trust a fill against.
  if (isNumber(s.avgVolume) && s.avgVolume < THRESHOLDS.THIN_VOLUME_FLOOR) {
    signals.push({
      label: 'thin',
      kind: 'stored-history',
      age: historyAge,
      figure: {
        name: 'avgVolume',
        value: round2(s.avgVolume),
        threshold: THRESHOLDS.THIN_VOLUME_FLOOR
      }
    });
  }

  // alch: high-alch profit after one nature rune is at least the floor.
  if (
    isNumber(highalch) &&
    highalch > 0 &&
    currentPrice !== null &&
    currentPrice > 0 &&
    isNumber(natureRunePrice)
  ) {
    const alchProfit = highalch - currentPrice - natureRunePrice;
    if (alchProfit >= THRESHOLDS.ALCH_PROFIT_MIN) {
      signals.push({
        label: 'alch',
        kind: 'catalogue',
        age: priceAge || null,
        figure: {
          name: 'alchProfit',
          value: alchProfit,
          threshold: THRESHOLDS.ALCH_PROFIT_MIN
        }
      });
    }
  }

  // overpriced: price stretched above its 90-day median while volume is not
  // behind it.
  if (
    currentPrice !== null &&
    isNumber(s.median90) &&
    s.median90 > 0 &&
    isNumber(s.latestVolume) &&
    isNumber(s.priorAvgVolume) &&
    s.latestVolume < s.priorAvgVolume
  ) {
    const priceVsMedian90Pct = ((currentPrice - s.median90) / s.median90) * 100;
    if (priceVsMedian90Pct >= THRESHOLDS.OVERPRICED_PCT) {
      signals.push({
        label: 'overpriced',
        kind: 'stored-history',
        age: historyAge,
        figure: {
          name: 'priceVsMedian90Pct',
          value: round2(priceVsMedian90Pct),
          threshold: THRESHOLDS.OVERPRICED_PCT
        }
      });
    }
  }

  return signals;
}

// True when the signals carry at least one of the requested labels (the
// signal= filter's OR semantics).
function matchesSignalFilter(signals, labels) {
  if (!Array.isArray(labels) || labels.length === 0) return true;
  return signals.some((signal) => labels.includes(signal.label));
}

module.exports = {
  SIGNAL_LABELS,
  THRESHOLDS,
  computeSignals,
  matchesSignalFilter
};
