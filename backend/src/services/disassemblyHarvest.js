// Harvests the wiki's structured `disassembly` bucket into disassembly_items,
// joined against the RS3 item catalogue. This is the substrate for Goal 7's
// Invention disassembly calculator: it stores what the wiki knows, it prices
// nothing (prices are computed live by the later routes). The wiki's
// per-category chance table is repository data beside this file
// (services/disassemblyChances.js over backend/src/data/
// disassembly-chances.json); the harvested rows carry each item's own
// resolved profile, including its weights, in raw_json.
//
// Field shapes verified live against the Bucket API (2026-12-20; 12,168 rows):
// - `json` arrives as a JSON STRING holding the resolved profile: totalweight,
//   mat_quantity, xp, junk (an array of percentages), materials (the weight
//   table in component display names), mastermod (the wiki's own master
//   modifier), level, item_quantity, version (level tiers), special (a
//   special material's chance/quantity) and calcvalue where stated;
// - normal_materials / special_materials / transformed_items are repeated
//   fields, so arrays (or a single value);
// - `augmented` serializes true as '' and omits the key when false;
// - estimated_cost / recurring_cost are free text as the wiki states them
//   (often absent), estimated_cost_per / recurring_cost_per integers;
// - `name` alone is NOT an identity: one item can carry several profiles
//   (Onyx amulet has a jewellery and an unstrung-jewellery profile at level
//   90; Warpriest armour repeats its name per level tier), and the bucket
//   itself repeats some byte-identical rows (Clue scroll (CS Week) 29
//   times). Identity is therefore (name, level, profile_key) where
//   profile_key hashes the whole row — identical rows collapse to one stored
//   row, distinct profiles stay distinct.
//
// Status/counters live in harvest_meta under disassembly_* keys; runs are
// fire-and-forget safe (errors are logged and recorded, never thrown), and
// the store is only touched after the bucket and the item catalogue have
// both succeeded.

const crypto = require('crypto');
const { fetchAllRows } = require('./wikiBucket');
const weirdgloop = require('./weirdgloop');
const harvestStatus = require('./harvestStatus');
const { getDatabase } = require('../models/database');

const DISASSEMBLY_SELECT = [
  'name',
  'category',
  'level',
  'normal_materials',
  'special_materials',
  'augmented',
  'estimated_cost',
  'estimated_cost_per',
  'transformed_items',
  'recurring_cost',
  'recurring_cost_per',
  'required_quantity',
  'normal_material_quantity',
  'json'
];

let currentRun = null;

// The status shape and the figures it records (services/harvestStatus.js).
const STATUS = {
  prefix: 'disassembly',
  counters: {
    imported: 'disassembly_imported',
    unresolved: 'disassembly_unresolved',
    skipped: 'disassembly_skipped',
    progress: 'disassembly_progress'
  },
  progress: { rows: 'disassembly_progress' }
};

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

