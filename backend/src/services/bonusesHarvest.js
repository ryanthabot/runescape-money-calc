// Harvests the wiki's structured `infobox_bonuses` bucket into
// equipment_bonuses, joined against the RS3 item catalogue. This is the
// substrate for Goal 5's equipment stats: it stores what the wiki knows, it
// prices nothing (prices are computed live by later routes).
//
// Field shapes verified live against the Bucket API (2026-12-20):
// - the bucket column names are the long ones (weapon_damage, attack_style,
//   prayer_bonus, ...), while its `json` column holds the template parameters;
// - weapon_damage, weapon_accuracy and equipment_armour arrive as TEXT
//   ("48", "30.0"), weapon_attack_speed as text too ("4" or "no");
// - the remaining numeric fields arrive as JSON numbers and may be omitted;
// - page_name_sub distinguishes versions of one page ("Amulet of glory#(3)").
//
// Status/counters live in harvest_meta under bonuses_* keys; runs are
// fire-and-forget safe (errors are logged and recorded, never thrown), and the
// store is only touched after the bucket has been fetched whole.

const { fetchAllRows } = require('./wikiBucket');
const weirdgloop = require('./weirdgloop');
const { getDatabase } = require('../models/database');

const BONUSES_SELECT = [
  'page_name',
  'page_name_sub',
  'combat_class',
  'equipment_slot',
  'equipment_type',
  'weapon_damage',
  'weapon_accuracy',
  'attack_style',
  'attack_range',
  'equipment_armour',
  'equipment_life_points',
  'weapon_attack_speed',
  'prayer_bonus',
  'strength_bonus',
  'ranged_bonus',
  'magic_bonus',
  'necromancy_bonus',
  'equipment_tier',
  'degradation_charges',
  'invention_tier',
  'pvm_damage_reduction',
  'pvp_damage_reduction',
  'json'
];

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

