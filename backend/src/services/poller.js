const { getDatabase } = require('../models/database');
const { snapshotMarket } = require('./marketStore');
const backfill = require('./backfill');
const marketIndexes = require('./marketIndexes');
const liveArchive = require('./liveArchive');
const priceAlerts = require('./priceAlerts');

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

// What the last tick did, for the read-only status endpoint
// (GET /api/market/status). A failure stays recorded until the next success
// clears it, so a read between the two can say the refresh failed. It is this
// process's own memory: a restart begins a fresh attempt ten seconds in, so
// nothing from the previous run is worth keeping here (the last snapshot's
// time is, and that one is persisted in market_meta by marketStore).
const outcome = {
  snapshotFailedAt: null,
  indexesFailedAt: null,
  inFlight: false
};

async function runSnapshot() {
  if (snapshotInFlight) return; // never stack slow snapshots
  snapshotInFlight = true;
  outcome.inFlight = true;
  try {
    let snapshotOk = false;
    try {
      const started = Date.now();
      const written = await snapshotMarket(getDatabase());
      snapshotOk = true;
      console.log(
        `[poller] market snapshot stored ${written} items in ${((Date.now() - started) / 1000).toFixed(1)}s`
      );
      outcome.snapshotFailedAt = null;
      // Kicks the bootstrap history backfill once, after the first snapshot.
      backfill.notifySnapshotComplete();
    } catch (err) {
      console.error('[poller] market snapshot failed:', err.message);
      outcome.snapshotFailedAt = new Date().toISOString();
    }
    // The same hourly tick evaluates the player's price alerts against the
    // snapshot that has just run (issue #1291). Only after a successful
    // snapshot — stale prices are no basis for firing — and in its own
    // guard: a failing evaluation is logged and never affects the snapshot,
    // the archive or the indexes.
    if (snapshotOk) {
      try {
        const fired = await priceAlerts.runAlerts(getDatabase());
        if (fired > 0) {
          console.log(`[poller] price alerts fired ${fired}`);
        }
      } catch (err) {
        console.error('[poller] price alert evaluation failed:', err.message);
      }
    }
    // The same hourly tick captures the live reported-trade feed into the
    // change-only archive (Vision Goal 9). Its own guard: a failing capture
    // must never stop the snapshot or the indexes.
    try {
      const stored = await liveArchive.capture(getDatabase());
      if (stored > 0) {
        console.log(`[poller] live-price archive stored ${stored} changed items`);
      }
    } catch (err) {
      console.error('[poller] live-price archive capture failed:', err.message);
    }
    // The same hourly tick keeps the market indexes warm. It has its own
    // guard: a failing index refresh must never stop the snapshot.
    try {
      await marketIndexes.refreshIndexes();
      outcome.indexesFailedAt = null;
    } catch (err) {
      console.error('[poller] market index refresh failed:', err.message);
      outcome.indexesFailedAt = new Date().toISOString();
    }
  } finally {
    snapshotInFlight = false;
    outcome.inFlight = false;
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

// A plain read of the outcome above: it never runs a snapshot.
function getStatus() {
  return {
    snapshot_failed_at: outcome.snapshotFailedAt,
    indexes_failed_at: outcome.indexesFailedAt,
    in_flight: outcome.inFlight
  };
}

module.exports = { startPoller, stopPoller, getStatus };
