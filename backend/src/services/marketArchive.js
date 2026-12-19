const livePrices = require('./livePrices');

// The app's own archive of the live reported-trade feed (Goal 9). Once per
// poller tick it reads the /1h snapshot livePrices already holds in memory
// (peekSnapshot never refreshes, so the capture makes no upstream call of its
// own) and stores a row only when an item's price differs from that item's
// last stored row. That change-only storage is the compression: an item whose
// price does not move costs no row, however long the app runs.
//
// The row keeps the 1-hour average instant-buy price and the instant-buy
// volume of the block, keyed by the UTC hour of the tick. Volume-only changes
// are deliberately skipped: volume is carried with the price it belongs to,
// not archived on its own. Gaps are expected and meaningful: a missing hour
// means the price did not change (or the item did not trade), never that data
// was lost.
//
// Retention keeps a documented window of at least 400 days (the wiki's
// longest series is a year), pruned in one bounded DELETE on the same tick.
// A prune failure is logged and never stops the capture.

const RETENTION_DAYS = 400;
const HOUR_MS = 60 * 60 * 1000;
const META_KEY = 'last_archive_capture';

function hourKey(date) {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS).toISOString();
}

// Capture one tick into `db`. Returns { written, pruned, capturedAt } where
// capturedAt is null when the live feed had no snapshot to archive yet.
function captureLiveArchive(db, now = new Date()) {
  const result = { written: 0, pruned: 0, capturedAt: null };
  const snapshot = livePrices.peekSnapshot('1h');

  if (snapshot && snapshot.items) {
    const hour = hourKey(now);
    const capturedAt = now.toISOString();
    try {
      const lastStored = db.prepare(
        'SELECT price FROM live_price_archive WHERE item_id = ? AND hour <= ? ORDER BY hour DESC LIMIT 1'
      );
      const upsert = db.prepare(
        `INSERT OR REPLACE INTO live_price_archive (item_id, hour, price, volume)
         VALUES (?, ?, ?, ?)`
      );
      const writeMeta = db.prepare('INSERT OR REPLACE INTO market_meta (key, value) VALUES (?, ?)');

      db.transaction(() => {
        for (const [rawId, entry] of Object.entries(snapshot.items)) {
          const itemId = Number(rawId);
          if (!Number.isSafeInteger(itemId) || itemId <= 0) continue;
          if (!entry || !Number.isFinite(entry.buy)) continue; // no buy price: nothing honest to store
          const last = lastStored.get(itemId, hour);
          if (last && last.price === entry.buy) continue; // unchanged: no row
          const volume = Number.isFinite(entry.buyVolume) ? entry.buyVolume : 0;
          upsert.run(itemId, hour, entry.buy, volume);
          result.written += 1;
        }
        writeMeta.run(META_KEY, capturedAt);
      })();
      result.capturedAt = capturedAt;
    } catch (err) {
      console.error('[market-archive] capture failed:', err.message);
    }
  }

  // Prune in its own try: retention trouble must never cost a capture.
  try {
    const cutoff = new Date(now.getTime() - RETENTION_DAYS * 24 * HOUR_MS).toISOString();
    const info = db.prepare('DELETE FROM live_price_archive WHERE hour < ?').run(cutoff);
    result.pruned = info.changes;
  } catch (err) {
    console.error('[market-archive] prune failed:', err.message);
  }

  return result;
}

module.exports = { captureLiveArchive, RETENTION_DAYS, META_KEY, hourKey };
