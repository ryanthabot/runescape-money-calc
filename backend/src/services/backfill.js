const weirdgloop = require('./weirdgloop');
const { getDatabase } = require('../models/database');
const marketStore = require('./marketStore');

// Bootstrap history backfill. A fresh database has exactly one stored day
// per item (the first snapshot), so every deviation signal in the screener
// is null until history accumulates. This service walks the top 500 items
// by catalogue volume through marketStore.backfillItem (which pulls the upstream
// 90-day series) at a polite one-item-per-1.5s pace. The id list and cursor
// live in market_meta (backfill_ids / backfill_cursor / backfill_state) so
// a restart resumes where the previous run left off instead of restarting.

const TOP_ITEMS = 500;
const START_DELAY_MS = 10 * 1000; // after the first snapshot completes
const DEFAULT_ITEM_INTERVAL_MS = 1500;
const PROGRESS_LOG_EVERY = 50;
const MIN_STORED_DAYS = 5; // same threshold as marketStore.backfillItem

let timings = { startDelayMs: START_DELAY_MS, itemIntervalMs: DEFAULT_ITEM_INTERVAL_MS };
let startTimer = null;
let itemTimer = null;
let running = false;
let snapshotSeen = false;

function readMeta(db, key) {
  const row = db.prepare('SELECT value FROM market_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function writeMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO market_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function readIds(db) {
  try {
    const parsed = JSON.parse(readMeta(db, 'backfill_ids'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Progress snapshot for GET /api/market/summary. Works on any database,
// started or not: state is null until the first run begins.
function getProgress(db = getDatabase()) {
  const cursor = Number(readMeta(db, 'backfill_cursor'));
  return {
    state: readMeta(db, 'backfill_state'),
    done: Number.isFinite(cursor) ? cursor : 0,
    total: readIds(db).length
  };
}

function storedDays(db, itemId) {
  return db.prepare('SELECT COUNT(*) AS n FROM price_history WHERE item_id = ?').get(itemId).n;
}

// Top-N item ids by catalogue volume, descending (ties by id for determinism).
async function computeTopItems(limit) {
  const mapping = await weirdgloop.getItemMapping();
  return mapping
    .filter((item) => item && item.id != null && (item.volume || 0) > 0)
    .sort((a, b) => (b.volume || 0) - (a.volume || 0) || a.id - b.id)
    .slice(0, limit)
    .map((item) => item.id);
}

// The poller calls this after every successful snapshot; only the first one
// matters — it starts the backfill START_DELAY_MS later, giving the catalogue
// cache time to settle before the per-item history requests begin.
function notifySnapshotComplete() {
  if (snapshotSeen || startTimer || running) return;
  snapshotSeen = true;
  startTimer = setTimeout(() => {
    startTimer = null;
    begin();
  }, timings.startDelayMs);
  startTimer.unref();
}

async function begin() {
  if (running) return; // never two concurrent runs
  running = true;
  try {
    const db = getDatabase();
    let ids = readIds(db);
    if (readMeta(db, 'backfill_state') !== 'done') {
      if (ids.length === 0) {
        ids = await computeTopItems(TOP_ITEMS);
        writeMeta(db, 'backfill_ids', JSON.stringify(ids));
      }
      writeMeta(db, 'backfill_state', 'running');
      console.log(`[backfill] starting 90-day history for top ${ids.length} items`);
      scheduleNextTick();
    } else {
      running = false;
    }
  } catch (err) {
    running = false;
    console.error('[backfill] could not start:', err.message);
  }
}

function scheduleNextTick() {
  itemTimer = setTimeout(tick, timings.itemIntervalMs);
  itemTimer.unref();
}

async function tick() {
  const db = getDatabase();
  const ids = readIds(db);
  let cursor = Number(readMeta(db, 'backfill_cursor')) || 0;

  if (cursor >= ids.length) {
    writeMeta(db, 'backfill_state', 'done');
    running = false;
    console.log(`[backfill] complete: ${ids.length} items`);
    return;
  }

  const itemId = ids[cursor];
  try {
    // Items with meaningful stored history are skipped without an upstream
    // call; marketStore.backfillItem re-checks and rate-limits anyway.
    if (storedDays(db, itemId) < MIN_STORED_DAYS) {
      await marketStore.backfillItem(db, itemId);
    }
  } catch (err) {
    console.error(`[backfill] item ${itemId} failed: ${err.message}`);
  }

  cursor += 1;
  writeMeta(db, 'backfill_cursor', cursor);
  if (cursor % PROGRESS_LOG_EVERY === 0 || cursor === ids.length) {
    console.log(`[backfill] ${cursor}/${ids.length} items`);
  }
  scheduleNextTick();
}

// Install timings (tests shrink them); called alongside startPoller in
// src/index.js. Starting the actual work still waits for the first snapshot.
function startBackfill(overrides = {}) {
  timings = { startDelayMs: START_DELAY_MS, itemIntervalMs: DEFAULT_ITEM_INTERVAL_MS, ...overrides };
}

function stopBackfill() {
  if (startTimer) {
    clearTimeout(startTimer);
    startTimer = null;
  }
  if (itemTimer) {
    clearTimeout(itemTimer);
    itemTimer = null;
  }
  running = false;
  snapshotSeen = false;
}

module.exports = { startBackfill, stopBackfill, notifySnapshotComplete, getProgress };
