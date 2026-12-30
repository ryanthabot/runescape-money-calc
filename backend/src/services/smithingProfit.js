const data = require('../data/smithing-profit.json');
const { parseRequirements } = require('./requirementLevels');

const SCROLL_MODIFIER = data.scrollModifier || 0.02;
const HIGH_ALCH_MULTIPLIER = data.highAlchMultiplier || 0.6;
// Kind of the fallback figure: the High Alch value a row derives from the
// item's store value when the catalogue states no highalch of its own.
const DERIVED_HIGH_ALCH_KIND = `derived floor(value × ${HIGH_ALCH_MULTIPLIER})`;

// The from-scratch view's own stated assumptions: what its figures take for
// granted beyond the shared not_covered list.
const FROM_SCRATCH_ASSUMPTIONS = [
  'Smelting at a furnace never fails: one set of ores always yields one bar.',
  'The ores are bought and the bar sold; mining the ores yourself is not priced.'
];

function metals() {
  return Object.keys(data.metals || {});
}

// The page the calculator cites for its rows: the wiki module the data file
// transcribes, as routes/calculators.js states it in its wiki block.
const WIKI_PAGE = 'Module:Smithing profit calculator';

function getRows(metal) {
  if (!metal || !data.metals || !data.metals[metal]) return null;
  return data.metals[metal];
}

function ucfirst(s) {
  if (!s) return s;
  return String(s).charAt(0).toUpperCase() + String(s).slice(1);
}

