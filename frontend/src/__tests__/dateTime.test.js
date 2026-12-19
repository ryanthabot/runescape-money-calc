import { describe, it, expect } from 'vitest';
import {
  formatDateTime,
  formatTimestamp,
  formatDate,
  formatChartDay,
  formatChartMonth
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
