// Shared helper for rendering how long ago a timestamp was.

// The moment a value names (ms epoch), or null when it names none: a Date, a
// number (seconds or ms), or a parseable string. Exported for the figures
// that age a timestamp themselves (components/DataStatus.js).
export function toMilliseconds(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // Heuristic: large values are already milliseconds.
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      return numeric > 1e12 ? numeric : numeric * 1000;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

// An age in seconds, in the same words formatTimeAgo uses: `45 sec ago`,
// `5 min ago`. '' for an age that is not known. Exported for a figure that
// carries its age as a number (the offer hint's `age_seconds`).
export function formatAge(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
  const s = Math.floor(seconds);
  if (s < 60) return `${s} sec ago`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export function formatTimeAgo(value, now = Date.now()) {
  const time = toMilliseconds(value);
  if (time === null) return '';
  const diff = now - time;
  if (diff < 0) return 'just now';
  return formatAge(diff / 1000);
}

// One fixed clock for block times and the like, independent of the operating
// system's locale: "14:35" for a time today, "16 Dec, 09:05" otherwise, "—"
// for an invalid value. Local time, because it is the player's clock; the
// English month abbreviations are a fixed list (no Intl, no locale).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(value) {
  return String(value).padStart(2, '0');
}

export function formatClock(value, now = Date.now()) {
  const time = toMilliseconds(value);
  if (time === null) return '—';
  const date = new Date(time);
  const nowDate = new Date(now);
  const sameDay = date.getFullYear() === nowDate.getFullYear()
    && date.getMonth() === nowDate.getMonth()
    && date.getDate() === nowDate.getDate();
  const hhmm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return sameDay ? hhmm : `${date.getDate()} ${MONTHS[date.getMonth()]}, ${hhmm}`;
}

// A day in words: `20 Dec`. A bare `YYYY-MM-DD` is a stored UTC day (the
// backend's price_history day), so it is read on its own calendar — never
// through the local clock's view of its midnight, which is the day before
// west of UTC; anything else (a Date, a timestamp, an ISO time) is the
// player's own day, like formatClock. `—` for none.
const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/;

// Whether a value names a bare stored UTC day, surrounding whitespace
// ignored. Exported for the figures that compose their own wording from
// formatDay (marketSignals.js), so a day is read the same way everywhere.
export function isStoredDay(value) {
  return typeof value === 'string' && BARE_DAY.test(value.trim());
}

export function formatDay(value) {
  const time = toMilliseconds(value);
  if (time === null) return '—';
  const bare = isStoredDay(value);
  const date = new Date(time);
  const day = bare ? date.getUTCDate() : date.getDate();
  const month = bare ? date.getUTCMonth() : date.getMonth();
  return `${day} ${MONTHS[month]}`;
}

// A market figure's age in the API's own words, composed from the two
// primitives above. The backend serves each figure's age as
// `{ at, age_seconds }` (services/marketHistory.js `ageOf`): the stored UTC
// day for daily-history figures, an ISO time plus its seconds for live ones.
// A bare stored day is that day, an age in seconds is so long ago, any other
// non-empty `at` is a day; a figure that names no time at all names nothing
// (''). This is not the page-level DataStatus chip, which ages a page's own
// figures from GET /api/market/status and keeps its own wording.
export function figureAge(figure) {
  const age = figure && figure.age;
  if (!age) return '';
  const at = typeof age.at === 'string' ? age.at.trim() : '';
  if (isStoredDay(at)) return formatDay(at);
  const seconds = age.age_seconds;
  if (typeof seconds === 'number' && Number.isFinite(seconds)) return formatAge(seconds);
  return at ? formatDay(at) : '';
}

export default formatTimeAgo;