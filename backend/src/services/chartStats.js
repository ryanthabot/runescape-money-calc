// Pure chart statistics shared by the market history endpoint. All inputs are
// ascending series of stored daily points; gaps between stored days are
// honest gaps — the windows count stored points, not calendar days.

// A Grand Exchange price is never really 0: a stored price of 0 (or a missing
// one) means "the day's price is unknown" — a price_history row is stored
// when price > 0 or volume > 0 (services/marketStore.js), so a snapshot day
// the catalogue had volume for but no price for stores 0 — never "a day at
// 0". The chart's windows therefore read priced points only, the same rule
// #921 gave marketStore.statsFromSeries. Entries may be {price} objects or
// bare numbers.
function priceOf(entry) {
  return entry && typeof entry === 'object' ? entry.price : entry;
}

function isPriced(entry) {
  const price = priceOf(entry);
  return Number.isFinite(price) && price > 0;
}

function movingAverage(prices, n) {
  const out = [];
  if (!Array.isArray(prices) || prices.length === 0 || !Number.isInteger(n) || n <= 0) {
    return out;
  }
  for (let i = 0; i < prices.length; i += 1) {
    if (i + 1 < n) {
      out.push(null);
      continue;
    }
    const window = prices.slice(i - n + 1, i + 1);
    const sum = window.reduce((acc, value) => acc + value, 0);
    out.push(sum / window.length);
  }
  return out;
}

function median(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = values
    .filter((v) => Number.isFinite(v))
    .slice()
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildOverlays(seriesAsc) {
  const series = Array.isArray(seriesAsc) ? seriesAsc : [];
  // The overlays compute over priced points only: an unpriced entry (a stored
  // 0 or missing price) contributes nothing to any window, and a window with
  // no priced data answers null rather than folding 0s in — the rule #921
  // gave marketStore.statsFromSeries, applied to the chart (issue #943). The
  // windows still count stored points, not calendar days; the returned arrays
  // stay index-aligned with the input, so a caller that zips overlays with
  // points always reads the overlay for the point at the same index.
  const pricedPrices = (window) => window.filter(isPriced).map(priceOf);
  const movingWindow = (n) =>
    series.map((entry, i) => {
      if (i + 1 < n) return null;
      const window = pricedPrices(series.slice(i - n + 1, i + 1));
      if (window.length === 0) return null;
      return window.reduce((sum, value) => sum + value, 0) / window.length;
    });
  const ma30 = movingWindow(30);
  const ma90 = movingWindow(90);
  const ma200 = movingWindow(200);

  const median90 = series.map((_, i) => {
    if (i + 1 < 90) return null;
    return median(pricedPrices(series.slice(i - 89, i + 1)));
  });

  return { ma30, ma90, ma200, median90 };
}

module.exports = { movingAverage, median, buildOverlays, isPriced };