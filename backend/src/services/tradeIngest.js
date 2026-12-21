// Offer-reader ingest (Vision Goal 9): the parsed half of the opt-in offer
// reader. The capture half reads the game window on the desktop; this module
// only ever sees the parsed fields of an offer - never a screenshot - and gives
// one open offer a stable identity so re-reading it cannot double-count.
//
// The trades table is an applied migration (008_trades.sql), so the additive
// columns live here behind a PRAGMA guard: SQLite has no ADD COLUMN IF NOT
// EXISTS and every schema file re-runs at every start.

const SOURCE_OFFER_READER = 'offer_reader';

// Strict ISO-8601 calendar grammar for trade timestamps (issue #384): a date
// ('YYYY-MM-DD') or a date-time ('YYYY-MM-DDTHH:MM:SS'), each with optional
// fractional seconds and an optional offset ('Z' or '+HH:MM'/'-HH:MM').
// Deliberately stricter than Date.parse, whose host-locale parsing accepted
// 'December 19, 2026' and the ambiguous '01/02/2026': SQLite's date() reads
// neither, so a row stored with such a spelling fell silently out of every
// from/to range, and a locale-dependent spelling would make the offer dedupe
// key nondeterministic. The component checks also reject calendar-invalid
// spellings that Date.parse silently rolls over ('2026-02-30' parses as
// March 2, hour 24 as the next day) and SQLite then reads as the shifted day.
// With every component in range, Date.parse is finite.
const ISO8601_TRADED_AT_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/;

function daysInMonth(year, month) {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
    default:
      return 0;
  }
}

// True when the value is a strict ISO-8601 date or date-time: the shape above,
// a real calendar day (month 1-12, day within its month, leap years right),
// and in-range time and offset components (00-23, 00-59, seconds required).
function isIso8601Timestamp(value) {
  if (typeof value !== 'string') return false;
  const match = ISO8601_TRADED_AT_RE.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second, offset] = match;
  const monthNumber = Number(month);
  if (monthNumber < 1 || monthNumber > 12) return false;
  const dayNumber = Number(day);
  if (dayNumber < 1 || dayNumber > daysInMonth(Number(year), monthNumber)) return false;
  if (hour !== undefined) {
    if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return false;
    if (offset !== undefined && offset !== 'Z') {
      const [offsetHours, offsetMinutes] = offset.slice(1).split(':').map(Number);
      if (offsetHours > 23 || offsetMinutes > 59) return false;
    }
  }
  return true;
}

// The same grammar as a SQL expression over the trades.traded_at column, so a
// read can classify rows in SQLite instead of materialising every row to do it
// in JS (#604). It must answer exactly what isIso8601Timestamp answers:
// tradeGrammarParity.test.js pins the two together over a corpus and fuzzed
// spellings. Shape, calendar day (date() normalises a rolled-over day, so only
// an exact round-trip is a real one) and the time and offset component ranges.
const ISO_TRADED_AT_SQL = `(
  (
    length(traded_at) = 10
    OR (
      length(traded_at) >= 19
      AND substr(traded_at, 11, 1) = 'T'
      AND substr(traded_at, 12, 2) GLOB '[0-9][0-9]'
      AND substr(traded_at, 14, 1) = ':'
      AND substr(traded_at, 15, 2) GLOB '[0-9][0-9]'
      AND substr(traded_at, 17, 1) = ':'
      AND substr(traded_at, 18, 2) GLOB '[0-9][0-9]'
      AND substr(traded_at, 12, 2) <= '23'
      AND substr(traded_at, 15, 2) <= '59'
      AND substr(traded_at, 18, 2) <= '59'
      AND (
        substr(traded_at, 20) = ''
        OR substr(traded_at, 20) = 'Z'
        OR substr(traded_at, 20) GLOB '[+-][0-9][0-9]:[0-9][0-9]'
        OR (
          substr(traded_at, 20, 1) = '.'
          AND (
            (length(traded_at) >= 21 AND trim(substr(traded_at, 21), '0123456789') = '')
            OR (substr(traded_at, -1) = 'Z' AND length(traded_at) >= 22
                AND trim(substr(traded_at, 21, length(traded_at) - 21), '0123456789') = '')
            OR (substr(traded_at, -6) GLOB '[+-][0-9][0-9]:[0-9][0-9]' AND length(traded_at) >= 27
                AND trim(substr(traded_at, 21, length(traded_at) - 26), '0123456789') = '')
          )
        )
      )
      AND (
        substr(traded_at, -6, 1) NOT IN ('+', '-')
        OR (substr(traded_at, -5, 2) <= '23' AND substr(traded_at, -2, 2) <= '59')
      )
    )
  )
  AND substr(traded_at, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  AND date(substr(traded_at, 1, 10)) = substr(traded_at, 1, 10)
)`;

// Deterministic identity of one parsed Grand Exchange offer: item, side,
// quantity, price and the instant the offer was placed. The instant must
// already be a strict ISO-8601 spelling (isIso8601Timestamp below), and it is
// reduced to epoch milliseconds first, so two spellings of the same instant
// ('2026-01-01T00:00:00Z' and '2026-01-01T01:00:00+01:00') dedupe together
// without the key ever depending on the runtime's locale, while a changed
// price or quantity is a distinct offer.
function offerDedupeKey({ api_item_id, direction, quantity, price_each, offer_placed_at }) {
  if (!isIso8601Timestamp(offer_placed_at)) {
    throw new TypeError('offer_placed_at must be an ISO-8601 date or date-time');
  }
  // Every component is in range, so the parse cannot fail.
  const epochMs = Date.parse(offer_placed_at);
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
  isIso8601Timestamp,
  ISO_TRADED_AT_SQL,
  ensureTradeIngestColumns
};
