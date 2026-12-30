// What kind of price a figure is, in words, and the one reading of a stored
// row's price (docs/design/direction.md, section 6.19).
//
// The catalogue answers a price through one path everywhere — GET /api/prices,
// GET /api/watchlist and the calculators: the exchange's latest figure first,
// then the catalogue's daily one, and nothing when neither has a number. The
// route names the kind it answered (`source` on /api/prices, `kind` on
// /api/watchlist); these are its three labels in words. A label the words
// have not met is written as it came, never guessed.
//
// The methods and guides price their figures on the real-time basis instead
// (issue #1513, backend/src/services/priceBasis.js): a decorated entry names
// its kind in `price_kind` — an input at its instant-buy price, an output at
// its instant-sell price, the guide price where no fresh trade stood — with
// the guide price always beside as the daily reference; basisPrice reads one,
// and describePriceBasis words the response's basis for a page's header.

import { formatAge, formatTimeAgo, toMilliseconds } from './timeAgo';

export const PRICE_KIND = Object.freeze({
  latest: 'Guide price (latest)',
  dump: 'Guide price (daily)',
  'instant-buy': 'Instant buy',
  'instant-sell': 'Instant sell',
  guide: 'Guide price (daily)',
  'fixed-cost': 'Wiki fixed cost',
  unknown: 'No Grand Exchange price'
});

// GET /api/prices leaves an id the catalogue no longer lists out of its
// answer altogether: the row stays, and says why it has no figure.
export const NOT_IN_CATALOGUE = 'Not in the catalogue';

// The basis a methods or guides figure is priced on (issue #1513): the words
// of a decorated entry's `price_basis.basis` — real-time prices when any
// entry priced from a trade, the guide price otherwise — for the page
// header's badge.
export const BASIS_LABEL = Object.freeze({
  realtime: 'Real-time prices',
  guide: 'Guide prices'
});

// The one sentence the API's `assumptions` says when a response carries none
// (an older route), so the note never goes blank.
export const BASIS_ASSUMPTION =
  'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
  'instant-sell price (what a seller received); an item with no trade in the last 15 minutes ' +
  'uses its guide price.';

// The window the backend judges a trade fresh in, in words.
const FRESH_MINUTES = 15;

export function priceKind(source) {
  if (source == null || source === '') return PRICE_KIND.unknown;
  return PRICE_KIND[source] ?? String(source);
}

// A Grand Exchange price is never really zero: the catalogue's 0 is an
// unknown and is shown as one, as every page reads it.
const priced = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

/**
 * One decorated method entry's price (GET /api/methods, an input or an
 * output): `{ value, kind, age, kindAndAge, guide }`. `value` is the basis
 * price the calculation used — the instant-buy for an input, the instant-sell
 * for an output, the guide price when the item had no fresh trade, a wiki
 * fixed cost where one stands — read from the entry's `price`; `guide` is the
 * daily guide price shown beside it (`guide_price`); `age` is the figure's
 * own age from the route's `price_age_seconds`, in the shared words. An
 * unknown price is null, never 0. An entry that carries no kind (an older
 * route) has no kind or age to state: '' for both.
 */
export function basisPrice(entry) {
  if (!entry || typeof entry !== 'object') {
    return { value: null, kind: '', age: '', kindAndAge: '', guide: null };
  }
  const value = priced(entry.price);
  const guide = priced(entry.guide_price);
  if (value === null) return { value: null, kind: '', age: '', kindAndAge: '', guide };
  const kind = PRICE_KIND[entry.price_kind] ?? '';
  const age = formatAge(entry.price_age_seconds);
  return { value, kind, age, kindAndAge: age && kind ? `${kind} · ${age}` : kind, guide };
}

/**
 * The words one method's figures are priced on, for a stat's hint:
 * `real-time prices` or `guide prices`, naming the items that fell back to
 * the guide price when any did. `basis` is the method's own `price_basis`;
 * nothing (an older route) says nothing.
 */
export function methodBasisWords(basis) {
  if (!basis || typeof basis !== 'object' || !BASIS_LABEL[basis.basis]) return '';
  const onGuide = basis.counts && typeof basis.counts.guide === 'number' ? basis.counts.guide : 0;
  const words = BASIS_LABEL[basis.basis].toLowerCase();
  if (basis.basis !== 'realtime' || onGuide === 0) return words;
  return `${words} (${onGuide} ${onGuide === 1 ? 'item' : 'items'} on the guide price)`;
}

