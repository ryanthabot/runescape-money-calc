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
// A pass that leaves items sparse is never called done: it retries them a
// few times in the same run, then records 'incomplete' (with the remaining
// count in backfill_sparse) and the next scheduled snapshot sweeps again.

const TOP_ITEMS = 500;
const START_DELAY_MS = 10 * 1000; // after the first snapshot completes
const DEFAULT_ITEM_INTERVAL_MS = 1500;
const PROGRESS_LOG_EVERY = 50;
const MIN_STORED_DAYS = 5; // same threshold as marketStore.backfillItem
const MAX_RETRY_ROUNDS = 2; // in-run retries before waiting for the next snapshot

let timings = { startDelayMs: START_DELAY_MS, itemIntervalMs: DEFAULT_ITEM_INTERVAL_MS };
let startTimer = null;
let itemTimer = null;
let running = false;
let retryRound = 0;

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

// Top-N item ids by catalogue volume, descending (ties by id for determinism).
async function computeTopItems(limit) {
  const mapping = await weirdgloop.getItemMapping();
  return mapping
    .filter((item) => item && item.id != null && (item.volume || 0) > 0)
    .sort((a, b) => (b.volume || 0) - (a.volume || 0) || a.id - b.id)
    .slice(0, limit)
    .map((item) => item.id);
}

// The poller calls this after every successful snapshot. The first call starts
// the backfill START_DELAY_MS later, giving the catalogue cache time to settle;
// later calls let a pass that ended 'incomplete' sweep its remaining items
// again on the next scheduled snapshot. begin() itself ignores a finished pass.
function notifySnapshotComplete() {
  if (startTimer || running) return;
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
    const state = readMeta(db, 'backfill_state');
    if (state === 'done') {
      running = false;
      return;
    }
    let ids = readIds(db);
    if (ids.length === 0) {
      ids = await computeTopItems(TOP_ITEMS);
      writeMeta(db, 'backfill_ids', JSON.stringify(ids));
    }
    if (state === 'incomplete') {
      // A previous pass stopped with holes: sweep the persisted sparse list again.
      writeMeta(db, 'backfill_cursor', 0);
    }
    retryRound = 0;
    writeMeta(db, 'backfill_state', 'running');
    console.log(`[backfill] starting 90-day history for ${ids.length} items`);
    scheduleNextTick();
  } catch (err) {
    running = false;
    console.error('[backfill] could not start:', err.message);
  }
}

function scheduleNextTick() {
  itemTimer = setTimeout(tick, timings.itemIntervalMs);
  itemTimer.unref();
}

// End of one walk over the id list. Items still below the stored-day threshold
// are either retried (a few rounds, so a transient upstream blip converges in
// this run) or left as a visible 'incomplete' pass for the next snapshot. They
// are never swallowed by a 'done'.
function finishPass(db, ids) {
  const sparse = ids.filter((id) => marketStore.countStoredDays(db, id) < MIN_STORED_DAYS);
  writeMeta(db, 'backfill_sparse', sparse.length);

  if (sparse.length === 0) {
    writeMeta(db, 'backfill_state', 'done');
    running = false;
    retryRound = 0;
    console.log(`[backfill] complete: ${ids.length} items`);
    return;
  }

  if (retryRound < MAX_RETRY_ROUNDS) {
    retryRound += 1;
    // Retry only the holes; each successful item drops out of the next list.
    writeMeta(db, 'backfill_ids', JSON.stringify(sparse));
    writeMeta(db, 'backfill_cursor', 0);
    console.log(
      `[backfill] ${sparse.length} items still sparse; retry ${retryRound}/${MAX_RETRY_ROUNDS}`
    );
    scheduleNextTick();
    return;
  }

  writeMeta(db, 'backfill_state', 'incomplete');
  running = false;
  retryRound = 0;
  console.log(
    `[backfill] pass ended with ${sparse.length} sparse items; retrying on the next snapshot`
  );
}

async function tick() {
  const db = getDatabase();
  const ids = readIds(db);
  let cursor = Number(readMeta(db, 'backfill_cursor')) || 0;

  if (cursor >= ids.length) {
    finishPass(db, ids);
    return;
  }

  const itemId = ids[cursor];
  try {
    // Items with meaningful stored history are skipped without an upstream
    // call; marketStore.backfillItem re-checks and rate-limits anyway.
    if (marketStore.countStoredDays(db, itemId) < MIN_STORED_DAYS) {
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
  retryRound = 0;
}

module.exports = { startBackfill, stopBackfill, notifySnapshotComplete, getProgress };
