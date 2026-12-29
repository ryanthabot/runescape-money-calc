// Harvests the wiki's structured `dropsline` and `infobox_monster` buckets
// into monster_drops and monsters, joined against the RS3 item catalogue.
// This is the substrate for Goal 7's PvM calculators: it stores what the wiki
// knows, it prices nothing (prices are computed live by the later routes).
//
// Field shapes verified live against the Bucket API (2026-12-19):
// - drop_json arrives as a JSON STRING; its numbers are already numbers;
// - Rarity is free text: "Always", a fraction like "1/130" or "1/570,653.61",
//   or a word like "Rare"; Alt Rarities may carry exact fractions of its own;
// - rare_drop_table is a BOOLEAN serialized as '' when true (false omits it);
// - infobox_monster repeats a page once per version (version_anchor) and
//   omits is_members_only when false; slayer_category is an array.
//
// Status/counters live in harvest_meta under drops_* keys; runs are
// fire-and-forget safe (errors are logged and recorded, never thrown), and
// the store is only touched after both buckets have been fetched whole.
//
// drop_json also carries the wiki's own "Drop Value" per line, which the PvM
// calculator serves as its wiki-stated cross-check. It lives in
// monster_drops.drop_value, added by ensureDropValueColumn below.

const crypto = require('crypto');
const { fetchAllRows } = require('./wikiBucket');
const weirdgloop = require('./weirdgloop');
const harvestStatus = require('./harvestStatus');
const { getDatabase } = require('../models/database');

const MONSTER_SELECT = [
  'page_name',
  'version_anchor',
  'name',
  'combat_level',
  'life_points',
  'slayer_category',
  'slayer_level',
  'is_members_only'
];

const DROPS_SELECT = [
  'page_name',
  'item_name',
  'drop_json',
  'rare_drop_table',
  'needs_exact_rarity'
];

let currentRun = null;

// The status shape and the figures it records (services/harvestStatus.js).
const STATUS = {
  prefix: 'drops',
  counters: {
    monsters: 'drops_monsters',
    imported: 'drops_imported',
    unresolved: 'drops_unresolved',
    skipped: 'drops_skipped',
    progress: { monsters: 'drops_monsters_progress', drops: 'drops_progress' }
  },
  progress: { monsters: 'drops_monsters_progress', drops: 'drops_progress' }
};

// SQLite has no "ADD COLUMN IF NOT EXISTS" and every schema file re-runs at
// every start, so the column is added here behind a PRAGMA check, exactly like
// methodsSeed.ensureMethodColumns (see 006_wiki_identity.sql and
// 015_drop_values.sql). Idempotent: a second call finds the column.
function ensureDropValueColumn(db) {
  const columns = db.prepare('PRAGMA table_info(monster_drops)').all().map((c) => c.name);
  if (!columns.includes('drop_value')) {
    db.exec('ALTER TABLE monster_drops ADD COLUMN drop_value INTEGER');
  }
}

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

// Bucket numbers arrive as numbers or strings; free text becomes null.
function toNumberOrNull(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/,/g, '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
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

// "1/130", "1/570,653.61" and the common-table "7/100" are exact statements;
// "Always" is certainty. A word rarity ("Common", "Rare") states no exact
// chance, so it stays null rather than being guessed.
const RARITY_FRACTION = /^([1-9]\d*)\s*\/\s*([\d,]+(?:\.\d+)?)$/;

function parseRarityFraction(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text === '') return null;
  if (/^always$/i.test(text)) return 1;
  const match = text.match(RARITY_FRACTION);
  if (!match) return null;
  const numerator = Number(match[1].replace(/,/g, ''));
  const denominator = Number(match[2].replace(/,/g, ''));
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  // A chance is a fraction of one: 1 <= N <= M and M > 0.
  if (denominator <= 0 || numerator < 1 || numerator > denominator) return null;
  // The wiki's decimal denominator belongs to its 1/N shape ("1/570,653.61");
  // N/M is an integer statement.
  if (!Number.isInteger(denominator) && numerator !== 1) return null;
  return numerator / denominator;
}

// Alt Rarities is the wiki's exact statement beside a main rarity that may be
// a word or a luck-tier note, as [{value, text}] (verified live 2026-12-20).
// Its text goes through the same parser, so one rule decides what is exact.
function altRarityFraction(raw) {
  if (!Array.isArray(raw)) return null;
  for (const alt of raw) {
    if (!alt || typeof alt !== 'object') continue;
    const fraction = parseRarityFraction(alt.text);
    if (fraction !== null) return fraction;
  }
  return null;
}

