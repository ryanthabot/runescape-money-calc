const data = require('../data/crafting-calculator.json');

// The Crafting money-maker's arithmetic: the wiki's own static Crafting
// calculators (Calculator:Crafting/*) transcribed as a pure module, the
// fletching-profit precedent (services/fletchingProfit.js over
// data/fletching-calculator.json).
//
// The wiki-stated rows live in data/crafting-calculator.json, transcribed from
// Calculator:Crafting/Gem cutting, /Jewellery (its Gold, Silver and Cut gems
// tabs), /Hides (its Untanned hides, Tanner route), /Glass, /Other (its Clay
// tab) and /Battlestaves (its four purchase-variant tables), each with the
// recorded revision beside it. One row per calculator row: the output item,
// its inputs, the wiki-stated Crafting level and XP per action.
//
// Live prices ride the drops calculator's price path through the priceForName
// callback the route hands in (/latest first, then the catalogue, then the
// item's value, then an honest unknown — never a 0). The figures are never
// stored: profit is computed live on each request, and an unknown price
// answers null (never 0) with prices_known: false, the family's rule.
//
// The boosts are the variants the wiki states an effect for:
// - crystal_chisel: the gem-cutting calculator's own crystal-chisel table,
//   expected profit = 0.98 x (cut - uncut) + 0.02 x (2 x cut - uncut -
//   1500/56) on the five gems that table covers (the table's own footnote);
// - scroll_of_dexterity: the scroll page's stated per-material chance to save
//   one material when the item needs three or more of the same one — the
//   saved material's cost and tanning fee are expected at (1 - chance);
// - brooch_of_the_gods: +5% additive on the scroll's save chance; it needs
//   the scroll, which the route answers 422 on (the wiki's own dependency).
//
// What this does NOT cover lives in NOT_COVERED below: the portable crafter
// (removed from the game, the wiki's leather calculator Obsolete), the
// Crafting cape's perk (changes no priced figure), Methods' own rows, and the
// calculators' other tables.

// The page each table's rows cite, as the route states it in its wiki block.
const TABLE_PAGES = {
  gem_cutting: 'Calculator:Crafting/Gem cutting',
  jewellery: 'Calculator:Crafting/Jewellery',
  leather: 'Calculator:Crafting/Hides',
  glass: 'Calculator:Crafting/Glass',
  pottery: 'Calculator:Crafting/Other',
  battlestaves: 'Calculator:Crafting/Battlestaves'
};

const TABLES = Object.keys(data.tables || {});

// The output items Methods already shows as money-making methods (the three
// Crafting rows the built-in featured seeds carry, backend/src/data/
// seed-methods.json). They stay in the transcription (it mirrors the wiki
// table); the served list drops them, and NOT_COVERED names them.
const METHOD_OUTPUTS = data.methods_outputs || [];

// The crystal chisel's constants (data.boosts.crystal_chisel): the gem-cutting
// calculator's own footnote figures.
const CHISEL = data.boosts && data.boosts.crystal_chisel
  ? data.boosts.crystal_chisel
  : { double_chance: 0.02, recharge_coins: 1500, recharge_gems: 56, gems: [] };

// The scroll of dexterity's stated per-material save chances, keyed by the
// hide each tanner-route row buys, and the brooch's additive extra.
const SCROLL_CHANCES = (data.boosts && data.boosts.scroll_of_dexterity && data.boosts.scroll_of_dexterity.chances) || {};
const SCROLL_MIN_QUANTITY = 3;
const BROOCH_EXTRA_CHANCE = (data.boosts && data.boosts.brooch_of_the_gods && data.boosts.brooch_of_the_gods.extra_chance) || 0.05;

// The battlestaves table's four purchase variants, in the calculator's own
// table order, with the words each row's label carries.
const BATTLESTAFF_VARIANTS = {
  orb_and_staff: 'bought orb + battlestaff',
  orb_and_naff: "bought orb + Naff's battlestaff",
  powered_orb_and_staff: 'bought powered orb + battlestaff',
  powered_orb_and_naff: "bought powered orb + Naff's battlestaff"
};

