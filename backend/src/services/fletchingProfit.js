const data = require('../data/fletching-calculator.json');

// The Fletching money-maker's arithmetic: the wiki's own static calculator
// (Calculator:Fletching/Items) transcribed in
// backend/src/data/fletching-calculator.json, priced live through the priceFor
// callback the route hands in (the same price path as the farming and drops
// calculators). Pure: no upstream reads, no database, no Express.
//
// The calculator prices one action per row: a bow or stock from one log, an
// arrow from its variant's inputs, a bolt from an unf bolt plus a feather.
// Its portable-fletcher columns are the boost the route's toggle serves: every
// input at 0.9 of its price, every XP figure over 1.1. The figures are never
// stored: profit is computed live on each request from current catalogue
// prices, and an unknown price answers null (never 0) with prices_known:
// false, the farming calculator's rule.

// The page the calculator cites for its rows: the wiki page the data file
// transcribes, as routes/calculators.js states it in its wiki block.
const WIKI_PAGE = 'Calculator:Fletching/Items';

const TABLES = Object.keys(data.tables || {});

// The calculator's portable-fletcher factors (data.boosts.portable_fletcher).
const BOOST = data.boosts && data.boosts.portable_fletcher
  ? data.boosts.portable_fletcher
  : { input_cost_factor: 0.9, xp_factor: 1.1 };

// The calculator's scratch rule: its Head + feather + shaft column divides by
// the row's XP column plus the shaft-cutting XP (checked on every arrow row of
// the recorded revision).
const SHAFTS_CUT_XP =
  data.arrow_scratch_rule && Number.isFinite(data.arrow_scratch_rule.shafts_cut_xp)
    ? data.arrow_scratch_rule.shafts_cut_xp
    : 1;

function tables() {
  return [...TABLES];
}

function getRows(table) {
  if (!table || !data.tables || !data.tables[table]) return null;
  return data.tables[table];
}

