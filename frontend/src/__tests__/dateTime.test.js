import { describe, it, expect } from 'vitest';
import {
  formatDateTime,
  formatTimestamp,
  formatDate,
  formatDateLong,
  formatDateWords,
  formatChartDay,
  formatChartMonth,
  fromStoredUtc
} from '../dateTime';

// The strings are pinned: dates render in en-US on every machine, the same way
// money renders in en-US. The wall-clock expectations build their Date from
// local components, so they hold no matter which timezone the suite runs in;
// the chart helpers pin `timeZone: 'UTC'`, so their expectations hold from any
// timezone by construction.
describe('dateTime — the shared en-US date/time formatter', () => {
  describe('formatDateTime', () => {
    it('formats a full date-time', () => {
      expect(formatDateTime(new Date(2026, 0, 5, 13, 45, 30))).toBe('1/5/2026, 1:45:30 PM');
    });

    it('formats an ISO string', () => {
      const at = new Date(2026, 0, 5, 13, 45, 30);
      expect(formatDateTime(at.toISOString())).toBe('1/5/2026, 1:45:30 PM');
    });

    it('renders nothing for missing input', () => {
      expect(formatDateTime(null)).toBeNull();
      expect(formatDateTime(undefined)).toBeNull();
      expect(formatDateTime('')).toBeNull();
    });

    it('falls back to the raw string for an unparseable value', () => {
      expect(formatDateTime('not a date')).toBe('not a date');
    });
  });

  describe('formatTimestamp', () => {
    it('formats the compact readout style', () => {
      expect(formatTimestamp(new Date(2026, 0, 5, 13, 45))).toBe('Jan 5, 2026, 1:45 PM');
    });

    it('renders nothing for missing input and falls back on garbage', () => {
      expect(formatTimestamp(null)).toBeNull();
      expect(formatTimestamp('nope')).toBe('nope');
    });
  });

  describe('formatDate', () => {
    it('formats a date without a time', () => {
      expect(formatDate(new Date(2026, 0, 5))).toBe('1/5/2026');
    });

    it('renders nothing for missing input and falls back on garbage', () => {
      expect(formatDate(null)).toBeNull();
      expect(formatDate('nope')).toBe('nope');
    });
  });

  describe('formatDateLong', () => {
    it('formats a date in words, with no time', () => {
      expect(formatDateLong(new Date(2026, 0, 5))).toBe('Jan 5, 2026');
    });

    it('reads a date-only string as the day it names, whatever the timezone', () => {
      // Through a Date this would be midnight UTC, and the day before in any
      // zone west of it: the string is read as written instead.
      expect(formatDateLong('2026-01-05')).toBe('Jan 5, 2026');
      expect(formatDateLong('2026-12-31')).toBe('Dec 31, 2026');
      expect(formatDateLong(' 2026-01-05 ')).toBe('Jan 5, 2026');
    });

    it('renders nothing for missing input and falls back on garbage', () => {
      expect(formatDateLong(null)).toBeNull();
      expect(formatDateLong(undefined)).toBeNull();
      expect(formatDateLong('')).toBeNull();
      expect(formatDateLong('nope')).toBe('nope');
      // A day the calendar does not have is not formatted into one.
      expect(formatDateLong('2026-02-30')).toBe('2026-02-30');
    });
  });

  // The date in words for a column that says when something was added
  // (docs/design/direction.md, section 6.19).
  describe('formatDateWords', () => {
    it('formats a date in words, without a time', () => {
      expect(formatDateWords(new Date(2026, 11, 18))).toBe('Dec 18, 2026');
      expect(formatDateWords(new Date(2026, 0, 5))).toBe('Jan 5, 2026');
    });

    it('renders nothing for missing input and falls back on garbage', () => {
      expect(formatDateWords(null)).toBeNull();
      expect(formatDateWords('')).toBeNull();
      expect(formatDateWords('nope')).toBe('nope');
    });
  });

  // A stored row's time is SQLite's CURRENT_TIMESTAMP: UTC, with no zone
  // marker. Read as local time it is off by the zone's offset.
  describe('fromStoredUtc', () => {
    it('puts the zone back on a stored datetime, whichever separator it used', () => {
      expect(fromStoredUtc('2026-12-18 00:05:00')).toBe('2026-12-18T00:05:00Z');
      expect(fromStoredUtc('2026-12-18T00:05')).toBe('2026-12-18T00:05Z');
      expect(fromStoredUtc(' 2026-12-18 00:05:00.123 ')).toBe('2026-12-18T00:05:00.123Z');
    });

    it('returns a value that carries its own zone as it came', () => {
      expect(fromStoredUtc('2026-12-18T00:05:00Z')).toBe('2026-12-18T00:05:00Z');
      expect(fromStoredUtc('2026-12-18T00:05:00+02:00')).toBe('2026-12-18T00:05:00+02:00');
      const date = new Date(2026, 11, 18, 0, 5);
      expect(fromStoredUtc(date)).toBe(date);
      expect(fromStoredUtc(1797408300000)).toBe(1797408300000);
    });

    it('leaves anything else alone', () => {
      expect(fromStoredUtc(null)).toBeNull();
      expect(fromStoredUtc('2026-12-18')).toBe('2026-12-18');
      expect(fromStoredUtc('yesterday')).toBe('yesterday');
    });

    it('moves a stored time by the zone offset only when it is read without it', () => {
      // The same moment, written the way SQLite writes it and the way
      // JavaScript does: through the helper they name one instant.
      const stored = fromStoredUtc('2026-12-18 00:05:00');
      expect(new Date(stored).getTime()).toBe(Date.parse('2026-12-18T00:05:00Z'));
    });
  });

  describe('formatChartDay', () => {
    it('formats a UTC day label', () => {
      expect(formatChartDay('2026-01-05')).toBe('Jan 5');
    });

    it('keeps the UTC day across timezones (2026-12-18 is Dec 18 everywhere)', () => {
      expect(formatChartDay('2026-12-18')).toBe('Dec 18');
    });

    it('falls back to the raw text for a non-day', () => {
      expect(formatChartDay('nonsense')).toBe('nonsense');
    });
  });

  describe('formatChartMonth', () => {
    it('formats a UTC month label', () => {
      expect(formatChartMonth('2026-01-05')).toBe('Jan');
    });

    it('falls back to the raw text for a non-day', () => {
      expect(formatChartMonth('nonsense')).toBe('nonsense');
    });
  });
});
