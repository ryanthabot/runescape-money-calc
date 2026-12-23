import { describe, it, expect } from 'vitest';
import { trendClass } from '../trendClass';

describe('trendClass', () => {
  it('maps a positive number to trend-positive', () => {
    expect(trendClass(1)).toBe('trend-positive');
    expect(trendClass(0.01)).toBe('trend-positive');
    expect(trendClass(3280)).toBe('trend-positive');
  });

  it('maps a negative number to trend-negative', () => {
    expect(trendClass(-1)).toBe('trend-negative');
    expect(trendClass(-0.01)).toBe('trend-negative');
  });

  it('maps zero to trend-neutral', () => {
    expect(trendClass(0)).toBe('trend-neutral');
    expect(trendClass(-0)).toBe('trend-neutral');
  });

  it('classifies an exact gp amount by its sign', () => {
    expect(trendClass(999999998000000001n)).toBe('trend-positive');
    expect(trendClass(0n)).toBe('trend-neutral');
    expect(trendClass(-2500000n)).toBe('trend-negative');
  });

  it('maps a missing or broken value to trend-neutral, never a trend', () => {
    expect(trendClass(null)).toBe('trend-neutral');
    expect(trendClass(undefined)).toBe('trend-neutral');
    expect(trendClass(NaN)).toBe('trend-neutral');
    expect(trendClass(Infinity)).toBe('trend-neutral');
    expect(trendClass(-Infinity)).toBe('trend-neutral');
    expect(trendClass('100')).toBe('trend-neutral');
  });
});
