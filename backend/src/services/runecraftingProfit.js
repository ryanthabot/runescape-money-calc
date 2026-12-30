const data = require('../data/runecrafting-calculator.json');

// The Runecrafting money-maker's arithmetic: the wiki's own static Runecrafting
// profit calculators (Calculator:Runecrafting/Multiple runes and
// Calculator:Runecrafting/Combination runes) transcribed as a pure module, the
// crafting-profit precedent (services/craftingProfit.js over
// data/crafting-calculator.json).
//
// The wiki-stated rows live in data/runecrafting-calculator.json: one row per
// calculator cell — a rune at one multiplier of one essence type with the
// minimum Runecrafting level to reach it (the Multiple runes table's own
// columns), or a combination rune from its bought element rune and essence at
// the twin altar (the Combination runes calculator's two methods). Each row
// carries the XP per action the recorded pages state (the Multiple runes
// Leveling tables' per-essence XP; the Combination table's own Experience
// column) — null where the page states none (the time, spirit, bone, flesh and
// miasma runes' XP is not stated), and those rows answer a null profit per XP,
// never a guessed one.
//
// Live prices ride the drops calculator's price path through the priceForName
// callback the route hands in (/latest first, then the catalogue, then the
// item's value, then an honest unknown — never a 0). The figures are never
// stored: profit is computed live on each request, and an unknown price
// answers null (never 0) with prices_known: false, the family's rule.
//
// The boosts are the effects the recorded pages state quantities for:
// - explorers_ring: the Multiple runes page's own assumption — an Explorer's
//   ring 2, 3 or 4 gives each essence a 10% chance of one bonus elemental
//   rune, so the expected output quantity adds 0.1 on the elemental rows;
// - arcane_totem: the same page's Arcane apoterrasaur totem perk — the
//   elemental rune multiplier +1 at tier 1 and +2 at tier 2 (the page states
//   its calculator does not include it; the route applies the stated effect as
//   the ?arcane_totem= choice). Both apply to the elemental runes only (air,
//   mind, water, earth, fire, body — the page's own wording, "elemental rune
//   multiplier"), and stack additively when both are on.
//
// What this does NOT cover lives in NOT_COVERED below: the abyss and the
// pouches (rate-side, priced through the player's own actions_per_hour), the
// boost effects the pages state no quantity for (Morytania legs' extra blood
// runes), the runic attuner's energy-dependent effects, the trip-grain Profit
// per trip and Ourania calculators, and Methods' own rows.

// The page each table's rows cite, as the route states it in its wiki block.
const TABLE_PAGES = {
  runes: 'Calculator:Runecrafting/Multiple runes',
  combination: 'Calculator:Runecrafting/Combination runes'
};

const TABLES = Object.keys(data.tables || {});

// The output items Methods already shows as money-making methods (the two
// Runecrafting rows the built-in featured seeds carry, backend/src/data/
// seed-methods.json: Crafting air runes and Crafting nature runes). They stay
// in the transcription (it mirrors the wiki table); the served list drops
// them, and NOT_COVERED names them.
const METHOD_OUTPUTS = data.methods_outputs || [];

// The runes the recorded pages' stated boosts apply to (the pages' own
// "elemental rune" wording).
const ELEMENTAL_RUNES = (data.boosts && data.boosts.explorers_ring && data.boosts.explorers_ring.runes) || [];

// The Explorer's ring's stated per-essence bonus (0.1 of a rune) and the
// totem perk's stated tier multipliers.
const RING_BONUS_QUANTITY =
  data.boosts && data.boosts.explorers_ring ? data.boosts.explorers_ring.bonus_quantity : 0.1;
const TOTEM_TIERS =
  data.boosts && data.boosts.arcane_totem && data.boosts.arcane_totem.tiers
    ? data.boosts.arcane_totem.tiers
    : { tier_1: 1, tier_2: 2 };
const TOTEM_CHOICES = ['none', ...Object.keys(TOTEM_TIERS)];

