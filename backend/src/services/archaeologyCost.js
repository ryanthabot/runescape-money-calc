// Pure transcription of the RuneScape Wiki's Module:Archaeology collection
// costs (https://runescape.wiki/w/Module:Archaeology_collection_costs), the
// module behind the cost table on the wiki's Chronotes page. It reads the
// harvested collection store's rows (schema 017, services/archaeologyHarvest.js)
// and the catalogue's prices, which the caller passes in — no I/O here beyond
// the one require of the transcribed lamp table, no upstream calls.
//
// The module's arithmetic is reproduced expression-for-expression (same
// operand order, IEEE doubles) so callers and tests can quote the wiki's
// numbers bit-for-bit:
// - an artefact's XP with the archaeologist's outfit is
//   math.floor(experience * 10 * 1.06) / 10 (the module's own buff);
// - a collection whose recurring reward names a pylon battery or rex
//   skeleton fragments adds 0.1 * math.floor(0.5 * lamp_xp(level)) * qty,
//   where level is clamped to 1..120 and qty is the stored recurring
//   quantity — 0 when missing, *1.2 at 100 or more, *1.1 at 10 or more
//   (the module's own steps; the module assigns, so the last matching
//   recurring entry wins, which for the wiki's data is at most one);
// - materials whose name starts with the artefact's own page name are
//   excluded (the artefact's own damaged input). The harvest already
//   applies the module's rule when it stores materials; this module keeps
//   the rule so it holds whatever rows it is given;
// - material quantities are aggregated by name across the collection's
//   artefacts and each name is priced once (the module prices the total
//   quantity, not per artefact);
// - total chronotes is the collection's own plus each artefact's, with a
//   missing value folded as 0 exactly as the module writes (`or 0` — this
//   is wiki-stated game data, not a price);
// - per-XP figures divide by total XP and answer null, never inf/nan,
//   when the divisor is 0 or an operand is an unknown price.
//
// Unknown PRICES follow the repository's convention, not the module's: the
// wiki's Exchange module folds a missing price as its own error state, this
// module answers null for the affected figures and lists what could not be
// priced, so the route can carry prices_known: false.
//
// What this does NOT cover: disassembly of the artefacts and materials (a
// separate money-maker on its own route), the museum donation bin's 40%
// rate, the Grand Exchange sale tax, chronotes-per-hour rates and any
// boost beyond the outfit's flat XP buff the module itself applies.

const LAMP_DATA = require('../data/archaeology-lamp-xp.json');
const { compareCodeUnits } = require('./compareCodeUnits');
const LAMP_XPS = LAMP_DATA.lamp_xps;

// The module's recurring-XP triggers, matched as substring finds on the
// lowercased recurring reward name.
const RECURRING_XP_NEEDLES = ['pylon battery', 'rex skeleton fragments'];

// xps[math.max(math.min(math.floor(coll.level), 120), 1)] — the lamp table
// lookup with the module's own clamp. Null when the level is not stored.
function lampXpForLevel(level) {
  if (!Number.isFinite(level)) return null;
  const clamped = Math.max(Math.min(Math.floor(level), 120), 1);
  const xp = LAMP_XPS[String(clamped)];
  return xp === undefined ? null : xp;
}

// The module's buffed artefact XP: math.floor(experience * 10 * 1.06) / 10.
// Null when the store has no experience for the artefact (the module would
// error; the route reports the artefact with its reason instead).
function buffedArtefactXp(experience) {
  if (!Number.isFinite(experience)) return null;
  return Math.floor(experience * 10 * 1.06) / 10;
}

function isRecurringXpItem(name) {
  const lower = String(name === null || name === undefined ? '' : name).toLowerCase();
  return RECURRING_XP_NEEDLES.some((needle) => lower.includes(needle));
}

// The module's own exclusion: a material whose name starts with the
// artefact's own (page) name is the artefact's damaged input, not a
// material cost. Shared by the totals and the route's per-artefact view.
function isOwnMaterial(artefactPageName, materialName) {
  if (materialName === null || materialName === undefined) return false;
  return String(materialName).startsWith(String(artefactPageName));
}

// The module's recurring block for one collection: the matching entries in
// stored order, each with the raw stored quantity. The needle match is
// case-insensitive (key), but the stored name keeps its case for the note.
function matchingRecurringEntries(recurring, recurringQuantity) {
  const names = Array.isArray(recurring) ? recurring : [];
  const quantities = Array.isArray(recurringQuantity) ? recurringQuantity : [];
  const matches = [];
  names.forEach((name, idx) => {
    if (isRecurringXpItem(name)) {
      matches.push({
        name: String(name),
        key: String(name).toLowerCase(),
        quantity: quantities[idx]
      });
    }
  });
  return matches;
}

// total_xp = xp_per * qty with the module's quantity steps — an assignment,
// not an accumulation, so the last matching entry wins. Returns the XP (null
// when the collection's level or the lamp table cannot answer it) and the
// module's own footnote text ('' when no recurring XP applies). The note's
// pluralisation is the module's own gsub: battery -> batteries.
function recurringXp(level, recurring, recurringQuantity) {
  const matches = matchingRecurringEntries(recurring, recurringQuantity);
  let xp = 0;
  let note = '';
  let known = true;
  for (const match of matches) {
    const lampXp = lampXpForLevel(level);
    if (lampXp === null) {
      known = false;
      xp = null;
    } else if (xp !== null) {
      const xpPer = 0.1 * Math.floor(0.5 * lampXp);
      let qty = match.quantity;
      if (qty === null || qty === undefined) {
        qty = 0;
      } else if (qty >= 100) {
        qty = qty * 1.2;
      } else if (qty >= 10) {
        qty = qty * 1.1;
      }
      xp = xpPer * qty;
    }
    const itemName = match.name.replace(/battery/g, 'batteries');
    note += ` Includes XP from ${itemName} at level ${level === null || level === undefined ? 'unknown' : level}.`;
  }
  return { xp, note, known };
}

