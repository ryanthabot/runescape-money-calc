// Harvests the wiki's structured `infobox_seed` bucket into farming_seeds,
// joined against the RS3 item catalogue. This is the substrate for Goal 7's
// Farming money-maker: it stores what the wiki knows, it prices nothing
// (prices are computed live by the later calculator).
//
// Field shapes verified live against the Bucket API (2026-12-20):
// - `patch` is a repeated field, so it arrives as an array (["Tree patch"]);
// - protections_json and crop_json arrive as JSON STRINGS: payments carry a
//   name, an amount and `"price":"gemw"` when the wiki prices them on the GE,
//   flowers carry a name and type, and crops carry the harvested item's name;
// - cycle is the number of growth cycles, cycle_length their length in
//   minutes, and the experience columns are flat numbers;
// - page_name is the identity: one row per infobox seed page.
//
// Status/counters live in harvest_meta under farming_seeds_* keys; runs are
// fire-and-forget safe (errors are logged and recorded, never thrown), and the
// store is only touched after the bucket has been fetched whole and every row
// parsed. A malformed JSON column drops that row with a count, never the sweep.

const { fetchAllRows } = require('./wikiBucket');
const weirdgloop = require('./weirdgloop');
const harvestStatus = require('./harvestStatus');
const { getDatabase } = require('../models/database');

const SEED_BUCKET = 'infobox_seed';

const SEED_SELECT = [
  'page_name',
  'level',
  'seed',
  'patch',
  'seed_amount',
  'cycle',
  'cycle_length',
  'yield_per_harvest',
  'plant_experience',
  'harvest_experience',
  'check_experience',
  'patch_experience',
  'protections_json',
  'crop_json'
];

let currentRun = null;

// The status shape and the figures it records (services/harvestStatus.js).
const STATUS = {
  prefix: 'farming_seeds',
  counters: {
    imported: 'farming_seeds_imported',
    unresolved_crops: 'farming_seeds_unresolved_crops',
    skipped: 'farming_seeds_skipped',
    progress: 'farming_seeds_progress'
  },
  progress: { rows: 'farming_seeds_progress' }
};

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

// Catalogue names and bucket names disagree on casing/whitespace; compare on a
// collapsed lowercase form.
function normalizeName(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

// Bucket numbers arrive as numbers or strings; free text and blanks become null.
function toNumberOrNull(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/,/g, '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function toTextOrNull(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  return s === '' ? null : s;
}

// A repeated bucket field arrives as an array, a single value, or nothing.
function toJsonArrayText(raw) {
  if (raw === null || raw === undefined) return null;
  const values = (Array.isArray(raw) ? raw : [raw])
    .map((value) => (value === null || value === undefined ? '' : String(value).trim()))
    .filter(Boolean);
  return values.length ? JSON.stringify(values) : null;
}

// The raw JSON columns arrive as JSON strings; keep them verbatim so no stated
// field is lost.
function rawJson(raw) {
  if (raw === null || raw === undefined) return null;
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
}

// Parse a JSON column that must be an array of entries (a string is wrapped).
// Throws on malformed JSON so the caller can drop and count the row.
function parseEntries(raw) {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw;
  const text = String(raw).trim();
  if (text === '') return [];
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed)) return parsed;
  return parsed === null ? [] : [parsed];
}

// Crop entries are objects with a name (a bare string is accepted too).
function entryNames(entries) {
  const names = [];
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry && entry.name;
    const text = name === null || name === undefined ? '' : String(name).trim();
    if (text) names.push(text);
  }
  return names;
}

// Returns { row, unresolved } for a usable row, or null for one the store
// cannot represent (no page name, or a malformed JSON column). A crop the
// catalogue does not know is still stored: its id stays null and is counted.
function seedFromRow(source, catalogByName) {
  const pageName = source.page_name ? String(source.page_name).trim() : '';
  if (!pageName) return null;

  let crops;
  try {
    parseEntries(source.protections_json);
    crops = parseEntries(source.crop_json);
  } catch {
    return null;
  }

  const cropNames = entryNames(crops);
  let unresolved = 0;
  const cropIds = cropNames.map((name) => {
    const item = catalogByName.get(normalizeName(name));
    if (item && item.id !== null && item.id !== undefined) return item.id;
    unresolved++;
    return null;
  });

  return {
    row: {
      page_name: pageName,
      seed_name: toTextOrNull(source.seed),
      level: toNumberOrNull(source.level),
      patches_json: toJsonArrayText(source.patch),
      seed_amount: toNumberOrNull(source.seed_amount),
      growth_cycles: toNumberOrNull(source.cycle),
      cycle_minutes: toNumberOrNull(source.cycle_length),
      yield_per_harvest_raw: toTextOrNull(source.yield_per_harvest),
      plant_xp: toNumberOrNull(source.plant_experience),
      check_xp: toNumberOrNull(source.check_experience),
      harvest_xp: toNumberOrNull(source.harvest_experience),
      patch_xp: toNumberOrNull(source.patch_experience),
      crop_names_json: JSON.stringify(cropNames),
      crop_item_ids_json: JSON.stringify(cropIds),
      protections_json: rawJson(source.protections_json),
      crop_json: rawJson(source.crop_json),
      updated_at: new Date().toISOString()
    },
    unresolved
  };
}

