// Bounded write batches for the hourly market tick (issue #878).
//
// The vision's budget: "the hourly market snapshot never blocking a request
// for more than 100 ms". better-sqlite3 is synchronous, so ONE transaction over
// the whole item catalogue blocks the event loop for its entire duration -
// measured at 15k rows, well past the budget. A write that may touch thousands
// of rows therefore runs in bounded batches, giving the event loop a turn
// between them: no single synchronous block grows with the catalogue.

// Rows per batch. A few hundred keeps one batch's synchronous work far under
// the 100 ms budget even on a slow disk, while the per-batch transaction
// overhead (BEGIN/COMMIT) stays negligible.
const BATCH_SIZE = 250;

// One turn of the event loop, so pending requests get served before the next
// batch. setImmediate runs after the poll phase's I/O callbacks.
function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

// Run `writeBatch` over every slice of `rows`, yielding to the event loop
// between slices (never after the last one). `writeBatch` receives one bounded
// slice and is synchronous: it is expected to open and commit its own short
// transaction.
async function inBatches(rows, writeBatch, batchSize = BATCH_SIZE) {
  for (let start = 0; start < rows.length; start += batchSize) {
    writeBatch(rows.slice(start, start + batchSize));
    if (start + batchSize < rows.length) await yieldToEventLoop();
  }
}

module.exports = { BATCH_SIZE, yieldToEventLoop, inBatches };
