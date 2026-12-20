// Sorts rows by a DataTable sort stack (useMultiSort's keys, primary first).
//
// DataTable never sorts rows itself: the page owns the order, so a page that
// sorts in memory calls this. Strings compare in English whatever the OS
// locale (money.js and dateTime.js pin theirs for the same reason) and with
// numbers inside them in order ("Item 9" before "Item 10"); numbers compare
// as numbers. A missing figure (null, undefined, NaN) always stays last,
// whichever way the column sorts, so a list never puts an unknown price above
// a known one. `getters` maps a column key to the value to sort by when it is
// not the row's own property. The order is stable: rows that compare equal
// keep the order the page gave them.
export function sortRows(rows, sortKeys = [], getters = {}) {
  const keys = Array.isArray(sortKeys) ? sortKeys : [];
  const valueOf = (key, row) => (getters[key] ? getters[key](row) : row[key]);
  const isMissing = (value) =>
    value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value));

  return [...rows].sort((a, b) => {
    for (const { name, direction } of keys) {
      const left = valueOf(name, a);
      const right = valueOf(name, b);
      const leftMissing = isMissing(left);
      const rightMissing = isMissing(right);
      if (leftMissing || rightMissing) {
        if (leftMissing && rightMissing) continue;
        return leftMissing ? 1 : -1;
      }
      const compared =
        typeof left === 'number' && typeof right === 'number'
          ? left - right
          : String(left).localeCompare(String(right), 'en-US', { sensitivity: 'base', numeric: true });
      if (compared !== 0) return direction === 'desc' ? -compared : compared;
    }
    return 0;
  });
}
