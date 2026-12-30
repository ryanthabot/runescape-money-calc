// The price basis of every money figure (issue #1513 — the owner's decision of
// 2026-12-29: real-time prices are the basis of every money-making figure, the
// guide price the daily reference shown beside). Pure: no I/O and no clock of
// its own — a caller hands in `now`, the live snapshot and the guide prices'
// instant — so a test pins every figure against a recorded feed.
//
// Inputs you buy are priced at the INSTANT-BUY price, what a buyer paid, and
// outputs you sell at the INSTANT-SELL price, what a seller received: that
// two-sided rule is the honest profit. An item with no fresh trade on that
// side — none within FRESH_WINDOW_MS of now, the window the item page's offer
// hint already judges a trade by (routes/offerHint.js) — falls back to the
// guide price and says so with price_kind 'guide': never a silent mix. An
// item with neither answers a null price (never 0); the caller turns that into
// prices_known: false. A wiki-stated fixed cost (a shop price) overrides every
// market price and says so ('fixed-cost').
//
// Every priced figure carries its kind, the instant it was struck and its age
// in seconds; a request's basis counts its entries by kind and says which
// basis its figures are on ('realtime' when any entry priced from a trade,
// 'guide' otherwise) beside the one-sentence assumption.

const KIND = Object.freeze({
  BUY: 'instant-buy',
  SELL: 'instant-sell',
  GUIDE: 'guide',
  FIXED: 'fixed-cost'
});

const BASIS = Object.freeze({
  REALTIME: 'realtime',
  GUIDE: 'guide'
});

// The age a trade may have and still price a calculation: the idle refresh
// interval of services/livePrices.js (its REFRESH_INTERVAL_MS — pinned equal
// in test/priceBasis.test.js), the window routes/offerHint.js judges a trade
// stale by. It is the age of the trade itself, never of the snapshot.
const FRESH_WINDOW_MS = 15 * 60 * 1000;

// The one sentence the API and the docs say about the rule.
function assumptionsText(freshWindowMs = FRESH_WINDOW_MS) {
  const minutes = Math.round(freshWindowMs / 60000);
  return (
    'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
    `instant-sell price (what a seller received); an item with no trade in the last ${minutes} ` +
    'minutes uses its guide price.'
  );
}

// A guide price is a finite number (0 included, as the catalogue writes it);
// anything else is no price.
function guideNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// One side's instant quote when it is a price struck inside the window:
// { price, time }, else null. A side the feed never saw (null), a non-positive
// price (#1129) or a trade older than the window is no quote.
function freshQuote(items, id, side, now, freshWindowMs) {
  if (!items || typeof items !== 'object') return null;
  const quote = items[String(id)];
  if (!quote || typeof quote !== 'object') return null;
  const price = quote[side];
  if (!(typeof price === 'number' && Number.isFinite(price) && price > 0)) return null;
  const ms = Date.parse(quote[`${side}Time`]);
  if (!Number.isFinite(ms) || now - ms >= freshWindowMs) return null;
  return { price, time: quote[`${side}Time`] };
}

// The age of an instant in seconds at now; null when the instant is unknown
// or unreadable (never a guessed 0).
function ageSeconds(time, now) {
  if (time == null) return null;
  const ms = Date.parse(time);
  return Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null;
}

/**
 * The price one entry's calculation uses. `side` is 'buy' for an input and
 * 'sell' for an output; `items` is the live /latest snapshot's id map (or
 * nothing when the feed is unavailable); `guide` is the catalogue's guide
 * price; `fixedCost` a wiki-stated fixed cost, which overrides both; and
 * `guideTime` the instant the guide prices were fetched (ISO or null).
 *
 * Answers `{ price, price_kind, price_time, price_age_seconds, guide_price }`:
 * the basis price with its kind and age, and the guide price beside it as the
 * daily reference (null when the catalogue has none).
 */
function priceFor({
  side,
  id,
  items = null,
  guide,
  fixedCost = null,
  now,
  guideTime = null,
  freshWindowMs = FRESH_WINDOW_MS
}) {
  if (side !== 'buy' && side !== 'sell') {
    throw new Error(`priceBasis: side must be 'buy' or 'sell', got ${JSON.stringify(side)}`);
  }
  if (!(typeof now === 'number' && Number.isFinite(now))) {
    throw new Error('priceBasis: now (ms epoch) is required — the seam has no clock of its own');
  }
  const guidePrice = guideNumber(guide);
  const shared = { guide_price: guidePrice };
  if (typeof fixedCost === 'number' && Number.isFinite(fixedCost)) {
    return { ...shared, price: fixedCost, price_kind: KIND.FIXED, price_time: null, price_age_seconds: null };
  }
  const live = freshQuote(items, id, side, now, freshWindowMs);
  if (live) {
    return {
      ...shared,
      price: live.price,
      price_kind: side === 'buy' ? KIND.BUY : KIND.SELL,
      price_time: live.time,
      price_age_seconds: ageSeconds(live.time, now)
    };
  }
  if (guidePrice !== null) {
    return {
      ...shared,
      price: guidePrice,
      price_kind: KIND.GUIDE,
      price_time: guideTime,
      price_age_seconds: ageSeconds(guideTime, now)
    };
  }
  return { ...shared, price: null, price_kind: null, price_time: null, price_age_seconds: null };
}

function emptyCounts() {
  return { [KIND.BUY]: 0, [KIND.SELL]: 0, [KIND.GUIDE]: 0, [KIND.FIXED]: 0, unknown: 0 };
}

/**
 * One request's basis: a `price` function over its entries and a `summary`
 * of what it priced. `latest` is the live /latest snapshot
 * ({ fetchedAt, items }) or null when the feed is unavailable; `child()`
 * returns a basis that prices the same way and counts into its own tally as
 * well, for one method's own summary inside a list's. `now` is required.
 */
function createPriceBasis({
  latest = null,
  guideTime = null,
  now,
  freshWindowMs = FRESH_WINDOW_MS
} = {}) {
  if (!(typeof now === 'number' && Number.isFinite(now))) {
    throw new Error('priceBasis: now (ms epoch) is required — the seam has no clock of its own');
  }
  const items = latest && latest.items && typeof latest.items === 'object' ? latest.items : null;
  const fetchedAt = latest && typeof latest.fetchedAt === 'string' ? latest.fetchedAt : null;
  const counts = emptyCounts();

  const price = (entry) => {
    const result = priceFor({ ...entry, items, now, guideTime, freshWindowMs });
    counts[result.price_kind == null ? 'unknown' : result.price_kind] += 1;
    return result;
  };

  const summary = (tally = counts) => ({
    basis: tally[KIND.BUY] + tally[KIND.SELL] > 0 ? BASIS.REALTIME : BASIS.GUIDE,
    assumptions: assumptionsText(freshWindowMs),
    // The live snapshot's own instant (null when the feed is unavailable)
    // and the guide prices': a figure ages by the one that struck it.
    fetched_at: fetchedAt,
    guide_fetched_at: guideTime,
    counts: { ...tally }
  });

  const child = () => {
    const own = emptyCounts();
    return {
      price(entry) {
        const result = price(entry);
        own[result.price_kind == null ? 'unknown' : result.price_kind] += 1;
        return result;
      },
      summary: () => summary(own)
    };
  };

  return { price, summary, child, now, guideTime, freshWindowMs };
}

module.exports = {
  KIND,
  BASIS,
  FRESH_WINDOW_MS,
  assumptionsText,
  ageSeconds,
  priceFor,
  createPriceBasis
};