// Catalogue names and bucket names disagree on casing/whitespace; compare on a
// collapsed lowercase form.
function normalizeName(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

// Bucket numbers arrive as numbers or strings; free text ("no", "not") and
// blanks become null.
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

// The bucket's `json` column arrives as a JSON string; keep it verbatim so no
// stated field is lost.
function rawJson(raw) {
  if (raw === null || raw === undefined) return null;
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
}

// Returns { row, resolved } for a usable row, or null for one the store cannot
// represent (no page name). An equipment page the catalogue does not know is
// still stored: api_item_id stays null and the caller counts it.
function bonusFromRow(source, catalogByName) {
  const pageName = source.page_name ? String(source.page_name).trim() : '';
  if (!pageName) return null;
  const sub = source.page_name_sub == null ? '' : String(source.page_name_sub).trim();
  const item = catalogByName.get(normalizeName(pageName));
  return {
    row: {
      page_name: pageName,
      page_name_sub: sub,
      api_item_id: item && item.id !== null && item.id !== undefined ? String(item.id) : null,
      combat_class: toTextOrNull(source.combat_class),
      equipment_slot: toTextOrNull(source.equipment_slot),
      equipment_type: toTextOrNull(source.equipment_type),
      weapon_damage: toNumberOrNull(source.weapon_damage),
      weapon_accuracy: toNumberOrNull(source.weapon_accuracy),
      attack_style: toTextOrNull(source.attack_style),
      attack_range: toNumberOrNull(source.attack_range),
      equipment_armour: toNumberOrNull(source.equipment_armour),
      equipment_life_points: toNumberOrNull(source.equipment_life_points),
      weapon_attack_speed: toTextOrNull(source.weapon_attack_speed),
      prayer_bonus: toNumberOrNull(source.prayer_bonus),
      strength_bonus: toNumberOrNull(source.strength_bonus),
      ranged_bonus: toNumberOrNull(source.ranged_bonus),
      magic_bonus: toNumberOrNull(source.magic_bonus),
      necromancy_bonus: toNumberOrNull(source.necromancy_bonus),
      equipment_tier: toNumberOrNull(source.equipment_tier),
      degradation_charges: toNumberOrNull(source.degradation_charges),
      invention_tier: toNumberOrNull(source.invention_tier),
      pvm_damage_reduction: toNumberOrNull(source.pvm_damage_reduction),
      pvp_damage_reduction: toNumberOrNull(source.pvp_damage_reduction),
      raw_json: rawJson(source.json)
    },
    resolved: Boolean(item)
  };
}

// Sweep rows whose identity is absent from this sweep, then upsert the rest.
// ON CONFLICT keeps each surviving row's id (and therefore its identity).
function replaceStore(db, staged) {
  db.transaction(() => {
    const keys = new Set(staged.keys());
    const del = db.prepare('DELETE FROM equipment_bonuses WHERE id = ?');
    for (const row of db.prepare('SELECT id, page_name, page_name_sub FROM equipment_bonuses').all()) {
      if (!keys.has(`${row.page_name}\u0000${row.page_name_sub}`)) del.run(row.id);
    }

    const upsert = db.prepare(
      `INSERT INTO equipment_bonuses
         (page_name, page_name_sub, api_item_id, combat_class, equipment_slot,
          equipment_type, weapon_damage, weapon_accuracy, attack_style, attack_range,
          equipment_armour, equipment_life_points, weapon_attack_speed, prayer_bonus,
          strength_bonus, ranged_bonus, magic_bonus, necromancy_bonus, equipment_tier,
          degradation_charges, invention_tier, pvm_damage_reduction,
          pvp_damage_reduction, raw_json)
       VALUES
         (@page_name, @page_name_sub, @api_item_id, @combat_class, @equipment_slot,
          @equipment_type, @weapon_damage, @weapon_accuracy, @attack_style, @attack_range,
          @equipment_armour, @equipment_life_points, @weapon_attack_speed, @prayer_bonus,
          @strength_bonus, @ranged_bonus, @magic_bonus, @necromancy_bonus, @equipment_tier,
          @degradation_charges, @invention_tier, @pvm_damage_reduction,
          @pvp_damage_reduction, @raw_json)
       ON CONFLICT(page_name, page_name_sub) DO UPDATE SET
         api_item_id = excluded.api_item_id,
         combat_class = excluded.combat_class,
         equipment_slot = excluded.equipment_slot,
         equipment_type = excluded.equipment_type,
         weapon_damage = excluded.weapon_damage,
         weapon_accuracy = excluded.weapon_accuracy,
         attack_style = excluded.attack_style,
         attack_range = excluded.attack_range,
         equipment_armour = excluded.equipment_armour,
         equipment_life_points = excluded.equipment_life_points,
         weapon_attack_speed = excluded.weapon_attack_speed,
         prayer_bonus = excluded.prayer_bonus,
         strength_bonus = excluded.strength_bonus,
         ranged_bonus = excluded.ranged_bonus,
         magic_bonus = excluded.magic_bonus,
         necromancy_bonus = excluded.necromancy_bonus,
         equipment_tier = excluded.equipment_tier,
         degradation_charges = excluded.degradation_charges,
         invention_tier = excluded.invention_tier,
         pvm_damage_reduction = excluded.pvm_damage_reduction,
         pvp_damage_reduction = excluded.pvp_damage_reduction,
         raw_json = excluded.raw_json`
    );
    for (const row of staged.values()) upsert.run(row);
  })();
}

async function performHarvest() {
  const db = getDatabase();
  setMeta(db, 'bonuses_status', 'running');
  setMeta(db, 'bonuses_progress', 0);

  // The bucket is fetched whole before anything is written: a failure
  // part-way leaves the previous store untouched.
  const sourceRows = await fetchAllRows('infobox_bonuses', BONUSES_SELECT, {}, (done) => {
    setMeta(db, 'bonuses_progress', done);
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
    const parsed = bonusFromRow(source, catalogByName);
    if (!parsed) {
      skipped++;
      continue;
    }
    if (!parsed.resolved) unresolved++;
    staged.set(`${parsed.row.page_name}\u0000${parsed.row.page_name_sub}`, parsed.row);
  }

  replaceStore(db, staged);

  setMeta(db, 'bonuses_imported', staged.size);
  setMeta(db, 'bonuses_unresolved', unresolved);
  setMeta(db, 'bonuses_skipped', skipped);
  setMeta(db, 'bonuses_last_harvest', new Date().toISOString());
  setMeta(db, 'bonuses_status', 'done');
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves — failures are logged and recorded as status 'error'.
function runBonusesHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('Equipment bonuses harvest failed:', error && error.message);
      try {
        setMeta(getDatabase(), 'bonuses_status', 'error');
      } catch (metaError) {
        console.error('Equipment bonuses harvest status update failed:', metaError && metaError.message);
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

function getBonusesHarvestStatus() {
  const db = getDatabase();
  let status = getMetaValue(db, 'bonuses_status') || 'idle';
  // 'running' in storage without a live in-process run means the process died
  // mid-harvest — report it as the error it is.
  if (status === 'running' && !currentRun) status = 'error';
  if (currentRun) status = 'running';
  return {
    status,
    imported: getMetaInt(db, 'bonuses_imported'),
    unresolved: getMetaInt(db, 'bonuses_unresolved'),
    skipped: getMetaInt(db, 'bonuses_skipped'),
    progress: getMetaInt(db, 'bonuses_progress'),
    last_harvest: getMetaValue(db, 'bonuses_last_harvest')
  };
}

module.exports = {
  runBonusesHarvest,
  isRunning,
  getBonusesHarvestStatus
};
