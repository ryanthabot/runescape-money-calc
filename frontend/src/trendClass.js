// The one trend-tone classifier: a signed number maps onto the shared trend
// utility classes from index.css (profit green, loss red, neutral grey).
// Anything that is not a finite number, and zero, is neutral - a missing
// value and a break-even value never read as profit or loss. An exact gp
// amount (a bigint) is classified by its sign.
export function trendClass(value) {
  if (typeof value === 'bigint') {
    return value === 0n ? 'trend-neutral' : value > 0n ? 'trend-positive' : 'trend-negative';
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
}
