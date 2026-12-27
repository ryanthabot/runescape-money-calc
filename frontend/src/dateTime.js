// The one date/time formatter for the app.
//
// Every page renders timestamps and chart day labels through these functions
// so the same moment is never written two ways. The rules:
//
// - The locale is pinned to `en-US`: the game and the wiki are English, and a
//   timestamp must not change shape between machines — the same reason money
//   is pinned in `money.js`.
// - The timezone is the player's clock (local), because these are the player's
//   own harvest and sync times; the chart helpers keep `timeZone: 'UTC'`
//   because a chart's day boundaries are data, not the reader's clock.
// - Missing input (null, undefined, empty) is missing: it renders nothing and
//   the caller decides whether to show a dash (Guides does `|| '—'`).
// - An unparseable value falls back to the raw string, so a backend shape the
//   formatter does not expect still surfaces instead of reading "Invalid Date".

const EN_US = 'en-US';

// null for a missing value; a Date for anything else (invalid parses stay
// invalid so the caller's fallback decides what renders).
function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  return new Date(value);
}

function isInvalid(date) {
  return Number.isNaN(date.getTime());
}

/**
 * Format a full date-time: `1/5/2026, 1:45:00 PM`. Missing input renders
 * nothing; an unparseable value falls back to the raw string.
 */
export function formatDateTime(value) {
  const date = toDate(value);
  if (!date) return null;
  if (isInvalid(date)) return String(value);
  return date.toLocaleString(EN_US);
}

/**
 * Format a date-time in the compact readout style: `Jan 5, 2026, 1:45 PM`.
 * Missing input renders nothing; an unparseable value falls back to the raw
 * string.
 */
export function formatTimestamp(value) {
  const date = toDate(value);
  if (!date) return null;
  if (isInvalid(date)) return String(value);
  return date.toLocaleString(EN_US, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Format a date without a time: `1/5/2026`. Missing input renders nothing;
 * an unparseable value falls back to the raw string.
 */
export function formatDate(value) {
  const date = toDate(value);
  if (!date) return null;
  if (isInvalid(date)) return String(value);
  return date.toLocaleDateString(EN_US);
}

// The month names as a fixed list, the spellings the en-US medium date uses.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Format a date without a time, in words: `Jan 5, 2026` — the date part of
 * `formatTimestamp`, for a moment known to the day only. A date-only string
 * (`2026-01-05`) is read as written, never as midnight in some zone: the day
 * it names is the day it shows, wherever the player is. Missing input
 * renders nothing; an unparseable value falls back to the raw string.
 */
export function formatDateLong(value) {
  if (typeof value === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (match) {
      const [, year, month, day] = match;
      const probe = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
      // A real calendar day only: a day the calendar does not have is not
      // formatted into the one it would roll over to.
      return probe.getUTCMonth() === Number(month) - 1 && probe.getUTCDate() === Number(day)
        ? `${MONTHS[Number(month) - 1]} ${Number(day)}, ${year}`
        : value;
    }
  }
  const date = toDate(value);
  if (!date) return null;
  if (isInvalid(date)) return String(value);
  return date.toLocaleDateString(EN_US, { dateStyle: 'medium' });
}

/**
 * Format a date in words, without a time: `Dec 18, 2026`. For a column that
 * says when something was added, where the numeric date is compact to a
 * fault. Missing input renders nothing; an unparseable value falls back to
 * the raw string.
 */
export function formatDateWords(value) {
  const date = toDate(value);
  if (!date) return null;
  if (isInvalid(date)) return String(value);
  return date.toLocaleDateString(EN_US, { dateStyle: 'medium' });
}

// A datetime SQLite's CURRENT_TIMESTAMP wrote ("2026-12-18 00:05:00") is UTC
// with no zone marker, and `new Date` reads a zone-less string as the
// player's local time: the moment moves by the zone's offset, and a row
// stored just after midnight UTC lands on the day before. The zone is put
// back before a formatter sees the value. Anything that carries a zone of its
// own (an ISO string JavaScript wrote, a Date, a number) is returned as it
// came, and so is anything that is not a stored datetime at all.
const STORED_UTC = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

export function fromStoredUtc(value) {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!STORED_UTC.test(text)) return value;
  return `${text.replace(' ', 'T')}Z`;
}

// Chart axes label whole UTC days: the input is the `YYYY-MM-DD` day string
// the price history is keyed by, and any non-day falls back to the raw text.

/**
 * Format a chart day label: `Jan 5`. The day string survives verbatim when it
 * is not a real UTC day.
 */
export function formatChartDay(day) {
  const date = new Date(`${day}T00:00:00Z`);
  if (isInvalid(date)) return String(day);
  return date.toLocaleDateString(EN_US, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/**
 * Format a chart month label: `Jan`. The day string survives verbatim when it
 * is not a real UTC day.
 */
export function formatChartMonth(day) {
  const date = new Date(`${day}T00:00:00Z`);
  if (isInvalid(date)) return String(day);
  return date.toLocaleDateString(EN_US, { month: 'short', timeZone: 'UTC' });
}
