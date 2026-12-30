// Pure transcription of the RuneScape Wiki's Module:Restoration profit — the
// module behind Calculator:Archaeology/Disassembly profit's artefact-disassembly
// table (https://runescape.wiki/w/Calculator:Archaeology/Disassembly_profit).
// It prices what a restored Archaeology artefact yields when disassembled:
//
// - the guaranteed ancient components (Historic, Classic, Timeworn, Vintage),
//   read from the harvested disassembly profile's `special` chance/quantity
//   definitions and unaffected by junk (the wiki: artefact ancient components
//   are "guaranteed, being unaffected by junk rate");
// - the normal Invention components, expected at the disassembly chance
//   table's per-category chances (services/disassemblyChances.js, through
//   services/disassemblyCost.js — junk at the player's Invention level, the
//   master modifier served beside each chance), which the wiki's own
//   calculator leaves out of its profit figure;
// - the artefact's restoration materials cost, summed from the archaeology
//   store's per-artefact materials.
//
// The ancient components trade only inside material crates, so their prices
// are the wiki's own crate arithmetic (transcribed with its attribution in
// backend/src/data/archaeology-crate-components.json): per component family,
// selling small crates nets (small crate price − 25 Padded parts − 1
// Protective components) per small-crate size, selling large crates (large
// crate price − 100 Padded parts − 2 Protective components) per large-crate
// size, and the profit figure uses the better of the two. A band's (an
// artefact's) disassembly value rounds once, floor(x + 0.5), exactly as the
// module's artDisVal does; the tests quote the wiki's rendered table at
// revision 37207467 bit-for-bit.
//
// No I/O in the arithmetic beyond the one require of the crate table:
// prices arrive through the caller's priceForName, so the route can feed
// catalogue prices (the drops calculator's path) and the tests can feed
// recorded ones. The one store read in the file is listRows()'s, the
// structural checks' read-only loader over the collection store.
//
// Unknown PRICES follow the repository's convention: an input the catalogue
// cannot price makes the figures that need it null (never a folded 0) and is
// listed beside them, so the route can carry prices_known: false. The wiki's
// own table prices an unresolvable material at 0; this module does not.
//
// What this does NOT cover: chronotes (handing the artefact in is the
// collection-cost calculator's figure, GET /api/calculators/archaeology),
// excavation speed (time sprites, hotspot hitpoints — the caller's
// artefacts-per-hour assumption stands in for all of it), damaged artefacts,
// Invention disassembly XP and machine specials (the disassembly calculator's
// concerns), and the wiki's curated per-component "Components value" column
// (RS:Material prices), which is a wiki-maintained price the app's catalogue
// does not carry.

const CRATE_DATA = require('../data/archaeology-crate-components.json');
const disassemblyCost = require('./disassemblyCost');
const { isOwnMaterial } = require('./archaeologyCost');
const { getDatabase } = require('../models/database');

// The wiki's band rounding: artDisVal[...][valtype] = math.floor(x + 0.5).
function bandRound(value) {
  return Math.floor(value + 0.5);
}

// The crate-table family for a stripped component short name ("historic"),
// or null for an ancient component the crate table does not price.
function familyFor(shortName) {
  return CRATE_DATA.component_families[shortName] || null;
}

// The auxiliary-parts cost of making one crate of the given size: the
// transcription's { 'Padded parts': 25, 'Protective components': 1 } shape,
// each part bought ('buy') and priced once. Null when any part's price is
// unknown.
function auxiliaryCost(parts, priceForName) {
  let total = 0;
  for (const [name, quantity] of Object.entries(parts)) {
    const price = priceForName(name, 'buy');
    if (price === null || price === undefined) return null;
    total += price * quantity;
  }
  return total;
}

// The wiki's per-component crate bases for one family: { small, large, best,
// basis } where basis names the crate whose selling basis is the better (the
// profit figure's basis). The crates are sold ('sell'); their auxiliary parts
// are bought (auxiliaryCost). A base is null when the price it needs is
// unknown; best is the better of the bases that resolved (the module's
// math.max — a null base cannot win), null when neither did.
function crateBases(family, priceForName) {
  const smallPrice = priceForName(family.small_crate, 'sell');
  const largePrice = priceForName(family.large_crate, 'sell');
  const smallAux = auxiliaryCost(CRATE_DATA.auxiliary_parts.small_crate, priceForName);
  const largeAux = auxiliaryCost(CRATE_DATA.auxiliary_parts.large_crate, priceForName);
  const small = smallPrice !== null && smallPrice !== undefined && smallAux !== null
    ? (smallPrice - smallAux) / family.small_crate_size
    : null;
  const large = largePrice !== null && largePrice !== undefined && largeAux !== null
    ? (largePrice - largeAux) / family.large_crate_size
    : null;
  let best = null;
  let basis = null;
  if (small !== null && (large === null || small >= large)) {
    best = small;
    basis = 'small crate';
  } else if (large !== null) {
    best = large;
    basis = 'large crate';
  }
  return { small, large, best, basis };
}

