// The trade log's dates: how the Trades page splits a trade's `traded_at`
// into the day and the time its form shows, and how it puts them back
// together for the server.
//
// The server accepts a date (`2026-12-20`) or a date-time
// (`2026-12-20T10:00:00`, with an optional fraction and offset) under one
// strict ISO grammar (backend/src/services/tradeIngest.js), and it filters
// by day on the spelling itself. The form keeps the day and the time apart —
// two native controls, the day required and the time optional — and sends
// the day alone when no time was given: the trade then belongs to that day
// and says no more. A time is sent without an offset: the player's own
// clock, which is how the app reads a zoneless instant everywhere (the
// portfolio's replay, Date.parse), so a trade stays on the day it was given.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const pad2 = (value) => String(value).padStart(2, '0');

// The local calendar day of an instant, as the date control spells it.
export function localDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// The local time of an instant, to the minute, as the time control spells it.
export function localTime(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Split a stored `traded_at` into the day and the time the form shows:
 * `{ date, time }`, `YYYY-MM-DD` and `HH:MM`, either empty when the value
 * does not name it. A date-only value gives its day and no time. A
 * date-time is read on the player's clock: a zoneless one as the local time
 * it was written as, one with an offset at that offset. An older, looser
 * spelling is read the way the browser reads it, or gives nothing when
 * nothing can be read; the Trades dialog never shows that guess for a date
 * the server flags (traded_at_iso: false) and asks for the day instead.
 */
export function splitTradedAt(value) {
  if (typeof value !== 'string' || value.trim() === '') return { date: '', time: '' };
  const text = value.trim();
  if (DAY_RE.test(text)) return { date: text, time: '' };
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  return { date: localDate(date), time: localTime(date) };
}

// The `traded_at` a form sends: the day alone, or the day and the time.
export function buildTradedAt(date, time) {
  return time ? `${date}T${time}:00` : date;
}
