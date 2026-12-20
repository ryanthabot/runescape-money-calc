// The portfolio snapshot: the one computation behind both GET /api/portfolio
// and its CSV export. It reads the stored trades, groups them per item and
// prices each holding through the ordinary catalogue price path - no harvest,
// no upstream work beyond getItemMapping and getLatestPrices. The trade replay
// itself is services/positions.js, shared with the net-worth series.
const weirdgloop = require('./weirdgloop');
const { taxOnSale } = require('./geTax');
const positions = require('./positions');
const { canonicalItemId } = require('./itemIds');
const { getAll } = require('../models/database');
const { pageUrl } = require('./wiki');

const TRADES_SELECT = `SELECT id, api_item_id, item_name, direction, quantity, price_each, traded_at
 FROM trades`;

function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    kind: 'guide price (daily)',
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

// Each branch names the kind of price it actually used. The meta is spread
// first so its own kind field (the catalogue's guide-price label) can never
// overwrite the branch's truthful one.
function currentPriceView(item, latestEntry, fetchedAt) {
  const meta = priceMeta(fetchedAt);
  if (!item) return { value: null, ...meta, kind: 'unknown' };
  if (typeof latestEntry === 'number') return { value: latestEntry, ...meta, kind: 'latest' };
  const dumpPrice = item.price || item.value || null;
  if (dumpPrice === null) return { value: null, ...meta, kind: 'unknown' };
  return { value: dumpPrice, ...meta, kind: 'dump' };
}

// Minimal integer sale price that clears the held cost basis after GE tax.
function breakEvenPrice(avgCost, itemName) {
  if (!Number.isFinite(avgCost) || avgCost <= 0) return avgCost <= 0 ? 0 : null;
  // Exempt sales (under 50 gp or bonds): no tax, so cost itself.
  // Taxable: find smallest integer P with (P - tax) * 1 >= avgCost.
  let p = Math.floor(avgCost);
  // guard: scan upward a bounded amount.
  const limit = Math.ceil(avgCost * 2) + 100;
  while (p <= limit) {
    const sale = taxOnSale({ unitPrice: p, quantity: 1, name: itemName });
    const netPerUnit = sale.net == null ? p : sale.net;
    if (netPerUnit >= avgCost) return p;
    p += 1;
  }
  return null;
}

// Live snapshot: per-item positions from the stored trades, valued at the
// current catalogue price, through the shared replay (services/positions.js).
async function buildPortfolioSnapshot() {
  const trades = getAll(TRADES_SELECT, []);

  // Group trades by item, under the one canonical id spelling so a stored
  // '019' and the catalogue's 19 are the same holding.
  const byItem = new Map();
  for (const t of trades) {
    const key = canonicalItemId(t.api_item_id);
    if (!byItem.has(key)) byItem.set(key, { name: t.item_name, trades: [] });
    byItem.get(key).trades.push(t);
    if (t.item_name) byItem.get(key).name = t.item_name;
  }

  const mapping = await weirdgloop.getItemMapping();
  const byId = new Map(mapping.map((item) => [canonicalItemId(item.id), item]));
  const fetchedAt = weirdgloop.getCatalogueFetchedAt();
  const ids = [...byItem.keys()];
  const latest = await weirdgloop.getLatestPrices(ids);

  const positionsOut = [];
  let totalInvested = 0;
  let totalRealized = 0;
  let totalUnrealized = 0;

  for (const [itemId, info] of byItem) {
    const itemTrades = [...info.trades].sort(positions.byTradedAt);
    // The replay applies each trade's own name, exactly as the net-worth
    // series does - the group's newest name is for display only.
    const state = positions.replayTrades(itemTrades);

    const heldQty = state.heldQty;
    const avgCost = state.avgCost;
    const invested = positions.investedOf(state);
    const realizedPnl = state.realizedPnl;

    const item = byId.get(itemId);
    const cp = currentPriceView(item, latest[itemId], fetchedAt);
    const priceKnown = cp.value !== null;
    const unrealizedValue = priceKnown && heldQty !== 0 ? heldQty * cp.value : (heldQty === 0 ? 0 : null);
    const unrealizedPnl = priceKnown && heldQty !== 0 ? unrealizedValue - invested : (heldQty === 0 ? 0 : null);
    const be = heldQty > 0 ? breakEvenPrice(avgCost, info.name) : null;

    const pricesKnown = priceKnown || heldQty === 0;

    if (heldQty !== 0) {
      totalInvested += invested;
      if (priceKnown) totalUnrealized += (unrealizedValue - invested);
    }
    totalRealized += realizedPnl;

    positionsOut.push({
      api_item_id: itemId,
      item_name: info.name || (item && item.name) || itemId,
      wiki_url: item && item.name ? pageUrl(item.name) : (info.name ? pageUrl(info.name) : null),
      quantity_held: heldQty,
      average_cost_basis: avgCost,
      cost_basis: invested,
      realized_pnl: realizedPnl,
      price: cp.value,
      current_price: cp,
      prices_known: pricesKnown,
      unrealized_value: priceKnown ? (heldQty === 0 ? 0 : unrealizedValue) : (heldQty === 0 ? 0 : null),
      unrealized_pnl: priceKnown ? (heldQty === 0 ? 0 : unrealizedPnl) : (heldQty === 0 ? 0 : null),
      break_even_price: priceKnown ? be : (heldQty === 0 ? null : null)
    });
    // break-even depends on cost, not price; but unknown price => null per spec
    if (!priceKnown && heldQty > 0) positionsOut[positionsOut.length - 1].break_even_price = null;
  }

  // If no held position but unknown price? prices_known true.
  const totalNetWorth = totalRealized + totalUnrealized;

  return {
    positions: positionsOut,
    price: priceMeta(fetchedAt),
    totals: {
      invested: totalInvested,
      realized: totalRealized,
      unrealized: totalUnrealized,
      net_worth: totalNetWorth
    }
  };
}

module.exports = { buildPortfolioSnapshot, currentPriceView };
