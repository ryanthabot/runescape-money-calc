// What kind of price a figure is, in words, and the one reading of a stored
// row's price (docs/design/direction.md, section 6.19).
//
// The catalogue answers a price through one path everywhere — GET /api/prices,
// GET /api/watchlist and the calculators: the exchange's latest figure first,
// then the catalogue's daily one, and nothing when neither has a number. The
// route names the kind it answered (`source` on /api/prices, `kind` on
// /api/watchlist); these are its three labels in words. A label the words
// have not met is written as it came, never guessed.

import { formatAge, formatTimeAgo, toMilliseconds } from './timeAgo';

export const PRICE_KIND = Object.freeze({
  latest: 'Guide price (latest)',
  dump: 'Guide price (daily)',
  unknown: 'No Grand Exchange price'
});

// GET /api/prices leaves an id the catalogue no longer lists out of its
// answer altogether: the row stays, and says why it has no figure.
export const NOT_IN_CATALOGUE = 'Not in the catalogue';

export function priceKind(source) {
  if (source == null || source === '') return PRICE_KIND.unknown;
  return PRICE_KIND[source] ?? String(source);
}

// A Grand Exchange price is never really zero: the catalogue's 0 is an
// unknown and is shown as one, as every page reads it.
const priced = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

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
// page's chip ages. A list is as fresh as its oldest figure, so the chip
// never claims an age only the newest row has. null when no row says.
export function pricesFetchedAt(prices) {
  let oldest = null;
  for (const price of prices) {
    const time = price && typeof price === 'object' ? toMilliseconds(price.fetched_at) : null;
    if (time !== null && (oldest === null || time < oldest)) oldest = time;
  }
  return oldest;
}
