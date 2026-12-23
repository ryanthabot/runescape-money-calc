// The safe-integer rule for a trade's quantity × price_each, in one place.
//
// The write paths (routes/trades.js, parseTradeAmount) refuse a pair whose
// float product is not a safe integer. Rows stored before that cap still
// exist and are never rewritten, so every read of them computes the same
// rule exactly, with BigInt, and — when the product is unsafe — serves the
// exact product as a decimal string. Two consumers share this module so the
// flag and its exactness can never drift apart:
//
// - decorateTradeProduct: what every trade the API answers carries
//   (unsafe_product, plus quantity_times_price when true).
// - tradeProductSafety: the same computation the portfolio replay
//   (services/positions.js) uses to recognise a flagged trade and take its
//   cost from quantity_times_price instead of the float product.
//
// Pure arithmetic only: no I/O, so routes and tests can share it.

// Fields that are not whole numbers cannot come from the write paths; a row
// stored before they validated can still hold one (a rounded REAL), and then
// no exact decimal product is derivable from the stored fields. For them the
// write rule's own float check stands in, so the flag is total: unsafe_product
// is still served, but quantity_times_price is omitted rather than
// approximated. A consumer reads unsafe true with no string as "the exact
// product is unavailable" (an older response shape has no unsafe_product at
// all), and the replay takes the float path unchanged.
function tradeProductSafety(quantity, priceEach) {
  const whole = Number.isInteger(quantity) && Number.isInteger(priceEach);
  const exact = whole ? BigInt(quantity) * BigInt(priceEach) : null;
  const unsafe = whole
    ? exact > BigInt(Number.MAX_SAFE_INTEGER)
    : !Number.isSafeInteger(quantity * priceEach);
  return { unsafe, exact };
}

function decorateTradeProduct(trade) {
  const { unsafe, exact } = tradeProductSafety(trade.quantity, trade.price_each);
  return {
    ...trade,
    unsafe_product: unsafe,
    ...(unsafe && exact !== null ? { quantity_times_price: exact.toString() } : {})
  };
}

module.exports = { tradeProductSafety, decorateTradeProduct };