// Sweep rows whose identity is absent from this sweep, then upsert the rest.
// ON CONFLICT keeps each surviving row's identity across harvests.
function replaceStore(db, staged) {
  db.transaction(() => {
    const keys = new Set(staged.keys());
    const del = db.prepare('DELETE FROM farming_seeds WHERE page_name = ?');
    for (const row of db.prepare('SELECT page_name FROM farming_seeds').all()) {
      if (!keys.has(row.page_name)) del.run(row.page_name);
    }

    const upsert = db.prepare(
      `INSERT INTO farming_seeds
         (page_name, seed_name, level, patches_json, seed_amount, growth_cycles,
          cycle_minutes, yield_per_harvest_raw, plant_xp, check_xp, harvest_xp,
          patch_xp, crop_names_json, crop_item_ids_json, protections_json,
          crop_json, updated_at)
       VALUES
         (@page_name, @seed_name, @level, @patches_json, @seed_amount, @growth_cycles,
          @cycle_minutes, @yield_per_harvest_raw, @plant_xp, @check_xp, @harvest_xp,
          @patch_xp, @crop_names_json, @crop_item_ids_json, @protections_json,
          @crop_json, @updated_at)
       ON CONFLICT(page_name) DO UPDATE SET
         seed_name = excluded.seed_name,
         level = excluded.level,
         patches_json = excluded.patches_json,
         seed_amount = excluded.seed_amount,
         growth_cycles = excluded.growth_cycles,
         cycle_minutes = excluded.cycle_minutes,
         yield_per_harvest_raw = excluded.yield_per_harvest_raw,
         plant_xp = excluded.plant_xp,
         check_xp = excluded.check_xp,
         harvest_xp = excluded.harvest_xp,
         patch_xp = excluded.patch_xp,
         crop_names_json = excluded.crop_names_json,
         crop_item_ids_json = excluded.crop_item_ids_json,
         protections_json = excluded.protections_json,
         crop_json = excluded.crop_json,
         updated_at = excluded.updated_at`
    );
    for (const row of staged.values()) upsert.run(row);
  })();
}

async function performHarvest() {
  const db = getDatabase();
  harvestStatus.beginHarvest(db, STATUS);

  // The bucket is fetched whole before anything is written: a failure
  // part-way leaves the previous store untouched.
  const sourceRows = await fetchAllRows(SEED_BUCKET, SEED_SELECT, {}, (done) => {
    setMeta(db, 'farming_seeds_progress', done);
  });

  // No catalogue means no crop ids to join: fail before touching the store
  // rather than writing a sweep of null ids.
  const mapping = await weirdgloop.getItemMapping();
  const catalogByName = new Map();
  for (const item of mapping) {
    if (item && item.name) catalogByName.set(normalizeName(item.name), item);
  }

  const staged = new Map();
  let skipped = 0;
  let unresolved = 0;
  for (const source of sourceRows) {
    const parsed = seedFromRow(source, catalogByName);
    if (!parsed) {
      skipped++;
      continue;
    }
    unresolved += parsed.unresolved;
    staged.set(parsed.row.page_name, parsed.row);
  }

  replaceStore(db, staged);

  setMeta(db, 'farming_seeds_imported', staged.size);
  setMeta(db, 'farming_seeds_unresolved_crops', unresolved);
  setMeta(db, 'farming_seeds_skipped', skipped);
  harvestStatus.finishHarvest(db, STATUS);
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves: failures are logged and recorded as status 'error'.
function runFarmingSeedHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('Farming seed harvest failed:', error && error.message);
      try {
        harvestStatus.failHarvest(getDatabase(), STATUS);
      } catch (metaError) {
        console.error('Farming seed harvest status update failed:', metaError && metaError.message);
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

function getFarmingSeedHarvestStatus() {
  return harvestStatus.readHarvestStatus(getDatabase(), STATUS, currentRun !== null);
}

// The farming calculator's rows for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): one per stored seed page — the
// calculator serves this store read-only — with the page it cites, its one
// skill and the crops the seed grows, ids aligned to the stored names.
function listRows() {
  const rows = getDatabase()
    .prepare(
      'SELECT page_name, crop_names_json, crop_item_ids_json FROM farming_seeds ORDER BY page_name'
    )
    .all();
  return rows.map((row) => {
    const names = parseJsonArrayText(row.crop_names_json);
    const ids = parseJsonArrayText(row.crop_item_ids_json);
    return {
      calculator: 'farming',
      label: row.page_name,
      wiki_page: row.page_name,
      skill: 'Farming',
      outputs: names.map((name, index) => {
        const id = ids[index];
        return Number.isFinite(id) ? { name, id } : { name };
      })
    };
  });
}

// A stored JSON column's array, or [] when it is absent or unreadable: a
// broken row shows up as a row with no outputs, never a failed check.
function parseJsonArrayText(text) {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

module.exports = {
  runFarmingSeedHarvest,
  isRunning,
  getFarmingSeedHarvestStatus,
  listRows
};