const NOT_COVERED = [
  "The wiki calculators' other tables are not transcribed: Calculator:Crafting/Jewellery's Uncut gems tab (every piece priced from the uncut gem), the Hides calculator's Make Leather spell route and its ready-to-craft materials tables (leather → armour from bought leather, carapace, studded leather and sirenic), and the hub's other Crafting calculators (Urns, Tanning, Efficiency, Magic armour, Polypore armour, Dungeoneering armour, Starbloom armour and Apex hide armour).",
  'The portable crafter is not covered: the wiki removed the item from the game (23 November 2026) and marks its leather calculator Obsolete for exactly that, so the wiki\'s own formula no longer distinguishes it.',
  "The Crafting cape's perk is not priced: unlimited thread (the calculators exclude thread cost already) and a 0.75% chance to cut all gems of one type at once — a rate effect that changes no per-gem figure.",
  "XP-side boosts the wiki's skill calculator takes (artisan's outfit, clan avatar, amulet of offerings, bonus and Double XP) change no figure here: the rows' Coins/XP divide the wiki-stated base XP.",
  "The calculators' High Level Alchemy cross-check columns are not served; the app's own High Alch table prices that figure.",
  `Rows Methods already shows as money-making methods are dropped from the list (${METHOD_OUTPUTS.join(
    ', '
  )}); their wiki rows stay in the transcription.`,
  'Thread costs are not included (the calculators\' own rule).',
  'Save chances the scroll of dexterity page does not state (cowhide leathers, clay, molten glass, gems, orbs, starbloom, apex leather) are not modelled, and the Artificer\'s measure multiplier is left out: the wiki states the scroll\'s and the brooch\'s interaction with it as unclear.',
  'A price the catalogue cannot know answers null figures for the row (never 0): the untradeable lapis lazuli gem and the Empty light orb, which the wiki\'s own tables fold as free or N/A.',
  'The Grand Exchange sale tax is not subtracted.'
];

const ASSUMPTIONS = [
  "Every figure is for one action of the calculator's row: one gem cut, one piece of jewellery from its stated materials, one armour piece from its hides at the row's tanning fee, one glass or pottery item, or one battlestaff from its orb, runes and staff.",
  "Prices are the catalogue's live figures (/latest first, then the daily guide price, then the item's store value), read per request and never stored.",
  "Profit per hour multiplies profit per action by the ?actions_per_hour assumption; no per-hour figure is stated without it (it is the player's own assumption, not a measured rate).",
  "Shop-priced inputs (Naff's Knockoff Staves battlestaves, 7,000 coins each) are wiki-stated constants and carry no price age.",
  'The Grand Exchange sale tax is not subtracted.'
];

const CHISEL_ASSUMPTION =
  'crystal_chisel=true applies the gem-cutting calculator\'s crystal-chisel table: expected profit is 98% of the plain profit plus 2% of the doubled-gem profit less the 1500/56 per-gem recharge cost, on the five gems that table covers.';

const SCROLL_ASSUMPTION =
  'scroll_of_dexterity=true applies the scroll page\'s stated per-material chance to rows crafted from three or more of the same material: the saved material\'s cost and its tanning fee are expected at (1 - chance). Rows the scroll page states no chance for are unchanged.';

const BROOCH_ASSUMPTION =
  "brooch_of_the_gods=true adds 5% to the scroll of dexterity's save chance (it needs the scroll read first, which the route answers 422 without).";