// Catalogue names and bucket names disagree on casing/whitespace; compare on a
// collapsed lowercase form.
function normalizeName(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

// Bucket booleans serialize true as '' and omit the key when false.
function isTrue(raw) {
  if (raw === undefined || raw === null || raw === false) return false;
  const s = String(raw).trim().toLowerCase();
  return s === '' || s === 'true' || s === 'yes' || s === '1';
}

// Bucket numbers arrive as numbers or strings; free text and blanks become
// null.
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

// Repeated bucket fields arrive as arrays (or a single value); store them as
// JSON text so the calculator can read them back whole.
function toJsonArray(raw) {
  if (raw === null || raw === undefined) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  if (!list.length) return null;
  return JSON.stringify(list);
}

// The bucket's `json` column arrives as a JSON string; keep it verbatim so no
// stated field is lost.
function rawJson(raw) {
  if (raw === null || raw === undefined) return null;
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
}

// The identity's content half: a hash over the whole row, on a canonical
// (sorted-key) serialization so two sweeps hash equal rows equally.
function profileKey(source) {
  const canonical = JSON.stringify(source, Object.keys(source).sort());
  return crypto.createHash('sha1').update(canonical).digest('hex');
}

// Returns { row, resolved } for a usable row, or null for one the store
// cannot represent (no item name). An item the catalogue does not know is
// still stored: item_id stays null and the caller counts it.
function disassemblyFromRow(source, catalogByName) {
  const name = toTextOrNull(source.name);
  if (!name) return null;
  const item = catalogByName.get(normalizeName(name));
  return {
    row: {
      name,
      level: toNumberOrNull(source.level),
      category: toTextOrNull(source.category),
      normal_materials: toJsonArray(source.normal_materials),
      special_materials: toJsonArray(source.special_materials),
      augmented: isTrue(source.augmented) ? 1 : 0,
      estimated_cost: toTextOrNull(source.estimated_cost),
      estimated_cost_per: toNumberOrNull(source.estimated_cost_per),
      transformed_items: toJsonArray(source.transformed_items),
      recurring_cost: toTextOrNull(source.recurring_cost),
      recurring_cost_per: toNumberOrNull(source.recurring_cost_per),
      required_quantity: toNumberOrNull(source.required_quantity),
      normal_material_quantity: toNumberOrNull(source.normal_material_quantity),
      item_id: item && item.id !== null && item.id !== undefined ? Number(item.id) : null,
      raw_json: rawJson(source.json),
      profile_key: profileKey(source)
    },
    resolved: Boolean(item)
  };
}

// Sweep rows whose identity is absent from this sweep, then upsert the rest.
// ON CONFLICT keeps each surviving row's id (and therefore its identity).
function replaceStore(db, staged) {
  db.transaction(() => {
    const keys = new Set(staged.keys());
    const del = db.prepare('DELETE FROM disassembly_items WHERE id = ?');
    for (const row of db.prepare('SELECT id, name, level, profile_key FROM disassembly_items').all()) {
      if (!keys.has(`${row.name}\u0000${row.level}\u0000${row.profile_key}`)) del.run(row.id);
    }

    const upsert = db.prepare(
      `INSERT INTO disassembly_items
         (name, level, category, normal_materials, special_materials, augmented,
          estimated_cost, estimated_cost_per, transformed_items, recurring_cost,
          recurring_cost_per, required_quantity, normal_material_quantity,
          item_id, raw_json, profile_key)
       VALUES
         (@name, @level, @category, @normal_materials, @special_materials, @augmented,
          @estimated_cost, @estimated_cost_per, @transformed_items, @recurring_cost,
          @recurring_cost_per, @required_quantity, @normal_material_quantity,
          @item_id, @raw_json, @profile_key)
       ON CONFLICT(name, level, profile_key) DO UPDATE SET
         category = excluded.category,
         normal_materials = excluded.normal_materials,
         special_materials = excluded.special_materials,
         augmented = excluded.augmented,
         estimated_cost = excluded.estimated_cost,
         estimated_cost_per = excluded.estimated_cost_per,
         transformed_items = excluded.transformed_items,
         recurring_cost = excluded.recurring_cost,
         recurring_cost_per = excluded.recurring_cost_per,
         required_quantity = excluded.required_quantity,
         normal_material_quantity = excluded.normal_material_quantity,
         item_id = excluded.item_id,
         raw_json = excluded.raw_json`
    );
    for (const row of staged.values()) upsert.run(row);
  })();
}

async function performHarvest() {
  const db = getDatabase();
  harvestStatus.beginHarvest(db, STATUS);

  // The bucket is fetched whole before anything is written: a failure
  // part-way leaves the previous store untouched.
  const sourceRows = await fetchAllRows('disassembly', DISASSEMBLY_SELECT, {}, (done) => {
    setMeta(db, 'disassembly_progress', done);
  });

  // No catalogue means no item ids to join: fail before touching the store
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
    const parsed = disassemblyFromRow(source, catalogByName);
    if (!parsed) {
      skipped++;
      continue;
    }
    if (!parsed.resolved) unresolved++;
    staged.set(`${parsed.row.name}\u0000${parsed.row.level}\u0000${parsed.row.profile_key}`, parsed.row);
  }

  replaceStore(db, staged);

  setMeta(db, 'disassembly_imported', staged.size);
  setMeta(db, 'disassembly_unresolved', unresolved);
  setMeta(db, 'disassembly_skipped', skipped);
  harvestStatus.finishHarvest(db, STATUS);
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves — failures are logged and recorded as status 'error'.
function runDisassemblyHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('Disassembly harvest failed:', error && error.message);
      try {
        harvestStatus.failHarvest(getDatabase(), STATUS);
      } catch (metaError) {
        console.error('Disassembly harvest status update failed:', metaError && metaError.message);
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

function getDisassemblyHarvestStatus() {
  return harvestStatus.readHarvestStatus(getDatabase(), STATUS, currentRun !== null);
}

// The disassembly calculator's rows for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): one per stored profile — the
// item page the calculator serves — and its one skill. It states no output
// items: disassembly yields untradeable invention components, nothing a
// Methods row could share an output item with, so only the page check applies.
function listRows() {
  const rows = getDatabase()
    .prepare('SELECT DISTINCT name FROM disassembly_items ORDER BY name')
    .all();
  return rows.map((row) => ({
    calculator: 'disassembly',
    label: row.name,
    wiki_page: row.name,
    skill: 'Invention',
    outputs: []
  }));
}

module.exports = {
  runDisassemblyHarvest,
  isRunning,
  getDisassemblyHarvestStatus,
  listRows,
  // Parsing helper is pure; the tests pin it directly.
  disassemblyFromRow
};
