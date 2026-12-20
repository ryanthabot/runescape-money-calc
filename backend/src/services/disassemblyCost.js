// Pure transcription of the RuneScape Wiki's disassembly material calculator
// (Module:Disassembly material calculator, the math behind
// Calculator:Disassembly by material). No I/O, no database: the per-category
// chance table comes from services/disassemblyChances.js and the harvested
// profile rows supply the rest. Prices stay live from the catalogue.
//
// What it covers:
// - junk chance at the player's Invention level (incl. augmented items),
// - non-special materials: expected materials per disassembly, cost per
//   material, materials per hour, and the master-modifier step,
// - special materials: chance parsed from the item's special string.
// What it does NOT cover: disassembly XP, augmented item levels beyond the
// x4 materials rule, machine specials, and any price fetching.

const chances = require('./disassemblyChances');

const JUNK_PAST_75 = {
  75: 4.2, 76: 3.8, 77: 3.4, 78: 3.0, 79: 2.7,
  80: 2.3, 81: 2.0, 82: 1.7, 83: 1.4, 84: 1.2,
  85: 1.0, 86: 0.8, 87: 0.6, 88: 0.4, 89: 0.3
};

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

// Parse a special-material chance string the way Module:getSpecMat does.
// Accepts "x/y", "N" (1 per N when 100/N is integral, else N/100),
// and a leading quantity like "Enhancing components [2] {1/8}".
function parseSpecialEntry(specialStr, componentName) {
  const target = stripComponentName(componentName);
  if (!specialStr) return null;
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

// Resolve a category's chance fraction for a component, falling back to the
// harvested raw_json materials table when the category is not in the
// chances file.
function chanceForCategory(category, shortName, rawMaterials) {
  let c = chances.chanceFor ? chances.chanceFor(category, shortName) : null;
  if (c != null) return c;
  if (rawMaterials && typeof rawMaterials === 'object') {
    const w = rawMaterials[shortName];
    const total = Object.values(rawMaterials).reduce((a, b) => a + (Number(b) || 0), 0);
    if (Number.isFinite(w) && total > 0) return w / total;
  }
  return null;
}

function masterModifierForCategory(category, rawMastermod) {
  const m = chances.masterModifierFor ? chances.masterModifierFor(category) : null;
  if (m != null) return m;
  if (Number.isFinite(rawMastermod)) return rawMastermod;
  return 1;
}

module.exports = {
  JUNK_PAST_75,
  junkChance,
  stripComponentName,
  isRareUncommonAncient,
  parseSpecialEntry,
  masterModifiedChance,
  expectedMaterials,
  costPerMaterial,
  materialsPerHour,
  chanceForCategory,
  masterModifierForCategory
};
