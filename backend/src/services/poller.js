const { getDatabase } = require('../models/database');
const { snapshotMarket } = require('./marketStore');
const backfill = require('./backfill');
const marketIndexes = require('./marketIndexes');
const marketArchive = require('./marketArchive');

// Background market poller: snapshots the full item catalogue shortly after boot
// (giving the 1h catalogue cache time to warm on early requests) and then hourly,
// so price_history accumulates one row per traded item per day. Snapshots
// never throw out of here — a failing upstream is logged and retried on the
// next tick.

const INITIAL_DELAY_MS = 10 * 1000;
const INTERVAL_MS = 60 * 60 * 1000;

let initialTimer = null;
let intervalTimer = null;
let snapshotInFlight = false;

async function runSnapshot() {
  if (snapshotInFlight) return; // never stack slow snapshots
  snapshotInFlight = true;
  try {
    try {
      const started = Date.now();
      const written = await snapshotMarket(getDatabase());
      console.log(
        `[poller] market snapshot stored ${written} items in ${((Date.now() - started) / 1000).toFixed(1)}s`
      );
      // Kicks the bootstrap history backfill once, after the first snapshot.
      backfill.notifySnapshotComplete();
    } catch (err) {
      console.error('[poller] market snapshot failed:', err.message);
    }
    // The same hourly tick keeps the market indexes warm. It has its own
    // guard: a failing index refresh must never stop the snapshot.
    try {
      await marketIndexes.refreshIndexes();
    } catch (err) {
      console.error('[poller] market index refresh failed:', err.message);
    }
    // The same tick archives the live feed snapshot already in memory (no
    // upstream call) and prunes it. Its own guard: the capture never throws,
    // but a failure here must never stop the next tick either.
    try {
      await marketArchive.captureLiveArchive(getDatabase());
    } catch (err) {
      console.error('[poller] live price archive failed:', err.message);
    }
  } finally {
    snapshotInFlight = false;
  }
}

function startPoller() {
  if (intervalTimer) return; // already running
  initialTimer = setTimeout(() => {
    initialTimer = null;
    runSnapshot();
  }, INITIAL_DELAY_MS);
  intervalTimer = setInterval(runSnapshot, INTERVAL_MS);
  // Never keep the process alive just for the poller (tests, CLI one-shots).
  initialTimer.unref();
  intervalTimer.unref();
}

function stopPoller() {
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
}

module.exports = { startPoller, stopPoller };