// A catalogue price is a price only when it is a finite positive number, the
// same rule as livePrices.js parseFeedPrice (#1129/#1140): 0 is the
// catalogue's own "no price" encoding, never a free item, so it parses as
// unknown and the row's honest unpriced shape follows from the gate below.
function knownPrice(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

// The price view of one item on one side of a row's calculation (issue
// #1514): `{ value, kind, guide_price, fetched_at, age_seconds }`, the shape
// routes/calculators.js's priceView answers on the request's price basis. A
// caller with no basis (the unit tests) gets the guide price alone.
const UNKNOWN_VIEW = Object.freeze({
  value: null,
  kind: 'unknown',
  guide_price: null,
  fetched_at: null,
  age_seconds: null
});

function guideView(item) {
  const price = knownPrice(item && item.price);
  return {
    value: price,
    kind: price === null ? 'unknown' : 'guide',
    guide_price: price,
    fetched_at: null,
    age_seconds: null
  };
}

// The view for `item` on `side` ('buy' for an input the player buys, 'sell'
// for an output the player sells): the caller's basis-backed pricer when it
// handed one in, else the guide price alone.
function viewFor(priceFor, item, side) {
  if (typeof priceFor === 'function') return priceFor(item, side);
  return item ? guideView(item) : { ...UNKNOWN_VIEW };
}

// What a row's figures are priced on and how old they are — the price-age
// doctrine's total rule, as every calculator's totals carry it: `price_kind`
// is 'real-time prices' when any of the row's prices came from a trade, the
// guide price's words otherwise; `price_age` is the age of the stalest
// priced input, honest unknowns when a priced input carries no instant. An
// unpriced row (nothing priced) answers null on both.
function priceBasisOf(views) {
  const priced = views.filter((view) => view && view.value !== null);
  if (priced.length === 0) return { price_kind: null, price_age: null };
  const traded = priced.some((view) => view.kind === 'instant-buy' || view.kind === 'instant-sell');
  const priceKind = traded ? 'real-time prices' : 'guide price (daily)';
  let stalest = null;
  for (const view of priced) {
    if (!view.fetched_at || !Number.isFinite(view.age_seconds)) {
      return { price_kind: priceKind, price_age: { fetched_at: null, age_seconds: null } };
    }
    if (stalest === null || view.age_seconds > stalest.age_seconds) stalest = view;
  }
  return {
    price_kind: priceKind,
    price_age: { fetched_at: stalest.fetched_at, age_seconds: stalest.age_seconds }
  };
}


const NOT_COVERED = [
  'Per-hour rates are not covered (no actions-per-hour assumption is applied).',
  'Boosts and other XP modifiers are not covered.',
  'Blast-furnace variants are not covered.',
  'Only the metals and rows transcribed from Module:Smithing profit calculator/Data are included.',
  "The bane metal table omits the Elder rune (level 90) and Primal (level 100) metals: they are separate ['elder rune'] (69 rows) and 'primal' (50 rows) keys in Module:Smithing profit calculator/Data, left out of this issue's nine metals.",
  "The module's mis-named \"Necronium pickaxe + 2\" row (xp 1000, bars 2, name_before \"Necronium pickaxe + 1\") is transcribed as \"Necronium pickaxe + 1\".",
  'High-alch profit is computed per item (high-alch value minus the single item price); the wiki module multiplies the item price by amount for multi-output rows.'
];

// One metal's buy-bars rows. `getItem` resolves a name against the
// catalogue; `priceFor(item, side)` is the caller's basis-backed pricer
// (routes/calculators.js hands the request's), and without it every price is
// the catalogue's guide price alone — the unit tests' shape. The bars and the
// base item are bought; the item the row smiths is sold, and bought again
// for its High Alch profit (the player buys an item to alchemise it).
function computeRows(metal, getItem, priceFor) {
  const metalRows = getRows(metal);
  if (!metalRows) return null;
  const barName = ucfirst(metal) + ' bar';
  const lookup = typeof getItem === 'function' ? getItem : () => null;
  const barItem = lookup(barName);
  const barView = viewFor(priceFor, barItem, 'buy');
  const barPrice = barView.value;

  const computed = metalRows.map((r) => {
    const amount = Number.isFinite(r.amount) ? r.amount : 1;
    const item = lookup(r.name);
    const itemPriceView = viewFor(priceFor, item, 'sell');
    const itemPrice = itemPriceView.value;
    const itemBuyView = viewFor(priceFor, item, 'buy');
    const beforeItem = r.name_before ? lookup(r.name_before) : null;
    const beforeView = r.name_before ? viewFor(priceFor, beforeItem, 'buy') : null;
    const beforePrice = beforeView ? beforeView.value : null;

    let unpricedReason = null;
    if (itemPrice === null) unpricedReason = 'item price unknown';
    else if (r.name_before && beforePrice === null)
      unpricedReason = 'base item price unknown';
    else if (barPrice === null) unpricedReason = 'bar price unknown';

    const pricesKnown = unpricedReason === null;

    let profitPerItem = null;
    let profitPerXp = null;
    let profitPerItemScroll = null;
    let profitPerXpScroll = null;
    if (pricesKnown) {
      const beforeCost = r.name_before ? beforePrice * amount : 0;
      profitPerItem = itemPrice * amount - beforeCost - barPrice * r.bars;
      profitPerXp = profitPerItem / r.xp;
      const scrollBars = r.bars * (1 - SCROLL_MODIFIER);
      profitPerItemScroll =
        itemPrice * amount - beforeCost - barPrice * scrollBars;
      profitPerXpScroll = profitPerItemScroll / r.xp;
    }

    // High Alch truth: a finite catalogue highalch is its answer, even 0 (the
    // wiki writes 0 for an item that cannot be alchemised, and the alchemiser
    // refuses it), so 0 answers no figure with the unavailable kind instead of
    // a guess. Only an absent field gets the labelled derived fallback
    // floor(value × multiplier).
    const hasStatedHighAlch = item != null && Number.isFinite(item.highalch);
    const statedHighAlch = hasStatedHighAlch ? item.highalch : null;
    const derivedHighAlch =
      !hasStatedHighAlch && item && Number.isFinite(item.value)
        ? Math.floor(item.value * HIGH_ALCH_MULTIPLIER)
        : null;
    const highAlchValue =
      statedHighAlch > 0 ? statedHighAlch : derivedHighAlch;
    const highAlchKind =
      statedHighAlch === null
        ? derivedHighAlch !== null
          ? DERIVED_HIGH_ALCH_KIND
          : null
        : statedHighAlch > 0
          ? 'wiki-stated'
          : 'cannot be alchemised';
    const highAlchProfit =
      highAlchValue !== null && itemBuyView.value !== null
        ? highAlchValue - itemBuyView.value
        : null;

    return {
      name: r.name,
      level: r.level,
      xp: r.xp,
      bars: r.bars,
      amount,
      name_before: r.name_before || null,
      prices_known: pricesKnown,
      unpriced_reason: unpricedReason,
      item_price: itemPrice,
      before_price: r.name_before ? beforePrice : null,
      bar_price: barPrice,
      // Each price the row used, with its kind and age: the smithed item sold
      // and bought, the base item and the bars bought; and, over them, what
      // the row's figures are priced on and how old they are.
      prices: { item: itemPriceView, item_buy: itemBuyView, before: beforeView, bar: barView },
      ...priceBasisOf([itemPriceView, itemBuyView, beforeView, barView]),
      profit_per_item: profitPerItem,
      profit_per_xp: profitPerXp,
      profit_kind: 'live-computed',
      profit_per_item_scroll: profitPerItemScroll,
      profit_per_xp_scroll: profitPerXpScroll,
      scroll_modifier: SCROLL_MODIFIER,
      high_alch_value: highAlchValue,
      high_alch_kind: highAlchKind,
      high_alch_profit: highAlchProfit,
      high_alch_multiplier: HIGH_ALCH_MULTIPLIER
    };
  });

  // Rank best-first by profit per XP (the money-maker lists' convention,
  // descending); unpriced last.
  computed.sort((a, b) => {
    if (a.prices_known !== b.prices_known) return a.prices_known ? -1 : 1;
    if (!a.prices_known) return 0;
    return b.profit_per_xp - a.profit_per_xp;
  });

  return {
    metal,
    bar_name: barName,
    bar_price: barPrice,
    bar_price_view: barView,
    scroll_modifier: SCROLL_MODIFIER,
    high_alch_multiplier: HIGH_ALCH_MULTIPLIER,
    rows: computed,
    not_covered: NOT_COVERED
  };
}

// Every transcribed row for the structural checks
// (test/calculatorsNoMethodDuplicates.test.js): the item the row makes, the
// one skill it trains and the module page the calculator cites for it.
function listRows() {
  const rows = [];
  for (const metal of metals()) {
    for (const r of getRows(metal)) {
      rows.push({
        calculator: 'smithing',
        label: r.name,
        wiki_page: WIKI_PAGE,
        skill: 'Smithing',
        outputs: [{ name: r.name }]
      });
    }
  }
  return rows;
}

// --- From scratch: the ore → bar smelting step --------------------------------

// The recipe bucket's ore → bar rows, as the wiki harvest stores them:
// methods rows of source 'wiki-recipe' whose outputs name a bar. The harvest
// already resolved every entry onto the catalogue and its quantities, so the
// from-scratch view reads the stored identity and prices it live — never the
// harvest-time price snapshot.

// The wiki-stated Smithing level of a recipe row, read from its stored
// requirements ({type:'skill', label:'Smithing 30'} — the shared stored
// shape requirementLevels parses). Null when the recipe states no level.
function recipeLevel(requirements) {
  let stored;
  try {
    stored = JSON.parse(requirements);
  } catch {
    return null;
  }
  const smithing = parseRequirements(Array.isArray(stored) ? stored : []).find(
    (r) => r.type === 'skill' && typeof r.skill === 'string' && r.skill.toLowerCase() === 'smithing'
  );
  return smithing && Number.isFinite(smithing.level) ? smithing.level : null;
}

function parseStoredJson(text) {
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// One metal's from-scratch view: for each recipe-bucket row producing the
// metal's bar, the ore inputs bought and the bar sold — at the request's
// price basis through `priceFor(item, side)` when the caller hands one in,
// else at the catalogue's guide price through the same getItem lookup the
// buy-bars rows use. The row's profit is the bar's proceeds less the ore
// cost (smelting itself never fails at a furnace, so one ore set always
// yields the one bar the row prices). Computed live on every request, never
// stored; the recipe's wiki-stated level and XP ride beside the live profit
// as a cross-check.
function computeFromScratch(metal, methodRows, getItem, priceFor) {
  if (!metal || !data.metals || !data.metals[metal]) return null;
  const barName = ucfirst(metal) + ' bar';
  const lookup = typeof getItem === 'function' ? getItem : () => null;
  const barItem = lookup(barName);
  const barView = viewFor(priceFor, barItem, 'sell');
  const barPrice = barView.value;

  const rows = (Array.isArray(methodRows) ? methodRows : [])
    // Only rows whose outputs name this metal's bar: another metal's recipe,
    // or a recipe that consumes the bar, is not a smelting row for it.
    .filter((row) =>
      parseStoredJson(row.outputs).some(
        (output) =>
          output &&
          typeof output.name === 'string' &&
          output.name.trim().toLowerCase() === barName.toLowerCase()
      )
    )
    .map((row) => {
      const inputs = parseStoredJson(row.inputs)
        .filter((entry) => entry && typeof entry.name === 'string')
        .map((entry) => {
          const quantity = Number.isFinite(entry.quantity) ? entry.quantity : null;
          const item = lookup(entry.name);
          const view = viewFor(priceFor, item, 'buy');
          const unitPrice = view.value;
          const cost = unitPrice !== null && quantity !== null ? unitPrice * quantity : null;
          return { name: entry.name, quantity, unit_price: unitPrice, cost, price: view };
        });

      let unpricedReason = null;
      if (inputs.some((input) => input.unit_price === null)) unpricedReason = 'ore price unknown';
      else if (barPrice === null) unpricedReason = 'bar price unknown';
      const pricesKnown = unpricedReason === null;

      const oreCost = pricesKnown
        ? inputs.reduce((sum, input) => sum + input.cost, 0)
        : null;
      const profitPerBar = pricesKnown ? barPrice - oreCost : null;
      // XP is wiki-stated from the recipe (0 is the harvest's "not stated"
      // default, never a free bar of experience).
      const xp = Number.isFinite(row.base_xp) && row.base_xp > 0 ? row.base_xp : null;
      const profitPerXp = pricesKnown && xp ? profitPerBar / xp : null;

      return {
        method_id: row.id,
        name: row.name,
        bar: barName,
        skill: typeof row.skill === 'string' && row.skill.trim() !== '' ? row.skill : null,
        level: recipeLevel(row.requirements),
        xp,
        members: row.members ? true : false,
        inputs,
        ore_cost: oreCost,
        bar_price: barPrice,
        // The bar's sold price with its kind and age (each ore's rides on it),
        // and, over them, what the row's figures are priced on and how old.
        bar_price_view: barView,
        ...priceBasisOf([barView, ...inputs.map((input) => input.price)]),
        profit_per_bar: profitPerBar,
        profit_per_xp: profitPerXp,
        prices_known: pricesKnown,
        unpriced_reason: unpricedReason,
        profit_kind: 'live-computed',
        wiki_page: row.wiki_page || null,
        wiki_url: row.wiki_url || null
      };
    });

  // Rank best-first by profit per XP (the buy-bars view's convention),
  // priced rows before unpriced and a priced row without XP last of the
  // priced ones.
  rows.sort((a, b) => {
    if (a.prices_known !== b.prices_known) return a.prices_known ? -1 : 1;
    if (!a.prices_known) return 0;
    const aKey = a.profit_per_xp === null ? -Infinity : a.profit_per_xp;
    const bKey = b.profit_per_xp === null ? -Infinity : b.profit_per_xp;
    return bKey - aKey;
  });

  return {
    bar_name: barName,
    bar_price: barPrice,
    bar_price_view: barView,
    ranked_by: 'profit_per_xp',
    count: rows.length,
    assumptions: FROM_SCRATCH_ASSUMPTIONS,
    rows
  };
}

module.exports = {
  data,
  metals,
  getRows,
  ucfirst,
  computeRows,
  listRows,
  computeFromScratch,
  NOT_COVERED,
  FROM_SCRATCH_ASSUMPTIONS,
  SCROLL_MODIFIER,
  HIGH_ALCH_MULTIPLIER,
  WIKI_PAGE
};

