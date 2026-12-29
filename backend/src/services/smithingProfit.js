const data = require('../data/smithing-profit.json');

const SCROLL_MODIFIER = data.scrollModifier || 0.02;
const HIGH_ALCH_MULTIPLIER = data.highAlchMultiplier || 0.6;
// Kind of the fallback figure: the High Alch value a row derives from the
// item's store value when the catalogue states no highalch of its own.
const DERIVED_HIGH_ALCH_KIND = `derived floor(value × ${HIGH_ALCH_MULTIPLIER})`;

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


const NOT_COVERED = [
  'Smelting from ore is not covered (no verified source; the recipe bucket smelting rows are a separate later piece).',
  'Per-hour rates are not covered (no actions-per-hour assumption is applied).',
  'Boosts and other XP modifiers are not covered.',
  'Blast-furnace variants are not covered.',
  'Only the metals and rows transcribed from Module:Smithing profit calculator/Data are included.',
  "The bane metal table omits the Elder rune (level 90) and Primal (level 100) metals: they are separate ['elder rune'] (69 rows) and 'primal' (50 rows) keys in Module:Smithing profit calculator/Data, left out of this issue's nine metals.",
  "The module's mis-named \"Necronium pickaxe + 2\" row (xp 1000, bars 2, name_before \"Necronium pickaxe + 1\") is transcribed as \"Necronium pickaxe + 1\".",
  'High-alch profit is computed per item (high-alch value minus the single item price); the wiki module multiplies the item price by amount for multi-output rows.'
];

function computeRows(metal, getItem) {
  const metalRows = getRows(metal);
  if (!metalRows) return null;
  const barName = ucfirst(metal) + ' bar';
  const barItem = typeof getItem === 'function' ? getItem(barName) : null;
  const barPrice = knownPrice(barItem && barItem.price);

  const computed = metalRows.map((r) => {
    const amount = Number.isFinite(r.amount) ? r.amount : 1;
    const item = typeof getItem === 'function' ? getItem(r.name) : null;
    const itemPrice = knownPrice(item && item.price);
    const beforeItem =
      r.name_before && typeof getItem === 'function' ? getItem(r.name_before) : null;
    const beforePrice = knownPrice(beforeItem && beforeItem.price);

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
      highAlchValue !== null && itemPrice !== null
        ? highAlchValue - itemPrice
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

module.exports = {
  data,
  metals,
  getRows,
  ucfirst,
  computeRows,
  listRows,
  NOT_COVERED,
  SCROLL_MODIFIER,
  HIGH_ALCH_MULTIPLIER,
  WIKI_PAGE
};

