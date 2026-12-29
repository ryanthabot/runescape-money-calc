// Pure transcription of the RuneScape Wiki's disassembly material calculator
// (Module:Disassembly material calculator, the math behind
// Calculator:Disassembly by material). No I/O, no database: the per-category
// chance table comes from services/disassemblyChances.js and the harvested
// profile rows supply the rest. Prices stay live from the catalogue.
//
// What it covers:
// - junk chance at the player's Invention level: the bucket row's own junk
//   array (base chance plus the nine research tiers) indexed by the tier the
//   player's level unlocks, and the wiki's per-item-level formula otherwise
//   (incl. augmented items, which never lose materials to junk),
// - non-special materials: expected materials per disassembly, cost per
//   material, materials per hour, and the master-modifier step,
// - special materials: chance read from the item's special definition (the
//   bucket's object, or the template string form).
// What it does NOT cover: disassembly XP, augmented item levels beyond the
// x4 materials rule, machine specials, and any price fetching.

const chances = require('./disassemblyChances');

const JUNK_PAST_75 = {
  75: 4.2, 76: 3.8, 77: 3.4, 78: 3.0, 79: 2.7,
  80: 2.3, 81: 2.0, 82: 1.7, 83: 1.4, 84: 1.2,
  85: 1.0, 86: 0.8, 87: 0.6, 88: 0.4, 89: 0.3
};

// The wiki's `junk(lv)` from Module:Disassembly material calculator: the base
// junk chance of an item at ITS OWN level, before any junk-reduction research.
function junkChance(level, augmented) {
  if (augmented) return 0;
  const lv = Number.isFinite(Number(level)) ? Number(level) : 1;
  if (lv >= 90) return 0;
  if (lv >= 75) {
    const v = JUNK_PAST_75[lv];
    return v === undefined ? 0 : v;
  }
  return 100 - 1.1 * lv;
}

// The nine junk-reduction research tiers, in the order the bucket's junk
// array lists them after the base chance: junk[0] is the item's base junk at
// its own level, junk[n] the chance once the player's Invention level reaches
// the nth threshold (the wiki's Invention junk-reduction table).
const JUNK_RESEARCH_TIERS = [34, 49, 64, 69, 78, 83, 91, 95, 105];

// How many research tiers a player at this Invention level has unlocked.
function junkTier(inventionLevel) {
  const lv = Number(inventionLevel);
  if (!Number.isFinite(lv)) return 0;
  let tier = 0;
  for (const threshold of JUNK_RESEARCH_TIERS) {
    if (lv >= threshold) tier += 1;
  }
  return tier;
}

// The junk chance a row states at the player's level. rawJunk is the
// bucket's junk array (base + one entry per research tier); augmented items
// never lose materials to junk. Without a stored array, fall back to the
// wiki's formula on the ITEM's level - never the player's, which would be the
// formula applied to the wrong level.
function junkAtLevel(rawJunk, inventionLevel, opts) {
  const o = opts || {};
  if (o.augmented) return 0;
  const table = Array.isArray(rawJunk) ? rawJunk : null;
  if (table && table.length) {
    const tier = junkTier(inventionLevel);
    const value = Number(table[Math.min(tier, table.length - 1)]);
    return Number.isFinite(value) ? value : 0;
  }
  return junkChance(o.itemLevel, false);
}

function stripComponentName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s*parts?\s*$/i, '')
    .replace(/\s*components?\s*$/i, '')
    .trim();
}

function isRareUncommonAncient(shortName) {
  const r = chances.DATA && chances.DATA.materialRarity
    ? chances.DATA.materialRarity[shortName]
    : null;
  return r === 'rare' || r === 'uncommon' || r === 'ancient';
}

