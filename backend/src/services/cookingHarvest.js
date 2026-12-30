// Harvests the wiki's structured `recipe` bucket, Category:Food with
// conditional burn immunity, into cooking_foods. This is the substrate for
// Goal 7's Cooking money-maker: the same rows the wiki's own Cooking
// burn-level table renders (Module:Cooking burn level table, on
// Cooking/Burn level) and that Calculator:Cooking/Fish profit prices
// against. The store holds what the wiki knows — raw → cooked pairs, the
// Cooking level and XP, and the per-variant no-burn levels (range, fire,
// cooking gauntlets, Cook-o-matic 25) kept as stated — it prices nothing
// (prices are computed live by the calculator).
//
// Field shapes verified live against the Bucket API (2026-12-29):
// - production_json is a JSON string; its materials and outputs are entry
//   objects with a page/name, and skills carries the Cooking entry's level
//   and experience (both as strings);
// - the no-burn levels are text: a number ("34"), "Never" (the food never
//   stops burning on that variant — sharks, without gauntlets), "Unknown"
//   (the Cook-o-matic level is not stated) or absent;
// - facility is a string ("Range, Fire") and ticks a string ("4");
// - page_name repeats legitimately (one page cooks several raw foods), so
//   the identity is the (page_name, raw food, facility) triple in store_key.
//
// Status/counters live in harvest_meta under cooking_foods_* keys; runs are
// fire-and-forget safe (errors are logged and recorded, never thrown), and
// the store is only touched after the bucket has been fetched whole and
// every row parsed. A malformed JSON column drops that row with a count,
// never the sweep.
//
// The wiki module's own row rules are mirrored here: it renders a recipe
// only when its Cooking skill entry is present and its process is not the
// never-burning Bake Pie spell (Module:Cooking burn level table, p.main).

const { fetchAllRows } = require('./wikiBucket');
const weirdgloop = require('./weirdgloop');
const harvestStatus = require('./harvestStatus');
const { getDatabase } = require('../models/database');

const COOKING_BUCKET = 'recipe';

const COOKING_SELECT = ['page_name', 'production_json'];

// The bucket category the wiki's own Cooking burn-level table queries —
// passed as the Bucket bare-string where, exactly as the module does.
const COOKING_CATEGORY = 'Category:Food with conditional burn immunity';

// The never-burning Bake Pie spell (Lunar spellbook): the wiki module's own
// exclusion — the rows state no burn behaviour to model.
const BAKE_PIE_PROCESS = 'Bake Pie';

let currentRun = null;

// The status shape and the figures it records (services/harvestStatus.js).
const STATUS = {
  prefix: 'cooking_foods',
  counters: {
    imported: 'cooking_foods_imported',
    unresolved: 'cooking_foods_unresolved',
    skipped: 'cooking_foods_skipped',
    progress: 'cooking_foods_progress'
  },
  progress: { rows: 'cooking_foods_progress' }
};

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

// Catalogue names and bucket names disagree on casing/whitespace; compare on
// a collapsed lowercase form.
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

// The members flag arrives as "Yes"/"No".
function toMembersFlag(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim().toLowerCase();
  if (/^y/.test(s)) return 1;
  if (/^n/.test(s)) return 0;
  return null;
}

// The no-burn levels are kept verbatim — a level ("34"), "Never", "Unknown"
// or null when the wiki states none — so the calculator can distinguish all
// three shapes.
function toStopBurnText(raw) {
  return toTextOrNull(raw);
}

// The entry name of a production_json materials/outputs entry (an object
// with a name, as the wiki module reads it).
function entryName(entry) {
  const name = entry && typeof entry === 'object' ? entry.name : entry;
  return toTextOrNull(name);
}

