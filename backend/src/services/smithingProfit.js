const data = require('../data/smithing-profit.json');

const WIKI_URL = 'https://runescape.wiki/w/Module:Smithing_profit_calculator';
const DATA_URL = 'https://runescape.wiki/w/Module:Smithing_profit_calculator/Data';
const ACCESSED = '2026-12-20';
const SCROLL_MODIFIER = 0.02;
const HIGH_ALCH_FACTOR = 0.6;

function metals() {
  return Object.keys(data);
}

function getRows(metal) {
  return data[metal] || [];
}

function ucfirst(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function priceOf(item) {
  if (!item) return null;
  const p = item.price;
  if (typeof p !== 'number' || !Number.isFinite(p)) return null;
  return p;
}

function valueOf(item) {
  if (!item) return null;
  const v = item.value;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  // fall back to highalch? spec says catalogue value
  return v;
}

function computeRow(row, metal, getItem, fetchedAt) {
  const amount = row.amount || 1;
  const barName = ucfirst(metal) + ' bar';
  const item = getItem ? getItem(row.name) : null;
  const barItem = getItem ? getItem(barName) : null;
  const beforeItem = row.name_before ? (getItem ? getItem(row.name_before) : null) : null;

  const itemPrice = priceOf(item);
  const barPrice = priceOf(barItem);
  const beforePrice = row.name_before ? priceOf(beforeItem) : 0;

  // Determine prices_known
  let reason = null;
  if (itemPrice === null) reason = 'item price unknown';
  else if (barPrice === null) reason = 'bar price unknown';
  else if (row.name_before && beforePrice === null) reason = 'upgrade base price unknown';

  const pricesKnown = reason === null;

  // profit per item
  let profitPerItem = null;
  let profitPerXp = null;
  let scrollProfitPerItem = null;
  let scrollProfitPerXp = null;
  let highAlchValue = null;
  let highAlchProfit = null;

  if (pricesKnown) {
    const barsCost = barPrice * row.bars;
    const beforeCost = row.name_before ? beforePrice * amount : 0;
    profitPerItem = itemPrice * amount - beforeCost - barsCost;
    profitPerXp = row.xp ? profitPerItem / row.xp : null;

    const scrollBars = row.bars * (1 - SCROLL_MODIFIER);
    scrollProfitPerItem = itemPrice * amount - beforeCost - barPrice * scrollBars;
    scrollProfitPerXp = row.xp ? scrollProfitPerItem / row.xp : null;
  }

  const itemValue = valueOf(item);
  if (itemValue !== null) {
    highAlchValue = Math.floor(itemValue * HIGH_ALCH_FACTOR);
    if (itemPrice !== null) {
      highAlchProfit = highAlchValue - itemPrice;
    }
  }

  return {
    name: row.name,
    level: row.level,
    xp: row.xp,
    bars: row.bars,
    amount: amount,
    name_before: row.name_before || null,
    item_price: itemPrice,
    bar_name: barName,
    bar_price: barPrice,
    name_before_price: row.name_before ? beforePrice : null,
    profit_per_item: profitPerItem,
    profit_per_xp: profitPerXp,
    scroll_profit_per_item: scrollProfitPerItem,
    scroll_profit_per_xp: scrollProfitPerXp,
    scroll_bars: pricesKnown ? row.bars * (1 - SCROLL_MODIFIER) : row.bars * (1 - SCROLL_MODIFIER),
    high_alch_value: highAlchValue,
    high_alch_profit: highAlchProfit,
    prices_known: pricesKnown,
    price_reason: reason,
    // nested convenience
    scroll: {
      profit_per_item: scrollProfitPerItem,
      profit_per_xp: scrollProfitPerXp,
      bars: row.bars * (1 - SCROLL_MODIFIER)
    }
  };
}

function computeRows(metal, getItem, fetchedAt) {
  const rows = getRows(metal).map((row) => computeRow(row, metal, getItem, fetchedAt));
  // rank by profit_per_xp ascending, unpriced last
  rows.sort((a, b) => {
    const aKnown = a.prices_known;
    const bKnown = b.prices_known;
    if (aKnown !== bKnown) return aKnown ? -1 : 1;
    if (!aKnown) return 0;
    const av = a.profit_per_xp;
    const bv = b.profit_per_xp;
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return av - bv;
  });
  return rows;
}

module.exports = {
  metals,
  getRows,
  computeRows,
  computeRow,
  WIKI_URL,
  DATA_URL,
  ACCESSED,
  SCROLL_MODIFIER,
  HIGH_ALCH_FACTOR
};
