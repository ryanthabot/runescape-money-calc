import { describe, it, expect } from 'vitest';
import { figureAge, formatAge, formatClock, formatDay, formatTimeAgo, isStoredDay } from '../timeAgo';

describe('formatAge', () => {
  it('writes an age in seconds in the same words formatTimeAgo uses', () => {
    expect(formatAge(0)).toBe('0 sec ago');
    expect(formatAge(45.9)).toBe('45 sec ago');
    expect(formatAge(5 * 60)).toBe('5 min ago');
    expect(formatAge(3 * 3600)).toBe('3 hr ago');
    expect(formatAge(86400)).toBe('1 day ago');
    expect(formatAge(2 * 86400)).toBe('2 days ago');
  });

  it('writes nothing for an age it does not have, never a made-up one', () => {
    expect(formatAge(null)).toBe('');
    expect(formatAge(undefined)).toBe('');
    expect(formatAge(Number.NaN)).toBe('');
    expect(formatAge(-5)).toBe('');
    expect(formatAge('120')).toBe('');
  });
});

describe('formatClock', () => {
  // Times built from local components, so the test holds in any time zone.
  const now = new Date(2026, 11, 17, 15, 0, 0); // 17 Dec 2026, 15:00 local

  it('renders a time today as HH:MM', () => {
    expect(formatClock(new Date(2026, 11, 17, 14, 35), now)).toBe('14:35');
    expect(formatClock(new Date(2026, 11, 17, 9, 5), now)).toBe('09:05');
  });

  it('renders a time on another day as "D Mon, HH:MM"', () => {
    expect(formatClock(new Date(2026, 11, 16, 9, 5), now)).toBe('16 Dec, 09:05');
    expect(formatClock(new Date(2026, 10, 3, 23, 59), now)).toBe('3 Nov, 23:59');
  });

  it("uses the caller's clock, not the real one", () => {
    // Same local components as "today" would be if now were 16 Dec, 15:00.
    const yesterday = new Date(2026, 11, 16, 15, 0, 0);
    expect(formatClock(new Date(2026, 11, 16, 14, 35), yesterday)).toBe('14:35');
    expect(formatClock(new Date(2026, 11, 17, 14, 35), yesterday)).toBe('17 Dec, 14:35');
  });

  it('renders an invalid value as an em dash', () => {
    expect(formatClock('not-a-date', now)).toBe('—');
    expect(formatClock(null, now)).toBe('—');
    expect(formatClock(new Date('nope'), now)).toBe('—');
  });
});

describe('formatTimeAgo', () => {
  it('keeps its existing behaviour', () => {
    const now = Date.parse('2026-12-17T15:00:00.000Z');
    expect(formatTimeAgo('2026-12-17T14:55:00.000Z', now)).toBe('5 min ago');
    expect(formatTimeAgo('not-a-date', now)).toBe('');
  });
});

describe('isStoredDay', () => {
  // The one predicate for a bare `YYYY-MM-DD` stored UTC day (the backend's
  // price_history day), shared by formatDay, figureAge and the signals' age
  // wording in marketSignals.js: surrounding whitespace is ignored, and only
  // a string can name one.
  it('recognises a bare stored day, trimmed', () => {
    expect(isStoredDay('2026-12-20')).toBe(true);
    expect(isStoredDay('  2026-12-20  ')).toBe(true);
  });

  it('recognises nothing else: a time, a nonsense string, or a non-string', () => {
    expect(isStoredDay('2026-12-20T03:00:00.000Z')).toBe(false);
    expect(isStoredDay('not-a-day')).toBe(false);
    expect(isStoredDay('')).toBe(false);
    expect(isStoredDay('   ')).toBe(false);
    expect(isStoredDay(null)).toBe(false);
    expect(isStoredDay(undefined)).toBe(false);
    expect(isStoredDay(1739990400000)).toBe(false);
    expect(isStoredDay(new Date(2026, 11, 20))).toBe(false);
  });
});

describe('formatDay', () => {
  it('writes a stored UTC day as the day it names, whatever the clock of this machine', () => {
    expect(formatDay('2026-12-20')).toBe('20 Dec');
    expect(formatDay('2026-12-20'.trim())).toBe('20 Dec');
    expect(formatDay('2027-01-03')).toBe('3 Jan');
  });

  it('writes a time as its own day on the player\'s clock, like formatClock', () => {
    expect(formatDay(new Date(2026, 11, 17, 23, 59))).toBe('17 Dec');
    expect(formatDay(new Date(2026, 11, 18, 0, 0))).toBe('18 Dec');
  });

  it('renders a value that names no day as an em dash', () => {
    expect(formatDay(null)).toBe('—');
    expect(formatDay('not-a-day')).toBe('—');
    expect(formatDay('2026-12-20T03:00:00.000Z').length).toBeGreaterThan(0);
  });
});

describe('figureAge', () => {
  // A market figure's age in the API's own words, composed from the two
  // primitives above. The backend serves each figure's age as
  // `{ at, age_seconds }` (routes/market.js `summaryFigure`): the stored
  // UTC day for daily-history figures, an ISO time plus its seconds for live
  // ones. The rule is the one the Screener's movers have always shown: a
  // bare stored day is that day, an age in seconds is so long ago, any other
  // non-empty `at` is a day, and nothing names nothing ('').
  it('writes a bare stored day as that day', () => {
    expect(figureAge({ age: { at: '2026-12-20' } })).toBe('20 Dec');
    expect(figureAge({ age: { at: '  2026-12-20  ' } })).toBe('20 Dec');
  });

  it('prefers a bare stored day over an age in seconds', () => {
    expect(figureAge({ age: { at: '2026-12-20', age_seconds: 300 } })).toBe('20 Dec');
  });

  it('writes a live figure\'s age_seconds as so long ago', () => {
    expect(figureAge({ age: { age_seconds: 300 } })).toBe('5 min ago');
    expect(figureAge({ age: { age_seconds: 0 } })).toBe('0 sec ago');
  });

  it('prefers an age in seconds over a non-bare at', () => {
    expect(figureAge({ age: { at: '2026-12-20T03:00:00.000Z', age_seconds: 300 } })).toBe('5 min ago');
  });

  it('ignores a non-string at when it has an age in seconds', () => {
    expect(figureAge({ age: { at: 1739990400000, age_seconds: 300 } })).toBe('5 min ago');
  });

  it('treats a non-bare string at as a time and writes its day, like formatDay', () => {
    const at = '2026-12-20T03:00:00.000Z';
    expect(figureAge({ age: { at } })).toBe(formatDay(at));
  });

  it('writes nothing for a figure that names no time at all', () => {
    expect(figureAge(undefined)).toBe('');
    expect(figureAge(null)).toBe('');
    expect(figureAge({})).toBe('');
    expect(figureAge({ age: null })).toBe('');
    expect(figureAge({ age: {} })).toBe('');
    expect(figureAge({ age: { at: '' } })).toBe('');
    expect(figureAge({ age: { at: '   ' } })).toBe('');
    expect(figureAge({ age: { age_seconds: Number.NaN } })).toBe('');
    expect(figureAge({ age: { at: 1739990400000 } })).toBe('');
  });

  it('reads a non-bare at that names no day as formatDay does — the em dash the movers show today', () => {
    expect(figureAge({ age: { at: 'not-a-day' } })).toBe('—');
  });
});
