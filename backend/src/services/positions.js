const { taxOnSale } = require('./geTax');
const { isIso8601Timestamp } = require('./tradeIngest');

// The one implementation of the trade replay behind the portfolio: average-cost
// basis from the buys, and realized P/L per sell as the proceeds minus the
// Grand Exchange sale tax (geTax.js) minus the cost basis at the average.
// GET /api/portfolio (the live snapshot) and GET /api/portfolio/networth (the
// daily series) both replay through these functions, so the two can never
// drift apart on the conventions. Pure arithmetic: no I/O, so tests can share
// it without a database.

// Fresh per-item position state.
function newState() {
  return { boughtQty: 0, boughtCost: 0, heldQty: 0, avgCost: 0, realizedPnl: 0 };
}

// Apply one trade to a state. The trade's own stored item name is what geTax
// reads to exempt bonds - per trade, never one name for a whole item - so a log
// that renames an item mid-way taxes each sale by its own row. The Number() || 0
// coercions are the snapshot's original conventions, kept byte-identical here.
function applyTrade(state, trade) {
  const qty = Number(trade.quantity) || 0;
  const price = Number(trade.price_each) || 0;
  if (trade.direction === 'buy') {
    // A buy into a short (negative) holding covers the oversold units first.
    // Those covering units' basis already left with the oversell at the going
    // average, so only the units beyond the cover may carry basis - otherwise
    // they keep a phantom basis the next partial sale and buy would average
    // in.
    const covering = state.heldQty < 0 ? Math.min(qty, -state.heldQty) : 0;
    const basisQty = qty - covering;
    state.boughtQty += basisQty;
    state.boughtCost += basisQty * price;
    state.avgCost = state.boughtQty > 0 ? state.boughtCost / state.boughtQty : 0;
    state.heldQty += qty;
  } else {
    const tax = taxOnSale({ unitPrice: price, quantity: qty, name: trade.item_name });
    const proceeds = price * qty;
    const costBasis = qty * state.avgCost;
    state.realizedPnl += proceeds - tax.total - costBasis;
    state.heldQty -= qty;
    // Retire the sold quantity's basis at the going average, by bought
    // quantities: at most boughtQty can retire, so boughtQty always tracks
    // bought-not-sold units and a sale never leaves basis on units it has
    // already realized. A sale leaves the average unchanged and a later buy
    // averages the remaining holding plus the new one.
    const retired = Math.min(qty, state.boughtQty);
    state.boughtQty -= retired;
    state.boughtCost -= retired * state.avgCost;
    // A non-positive holding keeps no basis: an oversell still realizes its
    // whole sold quantity at the average above, but the next buy starts from
    // itself alone. (A sale that dips the holding non-positive has already
    // retired boughtQty to 0 above; this zeroes the genuinely basis-less case
    // and any rounding dust the division left.)
    if (state.heldQty <= 0) {
      state.boughtQty = 0;
      state.boughtCost = 0;
    }
  }
  return state;
}

// Cost currently tied up in the holding: buys only, so an oversold (negative)
// position ties up nothing.
function investedOf(state) {
  return state.heldQty > 0 ? state.heldQty * state.avgCost : 0;
}

// The instant a stored traded_at names, or null for a legacy loose spelling.
// Only the strict ISO-8601 grammar is placed: Date.parse alone would read
// '01/02/2026' or 'December 19, 2026' through the host locale, the very
// ambiguity tradeIngest.js exists to reject. Offsets ('+02:00') are why the
// text cannot be compared instead.
function instantOf(tradedAt) {
  if (!isIso8601Timestamp(tradedAt)) return null;
  const ms = Date.parse(tradedAt);
  return Number.isFinite(ms) ? ms : null;
}

// The one replay order, shared by the snapshot and the net-worth series: by
// instant, then id (record order wins two spellings of one instant). A legacy
// spelling with no readable instant sorts after every placed trade, by stored
// text then id, so the order is total and deterministic.
function byTradedAt(a, b) {
  const aInstant = instantOf(a.traded_at);
  const bInstant = instantOf(b.traded_at);
  if (aInstant !== null && bInstant !== null) {
    return aInstant !== bInstant ? aInstant - bInstant : a.id - b.id;
  }
  if (aInstant === null && bInstant === null) {
    if (a.traded_at < b.traded_at) return -1;
    if (a.traded_at > b.traded_at) return 1;
    return a.id - b.id;
  }
  return aInstant !== null ? -1 : 1;
}

// Replay a whole pre-sorted trade list for one item.
function replayTrades(trades) {
  const state = newState();
  for (const trade of trades) applyTrade(state, trade);
  return state;
}

module.exports = { newState, applyTrade, investedOf, byTradedAt, replayTrades };