/**
 * The header's basis note for a list response's `price_basis` (GET
 * /api/methods, GET /api/guides): one sentence saying what the figures are
 * priced on and how many items fell back to the guide price, or why the
 * guide price priced everything. Null when the response carries none.
 */
export function describePriceBasis(basis) {
  if (!basis || typeof basis !== 'object' || !BASIS_LABEL[basis.basis]) return null;
  const counts = basis.counts && typeof basis.counts === 'object' ? basis.counts : {};
  const onGuide = typeof counts.guide === 'number' ? counts.guide : 0;
  const total = Object.values(counts).reduce((sum, count) => sum + (typeof count === 'number' ? count : 0), 0);
  if (basis.basis === 'realtime') {
    const rule = 'inputs at the instant-buy price, outputs at the instant-sell price';
    return onGuide > 0
      ? `Real-time prices: ${rule}; ${onGuide} of ${total} items had no trade in the last ${FRESH_MINUTES} minutes and use the guide price.`
      : `Real-time prices: ${rule}, every item from a fresh trade.`;
  }
  return basis.fetched_at
    ? `Guide prices: no item had a trade in the last ${FRESH_MINUTES} minutes, so every figure uses the daily guide price.`
    : 'Guide prices: the real-time feed is unavailable, so every figure uses the daily guide price.';
}

/**
 * One stored row's price from GET /api/prices: `{ value, kind }`. `entry` is
 * the route's own entry for the id (`{ price, source, timestamp, … }`), or
 * nothing when the catalogue left the id out. `value` is null for an unknown
 * — never 0 — and `kind` says in words which unknown it is. The route answers
 * an age — a per-entry `timestamp` (the /latest block's own instant for the
 * item) and a top-level `fetchedAt` (the moment the guide-price catalogue was
 * last fetched); this helper reads only `price` and `source`, and `priceAgeAt`
 * (priceAge.js) reads the instant that describes a figure.
 */
export function cataloguePrice(entry) {
  if (!entry) return { value: null, kind: NOT_IN_CATALOGUE };
  const value = priced(entry.price);
  return { value, kind: value === null ? PRICE_KIND.unknown : priceKind(entry.source) };
}

// The age of a price the route answered: its own `age_seconds`, else the
// moment it says it was fetched; '' when it says neither.
export function priceAge(price) {
  if (!price || typeof price !== 'object') return '';
  if (typeof price.age_seconds === 'number' && Number.isFinite(price.age_seconds) && price.age_seconds >= 0) {
    return formatAge(price.age_seconds);
  }
  return price.fetched_at ? formatTimeAgo(price.fetched_at) : '';
}

/**
 * One watched row's price from GET /api/watchlist: `{ value, kind, age,
 * kindAndAge }`. `value` is null for an unknown (the route answers `value:
 * null` with kind `unknown` — never a fabricated 0), `age` is the figure's
 * age in the app's shared words, and `kindAndAge` is the two together in the
 * grammar the Calculators' working uses: "Guide price (latest) · 5 min ago".
 * An unknown figure has no age to state, so it says only which unknown it is.
 */
export function watchlistPrice(price) {
  if (!price || typeof price !== 'object') {
    return { value: null, kind: PRICE_KIND.unknown, age: '', kindAndAge: PRICE_KIND.unknown };
  }
  const value = priced(price.value);
  if (value === null) {
    return { value: null, kind: PRICE_KIND.unknown, age: '', kindAndAge: PRICE_KIND.unknown };
  }
  const kind = priceKind(price.kind);
  const age = priceAge(price);
  return { value, kind, age, kindAndAge: age ? `${kind} · ${age}` : kind };
}

// The moment the oldest of a list of watched prices was fetched: what the
// page's chip ages. Among the priced rows a list is as fresh as its oldest
// figure, and when a priced figure carries no readable instant the oldest is
// unknown — the portfolio snapshot's rule (services/portfolioSnapshot.js
// summaryPriceMeta, priceAge.js oldestInstant): the list may be staler than
// any instant the readable rows carry, so one missing or unreadable input
// makes the whole answer null, never the oldest of the rest, which would
// claim an "updated X ago" the figures do not hold. A row with no figure
// (watchlistPrice's unknown: value null, a fabricated 0 included) has
// nothing to age and contributes nothing. null when no priced row says, or
// a priced instant is unreadable — the chip then claims no age at all.
export function pricesFetchedAt(prices) {
  let oldest = null;
  for (const price of prices) {
    if (!price || typeof price !== 'object' || priced(price.value) === null) continue;
    const time = toMilliseconds(price.fetched_at);
    if (time === null) return null;
    if (oldest === null || time < oldest) oldest = time;
  }
  return oldest;
}
