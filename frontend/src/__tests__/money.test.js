import { describe, it, expect } from 'vitest';
import {
  exactGp,
  formatGp,
  formatGpExact,
  formatGpSigned,
  formatNumber,
  formatPercent,
  parseGp,
  MISSING,
} from '../money';

// The boundaries the issue names, plus the rules each formatter must keep.
const MISSING_INPUTS = [NaN, null, undefined, Infinity, -Infinity, '1234'];

describe('formatGp', () => {
  it('shows one missing glyph for anything that is not a finite number', () => {
    for (const value of MISSING_INPUTS) expect(formatGp(value)).toBe(MISSING);
    expect(MISSING).toBe('—');
  });

  it('treats zero as a value, never as missing', () => {
    expect(formatGp(0)).toBe('0 gp');
    expect(formatGp(0.49)).toBe('0 gp');
    expect(formatGp(-0)).toBe('0 gp');
  });

  it('rounds fractional gp to the nearest whole gp', () => {
    expect(formatGp(0.5)).toBe('1 gp');
    expect(formatGp(-0.5)).toBe('-1 gp');
    expect(formatGp(1234.6)).toBe('1,235 gp');
  });

  it('separates thousands in full form', () => {
    expect(formatGp(-1)).toBe('-1 gp');
    expect(formatGp(999999)).toBe('999,999 gp');
    expect(formatGp(1000000)).toBe('1,000,000 gp');
    expect(formatGp(2500000)).toBe('2,500,000 gp');
    expect(formatGp(999999999)).toBe('999,999,999 gp');
    expect(formatGp(1e9)).toBe('1,000,000,000 gp');
  });

  it('compacts with k, m and b at three significant figures', () => {
    expect(formatGp(999, { compact: true })).toBe('999 gp');
    expect(formatGp(1000, { compact: true })).toBe('1k gp');
    expect(formatGp(1234, { compact: true })).toBe('1.23k gp');
    expect(formatGp(1500, { compact: true })).toBe('1.5k gp');
    expect(formatGp(100000, { compact: true })).toBe('100k gp');
    expect(formatGp(1000000, { compact: true })).toBe('1m gp');
    expect(formatGp(2500000, { compact: true })).toBe('2.5m gp');
    expect(formatGp(1234567890, { compact: true })).toBe('1.23b gp');
    expect(formatGp(1e9, { compact: true })).toBe('1b gp');
    expect(formatGp(-2500000, { compact: true })).toBe('-2.5m gp');
    expect(formatGp(0, { compact: true })).toBe('0 gp');
    expect(formatGp(NaN, { compact: true })).toBe(MISSING);
  });

  it('rounds before choosing the suffix, so it never reads 1000k or 1000m', () => {
    expect(formatGp(999999, { compact: true })).toBe('1m gp');
    expect(formatGp(999999999, { compact: true })).toBe('1b gp');
    expect(formatGp(999950, { compact: true })).toBe('1m gp');
  });

  it('falls back to full form once the rounded value reaches 1e12', () => {
    expect(formatGp(999500000000, { compact: true })).toBe('999,500,000,000 gp');
    expect(formatGp(999499999999, { compact: true })).toBe('999b gp');
    expect(formatGp(1e12, { compact: true })).toBe('1,000,000,000,000 gp');
    expect(formatGp(-1e12, { compact: true })).toBe('-1,000,000,000,000 gp');
    expect(formatGp(1234567890, { compact: true })).toBe('1.23b gp');
  });
});

describe('formatGpSigned', () => {
  it('signs gains and losses and leaves zero unsigned', () => {
    expect(formatGpSigned(1234)).toBe('+1,234 gp');
    expect(formatGpSigned(-1234)).toBe('-1,234 gp');
    expect(formatGpSigned(0)).toBe('0 gp');
    expect(formatGpSigned(0.4)).toBe('0 gp');
    expect(formatGpSigned(2500000, { compact: true })).toBe('+2.5m gp');
    expect(formatGpSigned(-2500000, { compact: true })).toBe('-2.5m gp');
  });

  it('shows the missing glyph for non-numbers', () => {
    for (const value of MISSING_INPUTS) expect(formatGpSigned(value)).toBe(MISSING);
  });
});