// Parse a special-material definition. The bucket stores `special` as an
// OBJECT keyed by the component's display name, e.g.
// {"Knightly components": {"chance": 100, "quantity": 1}} with chance in
// percent (Module:Disassemble's bucketarg). The string form (a template like
// "Knightly[1]" or "x {1/8}") is parsed the way Module:getSpecMat does:
// accepts "x/y", "N" (1 per N when 100/N is integral, else N/100), and a
// leading quantity like "Enhancing components [2] {1/8}".
function parseSpecialEntry(special, componentName) {
  const target = stripComponentName(componentName);
  if (!special) return null;
  if (typeof special === 'object') {
    for (const [name, def] of Object.entries(special)) {
      if (stripComponentName(name) !== target) continue;
      const chance = def && def.chance != null ? Number(def.chance) : null;
      const quantity = def && def.quantity != null ? Number(def.quantity) : 1;
      if (!Number.isFinite(chance)) {
        return { quantity, numerator: null, denominator: null, fraction: null };
      }
      return { quantity, numerator: chance, denominator: 100, fraction: chance / 100 };
    }
    return null;
  }
  const specialStr = special;
  const parts = String(specialStr).split(/,\s*/);
  for (const raw of parts) {
    if (!raw || !String(raw).trim()) continue;
    const v = String(raw).trim();
    // quantity in brackets
    let qty = 1;
    const qm = v.match(/\[(\d+)\]/);
    if (qm) qty = Number(qm[1]) || 1;
    // chance in braces
    const cm = v.match(/\{([^}]+)\}/);
    let chanceStr = cm ? cm[1].trim() : '';
    // material name: strip brackets/braces and quantity tokens
    const namePart = v
      .replace(/\[\d+\]/g, '')
      .replace(/\{[^}]*\}/g, '')
      .trim();
    const short = stripComponentName(namePart);
    if (short !== target) continue;

    // If no braces, try to parse trailing x/y or number from the whole string
    if (!chanceStr) {
      const m = v.match(/(\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?)\s*$/);
      if (m) chanceStr = m[1].trim();
    }

    let numerator = null;
    let denominator = null;
    if (chanceStr) {
      if (chanceStr.indexOf('/') !== -1) {
        const bits = chanceStr.split('/');
        const a = Number(bits[0]);
        const b = Number(bits[1]);
        if (Number.isFinite(a) && Number.isFinite(b) && b !== 0) {
          numerator = a;
          denominator = b;
        }
      } else {
        const n = Number(chanceStr);
        if (Number.isFinite(n) && n !== 0) {
          if (Math.floor(100 / n) === 100 / n) {
            numerator = 1;
            denominator = 100 / n;
          } else {
            numerator = n;
            denominator = 100;
          }
        }
      }
    }
    if (numerator === null) {
      return { quantity: qty, numerator: null, denominator: null, fraction: null };
    }
    return {
      quantity: qty,
      numerator,
      denominator,
      fraction: numerator / denominator
    };
  }
  return null;
}

function masterModifiedChance(rawChanceFraction, opts) {
  const o = opts || {};
  const mult = o.isRareUncommonAncient ? 1.2 : (o.masterModifier != null ? o.masterModifier : 1);
  const v = rawChanceFraction * mult;
  return v > 1 ? 1 : v;
}

function expectedMaterials(opts) {
  const o = opts || {};
  const junk = o.junk != null ? o.junk : 0;
  const chance = o.chance != null ? o.chance : 0;
  const quantity = o.quantity != null ? o.quantity : 1;
  return (1 - junk / 100) * chance * quantity;
}

function costPerMaterial(opts) {
  const o = opts || {};
  const price = o.price;
  const itemQuantity = o.itemQuantity != null ? o.itemQuantity : 1;
  const expected = o.expected;
  if (!Number.isFinite(price) || !Number.isFinite(expected) || expected === 0) return null;
  return (price * itemQuantity) / expected;
}

function materialsPerHour(expected) {
  return 3000 * expected;
}

// The bucket states compound categories for items whose material-roll count
// differs from their category's own ("dagger 6", "magic 24" — Archaeology
// artefacts among them): the wiki's own data module (Module:Disassemble/data)
// lists each as a member of its base category and shares the base category's
// chances, only the roll count differing — and that is the row's own
// normal_material_quantity. The stored name is tried first, then its base
// form (a trailing roll count stripped) before the caller's raw fallback.
function baseCategoryName(category) {
  return String(category || '')
    .trim()
    .replace(/\s+\d+$/, '')
    .trim();
}

// Resolve a category's chance fraction for a component, falling back to the
// harvested raw_json materials table when the category is not in the
// chances file. Both tables are keyed by the wiki's material names, so the
// lookup compares names with their "parts"/"components" suffix stripped
// ("Crafted parts" answers "crafted").
function chanceForCategory(category, shortName, rawMaterials) {
  let c = chances.chanceFor ? chances.chanceFor(category, shortName) : null;
  if (c != null) return c;
  const base = baseCategoryName(category);
  if (base !== category) {
    c = chances.chanceFor ? chances.chanceFor(base, shortName) : null;
    if (c != null) return c;
  }
  if (rawMaterials && typeof rawMaterials === 'object') {
    let weight;
    for (const [name, value] of Object.entries(rawMaterials)) {
      if (stripComponentName(name) === shortName) {
        weight = Number(value);
        break;
      }
    }
    const total = Object.values(rawMaterials).reduce((a, b) => a + (Number(b) || 0), 0);
    if (Number.isFinite(weight) && total > 0) return weight / total;
  }
  return null;
}

function masterModifierForCategory(category, rawMastermod) {
  const m = chances.masterModifierFor ? chances.masterModifierFor(category) : null;
  if (m != null) return m;
  const base = baseCategoryName(category);
  if (base !== category) {
    const baseModifier = chances.masterModifierFor ? chances.masterModifierFor(base) : null;
    if (baseModifier != null) return baseModifier;
  }
  if (Number.isFinite(rawMastermod)) return rawMastermod;
  return 1;
}

module.exports = {
  JUNK_PAST_75,
  JUNK_RESEARCH_TIERS,
  junkChance,
  junkTier,
  junkAtLevel,
  stripComponentName,
  baseCategoryName,
  isRareUncommonAncient,
  parseSpecialEntry,
  masterModifiedChance,
  expectedMaterials,
  costPerMaterial,
  materialsPerHour,
  chanceForCategory,
  masterModifierForCategory
};
