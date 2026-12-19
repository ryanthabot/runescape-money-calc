// The one trend-tone classifier: a signed number maps onto the shared trend
// utility classes from index.css (profit green, loss red, neutral grey).
// Anything that is not a finite number, and zero, is neutral - a missing
// value and a break-even value never read as profit or loss.
export function trendClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
}