// A catalogue price is a price only when it is a finite positive number — the
// live feed's own rule (services/livePrices.js parseFeedPrice): 0 is the
// catalogue's "no price" encoding, never a free item. Shaped like
// services/smithingProfit.js knownPrice.
function knownPrice(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function tables() {
  return [...TABLES];
}

function getRows(table) {
  if (!table || !data.tables || !data.tables[table]) return null;
  return data.tables[table];
}

function wikiPageFor(table) {
  return TABLE_PAGES[table] || null;
}

// The battlestaves variant each row prices (its own field; every other table
// is single-variant).
function variantFor(row) {
  return row.variant || null;
}

// The transcribed rows this calculator serves: the wiki tables' rows minus the
// outputs Methods already features. The dropped rows stay in the data file
// (the transcription mirrors the wiki table); the filter is the app's own
// complement rule.
function rows() {
  const served = [];
  for (const table of tables()) {
    for (const row of getRows(table)) {
      if (METHOD_OUTPUTS.includes(row.output)) continue;
      served.push({ ...row, table });
    }
  }
  return served;
}

// The scroll of dexterity's save state for one row: the stated chance of the
// row's 3+ same-material input (with the brooch's additive extra), or null
// when the scroll is off, the row needs fewer than three, or the scroll page
// states no chance for the material. The chance applies to that input's cost
// and, on the tanner-route rows, to the row's per-hide tanning fee with it.
function scrollSaveFor(row, { scrollOfDexterity, broochOfTheGods }) {
  if (!scrollOfDexterity) return null;
  let chance = null;
  let inputName = null;
  for (const input of row.inputs || []) {
    const stated = SCROLL_CHANCES[input.name];
    if (stated === undefined) continue;
    if ((input.quantity || 1) < SCROLL_MIN_QUANTITY) continue;
    chance = stated;
    inputName = input.name;
    break;
  }
  if (chance === null) return null;
  return {
    input_name: inputName,
    chance: broochOfTheGods ? chance + BROOCH_EXTRA_CHANCE : chance,
    base_chance: chance
  };
}

// One row's economics at live prices. `priceForName` answers the catalogue's
// current unit price for a name or null (the route's price path). All figures
// come back raw; the route rounds at its output boundary. options:
//   crystalChisel: boolean — the gem-cutting calculator's chisel table;
//   scrollOfDexterity: boolean — the scroll's stated save chances;
//   broochOfTheGods: boolean — +5% additive on the scroll's chances;
//   actionsPerHour: number — when given, profit per hour.
function computeRow(row, options = {}) {
  const lookup = typeof options.priceForName === 'function' ? options.priceForName : () => null;
  const crystalChisel = Boolean(options.crystalChisel);
  const actionsPerHour =
    Number.isFinite(options.actionsPerHour) && options.actionsPerHour > 0
      ? options.actionsPerHour
      : null;
  const chiselApplies = crystalChisel && row.table === 'gem_cutting' && Boolean(row.crystal_chisel_table);

  // The boost state's scroll save, and whether the chisel table does not cover
  // a gem row asked for it (a stated note, never a silent no-op).
  const scrollSave = scrollSaveFor(row, {
    scrollOfDexterity: options.scrollOfDexterity,
    broochOfTheGods: options.broochOfTheGods
  });
  const chiselNote =
    crystalChisel && row.table === 'gem_cutting' && !row.crystal_chisel_table
      ? "the calculator's crystal-chisel table does not cover this gem"
      : null;

  const unpriced = [];
  const inputs = (row.inputs || []).map((input) => {
    // A shop-priced input is a wiki-stated constant (Naff's Knockoff Staves,
    // 7,000 coins): no catalogue read, no age, always known.
    const constantPrice =
      input.shop_price !== undefined && input.shop_price !== null
        ? { value: input.shop_price, kind: 'wiki-stated (shop price)', constant: true }
        : null;
    const price = constantPrice ? constantPrice.value : knownPrice(lookup(input.name));
    // The scroll saves one unit of the stated material: its whole unit cost —
    // and on the tanner-route rows the row's per-hide tanning fee with it — is
    // expected at (1 - chance).
    const saved = scrollSave !== null && scrollSave.input_name === input.name;
    const multiplier = saved ? 1 - scrollSave.chance : 1;
    return {
      role: input.role || null,
      name: input.name,
      quantity: input.quantity,
      constant_price: constantPrice,
      price: constantPrice ? null : price,
      price_kind: constantPrice ? constantPrice.kind : null,
      unit_cost: price === null ? null : price * multiplier,
      cost: price === null ? null : input.quantity * price * multiplier,
      saved_by_scroll: saved
    };
  });
  for (const input of inputs) {
    if (!input.constant_price && input.price === null) unpriced.push(input.name);
  }

  // The tanner-route rows' wiki-stated tanning fee, per action: it rides the
  // saved material's own multiplier (a saved hide pays no fee either). Rows
  // without a fee carry none.
  const hasFee = row.tanning_fee !== undefined && row.tanning_fee !== null;
  const feeCost = hasFee
    ? scrollSave !== null
      ? row.tanning_fee * (1 - scrollSave.chance)
      : row.tanning_fee
    : 0;

  const outputPrice = knownPrice(lookup(row.output));
  if (outputPrice === null) unpriced.push(row.output);
  const revenue = outputPrice === null ? null : outputPrice * (row.output_quantity || 1);

  const inputsKnown = inputs.every((input) => input.cost !== null);
  const inputsCost = inputsKnown ? inputs.reduce((sum, input) => sum + input.cost, 0) : null;
  const cost = inputsCost === null ? null : inputsCost + feeCost;

  // The plain profit is the calculator's own column; the chisel expectation is
  // its crystal-chisel table's own arithmetic, transcribed term for term:
  // 0.98 x (cut - uncut) + 0.02 x (2 x cut - uncut - 1500/56).
  const plainProfit = revenue !== null && cost !== null ? revenue - cost : null;
  const rechargePerGem = CHISEL.recharge_coins / CHISEL.recharge_gems;
  const profit =
    chiselApplies && plainProfit !== null
      ? (1 - CHISEL.double_chance) * plainProfit +
        CHISEL.double_chance * (2 * revenue - cost) -
        CHISEL.double_chance * rechargePerGem
      : plainProfit;

  const xp = Number.isFinite(row.xp) && row.xp > 0 ? row.xp : null;
  const profitPerXp = profit !== null && xp !== null ? profit / xp : null;
  const profitPerHour = profit !== null && actionsPerHour !== null ? profit * actionsPerHour : null;

  return {
    table: row.table,
    tab: row.tab || null,
    variant: variantFor(row),
    family: row.family || null,
    label: labelFor(row),
    output_name: row.output,
    output_quantity: row.output_quantity || 1,
    inputs,
    tanning_fee: row.tanning_fee === undefined ? null : row.tanning_fee,
    fee_cost: hasFee ? feeCost : null,
    level: row.level,
    xp_per_action: xp,
    crystal_chisel_applied: chiselApplies,
    crystal_chisel_note: chiselNote,
    scroll_save: scrollSave,
    revenue,
    cost,
    profit,
    profit_per_xp: profitPerXp,
    profit_per_hour: profitPerHour,
    prices_known: revenue !== null && inputsKnown,
    unpriced: [...new Set(unpriced)]
  };
}

// The row's label: the output's name, with the battlestaves variant's words
// where the calculator's own tables distinguish four purchase variants.
function labelFor(row) {
  if (row.table === 'battlestaves' && row.variant && BATTLESTAFF_VARIANTS[row.variant]) {
    return `${row.output} (${BATTLESTAFF_VARIANTS[row.variant]})`;
  }
  return row.output;
}

// Every served row for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the item the row makes, the
// one skill it trains and the calculator page the route cites for it.
function listRows() {
  return rows().map((row) => ({
    calculator: 'crafting',
    label: labelFor(row),
    wiki_page: wikiPageFor(row.table),
    skill: 'Crafting',
    outputs: [{ name: row.output }]
  }));
}

module.exports = {
  data,
  tables,
  getRows,
  wikiPageFor,
  rows,
  computeRow,
  listRows,
  BATTLESTAFF_VARIANTS,
  SCROLL_MIN_QUANTITY,
  BROOCH_EXTRA_CHANCE,
  CHISEL,
  SCROLL_CHANCES,
  METHOD_OUTPUTS,
  TABLE_PAGES,
  NOT_COVERED,
  ASSUMPTIONS,
  CHISEL_ASSUMPTION,
  SCROLL_ASSUMPTION,
  BROOCH_ASSUMPTION
};