// Sums of the module's components are multiples of 0.01; rounding to six
// decimals only strips IEEE double representation noise, never a real digit.
function roundFloatNoise(value) {
  if (!Number.isFinite(value)) return value;
  return Math.round(value * 1e6) / 1e6;
}

// The module's per-collection totals over the store rows.
//
//   collection: { page_name, name, level, chronotes, recurring, recurring_quantity }
//   artefacts:  [{ page_name, chronotes, experience, materials: [{ name, quantity }] }]
//               in the collection's membership order
//   priceForName: (materialName, side) => number | null — the material's
//               price on the request's price basis; the module asks for
//               'buy', a material being bought to restore with (a one-argument
//               priceForName still answers, its extra argument ignored)
//   chronotesPrice: number | null                    — the Chronotes item's price
//
// Every gp figure is null when a price it needs is unknown (never folded as
// 0); chronotes itself stays the module's `or 0` total of wiki-stated values.
function computeCollectionTotals(collection, artefacts, priceForName, chronotesPrice) {
  let totalXp = 0;
  let xpKnown = true;
  let totalChronotes = collection.chronotes || 0;
  const totalMats = new Map(); // name -> total quantity (insertion order)
  const xpMissingArtefacts = [];
  const quantityUnknownMaterials = [];

  const recurring = recurringXp(
    collection.level,
    collection.recurring,
    collection.recurring_quantity
  );
  if (recurring.xp === null) xpKnown = false;
  else totalXp = recurring.xp; // the module assigns, it does not accumulate

  for (const artefact of artefacts) {
    const buffed = buffedArtefactXp(artefact.experience);
    if (buffed === null) {
      xpKnown = false;
      xpMissingArtefacts.push(artefact.page_name);
    } else {
      totalXp += buffed;
    }
    totalChronotes += artefact.chronotes || 0;

    // The module's own exclusion: not a material cost when its name starts
    // with the artefact's own (page) name — the damaged input.
    for (const material of Array.isArray(artefact.materials) ? artefact.materials : []) {
      if (isOwnMaterial(artefact.page_name, material && material.name)) continue;
      const name = material.name;
      const known = totalMats.get(name) || 0;
      totalMats.set(name, known + (material.quantity || 0));
      if (!Number.isFinite(material.quantity)) {
        quantityUnknownMaterials.push(name);
      }
    }
  }

  // total_mat_value = sum(price(name) * total quantity), each name once. The
  // materials are bought (the 'buy' side of the price basis, issue #1514).
  let materialsCost = 0;
  let materialsKnown = quantityUnknownMaterials.length === 0;
  const pricedMaterials = [];
  for (const [name, quantity] of totalMats.entries()) {
    const price = priceForName(name, 'buy');
    pricedMaterials.push({ name, quantity, price });
    if (price === null || price === undefined) materialsKnown = false;
    else materialsCost += price * quantity;
  }
  if (!materialsKnown) materialsCost = null;

  const chronotesValue =
    chronotesPrice === null || chronotesPrice === undefined
      ? null
      : totalChronotes * chronotesPrice;

  const profit =
    chronotesValue === null || materialsCost === null ? null : chronotesValue - materialsCost;

  // The module divides by total XP; a 0 or unknown divisor is an honest
  // null here, never the inf/nan the raw division would answer.
  const xp = xpKnown ? roundFloatNoise(totalXp) : null;
  const costPerXp = xp === null || materialsCost === null || xp === 0
    ? null
    : -materialsCost / xp;
  const profitPerXp = xp === null || profit === null || xp === 0 ? null : profit / xp;

  return {
    totalChronotes,
    materials: pricedMaterials,
    unpricedMaterials: pricedMaterials.filter((m) => m.price === null || m.price === undefined).map((m) => m.name),
    quantityUnknownMaterials,
    materialsCost,
    chronotesValue,
    profit,
    xp,
    xpKnown,
    xpNote: recurring.note,
    xpMissingArtefacts,
    costPerXp: costPerXp === null ? null : Math.round(costPerXp * 100) / 100,
    profitPerXp: profitPerXp === null ? null : Math.round(profitPerXp * 100) / 100
  };
}

// The response's ranking: profit per XP, best first; a collection with no
// computable figure ranks last; ties break on the collection's name, in
// code-unit order (services/compareCodeUnits.js) so the ranking is the same
// on every machine.
function rankCollections(rows) {
  return [...rows].sort((a, b) => {
    const av = a.profit_per_xp;
    const bv = b.profit_per_xp;
    if (av === null && bv === null) {
      return compareCodeUnits(a.collection.name, b.collection.name);
    }
    if (av === null) return 1;
    if (bv === null) return -1;
    return bv - av || compareCodeUnits(a.collection.name, b.collection.name);
  });
}

module.exports = {
  LAMP_DATA,
  RECURRING_XP_NEEDLES,
  lampXpForLevel,
  buffedArtefactXp,
  isRecurringXpItem,
  isOwnMaterial,
  matchingRecurringEntries,
  recurringXp,
  computeCollectionTotals,
  rankCollections
};
