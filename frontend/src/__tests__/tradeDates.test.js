import { describe, it, expect } from 'vitest';
import { buildTradedAt, localDate, localTime, splitTradedAt } from '../tradeDates';

// The expectations that name a wall-clock time build their Date from local
// components, so they hold whatever timezone the suite runs in: the trade
// form reads an instant on the player's own clock.
describe('tradeDates', () => {
  describe('splitTradedAt', () => {
    it('splits a date-only value into its day and no time', () => {
      expect(splitTradedAt('2026-12-20')).toEqual({ date: '2026-12-20', time: '' });
    });

    it('reads a zoneless date-time as the local time it was written as', () => {
      expect(splitTradedAt('2026-12-20T14:30:00')).toEqual({ date: '2026-12-20', time: '14:30' });
    });

    it('reads a zoned instant on the player’s clock, to the minute', () => {
      const at = new Date(Date.UTC(2026, 11, 20, 14, 30, 15));
      expect(splitTradedAt(at.toISOString())).toEqual({ date: localDate(at), time: localTime(at) });
    });

    it('reads an older, looser spelling the way the browser does, so saving can fix it', () => {
      expect(splitTradedAt('December 19, 2026')).toEqual({ date: '2026-12-19', time: '00:00' });
    });

    it('gives nothing for a value nothing can be read from', () => {
      expect(splitTradedAt('not a date')).toEqual({ date: '', time: '' });
      expect(splitTradedAt('')).toEqual({ date: '', time: '' });
      expect(splitTradedAt('   ')).toEqual({ date: '', time: '' });
      expect(splitTradedAt(null)).toEqual({ date: '', time: '' });
      expect(splitTradedAt(undefined)).toEqual({ date: '', time: '' });
    });
  });

  describe('buildTradedAt', () => {
    it('sends the day alone when no time was given', () => {
      expect(buildTradedAt('2026-12-20', '')).toBe('2026-12-20');
    });

    it('sends the day and the time, with the seconds the server’s grammar needs', () => {
      expect(buildTradedAt('2026-12-20', '14:30')).toBe('2026-12-20T14:30:00');
    });

    it('round-trips what the form sends through what the server stores', () => {
      const sent = buildTradedAt('2026-12-20', '14:30');
      expect(splitTradedAt(sent)).toEqual({ date: '2026-12-20', time: '14:30' });
      expect(splitTradedAt(buildTradedAt('2026-12-20', ''))).toEqual({ date: '2026-12-20', time: '' });
    });
  });

  describe('localDate and localTime', () => {
    it('spell now the way the date and time controls do', () => {
      const now = new Date(2026, 11, 20, 9, 5);
      expect(localDate(now)).toBe('2026-12-20');
      expect(localTime(now)).toBe('09:05');
    });
  });
});
