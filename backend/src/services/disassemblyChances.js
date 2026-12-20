// Pure reader over the wiki's disassembly chance table (backend/src/data/
// disassembly-chances.json) — the transcription of Module:Disassembly
// material calculator/data, the module behind the wiki's own
// Calculator:Disassembly by material. No I/O beyond the one require; the
// file is static game data, prices stay live from the catalogue.
//
// The wiki module derives, per category, at load time:
// - _total: the sum of the category's material weights;
// - _master_modifier: with C = weight sum over materials matinfo calls
//   'common' and U = the rest, (total − U×1.2)/C when both are positive,
//   else 1 — the master disassembler's +20% on non-common rolls is paid for
//   by scaling the common weights down so the expected total is unchanged.
// totalFor/masterModifierFor reproduce that arithmetic expression-for-
// expression (same operand order, IEEE doubles) so callers and tests can
// quote the wiki's numbers bit-for-bit; the harvested bucket rows state the
// same mastermod per item and the tests pin the two against each other.
//
// What this does NOT cover (part 2's calculator, on live data): junk chance,
// augmented items' ×4 materials, special materials, per-item profile weights
// (stored rows carry their own resolved weights in raw_json) and prices.

const DATA = require('../data/disassembly-chances.json');

// A material is common only when the rarity table says so — anything absent
// counts as non-common, exactly as the module's `info[k] == 'common'` check.
function isCommon(material) {
  return DATA.materialRarity[material] === 'common';
}

// The category's weights, or null for a category the wiki does not list.
function materialWeights(category) {
  const weights = DATA.categories[category];
  if (!weights || typeof weights !== 'object') return null;
  return { ...weights };
}

// The module's _total: the plain sum of the category's weights.
function totalFor(category) {
  const weights = materialWeights(category);
  if (!weights) return null;
  let total = 0;
  for (const weight of Object.values(weights)) total += weight;
  return total;
}

// The module's _master_modifier, expression for expression.
function masterModifierFor(category) {
  const weights = materialWeights(category);
  if (!weights) return null;
  let commonTotal = 0;
  let uncTotal = 0;
  for (const [material, weight] of Object.entries(weights)) {
    if (isCommon(material)) commonTotal += weight;
    else uncTotal += weight;
  }
  const total = uncTotal + commonTotal;
  if (commonTotal > 0 && uncTotal > 0) {
    return (total - uncTotal * 1.2) / commonTotal;
  }
  return 1;
}

// A material's share of its category's total — the wiki's "chance of mat per
// non-junk roll" before the master-disassembler modifier. Null when the
// category or material is unknown.
function chanceFor(category, material) {
  const weights = materialWeights(category);
  if (!weights || weights[material] === undefined) return null;
  const total = totalFor(category);
  if (!total) return null;
  return weights[material] / total;
}

function categoryNames() {
  return Object.keys(DATA.categories).sort();
}

function hasCategory(category) {
  return materialWeights(category) !== null;
}

module.exports = {
  DATA,
  categoryNames,
  chanceFor,
  hasCategory,
  isCommon,
  masterModifierFor,
  materialWeights,
  totalFor
};