// Returns { row, unresolved } for a usable row, or null for one the store
// cannot represent (no page name, malformed JSON, or a row the wiki module
// itself would not render). A raw or cooked food the catalogue does not know
// is still stored: its id stays null and is counted.
function foodFromRow(source, catalogByName) {
  const pageName = source.page_name ? String(source.page_name).trim() : '';
  if (!pageName) return null;

  let production;
  try {
    production = JSON.parse(source.production_json);
  } catch {
    return null;
  }
  if (!production || typeof production !== 'object') return null;

  // The wiki module's own rules: only recipes whose Cooking skill entry is
  // present, and never the never-burning Bake Pie spell.
  if (toTextOrNull(production.process) === BAKE_PIE_PROCESS) return null;
  const skills = Array.isArray(production.skills) ? production.skills : [];
  const cook = skills.find((s) => s && toTextOrNull(s.name) === 'Cooking');
  if (!cook) return null;

  const materials = Array.isArray(production.materials) ? production.materials : [];
  const outputs = Array.isArray(production.outputs) ? production.outputs : [];
  const rawName = entryName(materials[0]);
  const cookedName = entryName(outputs[0]);
  if (!rawName || !cookedName) return null;

  let unresolved = 0;
  const rawItem = catalogByName.get(normalizeName(rawName));
  const cookedItem = catalogByName.get(normalizeName(cookedName));
  let rawItemId = null;
  if (rawItem && rawItem.id !== null && rawItem.id !== undefined) rawItemId = rawItem.id;
  else unresolved++;
  let cookedItemId = null;
  if (cookedItem && cookedItem.id !== null && cookedItem.id !== undefined) cookedItemId = cookedItem.id;
  else unresolved++;

  const facilityText = toJsonArrayText(production.facility);

  return {
    unresolved,
    row: {
      // One page cooks several raw foods (Cooked meat from beef, rat, bear
      // and wolf meat) and the bucket states facility variants separately,
      // so the triple is the row's stable identity.
      store_key: [pageName, rawName, facilityText || ''].join('\u0000'),
      page_name: pageName,
      raw_name: rawName,
      raw_item_id: rawItemId,
      cooked_name: cookedName,
      cooked_item_id: cookedItemId,
      level: toNumberOrNull(cook.level),
      xp: toNumberOrNull(cook.experience),
      ticks: toTextOrNull(production.ticks),
      members: toMembersFlag(production.members),
      facility_json: facilityText,
      stops_burning_range: toStopBurnText(production.noburnlevel),
      stops_burning_fire: toStopBurnText(production.fireburn),
      stops_burning_gauntlets_range: toStopBurnText(production.gauntlets),
      stops_burning_gauntlets_fire: toStopBurnText(production.firegaunt),
      stops_burning_cook_o_matic: toStopBurnText(production.cookmatic),
      process: toTextOrNull(production.process),
      production_json: typeof source.production_json === 'string'
        ? source.production_json
        : JSON.stringify(production),
      updated_at: new Date().toISOString()
    }
  };
}

