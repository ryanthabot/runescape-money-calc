// Offer-reader ingest (Vision Goal 9): the parsed half of the opt-in offer
// reader. The capture half reads the game window on the desktop; this module
// only ever sees the parsed fields of an offer - never a screenshot - and gives
// one open offer a stable identity so re-reading it cannot double-count.
//
// The trades table is an applied migration (008_trades.sql), so the additive
// columns live here behind a PRAGMA guard: SQLite has no ADD COLUMN IF NOT
// EXISTS and every schema file re-runs at every start.

const SOURCE_OFFER_READER = 'offer_reader';

// Deterministic identity of one parsed Grand Exchange offer: item, side,
// quantity, price and the instant the offer was placed. Timestamps are reduced
// to epoch milliseconds first, so two spellings of the same instant
// ('2026-01-01T00:00:00Z' and '2026-01-01T01:00:00+01:00') dedupe together,
// while a changed price or quantity is a distinct offer.
function offerDedupeKey({ api_item_id, direction, quantity, price_each, offer_placed_at }) {
  const epochMs = Date.parse(offer_placed_at);
  if (!Number.isFinite(epochMs)) {
    throw new TypeError('offer_placed_at must be an ISO-8601 date or date-time');
  }
  return [
    SOURCE_OFFER_READER,
    String(api_item_id),
    direction,
    String(quantity),
    String(price_each),
    String(epochMs)
  ].join(':');
}

// Additive and idempotent: safe on every ingest, on a database that already
// carries the columns and index, and on one upgraded from an older release.
function ensureTradeIngestColumns(db) {
  const columns = new Set(db.pragma('table_info(trades)').map((column) => column.name));
  if (!columns.has('source')) {
    db.exec('ALTER TABLE trades ADD COLUMN source TEXT');
  }
  if (!columns.has('dedupe_key')) {
    db.exec('ALTER TABLE trades ADD COLUMN dedupe_key TEXT');
  }
  // Partial: hand-entered trades keep a NULL key and stay unconstrained, while
  // one parsed offer can only ever have one row.
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_trades_dedupe_key ON trades(dedupe_key) WHERE dedupe_key IS NOT NULL'
  );
}

module.exports = {
  SOURCE_OFFER_READER,
  offerDedupeKey,
  ensureTradeIngestColumns
};
