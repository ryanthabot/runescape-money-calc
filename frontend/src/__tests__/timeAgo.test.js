import { describe, it, expect } from 'vitest';
import { formatAge, formatClock, formatDay, formatTimeAgo } from '../timeAgo';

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
