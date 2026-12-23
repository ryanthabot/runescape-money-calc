// The age of the figures GET /api/prices answers, shared by the pages that
// show them (SavedItems, CollectionDetail). The endpoint names two instants:
// the per-item `timestamp` (the /latest block's own instant for the item) and
// the top-level `fetchedAt` (the catalogue's last fetch — the age of the
// guide prices a dump fallback used). A figure ages by the instant that
// describes it, never by one that describes something else, and never by a
// guessed one: no instant known is the shared em dash (components/UnknownFigure).

// A value the feed or the response carried, or null when it names no instant:
// read through a finite Date.parse, the way oldestInstant reads its values, so
// an unreadable moment degrades to the unknown figure instead of reaching a
// chip that would label a priced row 'No data yet'.
function readableInstant(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? value : null;
}

// The instant a priced figure ages by, or null when none is known. An entry
// with no finite price has no figure to age — null, not an instant. A figure
// the catalogue priced (source 'dump') ages by the catalogue fetch; a figure
// the feed priced ages by the block's own instant for the item, and when the
// block carried none — or one that does not parse — the age is unknown: the
// catalogue's fetch describes the guide prices, not this price.
export function priceAgeAt(entry, fetchedAt) {
  if (!entry || !Number.isFinite(entry.price)) return null;
  if (entry.source === 'dump') return readableInstant(fetchedAt);
  return readableInstant(entry.timestamp);
}

// The oldest of ISO instants, as ISO; null when none is readable. A summary
// is as fresh as its stalest priced figure (the portfolio snapshot's rule);
// figures with no instant stand outside the comparison rather than guessing
// one for them.
export function oldestInstant(instants) {
  let oldest = null;
  for (const value of instants) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && (oldest === null || ms < oldest)) oldest = ms;
  }
  return oldest === null ? null : new Date(oldest).toISOString();
}
