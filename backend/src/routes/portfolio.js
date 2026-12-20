const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { taxOnSale } = require('../services/geTax');
const { getAll } = require('../models/database');
const { pageUrl } = require('../services/wiki');

function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    kind: 'guide price (daily)',
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

function currentPriceView(item, latestEntry, fetchedAt) {
  const meta = priceMeta(fetchedAt);
  if (!item) return { value: null, kind: 'unknown', ...meta };
  if (typeof latestEntry === 'number') return { value: latestEntry, kind: 'latest', ...meta };
  const dumpPrice = item.price || item.value || null;
  if (dumpPrice === null) return { value: null, kind: 'unknown', ...meta };
  return { value: dumpPrice, kind: 'dump', ...meta };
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

router.get('/', async (req, res, next) => {
  try {
    const trades = getAll(
      `SELECT id, api_item_id, item_name, direction, quantity, price_each, traded_at
       FROM trades`,
      []
    );

    // Group trades by item.
    const byItem = new Map();
    for (const t of trades) {
      const key = String(t.api_item_id);
      if (!byItem.has(key)) byItem.set(key, { name: t.item_name, trades: [] });
      byItem.get(key).trades.push(t);
      if (t.item_name) byItem.get(key).name = t.item_name;
    }

    const mapping = await weirdgloop.getItemMapping();
    const byId = new Map(mapping.map((item) => [String(item.id), item]));
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    const ids = [...byItem.keys()];
    const latest = await weirdgloop.getLatestPrices(ids);

    const positions = [];
    let totalInvested = 0;
    let totalRealized = 0;
    let totalUnrealized = 0;

    for (const [itemId, info] of byItem) {
      const itemTrades = [...info.trades].sort((a, b) => {
        if (a.traded_at < b.traded_at) return -1;
        if (a.traded_at > b.traded_at) return 1;
        return a.id - b.id;
      });

      let boughtQty = 0;
      let boughtCost = 0;
      let heldQty = 0;
      let avgCost = 0;
      let realizedPnl = 0;

      for (const t of itemTrades) {
        const qty = Number(t.quantity) || 0;
        const price = Number(t.price_each) || 0;
        if (t.direction === 'buy') {
          boughtQty += qty;
          boughtCost += qty * price;
          avgCost = boughtQty > 0 ? boughtCost / boughtQty : 0;
          heldQty += qty;
        } else {
          const tax = taxOnSale({ unitPrice: price, quantity: qty, name: info.name });
          const proceeds = price * qty;
          const taxTotal = tax.total;
          const costBasis = qty * avgCost;
          realizedPnl += proceeds - taxTotal - costBasis;
          heldQty -= qty;
        }
      }

      const invested = heldQty > 0 ? heldQty * avgCost : 0;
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

      positions.push({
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
      if (!priceKnown && heldQty > 0) positions[positions.length - 1].break_even_price = null;
    }

    // If no held position but unknown price? prices_known true.
    const totalNetWorth = totalRealized + totalUnrealized;

    res.json({
      positions,
      price: priceMeta(fetchedAt),
      totals: {
        invested: totalInvested,
        realized: totalRealized,
        unrealized: totalUnrealized,
        net_worth: totalNetWorth
      }
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
