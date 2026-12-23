const { taxOnSale } = require('./geTax');
const { isIso8601Timestamp } = require('./tradeIngest');
const { tradeProductSafety } = require('./tradeProduct');
const { canonicalItemId } = require('./itemIds');

// The one implementation of the trade replay behind the portfolio: average-cost
// basis from the buys, and realized P/L per sell as the proceeds minus the
// Grand Exchange sale tax (geTax.js) minus the cost basis at the average.
// GET /api/portfolio (the live snapshot) and GET /api/portfolio/networth (the
// daily series) both replay through these functions, so the two can never
// drift apart on the conventions. Pure arithmetic: no I/O, so tests can share
// it without a database.

// Fresh per-item position state. boughtCostExact is the basis's exact twin:
// the sum of every basis contribution so far as a BigInt, held alongside the
// float sum while it stays exact, null once it cannot be (see applyTrade).
function newState() {
  return { boughtQty: 0, boughtCost: 0, boughtCostExact: 0n, heldQty: 0, avgCost: 0, realizedPnl: 0 };
}

// A trade's exact total from the stored fields. The served
// quantity_times_price string — the API's own decoration of unsafe_product —
// is the stored truth and wins when it parses and agrees with the derived
// product; a row that carries no string (an undecorated caller) gets the same
// rule's derived product, so the replay recognises the flag by the same rule
// that sets it. Null when the fields are not whole numbers: those rows take
// the float path, exactly as they always did.
function exactTotalOf(trade, qty, price) {
  const { unsafe, exact } = tradeProductSafety(qty, price);
  if (exact === null) return null;
  const served = trade.quantity_times_price;
  if (unsafe && typeof served === 'string' && /^\d+$/.test(served)) {
    const fromString = BigInt(served);
    return fromString === exact ? fromString : null;
  }
  return exact;
}

// The name one trade's sale tax keys the bond exemption on: the catalogue's
// current name when the row's api_item_id resolves in itemById (a Map keyed by
// canonicalItemId), the stored row name only the fallback for a row with no
// resolvable id. The same rule the break-even reads (#988), so realized P/L,
// break-even and the net-worth replay cannot disagree about one holding
// (#1001). Per trade, never one name for a whole item: an unresolved log that
// renames an item mid-way still taxes each sale by its own row.
function exemptionName(trade, itemById) {
  const item = itemById ? itemById.get(canonicalItemId(trade.api_item_id)) : null;
  return (item && item.name) || trade.item_name;
}

// Apply one trade to a state. exemption is the name geTax reads to exempt
// bonds, already resolved by the caller (see exemptionName); it defaults to
// the trade's own stored name for a caller with no catalogue. The Number() || 0
// coercions are the snapshot's original conventions, kept byte-identical here.
function applyTrade(state, trade, exemption = trade.item_name) {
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
    // unsafe_product consumed (issue #999): a flagged trade's cost enters the
    // basis from quantity_times_price — the exact product — not from the float
    // product that rounds the digits past Number.MAX_SAFE_INTEGER away. The
    // carry rides beside the float sum above and yields whenever exactness
    // ends: a non-whole field, a served string that disagrees with the derived
    // product, or any sale (the retirement there is a float amount,
    // retired × average; the sale first hands this value to the float sum).
    const exact = exactTotalOf(trade, qty, price);
    if (state.boughtCostExact !== null && exact !== null && Number.isInteger(basisQty)) {
      // The covering units carry no basis: the trade's contribution is the
      // units beyond the cover at their price, not the whole string total.
      state.boughtCostExact += covering > 0 ? BigInt(basisQty) * BigInt(price) : exact;
    } else {
      state.boughtCostExact = null;
    }
    // The average divides once, from the exact total when it is held: one
    // rounding of the stored truth instead of the float chain's three
    // (product, sum, quotient). Number(exact) is the closest double to the
    // exact total, the same rounding the string's own parse makes, so each
    // trade's product rounds as the float product did; a total past 2^53
    // still differs, because it rounds once here and at every addition in
    // the float chain.
    const basis = state.boughtCostExact !== null ? Number(state.boughtCostExact) : state.boughtCost;
    state.avgCost = state.boughtQty > 0 ? basis / state.boughtQty : 0;
    state.heldQty += qty;
  } else {
    const tax = taxOnSale({ unitPrice: price, quantity: qty, name: exemption });
    // The proceeds need no exact twin: Number(quantity_times_price) is the
    // closest double to the exact product and the realized figure passes
    // through the average below anyway. The retirement is a float amount
    // (retired × average), so the exact carry cannot stay exact past it: it
    // hands its value to the float sum first - what remains starts from the
    // best value known, not the sum's accumulated per-trade rounding - and
    // then ends.
    if (state.boughtCostExact !== null) state.boughtCost = Number(state.boughtCostExact);
    state.boughtCostExact = null;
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
      // A zeroed basis is exactly zero: the next buy's exactness restarts.
      state.boughtCostExact = 0n;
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

// Replay a whole pre-sorted trade list for one item. itemById is the optional
// catalogue Map exemptionName resolves through; without it each row's stored
// name is the exemption, as before.
function replayTrades(trades, itemById) {
  const state = newState();
  for (const trade of trades) applyTrade(state, trade, exemptionName(trade, itemById));
  return state;
}

module.exports = { newState, applyTrade, investedOf, byTradedAt, replayTrades, exemptionName };
