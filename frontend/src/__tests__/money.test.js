import { describe, it, expect } from 'vitest';
import {
  formatGp,
  formatGpSigned,
  formatNumber,
  formatPercent,
  parseGp,
  MoneyParseError,
  MISSING
} from '../money';

describe('money formatting rules', () => {
  it('shows one missing glyph for anything that is not a finite number', () => {
    for (const value of [NaN, null, undefined, Infinity, -Infinity, '500', {}, []]) {
      expect(formatGp(value)).toBe(MISSING);
      expect(formatGpSigned(value)).toBe(MISSING);
      expect(formatNumber(value)).toBe(MISSING);
    }
    expect(formatPercent(NaN)).toBe(MISSING);
    expect(formatPercent(null)).toBe(MISSING);
    expect(formatPercent(Infinity)).toBe(MISSING);
  });

  it('treats zero as a value, not as missing', () => {
    expect(formatGp(0)).toBe('0 gp');
    expect(formatGp(0, { compact: true })).toBe('0 gp');
    expect(formatGpSigned(0)).toBe('0 gp');
    expect(formatNumber(0)).toBe('0');
  });

  it('rounds fractions to the nearest whole gp (half away from zero)', () => {
    expect(formatGp(0.5)).toBe('1 gp');
    expect(formatGp(-0.5)).toBe('-1 gp');
    expect(formatGp(1234.4)).toBe('1,234 gp');
    expect(formatGp(1234.5)).toBe('1,235 gp');
    expect(formatGp(0.4)).toBe('0 gp');
    expect(formatGp(-0.4)).toBe('0 gp');
  });

  it('keeps the full form grouped by thousands', () => {
    expect(formatGp(999999)).toBe('999,999 gp');
    expect(formatGp(1000000)).toBe('1,000,000 gp');
    expect(formatGp(2500000)).toBe('2,500,000 gp');
    expect(formatNumber(1234567)).toBe('1,234,567');
  });

  it('uses k/m/b with at most three significant figures in compact form', () => {
    expect(formatGp(1234, { compact: true })).toBe('1.23k gp');
    expect(formatGp(123456, { compact: true })).toBe('123k gp');
    expect(formatGp(100000, { compact: true })).toBe('100k gp');
    expect(formatGp(2500000, { compact: true })).toBe('2.5m gp');
    expect(formatGp(1234567, { compact: true })).toBe('1.23m gp');
    expect(formatGp(1000000, { compact: true })).toBe('1m gp');
    expect(formatGp(1234567890, { compact: true })).toBe('1.23b gp');
    expect(formatNumber(2500000, { compact: true })).toBe('2.5m');
  });

  it('rounds before choosing the suffix, so it never shows 1000k or 1000m', () => {
    expect(formatGp(999999, { compact: true })).toBe('1m gp');
    expect(formatGp(999500, { compact: true })).toBe('1m gp');
    expect(formatGp(999.6, { compact: true })).toBe('1k gp');
    expect(formatGp(999999999, { compact: true })).toBe('1b gp');
    expect(formatGp(1e9, { compact: true })).toBe('1b gp');
    expect(formatGp(999500000, { compact: true })).toBe('1b gp');
    expect(formatGp(-999500, { compact: true })).toBe('-1m gp');
  });

  it('signs non-zero values only', () => {
    expect(formatGpSigned(1234)).toBe('+1,234 gp');
    expect(formatGpSigned(-1234)).toBe('-1,234 gp');
    expect(formatGpSigned(1234, { compact: true })).toBe('+1.23k gp');
    expect(formatGpSigned(-1234, { compact: true })).toBe('-1.23k gp');
    expect(formatGpSigned(-0.4)).toBe('0 gp');
  });

  it('formats percentages with one decimal and a sign for positives', () => {
    expect(formatPercent(12.34)).toBe('+12.3%');
    expect(formatPercent(-5.5)).toBe('-5.5%');
    expect(formatPercent(0)).toBe('0.0%');
    expect(formatPercent(0.04)).toBe('+0.0%');
    expect(formatPercent(-0.04)).toBe('0.0%');
  });
});

describe('parseGp', () => {
  it('parses plain and grouped numbers', () => {
    expect(parseGp('500')).toBe(500);
    expect(parseGp('1,234,567')).toBe(1234567);
    expect(parseGp('0')).toBe(0);
  });

  it('parses k/m/b shorthand, upper or lower case', () => {
    expect(parseGp('500k')).toBe(500000);
    expect(parseGp('2.5m')).toBe(2500000);
    expect(parseGp('2.5M')).toBe(2500000);
    expect(parseGp('1b')).toBe(1000000000);
    expect(parseGp('0.5m')).toBe(500000);
  });

  it('ignores spaces and accepts a trailing gp', () => {
    expect(parseGp('500k gp')).toBe(500000);
    expect(parseGp(' 1b ')).toBe(1000000000);
    expect(parseGp('500 k')).toBe(500000);
    expect(parseGp(' 1,234,567 gp ')).toBe(1234567);
  });

  it('accepts a leading minus', () => {
    expect(parseGp('-500k')).toBe(-500000);
    expect(parseGp('-2.5m')).toBe(-2500000);
    expect(parseGp('-0')).toBe(0);
    expect(Object.is(parseGp('-0'), -0)).toBe(false);
  });

  it('rounds a fractional result to whole gp', () => {
    expect(parseGp('0.0001k')).toBe(0);
    expect(parseGp('1,234.5k')).toBe(1234500);
    expect(parseGp('0.5')).toBe(1);
  });

  it('returns null for empty text', () => {
    expect(parseGp('')).toBeNull();
    expect(parseGp('   ')).toBeNull();
    expect(parseGp(null)).toBeNull();
    expect(parseGp(undefined)).toBeNull();
  });

  it('throws for anything else and never returns NaN', () => {
    for (const text of ['abc', '1.2.3', '1,23', 'k', 'gp', '1kk', '1e5', '--5', '5 gp gp']) {
      expect(() => parseGp(text)).toThrow(MoneyParseError);
    }
    expect(() => parseGp('9'.repeat(400))).toThrow(MoneyParseError);

    for (const text of ['500', '1,234,567', '500k', '2.5m', '1b', '0.5m', '-500k']) {
      const value = parseGp(text);
      expect(Number.isNaN(value)).toBe(false);
      expect(Number.isFinite(value)).toBe(true);
      expect(Number.isInteger(value)).toBe(true);
    }
  });
});
