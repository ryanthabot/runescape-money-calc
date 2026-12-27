// The age of the figures GET /api/prices answers: the seam for that
// endpoint's consumers. No page imports it today (the slice-8 rework reads
// the shell's PageDataStatus and the watchlist's pricesFetchedAt), and the
// age-everywhere doctrine keeps it here for the next page that wires it. The
// endpoint names two instants:
// the per-item `timestamp` (the /latest block's own instant for the item) and
// the top-level `fetchedAt` (the catalogue's last fetch — the age of the
// guide prices a dump fallback used). A figure ages by the instant that
// describes it, never by one that describes something else, and never by a
// guessed one: no instant known is the shared em dash (components/UnknownFigure).

// An instant only when it is readable: a feed or catalogue value that does
// not parse names no moment, and a truthy junk string must never stand in for
// one (the pages render the answer's null as the shared em dash, never a chip).
function readableInstant(value) {
  return Number.isFinite(Date.parse(value)) ? value : null;
}

// The instant a priced figure ages by, or null when none is known. An entry
// with no finite price has no figure to age — null, not an instant. A figure
// the catalogue priced (source 'dump') ages by the catalogue fetch; a figure
// the feed priced ages by the block's own instant for the item, and when the
// block carried none the age is unknown — the catalogue's fetch describes the
// guide prices, not this price. An unreadable instant is no instant.
export function priceAgeAt(entry, fetchedAt) {
  if (!entry || !Number.isFinite(entry.price)) return null;
  if (entry.source === 'dump') return readableInstant(fetchedAt);
  return readableInstant(entry.timestamp);
}

// The oldest of ISO instants, as ISO — null unless every input is readable.
// The portfolio snapshot's rule (services/portfolioSnapshot.js
// summaryPriceMeta): a summary is as fresh as its stalest used price, and
// when any used price carries no readable instant the stalest is unknown —
// the summary may be staler than any instant the readable ones carry — so
// one missing or unreadable input makes the whole answer null, never the
// oldest of the rest, which would claim an "updated X ago" the figures do
// not hold.
export function oldestInstant(instants) {
  let oldest = null;
  for (const value of instants) {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) return null;
    if (oldest === null || ms < oldest) oldest = ms;
  }
  return oldest === null ? null : new Date(oldest).toISOString();
}