const NOT_COVERED = [
  "The wiki calculators' other tables are not transcribed: Calculator:Runecrafting/Profit per trip (a per-trip figure through the pouch capacity by level and an abyssal familiar — a trip, not the per-essence action this route prices; its own capacity table predates the massive and expansive pouches and the page sits in the wiki's 'Calculators that need to be checked' category), /Ourania (its title now redirects to the Ourania cave's banker Eniola — the wiki keeps no ZMI calculator at it), /Fractional rates, /Guild Tokens and /Tiaras, and the Runespan's untradeable runes.",
  'The abyss and the Runecrafting pouches change how many essences a trip carries and how fast trips follow, not the profit per essence: this route states the per-essence figure and leaves the rate to the player\'s own ?actions_per_hour= assumption. The calculator hub\'s own abyss/demonic-skull figures are obsolete — the 29 September 2025 QoL update removed the abyss\'s XP boosts (the hub calculator carries the wiki\'s Obsolete flag), and no profit effect is stated.',
  "The pages state no quantity for several boost effects, so none is modelled: Morytania legs' extra blood runes, the runic attuner's effects (+50% XP at the attuned altar, a 50% multiplier increase every 5 absorbed energy, 2,200% at 50 — all energy-dependent and random-attuned, so no fixed per-essence figure exists), the runic attuner's anima-stone interaction, and the September 2025 update's Savvy Runecrafting level-bound XP boosts (an XP-side effect).",
  "The Explorer's ring's bonus XP is not modelled: the ring gives the bonus rune's XP as well as the rune, and the rows' Coins/XP divide the wiki-stated base XP (the artisan's-outfit rule the crafting route states).",
  'XP boosts the skill takes (master runecrafter robes at 1% per piece, clan avatar, urns, bonus and Double XP) change no figure here; a "nightmare outfit" and a "mobile altar" name no page the wiki\'s Runecrafting calculators state an effect on.',
  'The combination runes\' binding-necklace charges and Magic Imbue cast costs are not subtracted: the wiki\'s own Combination runes table states both are excluded ("neither of these costs are factored into the calculations below"), as are its teleport costs.',
  `Rows Methods already shows as money-making methods are dropped from the list (${METHOD_OUTPUTS.join(
    ', '
  )} — the crafting air runes and crafting nature runes guides); their wiki rows stay in the transcription.`,
  'The XP per action is the recorded pages\' stated figure; the time, spirit, bone, flesh and miasma runes\' XP is stated nowhere on them, so those rows answer a null profit per XP rather than a guessed figure.',
  'A price the catalogue cannot know answers null figures for the row (never 0).',
  'The Grand Exchange sale tax is not subtracted.'
];

const ASSUMPTIONS = [
  "Every figure is for one action of the calculator's row: one essence crafted into its runes at one multiplier (the Multiple runes calculator prices per piece of essence), or one combination rune from its bought element rune and essence.",
  'The expected output of a runes row is the multiplier the row states — the calculator\'s own columns are the minimum level to reach the multiplier, not a guarantee; the page notes the post-update chances can beat it.',
  "Prices are the catalogue's live figures (/latest first, then the daily guide price, then the item's store value), read per request and never stored.",
  'Profit per hour multiplies profit per action by the ?actions_per_hour assumption; no per-hour figure is stated without it (it is the player\'s own assumption, not a measured rate).',
  'The Grand Exchange sale tax is not subtracted.'
];

const RING_ASSUMPTION =
  "explorers_ring=true applies the Multiple runes page's stated Explorer's ring effect: each essence crafted has a 10% chance of one bonus elemental rune, so an elemental row's expected output quantity adds 0.1 (the bonus XP it also gives is not modelled).";

const TOTEM_ASSUMPTION =
  "arcane_totem=tier_1|tier_2 applies the Multiple runes page's stated Arcane apoterrasaur totem perk: the elemental rune multiplier is +1 at tier 1 and +2 at tier 2 (the wiki's own calculator states it is not included in its table; the stated effect is applied here instead).";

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

// The row's label: the rune at its multiplier (the calculator's own column),
// the essence it prices (the table's own distinction), or the combination's
// element and altar (the calculator's two methods).
function labelFor(row) {
  if (row.table === 'combination') {
    return `${row.output} (${row.element} at ${row.altar})`;
  }
  return `${row.output} ×${row.multiplier} (from ${row.essence_type})`;
}

