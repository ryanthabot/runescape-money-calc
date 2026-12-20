// Harvests Jagex's Grand Exchange catalogue categories into ge_category_items
// (Goal 5, part 1: the curated price tables' membership store). The walk is
// the geCatalogue client's fetchWholeCatalogue: every documented category,
// one request at a time under the shared politeness budget — roughly 3.4k
// page requests, minutes not seconds, so it is a harvest started only on
// POST /api/market/tables/harvest and in the startup refresh, never a GET.
//
// The store lands only after a full successful sweep: the walk collects
// every row in memory first, then one transaction sweeps rows absent from
// the sweep and upserts the rest (natural-key identity, ids stable). A
// failure part-way — transport or a malformed-but-200 body — leaves the
// previous store untouched and records status 'error'.
//
// Prices are never stored: item_id points into the RS3 item catalogue and
// the read route joins current prices per request. Status/counters live in
// harvest_meta under ge_catalogue_* keys; runs are fire-and-forget safe
// (errors are logged and recorded, never thrown).

const geCatalogue = require('./geCatalogue');
const weirdgloop = require('./weirdgloop');
const exchangeStatus = require('./exchangeStatus');
const { getDatabase } = require('../models/database');

// Membership is stable game data: refresh on a configurable interval,
// default a week (the same cadence as the wiki harvests).
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Read at call time so the env override is testable without re-requiring
// the module; an invalid value falls back to the default.
function getRefreshMaxAgeMs() {
  const raw = process.env.RS_CALC_GE_CATALOGUE_MAX_AGE_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_MAX_AGE_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_MAX_AGE_MS;
}

let currentRun = null;

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function getMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function getMetaInt(db, key) {
  const parsed = Number(getMetaValue(db, key));
  return Number.isFinite(parsed) ? parsed : 0;
}

async function performHarvest() {
  const db = getDatabase();
  setMeta(db, 'ge_catalogue_status', 'running');
  setMeta(db, 'ge_catalogue_progress_requests', 0);

  // The walk is all-or-nothing: it collects every row before anything is
  // written, so a failure leaves the previous store untouched.
  const { rows, requests, skipped } = await geCatalogue.fetchWholeCatalogue(
    (done) => setMeta(db, 'ge_catalogue_progress_requests', done)
  );

  // One timestamp for the whole sweep: the lifecycle's last_harvest and
  // every status row's age are the same moment, so a removal label's
  // reason, its stored age and the status endpoint never disagree.
  const sweptAt = new Date().toISOString();

  // Sweep-write: rows absent from this sweep are deleted, the rest upserted.
  // ON CONFLICT keeps each surviving row's id (its identity) stable.
  db.transaction(() => {
    const seen = new Set(rows.map((row) => `${row.category_id}\u0000${row.item_id}`));
    const deleteRow = db.prepare('DELETE FROM ge_category_items WHERE id = ?');
    for (const row of db.prepare('SELECT id, category_id, item_id FROM ge_category_items').all()) {
      if (!seen.has(`${row.category_id}\u0000${row.item_id}`)) deleteRow.run(row.id);
    }

    const upsert = db.prepare(
      `INSERT INTO ge_category_items (category_id, item_id, name, members)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(category_id, item_id) DO UPDATE SET
         name = excluded.name,
         members = excluded.members`
    );
    for (const row of rows) {
      upsert.run(row.category_id, row.item_id, row.name, row.members ? 1 : 0);
    }
  })();

  setMeta(db, 'ge_catalogue_items', rows.length);
  setMeta(db, 'ge_catalogue_requests', requests);
  setMeta(db, 'ge_catalogue_skipped', skipped);
  setMeta(db, 'ge_catalogue_last_harvest', sweptAt);
  setMeta(db, 'ge_catalogue_status', 'done');

  // The removal labelling (Goal 5): the app's wiki catalogue diffed against
  // the fresh membership — catalogue items the walk lacked become
  // 'removed', the rest 'active', all stamped with this sweep's timestamp.
  // Only a full successful walk reaches this point, so no item is ever
  // labelled from a partial sweep. The membership just stored is good
  // regardless of the labelling, so a catalogue read failure only skips
  // the labelling: it is logged, and every existing status row keeps its
  // original sweep_at (staleness stays honest).
  try {
    const catalogue = await weirdgloop.getItemMapping();
    exchangeStatus.applySweep(
      db,
      catalogue.map((item) => item.id),
      rows.map((row) => row.item_id),
      sweptAt
    );
  } catch (error) {
    console.error('GE catalogue removal labelling failed:', error && error.message);
  }
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves — failures are logged and recorded as status 'error'.
function runGeCatalogueHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('GE catalogue harvest failed:', error && error.message);
      try {
        setMeta(getDatabase(), 'ge_catalogue_status', 'error');
      } catch (metaError) {
        console.error('GE catalogue harvest status update failed:', metaError && metaError.message);
      }
    })
    .finally(() => {
      currentRun = null;
    });
  return currentRun;
}

function isRunning() {
  return currentRun !== null;
}

// Stale when the last harvest is missing, unparseable, or older than the
// configured threshold — a fresh install has no timestamp and must populate.
function isStale() {
  const last = getMetaValue(getDatabase(), 'ge_catalogue_last_harvest');
  if (!last) return true;
  const ageMs = Date.now() - Date.parse(last);
  return !Number.isFinite(ageMs) || ageMs > getRefreshMaxAgeMs();
}

function getGeCatalogueHarvestStatus() {
  const db = getDatabase();
  let status = getMetaValue(db, 'ge_catalogue_status') || 'idle';
  // 'running' in storage without a live in-process run means the process died
  // mid-harvest — report it as the error it is.
  if (status === 'running' && !currentRun) status = 'error';
  if (currentRun) status = 'running';
  return {
    status,
    items: getMetaInt(db, 'ge_catalogue_items'),
    skipped: getMetaInt(db, 'ge_catalogue_skipped'),
    requests: getMetaInt(db, 'ge_catalogue_requests'),
    progress: {
      requests: getMetaInt(db, 'ge_catalogue_progress_requests')
    },
    last_harvest: getMetaValue(db, 'ge_catalogue_last_harvest')
  };
}

module.exports = {
  DEFAULT_MAX_AGE_MS,
  getRefreshMaxAgeMs,
  runGeCatalogueHarvest,
  isRunning,
  isStale,
  getGeCatalogueHarvestStatus
};