// The profile's guaranteed ancient components: the bucket's `special` object
// keyed by the components' display names, parsed with the disassembly
// calculator's own parser (the artefact buckets store the object form,
// chance in percent). Stored order is kept.
function specialEntries(rawSpecial) {
  if (!rawSpecial || typeof rawSpecial !== 'object') return [];
  const entries = [];
  for (const displayName of Object.keys(rawSpecial)) {
    const parsed = disassemblyCost.parseSpecialEntry(rawSpecial, displayName);
    if (!parsed) continue;
    entries.push({
      name: displayName,
      short_name: disassemblyCost.stripComponentName(displayName),
      numerator: parsed.numerator,
      denominator: parsed.denominator,
      fraction: parsed.fraction,
      quantity: parsed.quantity
    });
  }
  return entries;
}

// One artefact's disassembly figures over the harvested store rows.
//
//   profile:  { category, augmented, rolls, junk, raw } — the disassembly
//             store row (raw is its parsed raw_json)
//   artefact: { page_name, materials: [{ name, quantity }] } — the
//             archaeology store's artefact economics and stored materials
//   priceForName: (name, side) => number | null — the price on the request's
//             price basis: 'sell' for a crate the components are sold in and
//             for every normal component (the disassembly's outputs), 'buy'
//             for the crate's auxiliary parts and the restoration materials
//             (its inputs). A one-argument priceForName still answers, its
//             extra argument ignored.
//   inventionLevel: the player's Invention level (junk-reduction tier)
//
// Returns the special components' yields, crate bases and values; the normal
// components' yields and values; the materials cost; and the artefact's
// figures, each null when a price it needs is unknown. `excluded_reason` is
// set (and the figures omitted) when the profile grants no ancient
// components — the artefacts the wiki's own table excludes.
function computeArtefactDisassembly({ profile, artefact, priceForName, inventionLevel }) {
  const raw = (profile && profile.raw) || {};
  const entries = specialEntries(raw.special);

  if (entries.length === 0) {
    return {
      excluded_reason: 'no ancient components in its disassembly profile',
      special_components: [],
      ancient_components_value: null,
      normal_components: [],
      normal_components_value: null,
      components_value: null,
      materials_cost: null,
      prices_known: false,
      unpriced: []
    };
  }

  const unpriced = [];
  const priceOf = (name, side) => {
    const price = priceForName(name, side);
    return price === undefined ? null : price;
  };

  // --- Ancient components: the wiki's own valuation ------------------------
  // The crates are sold; the parts that make them are bought.
  let smallSum = 0;
  let largeSum = 0;
  let bestSum = 0;
  let ancientKnown = true;
  const special_components = entries.map((entry) => {
    const family = familyFor(entry.short_name);
    const bases = family ? crateBases(family, priceOf) : { small: null, large: null, best: null, basis: null };
    const expected = entry.fraction === null || entry.fraction === undefined
      ? null
      : entry.fraction * entry.quantity;
    let value = null;
    let smallValue = null;
    let largeValue = null;
    if (bases.best !== null && expected !== null) {
      value = expected * bases.best;
      // The band sums keep the bases apart: a component the small crate
      // cannot price still enters the large/best sums through its large
      // basis (the module's max could never have used the small one).
      smallValue = bases.small !== null ? bases.small * expected : null;
      largeValue = bases.large !== null ? bases.large * expected : null;
      if (smallValue !== null) smallSum += smallValue;
      if (largeValue !== null) largeSum += largeValue;
      bestSum += value;
    } else {
      ancientKnown = false;
      if (bases.best === null) {
        for (const crate of family ? [family.small_crate, family.large_crate] : [entry.name]) {
          if (!unpriced.includes(crate)) unpriced.push(crate);
        }
      }
    }
    return {
      name: entry.name,
      short_name: entry.short_name,
      chance:
        entry.numerator === null || entry.denominator === null
          ? null
          : { numerator: entry.numerator, denominator: entry.denominator },
      quantity: entry.quantity,
      expected_per_artefact: expected,
      price: { value: bases.best, basis: bases.basis, small_crate: bases.small, large_crate: bases.large },
      value
    };
  });

  // The wiki rounds each band's value once, at the end: floor(x + 0.5).
  const ancient_components_value = ancientKnown
    ? {
        small_crates: bandRound(smallSum),
        large_crates: bandRound(largeSum),
        best: bandRound(bestSum)
      }
    : null;

  // --- Normal Invention components: the disassembly calculator's arithmetic
  const junk = disassemblyCost.junkAtLevel(raw.junk, inventionLevel, {
    augmented: Boolean(profile.augmented),
    itemLevel: raw.level
  });
  const rolls = profile.rolls != null ? profile.rolls : (raw.mat_quantity != null ? raw.mat_quantity : 1);
  let normalValue = 0;
  let normalKnown = true;
  const normal_components = Object.keys(raw.materials || {}).map((displayName) => {
    const short = disassemblyCost.stripComponentName(displayName);
    const chance = disassemblyCost.chanceForCategory(profile.category, short, raw.materials);
    const masterModifier = disassemblyCost.masterModifierForCategory(profile.category, raw.mastermod);
    const masterModified = chance === null
      ? null
      : disassemblyCost.masterModifiedChance(chance, {
          isRareUncommonAncient: disassemblyCost.isRareUncommonAncient(short),
          masterModifier
        });
    const expected = chance === null
      ? null
      : disassemblyCost.expectedMaterials({ junk, chance, quantity: rolls });
    // A normal component is an output: sold.
    const price = priceOf(displayName, 'sell');
    let value = null;
    if (expected !== null && price !== null) {
      value = expected * price;
      normalValue += value;
    } else {
      normalKnown = false;
      if (price === null && !unpriced.includes(displayName)) unpriced.push(displayName);
    }
    return {
      name: displayName,
      short_name: short,
      chance,
      master_modified_chance: masterModified,
      master_modifier: masterModifier,
      junk,
      rolls,
      expected_per_artefact: expected,
      price,
      value
    };
  });
  const normal_components_value = normalKnown ? normalValue : null;

  // --- Restoration materials cost -----------------------------------------
  // The materials are bought to restore the artefact.
  let materialsCost = 0;
  let materialsKnown = true;
  for (const material of Array.isArray(artefact.materials) ? artefact.materials : []) {
    // The artefact's own damaged input is not a material cost (the wiki
    // module's rule; the archaeology harvest already excludes it).
    if (isOwnMaterial(artefact.page_name, material && material.name)) continue;
    const price = priceOf(material.name, 'buy');
    if (price === null || !Number.isFinite(material.quantity)) {
      materialsKnown = false;
      if (price === null && !unpriced.includes(material.name)) unpriced.push(material.name);
    } else {
      materialsCost += price * material.quantity;
    }
  }
  const materials_cost = materialsKnown ? materialsCost : null;

  const components_value =
    ancientKnown && normalKnown ? ancient_components_value.best + normal_components_value : null;

  return {
    excluded_reason: null,
    junk,
    rolls,
    master_modifier: disassemblyCost.masterModifierForCategory(profile.category, raw.mastermod),
    special_components,
    ancient_components_value,
    normal_components,
    normal_components_value,
    components_value,
    materials_cost,
    prices_known: unpriced.length === 0,
    unpriced
  };
}

// The archaeology disassembly calculator's rows for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): one per stored collection
// page — the route serves the store read-only — with the page it cites (the
// collection's own), its one skill, and the ancient components the route
// prices. The components trade only inside material crates, so no Methods
// row prices one as an output item; the collection page is what the page
// check compares.
function listRows() {
  const rows = getDatabase()
    .prepare('SELECT page_name, name FROM archaeology_collections ORDER BY page_name')
    .all();
  return rows.map((row) => ({
    calculator: 'archaeology disassembly',
    label: row.name,
    wiki_page: row.page_name,
    skill: 'Archaeology',
    outputs: Object.keys(CRATE_DATA.component_families).map((short) => ({
      name: CRATE_DATA.component_families[short].components
    }))
  }));
}

module.exports = {
  CRATE_DATA,
  bandRound,
  familyFor,
  crateBases,
  specialEntries,
  computeArtefactDisassembly,
  listRows
};