describe('exactGp and formatGpExact', () => {
  it('reads a decimal digit string as an exact whole-gp amount', () => {
    expect(exactGp('999999998000000001')).toBe(999999998000000001n);
    expect(exactGp('0')).toBe(0n);
    expect(exactGp('0012')).toBe(12n);
    for (const value of ['1,200', '12.5', '', '-5', 'abc', 1200, null, undefined]) {
      expect(exactGp(value), String(value)).toBeNull();
    }
  });

  it('groups the exact digits with separators, and never compacts', () => {
    expect(formatGpExact(999999998000000001n)).toBe('999,999,998,000,000,001 gp');
    expect(formatGpExact(0n)).toBe('0 gp');
    expect(formatGpExact(-2500000n)).toBe('-2,500,000 gp');
    expect(formatGpExact(2500000n, { signed: true })).toBe('+2,500,000 gp');
    expect(formatGpExact(-2500000n, { signed: true })).toBe('-2,500,000 gp');
    expect(formatGpExact(0n, { signed: true })).toBe('0 gp');
    // Only an exact bigint is an exact amount: a number is the rounded form.
    expect(formatGpExact(1200)).toBe(MISSING);
  });
});

describe('formatNumber', () => {
  it('formats quantities and keeps fractions', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(-1)).toBe('-1');
    expect(formatNumber(0.5)).toBe('0.5');
    expect(formatNumber(1234567)).toBe('1,234,567');
    expect(formatNumber(1234.5678)).toBe('1,234.5678');
  });

  it('shows the missing glyph for non-numbers', () => {
    for (const value of MISSING_INPUTS) expect(formatNumber(value)).toBe(MISSING);
  });

  it('compacts large quantities', () => {
    expect(formatNumber(999, { compact: true })).toBe('999');
    expect(formatNumber(1234, { compact: true })).toBe('1.23k');
    expect(formatNumber(999999, { compact: true })).toBe('1m');
    expect(formatNumber(1234567, { compact: true })).toBe('1.23m');
    expect(formatNumber(-1234, { compact: true })).toBe('-1.23k');
    expect(formatNumber(0.0042, { compact: true })).toBe('0.0042');
  });

  it('falls back to full form once the rounded value reaches 1e12', () => {
    expect(formatNumber(2.5e12, { compact: true })).toBe('2,500,000,000,000');
  });
});

describe('formatPercent', () => {
  it('keeps one decimal and the sign of the rounded value', () => {
    expect(formatPercent(12.34)).toBe('+12.3%');
    expect(formatPercent(-5)).toBe('-5.0%');
    expect(formatPercent(0)).toBe('0.0%');
    expect(formatPercent(-0.04)).toBe('0.0%');
  });

  it('shows the missing glyph for non-numbers', () => {
    for (const value of MISSING_INPUTS) expect(formatPercent(value)).toBe(MISSING);
  });
});

describe('parseGp', () => {
  it('reads plain, grouped and suffixed amounts', () => {
    expect(parseGp('500')).toBe(500);
    expect(parseGp('1,234,567')).toBe(1234567);
    expect(parseGp('500k')).toBe(500000);
    expect(parseGp('2.5m')).toBe(2500000);
    expect(parseGp('2.5M')).toBe(2500000);
    expect(parseGp('1b')).toBe(1e9);
    expect(parseGp('0.5m')).toBe(500000);
    expect(parseGp('500k gp')).toBe(500000);
    expect(parseGp('500 gp')).toBe(500);
    expect(parseGp(' 1b ')).toBe(1e9);
    expect(parseGp('-500k')).toBe(-500000);
    expect(parseGp('500 k')).toBe(500000);
    expect(parseGp('0')).toBe(0);
    expect(parseGp('-0')).toBe(0);
  });

  it('returns null for empty text', () => {
    expect(parseGp('')).toBeNull();
    expect(parseGp('   ')).toBeNull();
    expect(parseGp(null)).toBeNull();
  });

  it('rounds a fractional amount to whole gp unless the caller allows decimals', () => {
    // An amount of coins is whole; the default rounds half away from zero.
    expect(parseGp('19.5')).toBe(20);
    expect(parseGp('19.4')).toBe(19);
    // A rate or an assumption keeps the fraction the player typed.
    expect(parseGp('19.5', { decimals: true })).toBe(19.5);
    expect(parseGp('-19.5', { decimals: true })).toBe(-19.5);
    expect(parseGp('1,234.5', { decimals: true })).toBe(1234.5);
    // Suffixes still multiply, and whole results are unaffected.
    expect(parseGp('19.5k', { decimals: true })).toBe(19500);
    expect(parseGp('500k', { decimals: true })).toBe(500000);
  });

  it('signals an error for anything else, never NaN', () => {
    for (const bad of ['abc', '1.2.3', '1,2,3', '1e3', '500kg', 'kb', '+500']) {
      expect(() => parseGp(bad)).toThrow();
    }
    expect(() => parseGp('999999999999999b')).toThrow(); // beyond exact integers
    expect(() => parseGp('999999999999999b', { decimals: true })).toThrow(); // decimals too
    for (const input of ['500k', 'abc', '', '2.5m']) {
      let result;
      try {
        result = parseGp(input);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        result = null;
      }
      expect(Number.isNaN(result)).toBe(false);
      if (result !== null) expect(Number.isSafeInteger(result)).toBe(true);
    }
  });
});