function monsterFromRow(row) {
  const pageName = row.page_name ? String(row.page_name).trim() : '';
  if (!pageName) return null;
  const version = row.version_anchor == null ? '' : String(row.version_anchor).trim();
  const categories = Array.isArray(row.slayer_category)
    ? row.slayer_category
    : row.slayer_category
      ? [row.slayer_category]
      : null;
  return {
    page_name: pageName,
    version_anchor: version,
    name: row.name == null ? null : String(row.name),
    combat_level: toNumberOrNull(row.combat_level),
    life_points: toNumberOrNull(row.life_points),
    slayer_category: categories && categories.length ? JSON.stringify(categories) : null,
    slayer_level: toNumberOrNull(row.slayer_level),
    is_members_only: isTrue(row.is_members_only) ? 1 : 0
  };
}

// Returns { line, resolved } for a usable row, or { skipped: true } for one
// the store cannot represent. An item the catalogue does not know is still
// stored: item_id stays null and the caller counts it.
function dropFromRow(row, catalogByName) {
  const pageName = row.page_name ? String(row.page_name).trim() : '';
  const data = parseJsonColumn(row.drop_json);
  if (!pageName || !data || typeof data !== 'object') return { skipped: true };
  const itemName = row.item_name
    ? String(row.item_name).trim()
    : data['Dropped item']
      ? String(data['Dropped item']).trim()
      : '';
  if (!itemName) return { skipped: true };

  const item = catalogByName.get(normalizeName(itemName));
  const rawLine = typeof row.drop_json === 'string' ? row.drop_json : JSON.stringify(row.drop_json);
  const rarityRaw = data.Rarity == null ? null : String(data.Rarity);
  // A parsed main fraction always wins: an alt is a luck-conditional chance
  // stated beside it, never a correction of an exact main figure. The alt is
  // only a fallback for a main rarity the wiki states as a word.
  const rarityFraction =
    parseRarityFraction(rarityRaw) ?? altRarityFraction(data['Alt Rarities']);
  const needsExact = row.needs_exact_rarity == null ? '' : String(row.needs_exact_rarity).trim();

  return {
    line: {
      page_name: pageName,
      dropped_from: data['Dropped from'] == null ? null : String(data['Dropped from']),
      line_key: crypto.createHash('sha1').update(rawLine).digest('hex'),
      item_name: itemName,
      item_id: item ? Number(item.id) : null,
      quantity_low: toNumberOrNull(data['Quantity Low']),
      quantity_high: toNumberOrNull(data['Quantity High']),
      rolls: toNumberOrNull(data.Rolls),
      rarity_raw: rarityRaw,
      rarity_fraction: rarityFraction,
      rare_drop_table: isTrue(row.rare_drop_table) ? 1 : 0,
      needs_exact_rarity: needsExact === '' ? null : needsExact,
      drop_value: toNumberOrNull(data['Drop Value'])
    },
    resolved: Boolean(item)
  };
}

// Sweep rows whose identity is absent from this sweep, then upsert the rest.
// ON CONFLICT keeps each surviving row's id (and therefore its identity).
function replaceStore(db, monsters, drops) {
  db.transaction(() => {
    const deleteMonster = db.prepare('DELETE FROM monsters WHERE id = ?');
    const monsterKeys = new Set(monsters.keys());
    for (const row of db.prepare('SELECT id, page_name, version_anchor FROM monsters').all()) {
      if (!monsterKeys.has(`${row.page_name}\u0000${row.version_anchor}`)) {
        deleteMonster.run(row.id);
      }
    }

    const deleteDrop = db.prepare('DELETE FROM monster_drops WHERE id = ?');
    const dropKeys = new Set(drops.keys());
    for (const row of db.prepare('SELECT id, page_name, line_key FROM monster_drops').all()) {
      if (!dropKeys.has(`${row.page_name}\u0000${row.line_key}`)) {
        deleteDrop.run(row.id);
      }
    }

    const upsertMonster = db.prepare(
      `INSERT INTO monsters
         (page_name, version_anchor, name, combat_level, life_points,
          slayer_category, slayer_level, is_members_only)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(page_name, version_anchor) DO UPDATE SET
         name = excluded.name,
         combat_level = excluded.combat_level,
         life_points = excluded.life_points,
         slayer_category = excluded.slayer_category,
         slayer_level = excluded.slayer_level,
         is_members_only = excluded.is_members_only`
    );
    for (const m of monsters.values()) {
      upsertMonster.run(
        m.page_name,
        m.version_anchor,
        m.name,
        m.combat_level,
        m.life_points,
        m.slayer_category,
        m.slayer_level,
        m.is_members_only
      );
    }

    const upsertDrop = db.prepare(
      `INSERT INTO monster_drops
         (page_name, dropped_from, line_key, item_name, item_id, quantity_low,
          quantity_high, rolls, rarity_raw, rarity_fraction, rare_drop_table,
          needs_exact_rarity, drop_value)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(page_name, line_key) DO UPDATE SET
         dropped_from = excluded.dropped_from,
         item_name = excluded.item_name,
         item_id = excluded.item_id,
         quantity_low = excluded.quantity_low,
         quantity_high = excluded.quantity_high,
         rolls = excluded.rolls,
         rarity_raw = excluded.rarity_raw,
         rarity_fraction = excluded.rarity_fraction,
         rare_drop_table = excluded.rare_drop_table,
         needs_exact_rarity = excluded.needs_exact_rarity,
         drop_value = excluded.drop_value`
    );
    for (const d of drops.values()) {
      upsertDrop.run(
        d.page_name,
        d.dropped_from,
        d.line_key,
        d.item_name,
        d.item_id,
        d.quantity_low,
        d.quantity_high,
        d.rolls,
        d.rarity_raw,
        d.rarity_fraction,
        d.rare_drop_table,
        d.needs_exact_rarity,
        d.drop_value
      );
    }
  })();
}

