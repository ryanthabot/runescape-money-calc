// Harvests the wiki's Archaeology collection data into a local, priced-ready
// store (Goal 7, part 1). It mirrors the wiki's own
// Module:Archaeology collection costs:
// - collections come from `infobox_collection`, excluding the
//   'Museum - Training Weapons' entry and pages in Category:Recurring content;
// - membership comes from `infobox_collection_artefacts`;
// - each artefact's materials and Archaeology level/experience come from the
//   `recipe` bucket, matched on production_main_output;
// - chronotes come from `infobox_artefact`, joined on the recipe's page name.
//
// Field shapes verified live against the Bucket API (2026-12-20):
// - infobox_collection repeats first/first_quantity/recurring/recurring_quantity
//   as arrays and carries page_name, name, level, chronotes, collector,
//   achievement, artefacts and release_date;
// - infobox_collection_artefacts is {collection, artefact, index};
// - production_main_output is a repeated field, production_json is a JSON
//   string whose skills/materials entries carry string numbers;
// - infobox_artefact is keyed by page_name and carries chronotes.
//
// This stores what the wiki knows; it prices nothing (the calculator joins
// current catalogue prices later). Status/counters live in harvest_meta under
// archaeology_* keys; runs are fire-and-forget safe (errors are logged and
// recorded, never thrown), and the store is only touched after every bucket
// and the item catalogue have succeeded.

const { fetchAllRows } = require('./wikiBucket');
const weirdgloop = require('./weirdgloop');
const harvestStatus = require('./harvestStatus');
const { getDatabase } = require('../models/database');

const COLLECTION_SELECT = [
  'page_name',
  'name',
  'level',
  'first',
  'first_quantity',
  'recurring',
  'recurring_quantity',
  'chronotes',
  'collector',
  'achievement',
  'artefacts',
  'release_date'
];

const MEMBERSHIP_SELECT = ['collection', 'artefact', 'index'];
const RECIPE_SELECT = ['page_name', 'production_json', 'production_main_output'];
const ARTEFACT_INFO_SELECT = ['page_name', 'chronotes'];

// The wiki module's own exclusions.
const EXCLUDED_COLLECTION = 'Museum - Training Weapons';
const RECURRING_CATEGORY = 'Category:Recurring content';

// Each OR condition is a table of its own; keep the query string (a GET
// parameter) comfortably short by batching the artefact names.
const RECIPE_BATCH_SIZE = 40;

let currentRun = null;

// The status shape and the figures it records (services/harvestStatus.js).
const STATUS = {
  prefix: 'archaeology',
  counters: {
    collections: 'archaeology_collections',
    artefacts: 'archaeology_artefacts',
    materials: 'archaeology_materials',
    unresolved: 'archaeology_unresolved',
    skipped: 'archaeology_skipped',
    progress: {
      collections: 'archaeology_progress_collections',
      artefacts: 'archaeology_progress_artefacts',
      recipes: 'archaeology_progress_recipes'
    }
  },
  progress: {
    collections: 'archaeology_progress_collections',
    artefacts: 'archaeology_progress_artefacts',
    recipes: 'archaeology_progress_recipes'
  }
};

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