// Sweep rows whose identity is absent from this sweep, then upsert the rest.
// ON CONFLICT keeps each surviving row's identity across harvests.
function replaceStore(db, staged) {
  db.transaction(() => {
    const keys = new Set(staged.keys());
    const del = db.prepare('DELETE FROM cooking_foods WHERE store_key = ?');
    for (const row of db.prepare('SELECT store_key FROM cooking_foods').all()) {
      if (!keys.has(row.store_key)) del.run(row.store_key);
    }

    const upsert = db.prepare(
      `INSERT INTO cooking_foods
         (store_key, page_name, raw_name, raw_item_id, cooked_name, cooked_item_id,
          level, xp, ticks, members, facility_json,
          stops_burning_range, stops_burning_fire, stops_burning_gauntlets_range,
          stops_burning_gauntlets_fire, stops_burning_cook_o_matic,
          process, production_json, updated_at)
       VALUES
         (@store_key, @page_name, @raw_name, @raw_item_id, @cooked_name, @cooked_item_id,
          @level, @xp, @ticks, @members, @facility_json,
          @stops_burning_range, @stops_burning_fire, @stops_burning_gauntlets_range,
          @stops_burning_gauntlets_fire, @stops_burning_cook_o_matic,
          @process, @production_json, @updated_at)
       ON CONFLICT(store_key) DO UPDATE SET
         page_name = excluded.page_name,
         raw_name = excluded.raw_name,
         raw_item_id = excluded.raw_item_id,
         cooked_name = excluded.cooked_name,
         cooked_item_id = excluded.cooked_item_id,
         level = excluded.level,
         xp = excluded.xp,
         ticks = excluded.ticks,
         members = excluded.members,
         facility_json = excluded.facility_json,
         stops_burning_range = excluded.stops_burning_range,
         stops_burning_fire = excluded.stops_burning_fire,
         stops_burning_gauntlets_range = excluded.stops_burning_gauntlets_range,
         stops_burning_gauntlets_fire = excluded.stops_burning_gauntlets_fire,
         stops_burning_cook_o_matic = excluded.stops_burning_cook_o_matic,
         process = excluded.process,
         production_json = excluded.production_json,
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
  const sourceRows = await fetchAllRows(
    COOKING_BUCKET,
    COOKING_SELECT,
    { whereCategory: COOKING_CATEGORY },
    (done) => {
      setMeta(db, 'cooking_foods_progress', done);
    }
  );

  // No catalogue means no raw/cooked ids to join: fail before touching the
  // store rather than writing a sweep of null ids.
  const mapping = await weirdgloop.getItemMapping();
  const catalogByName = new Map();
  for (const item of mapping) {
    if (item && item.name) catalogByName.set(normalizeName(item.name), item);
  }

  const staged = new Map();
  let skipped = 0;
  let unresolved = 0;
  for (const source of sourceRows) {
    const parsed = foodFromRow(source, catalogByName);
    if (!parsed) {
      skipped++;
      continue;
    }
    // The bucket repeats identical rows (cache duplicates): the first wins
    // and the repeat is counted skipped, like the methods harvest's tuples.
    if (staged.has(parsed.row.store_key)) {
      skipped++;
      continue;
    }
    unresolved += parsed.unresolved;
    staged.set(parsed.row.store_key, parsed.row);
  }

  replaceStore(db, staged);

  setMeta(db, 'cooking_foods_imported', staged.size);
  setMeta(db, 'cooking_foods_unresolved', unresolved);
  setMeta(db, 'cooking_foods_skipped', skipped);
  harvestStatus.finishHarvest(db, STATUS);
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves: failures are logged and recorded as status 'error'.
function runCookingHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('Cooking harvest failed:', error && error.message);
      try {
        harvestStatus.failHarvest(getDatabase(), STATUS);
      } catch (metaError) {
        console.error('Cooking harvest status update failed:', metaError && metaError.message);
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

function getCookingHarvestStatus() {
  return harvestStatus.readHarvestStatus(getDatabase(), STATUS, currentRun !== null);
}

// The (cooked food) names the curated seed methods of skill Cooking already
// carry — the other side of the structural no-duplicate rule (Goal 7). The
// methods table must hold the seeds: the routes call ensureSeeded first and
// so does calculatorsNoMethodDuplicates.test.js's beforeAll.
function seedCookedFoods(db) {
  const rows = db
    .prepare("SELECT outputs FROM methods WHERE source = 'seed' AND skill = 'Cooking'")
    .all();
  const names = new Set();
  for (const row of rows) {
    let parsed;
    try {
      parsed = JSON.parse(row.outputs);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    for (const output of parsed) {
      const name = entryName(output);
      if (name) names.add(normalizeName(name));
    }
  }
  return names;
}

// True when the stored row duplicates a Methods row under the structural
// rule (same output item under the same skill): the calculator complements
// Methods, so the route lists such a row as covered by Methods instead of
// pricing it again.
function inMethods(row, seedFoods) {
  return seedFoods.has(normalizeName(row.cooked_name));
}

// The cooking calculator's rows for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): one per stored raw → cooked
// pair the route serves — that is, minus the pairs Methods already carries
// as curated Cooking seeds — with the recipe page it cites, its one skill
// and the cooked food it makes, ids aligned to the stored names.
function listRows() {
  const db = getDatabase();
  const seedFoods = seedCookedFoods(db);
  const rows = db
    .prepare(
      `SELECT store_key, page_name, raw_name, raw_item_id, cooked_name, cooked_item_id
       FROM cooking_foods ORDER BY page_name, raw_name`
    )
    .all();
  const served = [];
  for (const row of rows) {
    if (inMethods(row, seedFoods)) continue;
    served.push({
      calculator: 'cooking',
      label: row.cooked_name || row.page_name,
      wiki_page: row.page_name,
      skill: 'Cooking',
      outputs: [
        row.cooked_item_id !== null && row.cooked_item_id !== undefined
          ? { name: row.cooked_name, id: row.cooked_item_id }
          : { name: row.cooked_name }
      ]
    });
  }
  return served;
}

module.exports = {
  runCookingHarvest,
  isRunning,
  getCookingHarvestStatus,
  listRows,
  foodFromRow,
  seedCookedFoods,
  inMethods,
  COOKING_BUCKET,
  COOKING_SELECT,
  COOKING_CATEGORY,
  BAKE_PIE_PROCESS,
  STATUS
};