// Whether the stated elemental boosts reach this row (the pages' own wording:
// the Explorer's ring crafts "additional elemental runes", the totem perk the
// "elemental rune multiplier").
function boostAppliesTo(row) {
  return row.table === 'runes' && ELEMENTAL_RUNES.includes(row.output);
}

// One row's economics at live prices. `priceForName` answers the catalogue's
// current unit price for a name or null (the route's price path). All figures
// come back raw; the route rounds at its output boundary. options:
//   explorersRing: boolean — the stated 10% bonus elemental rune;
//   arcaneTotem: 'none' | 'tier_1' | 'tier_2' — the stated totem multipliers;
//   actionsPerHour: number — when given, profit per hour.
function computeRow(row, options = {}) {
  const lookup = typeof options.priceForName === 'function' ? options.priceForName : () => null;
  const actionsPerHour =
    Number.isFinite(options.actionsPerHour) && options.actionsPerHour > 0
      ? options.actionsPerHour
      : null;
  const ringOn = Boolean(options.explorersRing);
  const totemTier =
    options.arcaneTotem && options.arcaneTotem !== 'none' && TOTEM_TIERS[options.arcaneTotem]
      ? TOTEM_TIERS[options.arcaneTotem]
      : 0;
  const applies = boostAppliesTo(row);

  // The row's expected output: the stated multiplier, plus the stated bonus
  // quantities when the boosts are on and the row is elemental. The plain
  // figures carry the stated quantity only.
  const bonus = applies ? (ringOn ? RING_BONUS_QUANTITY : 0) + totemTier : 0;
  const expectedQuantity = row.output_quantity + bonus;

  const unpriced = [];
  const inputs = (row.inputs || []).map((input) => {
    const price = knownPrice(lookup(input.name));
    if (price === null) unpriced.push(input.name);
    return {
      role: input.role || null,
      name: input.name,
      quantity: input.quantity,
      price,
      cost: price === null ? null : input.quantity * price
    };
  });

  const outputPrice = knownPrice(lookup(row.output));
  if (outputPrice === null) unpriced.push(row.output);
  const revenue = outputPrice === null ? null : expectedQuantity * outputPrice;

  const inputsKnown = inputs.every((input) => input.cost !== null);
  const cost = inputsKnown ? inputs.reduce((sum, input) => sum + input.cost, 0) : null;
  const profit = revenue !== null && cost !== null ? revenue - cost : null;

  const xp = Number.isFinite(row.xp) && row.xp > 0 ? row.xp : null;
  const profitPerXp = profit !== null && xp !== null ? profit / xp : null;
  const profitPerHour = profit !== null && actionsPerHour !== null ? profit * actionsPerHour : null;

  return {
    table: row.table,
    label: labelFor(row),
    output_name: row.output,
    output_quantity: row.output_quantity,
    output_price: outputPrice,
    multiplier: row.multiplier,
    expected_quantity: expectedQuantity,
    essence_type: row.essence_type || null,
    element: row.element || null,
    altar: row.altar || null,
    level: row.level,
    inputs,
    xp_per_action: xp,
    boost_applied: bonus > 0,
    revenue,
    cost,
    profit,
    profit_per_xp: profitPerXp,
    profit_per_hour: profitPerHour,
    prices_known: revenue !== null && inputsKnown,
    unpriced: [...new Set(unpriced)]
  };
}

// Every served row for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the item the row makes, the
// one skill it trains and the calculator page the route cites for it.
function listRows() {
  return rows().map((row) => ({
    calculator: 'runecrafting',
    label: labelFor(row),
    wiki_page: wikiPageFor(row.table),
    skill: 'Runecrafting',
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
  TABLE_PAGES,
  METHOD_OUTPUTS,
  ELEMENTAL_RUNES,
  RING_BONUS_QUANTITY,
  TOTEM_TIERS,
  TOTEM_CHOICES,
  NOT_COVERED,
  ASSUMPTIONS,
  RING_ASSUMPTION,
  TOTEM_ASSUMPTION
};
