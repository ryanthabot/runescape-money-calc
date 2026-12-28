const { getDatabase } = require('../models/database');
const weirdgloop = require('./weirdgloop');
const { isPriced } = require('./chartStats');

// Price alerts (Goal 6, issue #81 re-entered by #1291). The poller evaluates
// every active alert after each successful hourly snapshot (see
// services/poller.js): the observation an alert needs is the snapshot itself —
// today's price_history row, or else the cached catalogue's guide price — so
// evaluating one needs no upstream request. Each alert that fires becomes
// `triggered` once, and the onFired listeners (the desktop notification hook)
// hear about it after its update has committed.

// The five kinds a price alert can watch.
const KINDS = ['above', 'below', 'percent_move', 'stops_falling', 'on_date'];

function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

// The pure half: does this alert fire for this observation? No I/O, no clock,
// no database — the caller supplies the price, the stored close before today
// and today's UTC day, so the same inputs always answer the same way.
//
// A missing, non-finite or non-positive price never fires a price kind (a
// stored 0 means the day's price is unknown, not "at 0" — the same rule the
// chart statistics read by). `on_date` needs no price at all: it fires on and
// after its day regardless of what the item trades at.
//
// The percent comparisons cross-multiply ((price - base) * 100 >= threshold *
// base) instead of dividing, so a price exactly at the threshold — the
// boundary the tests pin — is not lost to float rounding.
function evaluateAlert(alert, context = {}) {
  const { price, previousClose, today } = context;
  const kind = alert && alert.kind;
  const threshold = Number(alert && alert.threshold);
  const base = Number(alert && alert.base_price);
  const hasPrice = isPriced(price);
  const hasBase = isPriced(base);
  const hasThreshold = Number.isFinite(threshold) && threshold > 0;

  switch (kind) {
    case 'above':
      return hasPrice && hasThreshold && price >= threshold;
    case 'below':
      return hasPrice && hasThreshold && price <= threshold;
    case 'percent_move': {
      if (!hasPrice || !hasBase || !hasThreshold) return false;
      if (alert.direction === 'up') return (price - base) * 100 >= threshold * base;
      if (alert.direction === 'down') return (base - price) * 100 >= threshold * base;
      return false;
    }
    case 'stops_falling': {
      // Both halves are needed: the fall (at least threshold percent below
      // the armed price) and the rise (today's price above the last stored
      // close before today). Without a stored close there is no rise to
      // point at, so the alert does not fire.
      if (!hasPrice || !hasBase || !hasThreshold) return false;
      if (!isPriced(previousClose)) return false;
      const fallen = (base - price) * 100 >= threshold * base;
      const rising = price > previousClose;
      return fallen && rising;
    }
    case 'on_date': {
      const target = alert && alert.target_date;
      return (
        typeof today === 'string' &&
        typeof target === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(target) &&
        today >= target
      );
    }
    default:
      return false;
  }
}

// --- onFired: the hook the desktop notification half registers with ---

const listeners = new Set();

// Register a listener that is handed every alert that fires in this process,
// once per firing, after the alert's `triggered` state has committed. The
// listener receives the stored alert plus item_name, triggered_at and
// trigger_price — everything a notification needs. Returns an unsubscribe
// function; a listener that throws (or whose returned promise rejects) is
// logged and neither the poller nor the other listeners hear about it.
function onFired(listener) {
  if (typeof listener !== 'function') {
    throw new TypeError('onFired expects a listener function');
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyFired(alert) {
  for (const listener of listeners) {
    try {
      const result = listener(alert);
      if (result && typeof result.catch === 'function') {
        result.catch((err) => {
          console.error(`[price-alerts] onFired listener rejected: ${err.message}`);
        });
      }
    } catch (err) {
      console.error(`[price-alerts] onFired listener failed: ${err.message}`);
    }
  }
}

// --- runAlerts: the evaluation the poller runs after each snapshot ---

// The catalogue's index (id -> item) for names and guide prices. The read is
// the cached catalogue: the snapshot that just ran fetched it, so this never
// starts an upstream request of its own in the poller's path.
async function catalogueIndex() {
  await weirdgloop.getItemMapping();
  return weirdgloop.getItemIndexCached();
}

function cataloguePrice(index, itemId) {
  const item = index && index.byId.get(Number(itemId));
  return isPriced(item && item.price) ? item.price : null;
}

function catalogueName(index, itemId) {
  const item = index && index.byId.get(Number(itemId));
  return (item && item.name) || null;
}

// Evaluate every active alert against the snapshot that has just run. For
// each alert: `price` is today's stored row — the row the snapshot wrote or
// refreshed — or else the cached catalogue's guide price, and
// `previousClose` is the last stored row before today. Each alert that fires
// is marked `triggered` (with triggered_at and trigger_price) in a single
// statement that only matches a still-active row, so an alert fires once
// even if two evaluations race, and the onFired listeners hear about it only
// after that update has committed.
//
// Per-alert errors are logged and skipped, so one corrupt row cannot stop
// the others; a failure of the shared catalogue read propagates to the
// caller — the poller wraps this call in its own guard and logs it, so no
// failure ever reaches the tick itself. Returns how many alerts fired.
async function runAlerts(db = getDatabase()) {
  const active = db.prepare('SELECT * FROM price_alerts WHERE state = ?').all('active');
  if (active.length === 0) return 0;

  // Only the alert-bearing read reaches the catalogue: the snapshot that has
  // just run fetched it, so this is a cached read — and an install with no
  // alerts configured never touches it at all.
  const index = await catalogueIndex();

  const today = utcDay();
  const todayPrice = db.prepare('SELECT price FROM price_history WHERE item_id = ? AND day = ?');
  const lastCloseBeforeToday = db.prepare(
    'SELECT price FROM price_history WHERE item_id = ? AND day < ? ORDER BY day DESC LIMIT 1'
  );
  const markTriggered = db.prepare(
    "UPDATE price_alerts SET state = 'triggered', triggered_at = ?, trigger_price = ? WHERE id = ? AND state = 'active'"
  );

  let fired = 0;
  for (const alert of active) {
    try {
      const stored = todayPrice.get(alert.item_id, today);
      const price = isPriced(stored) ? stored.price : cataloguePrice(index, alert.item_id);
      const closeRow = lastCloseBeforeToday.get(alert.item_id, today);
      const previousClose = isPriced(closeRow) ? closeRow.price : null;

      if (!evaluateAlert(alert, { price, previousClose, today })) continue;

      const triggeredAt = new Date().toISOString();
      const info = db.transaction(() => markTriggered.run(triggeredAt, price, alert.id))();
      if (info.changes === 0) continue; // armed or fired elsewhere: never hand it out twice
      fired += 1;
      notifyFired({
        ...alert,
        // The row we read was pre-update; the committed row (just above) is
        // what the listener must hear about — never the stale 'active'.
        state: 'triggered',
        item_name: catalogueName(index, alert.item_id),
        triggered_at: triggeredAt,
        trigger_price: price
      });
    } catch (err) {
      console.error(`[price-alerts] evaluation failed for alert ${alert.id}: ${err.message}`);
    }
  }
  return fired;
}

module.exports = { KINDS, evaluateAlert, runAlerts, onFired, utcDay };
