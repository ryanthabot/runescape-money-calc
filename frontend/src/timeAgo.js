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

export function formatTimeAgo(value, now = Date.now()) {
  const time = toMilliseconds(value);
  if (time === null) return '';
  const diff = now - time;
  if (diff < 0) return 'just now';
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds} sec ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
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

export default formatTimeAgo;