async function performHarvest() {
  const db = getDatabase();
  // Before any read or write of drop_value: an upgraded database gains the
  // column here even if this run later fails.
  ensureDropValueColumn(db);
  harvestStatus.beginHarvest(db, STATUS);

  // Both buckets are fetched whole before anything is written: a failure
  // part-way leaves the previous store untouched.
  const monsterRows = await fetchAllRows('infobox_monster', MONSTER_SELECT, {}, (done) => {
    setMeta(db, 'drops_monsters_progress', done);
  });
  const dropRows = await fetchAllRows('dropsline', DROPS_SELECT, {}, (done) => {
    setMeta(db, 'drops_progress', done);
  });

  // No catalogue means no item ids to join: fail before touching the store
  // rather than writing a sweep of null ids.
  const mapping = await weirdgloop.getItemMapping();
  const catalogByName = new Map();
  for (const item of mapping) {
    if (item && item.name) catalogByName.set(normalizeName(item.name), item);
  }

  const monsters = new Map();
  for (const row of monsterRows) {
    const monster = monsterFromRow(row);
    if (monster) monsters.set(`${monster.page_name}\u0000${monster.version_anchor}`, monster);
  }

  const drops = new Map();
  let skipped = 0;
  let unresolved = 0;
  for (const row of dropRows) {
    const parsed = dropFromRow(row, catalogByName);
    if (!parsed.line) {
      skipped++;
      continue;
    }
    if (!parsed.resolved) unresolved++;
    drops.set(`${parsed.line.page_name}\u0000${parsed.line.line_key}`, parsed.line);
  }

  replaceStore(db, monsters, drops);

  setMeta(db, 'drops_monsters', monsters.size);
  setMeta(db, 'drops_imported', drops.size);
  setMeta(db, 'drops_unresolved', unresolved);
  setMeta(db, 'drops_skipped', skipped);
  harvestStatus.finishHarvest(db, STATUS);
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves — failures are logged and recorded as status 'error'.
function runDropHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('Drop harvest failed:', error && error.message);
      try {
        harvestStatus.failHarvest(getDatabase(), STATUS);
      } catch (metaError) {
        console.error('Drop harvest status update failed:', metaError && metaError.message);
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

function getDropsHarvestStatus() {
  return harvestStatus.readHarvestStatus(getDatabase(), STATUS, currentRun !== null);
}

// The PvM calculator's rows for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): one per monster page the drop
// store holds — the page the calculator cites — the items its drop lines name,
// and its one skill: a stated Slayer level, the calculator's own requirement
// gate, never a guess from the slayer categories. A page the monster store
// holds no level for (King Black Dragon states none) pairs no skill. The
// semantics are deliberate: on a real Slayer monster whose wiki "Killing X"
// guide shares its drops, the guard will flag the shared items — the same
// money-maker shown twice, which Goal 7 forbids. Treating a whole drop table
// as exempt from that would be a recorded exception, not a fixture accident.
function listRows() {
  const db = getDatabase();
  const slayerByPage = new Map();
  for (const row of db
    .prepare('SELECT page_name, MAX(slayer_level) AS slayer_level FROM monsters GROUP BY page_name')
    .all()) {
    slayerByPage.set(row.page_name, row.slayer_level);
  }
  const linesByPage = new Map();
  for (const row of db
    .prepare(
      'SELECT page_name, item_name, item_id FROM monster_drops ORDER BY page_name, item_name'
    )
    .all()) {
    if (!linesByPage.has(row.page_name)) linesByPage.set(row.page_name, []);
    const id = Number.isFinite(row.item_id) ? row.item_id : null;
    linesByPage
      .get(row.page_name)
      .push(id !== null ? { name: row.item_name, id } : { name: row.item_name });
  }
  return [...linesByPage.keys()].map((pageName) => {
    const slayerLevel = slayerByPage.get(pageName);
    return {
      calculator: 'drops',
      label: pageName,
      wiki_page: pageName,
      skill: Number.isFinite(slayerLevel) && slayerLevel > 0 ? 'Slayer' : null,
      outputs: linesByPage.get(pageName)
    };
  });
}

module.exports = {
  runDropHarvest,
  isRunning,
  getDropsHarvestStatus,
  listRows,
  ensureDropValueColumn,
  // Parsing helper is pure; the tests pin it directly.
  parseRarityFraction
};