// Catalogue names and bucket names disagree on casing/whitespace; compare on a
// collapsed lowercase form.
function normalizeName(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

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

function parseJsonColumn(raw) {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Collection row -> store row, or { skipped: true } for the wiki module's
// excluded collection (and for a row with no page name).
function collectionFromRow(row) {
  const pageName = toTextOrNull(row.page_name);
  if (!pageName) return { skipped: true };
  const name = toTextOrNull(row.name) || pageName;
  if (name === EXCLUDED_COLLECTION) return { skipped: true };
  return {
    row: {
      page_name: pageName,
      name,
      level: toNumberOrNull(row.level),
      chronotes: toNumberOrNull(row.chronotes),
      artefacts_count: toNumberOrNull(row.artefacts),
      collector: toTextOrNull(row.collector),
      achievement: toTextOrNull(row.achievement),
      release_date: toTextOrNull(row.release_date),
      first: toJsonArray(row.first),
      first_quantity: toJsonArray(row.first_quantity),
      recurring: toJsonArray(row.recurring),
      recurring_quantity: toJsonArray(row.recurring_quantity)
    }
  };
}

// Recipe row -> { page_name, outputs[], level, experience, materials[] }.
// Materials keep the wiki's names and numeric quantities; the damaged-artefact
// input is filtered per artefact by the caller, exactly as the wiki module does.
function recipeFromRow(row) {
  const pageName = toTextOrNull(row.page_name);
  const production = parseJsonColumn(row.production_json);
  if (!pageName || !production || typeof production !== 'object') return null;

  const rawOutputs = row.production_main_output;
  const outputs = (Array.isArray(rawOutputs) ? rawOutputs : rawOutputs == null ? [] : [rawOutputs])
    .map((output) => toTextOrNull(output))
    .filter(Boolean);

  const skills = Array.isArray(production.skills) ? production.skills : [];
  const archaeology = skills.find(
    (skill) => skill && String(skill.name || '').trim().toLowerCase() === 'archaeology'
  );

  const materials = [];
  for (const material of Array.isArray(production.materials) ? production.materials : []) {
    const name = material && toTextOrNull(material.name);
    if (!name) continue;
    materials.push({ name, quantity: toNumberOrNull(material.quantity) });
  }

  return {
    page_name: pageName,
    outputs,
    level: archaeology ? toNumberOrNull(archaeology.level) : null,
    experience: archaeology ? toNumberOrNull(archaeology.experience) : null,
    materials
  };
}

// Sweep rows whose natural-key identity is absent from this sweep, then upsert
// the rest. ON CONFLICT keeps each surviving row's id (its identity) stable.
function replaceStore(db, collections, memberships, artefacts, materials) {
  db.transaction(() => {
    const deleteCollection = db.prepare('DELETE FROM archaeology_collections WHERE id = ?');
    for (const row of db.prepare('SELECT id, page_name FROM archaeology_collections').all()) {
      if (!collections.has(row.page_name)) deleteCollection.run(row.id);
    }

    const deleteMembership = db.prepare('DELETE FROM archaeology_collection_artefacts WHERE id = ?');
    for (const row of db
      .prepare('SELECT id, collection_page_name, artefact_page_name FROM archaeology_collection_artefacts')
      .all()) {
      if (!memberships.has(`${row.collection_page_name}\u0000${row.artefact_page_name}`)) {
        deleteMembership.run(row.id);
      }
    }

    const deleteArtefact = db.prepare('DELETE FROM archaeology_artefacts WHERE id = ?');
    for (const row of db.prepare('SELECT id, page_name FROM archaeology_artefacts').all()) {
      if (!artefacts.has(row.page_name)) deleteArtefact.run(row.id);
    }

    const deleteMaterial = db.prepare('DELETE FROM archaeology_artefact_materials WHERE id = ?');
    for (const row of db
      .prepare('SELECT id, artefact_page_name, material_name FROM archaeology_artefact_materials')
      .all()) {
      if (!materials.has(`${row.artefact_page_name}\u0000${row.material_name}`)) {
        deleteMaterial.run(row.id);
      }
    }

    const upsertCollection = db.prepare(
      `INSERT INTO archaeology_collections
         (page_name, name, level, chronotes, artefacts_count, collector,
          achievement, release_date, first, first_quantity, recurring,
          recurring_quantity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(page_name) DO UPDATE SET
         name = excluded.name,
         level = excluded.level,
         chronotes = excluded.chronotes,
         artefacts_count = excluded.artefacts_count,
         collector = excluded.collector,
         achievement = excluded.achievement,
         release_date = excluded.release_date,
         first = excluded.first,
         first_quantity = excluded.first_quantity,
         recurring = excluded.recurring,
         recurring_quantity = excluded.recurring_quantity`
    );
    for (const c of collections.values()) {
      upsertCollection.run(
        c.page_name,
        c.name,
        c.level,
        c.chronotes,
        c.artefacts_count,
        c.collector,
        c.achievement,
        c.release_date,
        c.first,
        c.first_quantity,
        c.recurring,
        c.recurring_quantity
      );
    }

    const upsertMembership = db.prepare(
      `INSERT INTO archaeology_collection_artefacts
         (collection_page_name, artefact_page_name, position, item_id)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(collection_page_name, artefact_page_name) DO UPDATE SET
         position = excluded.position,
         item_id = excluded.item_id`
    );
    for (const m of memberships.values()) {
      upsertMembership.run(m.collection_page_name, m.artefact_page_name, m.position, m.item_id);
    }

    const upsertArtefact = db.prepare(
      `INSERT INTO archaeology_artefacts
         (page_name, item_id, chronotes, level, experience)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(page_name) DO UPDATE SET
         item_id = excluded.item_id,
         chronotes = excluded.chronotes,
         level = excluded.level,
         experience = excluded.experience`
    );
    for (const a of artefacts.values()) {
      upsertArtefact.run(a.page_name, a.item_id, a.chronotes, a.level, a.experience);
    }

    const upsertMaterial = db.prepare(
      `INSERT INTO archaeology_artefact_materials
         (artefact_page_name, material_name, item_id, quantity)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(artefact_page_name, material_name) DO UPDATE SET
         item_id = excluded.item_id,
         quantity = excluded.quantity`
    );
    for (const m of materials.values()) {
      upsertMaterial.run(m.artefact_page_name, m.material_name, m.item_id, m.quantity);
    }
  })();
}

async function performHarvest() {
  const db = getDatabase();
  harvestStatus.beginHarvest(db, STATUS);

  // Everything is fetched whole before anything is written: a failure
  // part-way leaves the previous store untouched.
  const collectionRows = await fetchAllRows(
    'infobox_collection',
    COLLECTION_SELECT,
    { whereNotCategory: RECURRING_CATEGORY },
    (done) => setMeta(db, 'archaeology_progress_collections', done)
  );
  const membershipRows = await fetchAllRows(
    'infobox_collection_artefacts',
    MEMBERSHIP_SELECT,
    {},
    (done) => setMeta(db, 'archaeology_progress_artefacts', done)
  );

  let skipped = 0;

  const collections = new Map();
  for (const row of collectionRows) {
    const parsed = collectionFromRow(row);
    if (parsed.skipped) {
      skipped++;
      continue;
    }
    collections.set(parsed.row.page_name, parsed.row);
  }

  // Membership only matters for a collection that survived the exclusions.
  const memberships = new Map();
  const artefactNames = new Set();
  for (const row of membershipRows) {
    const collection = toTextOrNull(row.collection);
    const artefact = toTextOrNull(row.artefact);
    if (!collection || !artefact || !collections.has(collection)) {
      skipped++;
      continue;
    }
    memberships.set(`${collection}\u0000${artefact}`, {
      collection_page_name: collection,
      artefact_page_name: artefact,
      position: toNumberOrNull(row.index),
      item_id: null // resolved below
    });
    artefactNames.add(artefact);
  }

  const names = [...artefactNames].sort();
  const recipeRows = [];
  for (let i = 0; i < names.length; i += RECIPE_BATCH_SIZE) {
    const batch = names.slice(i, i + RECIPE_BATCH_SIZE);
    const rows = await fetchAllRows(
      'recipe',
      RECIPE_SELECT,
      { whereAny: { column: 'production_main_output', values: batch } },
      (done) => setMeta(db, 'archaeology_progress_recipes', recipeRows.length + done)
    );
    recipeRows.push(...rows);
  }

  const artefactInfoRows =
    names.length > 0 ? await fetchAllRows('infobox_artefact', ARTEFACT_INFO_SELECT, {}) : [];

  // No catalogue means no item ids to join: fail before touching the store
  // rather than writing a sweep of null ids.
  const mapping = await weirdgloop.getItemMapping();
  const catalogByName = new Map();
  for (const item of mapping) {
    if (item && item.name) catalogByName.set(normalizeName(item.name), item);
  }

  const infoByPage = new Map();
  for (const row of artefactInfoRows) {
    const pageName = toTextOrNull(row.page_name);
    if (pageName) infoByPage.set(pageName, toNumberOrNull(row.chronotes));
  }

  // One recipe per artefact output; a row producing several artefacts serves
  // each of them, without being counted twice.
  const recipeByOutput = new Map();
  for (const row of recipeRows) {
    const recipe = recipeFromRow(row);
    if (!recipe) {
      skipped++;
      continue;
    }
    for (const output of recipe.outputs) {
      if (artefactNames.has(output) && !recipeByOutput.has(output)) {
        recipeByOutput.set(output, recipe);
      }
    }
  }

  const artefacts = new Map();
  const materials = new Map();
  let unresolved = 0;

  for (const name of names) {
    const item = catalogByName.get(normalizeName(name));
    if (!item) unresolved++;
    const recipe = recipeByOutput.get(name) || null;
    // The chronotes join is on the recipe's page name (the wiki module's join).
    const infoPage = recipe ? recipe.page_name : name;
    const artefact = {
      page_name: name,
      item_id: item ? Number(item.id) : null,
      chronotes: infoByPage.has(infoPage) ? infoByPage.get(infoPage) : null,
      level: recipe ? recipe.level : null,
      experience: recipe ? recipe.experience : null
    };
    artefacts.set(name, artefact);

    // Mirror the wiki module: the artefact's own (damaged) input is not a
    // material cost. Its identity is the recipe's page name.
    const ownName = recipe ? recipe.page_name : name;
    for (const material of recipe ? recipe.materials : []) {
      if (String(material.name).startsWith(ownName)) continue;
      const materialItem = catalogByName.get(normalizeName(material.name));
      if (!materialItem) unresolved++;
      materials.set(`${name}\u0000${material.name}`, {
        artefact_page_name: name,
        material_name: material.name,
        item_id: materialItem ? Number(materialItem.id) : null,
        quantity: material.quantity
      });
    }
  }

  // Membership item ids are resolved from the same catalogue snapshot.
  for (const membership of memberships.values()) {
    const item = catalogByName.get(normalizeName(membership.artefact_page_name));
    membership.item_id = item ? Number(item.id) : null;
  }

  replaceStore(db, collections, memberships, artefacts, materials);

  setMeta(db, 'archaeology_collections', collections.size);
  setMeta(db, 'archaeology_artefacts', artefacts.size);
  setMeta(db, 'archaeology_materials', materials.size);
  setMeta(db, 'archaeology_unresolved', unresolved);
  setMeta(db, 'archaeology_skipped', skipped);
  harvestStatus.finishHarvest(db, STATUS);
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves — failures are logged and recorded as status 'error'.
function runArchaeologyHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('Archaeology harvest failed:', error && error.message);
      try {
        harvestStatus.failHarvest(getDatabase(), STATUS);
      } catch (metaError) {
        console.error('Archaeology harvest status update failed:', metaError && metaError.message);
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

function getArchaeologyHarvestStatus() {
  return harvestStatus.readHarvestStatus(getDatabase(), STATUS, currentRun !== null);
}

// The collection calculator's rows for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): one per stored collection
// page — the calculator serves the store read-only — its one skill and the
// hand-in's payout, the Chronotes item the route prices as the collection's
// value (the same commodity `routes/calculators.js` names CHRONOTES_ITEM_NAME).
function listRows() {
  const rows = getDatabase()
    .prepare('SELECT page_name, name FROM archaeology_collections ORDER BY page_name')
    .all();
  return rows.map((row) => ({
    calculator: 'archaeology',
    label: row.name,
    wiki_page: row.page_name,
    skill: 'Archaeology',
    outputs: [{ name: 'Chronotes' }]
  }));
}

module.exports = {
  runArchaeologyHarvest,
  isRunning,
  getArchaeologyHarvestStatus,
  listRows,
  // Parsing helpers are pure; the tests pin them directly.
  collectionFromRow,
  recipeFromRow
};