// A catalogue price is a price only when it is a finite positive number — the
// live feed's own rule (services/livePrices.js parseFeedPrice): 0 is the
// catalogue's "no price" encoding, never a free item. Shaped like
// services/smithingProfit.js knownPrice and the machines route's gate.
function knownPrice(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

const NOT_COVERED = [
  "Stringing bows, strung crossbows, brutal arrows, tipped bolts (including Bakriminel bolts) and darts are the calculator's own tables; this route serves only its unstrung-bow, stock, arrow and bolt tables.",
  "The calculator's headless-shaft rows are not transcribed: its Headless shaft row is the headless-shafts money-maker Methods already prices, and its Flighted ogre arrow row states a maximum and a minimum in one cell against a stated XP its own formula does not use.",
  "The calculator's Maple longbow (unstrung) and Iron arrow rows are Methods' own cutting-maple-longbows-(u) and iron-arrows money-makers; this route never repeats a money-maker Methods prices.",
  "Boosts the calculator's formula does not distinguish are not modelled: the Fletching cape's perk and any speed boost stand outside the portable fletcher's stated factors.",
  'A price the catalogue cannot know answers null figures for the row (never 0); the calculator\'s N/A cells (blurite bolts) are such rows until the catalogue prices them.',
  "The calculator's willow longbow (unstrung) row divides by 25 where its own XP column states 41.5; the transcription prices with the stated XP, so that row's figure differs from the wiki's rendered cell."
];

const ASSUMPTIONS = [
  "Every figure is for one action of the calculator's row: one bow, stock or arrow from its stated inputs, or one bolt from an unf bolt plus a feather.",
  'Profit per hour multiplies profit per action by the ?actions_per_hour assumption; no per-hour figure is stated without it (it is the player\'s own assumption, not a measured rate).',
  'The Grand Exchange sale tax is not subtracted.'
];

const PORTABLE_ASSUMPTION =
  "portable_fletcher=true applies the calculator's portable-fletcher factors: every input at 0.9 of its price and every XP figure over 1.1.";

// One arrow row's variant for the ?arrow_parts choice, in the calculator's
// own column order (scratch is its first Coins/XP column). A row the
// calculator prices through one variant only (stalker arrows state no
// from-scratch figures) answers null here — the honest unpriced row below,
// never a silently missing row.
function variantFor(row, arrowParts) {
  if (arrowParts === 'headless') {
    return { key: 'headless', xp: row.xp, inputs: row.headless_inputs };
  }
  if (row.scratch_available === false) return null;
  return { key: 'scratch', xp: row.xp + SHAFTS_CUT_XP, inputs: row.scratch_inputs };
}

// One table's rows priced at the prices priceFor(name) answers (a number, or
// null when the catalogue has none). options:
//   arrowParts: 'scratch' | 'headless' — which arrow variant the arrows table
//     prices (default 'scratch', the calculator's first column);
//   portableFletcher: boolean — the calculator's portable-fletcher factors;
//   actionsPerHour: number — when given, profit per hour.
function computeRows(table, priceFor, options = {}) {
  const tableRows = getRows(table);
  if (!tableRows) return null;
  const lookup = typeof priceFor === 'function' ? priceFor : () => null;
  const arrowParts = options.arrowParts === 'headless' ? 'headless' : 'scratch';
  const portable = Boolean(options.portableFletcher);
  const actionsPerHour =
    Number.isFinite(options.actionsPerHour) && options.actionsPerHour > 0
      ? options.actionsPerHour
      : null;

  const computed = [];
  for (const r of tableRows) {
    const variant = table === 'arrows' ? variantFor(r, arrowParts) : { key: null, xp: r.xp, inputs: r.inputs };

    if (!variant) {
      computed.push({
        table,
        label: r.output,
        level: r.level,
        variant: null,
        output_name: r.output,
        output_price: null,
        inputs: [],
        xp: null,
        base_xp: null,
        note: r.note || null,
        cost: null,
        profit: null,
        profit_per_xp: null,
        profit_per_hour: null,
        portable_fletcher: portable,
        prices_known: false,
        unpriced_reason: 'the calculator states no from-scratch figures for this row'
      });
      continue;
    }

    // The portable fletcher multiplies each input's price, so the cost is the
    // calculator's own 0.9-per-input arithmetic, not a post-hoc discount.
    const inputs = (variant.inputs || []).map((input) => {
      const price = knownPrice(lookup(input.name));
      return {
        role: input.role,
        name: input.name,
        quantity: input.quantity,
        price,
        cost: price === null ? null : input.quantity * price * (portable ? BOOST.input_cost_factor : 1)
      };
    });

    const outputPrice = knownPrice(lookup(r.output));
    const inputsKnown = inputs.every((input) => input.price !== null);
    const unpricedReason = !inputsKnown
      ? 'input price unknown'
      : outputPrice === null
        ? 'output price unknown'
        : null;
    const pricesKnown = unpricedReason === null;

    // The portable fletcher changes the XP as well as the inputs, so the two
    // figures never share a denominator by accident.
    const xp = variant.xp * (portable ? BOOST.xp_factor : 1);

    const cost = inputsKnown ? inputs.reduce((sum, input) => sum + input.cost, 0) : null;
    const profit = pricesKnown ? outputPrice - cost : null;
    const profitPerXp = profit === null ? null : profit / xp;
    const profitPerHour =
      profit !== null && actionsPerHour !== null ? profit * actionsPerHour : null;

    computed.push({
      table,
      label: r.output,
      level: r.level,
      variant: variant.key,
      output_name: r.output,
      output_price: outputPrice,
      inputs,
      xp,
      base_xp: variant.xp,
      note: r.note || null,
      cost,
      profit,
      profit_per_xp: profitPerXp,
      profit_per_hour: profitPerHour,
      portable_fletcher: portable,
      prices_known: pricesKnown,
      unpriced_reason: unpricedReason
    });
  }

  // Rank best-first by profit per XP (the money-maker lists' convention,
  // descending); unpriced last.
  computed.sort((a, b) => {
    if (a.prices_known !== b.prices_known) return a.prices_known ? -1 : 1;
    if (!a.prices_known) return 0;
    return b.profit_per_xp - a.profit_per_xp;
  });

  return { table, rows: computed };
}

// Every transcribed row for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the item the row makes, the
// one skill it trains and the calculator page the route cites for it.
function listRows() {
  const rows = [];
  for (const table of tables()) {
    for (const r of getRows(table)) {
      rows.push({
        calculator: 'fletching',
        label: r.output,
        wiki_page: WIKI_PAGE,
        skill: 'Fletching',
        outputs: [{ name: r.output }]
      });
    }
  }
  return rows;
}

module.exports = {
  data,
  tables,
  getRows,
  variantFor,
  computeRows,
  listRows,
  NOT_COVERED,
  ASSUMPTIONS,
  PORTABLE_ASSUMPTION,
  SHAFTS_CUT_XP,
  BOOST,
  WIKI_PAGE
};
