// Pure chart statistics shared by the market history endpoint. All inputs are
// ascending series of stored daily points; gaps between stored days are
// honest gaps — the windows count stored points, not calendar days.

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
  const prices = series.map((p) => (p && typeof p === 'object' ? p.price : p));
  const ma30 = movingAverage(prices, 30);
  const ma90 = movingAverage(prices, 90);
  const ma200 = movingAverage(prices, 200);

  const median90 = series.map((_, i) => {
    if (i + 1 < 90) return null;
    const windowPrices = series
      .slice(i - 89, i + 1)
      .map((p) => (p && typeof p === 'object' ? p.price : p));
    return median(windowPrices);
  });

  return { ma30, ma90, ma200, median90 };
}

module.exports = { movingAverage, median, buildOverlays };