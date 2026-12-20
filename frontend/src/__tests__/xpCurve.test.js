import { describe, it, expect } from 'vitest';
import XpCurve from '../../../shared/xpCurve.js';

const { levelForXp, xpForLevel, xpBetween } = XpCurve;

// The frontend loads the same shared module the backend does: this test pins
// that the UMD file resolves through Vite and still returns the wiki's numbers.
describe('xpCurve (frontend import)', () => {
  it('loads from shared/ and reproduces the wiki checkpoints', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(50)).toBe(101333);
    expect(xpForLevel(70)).toBe(737627);
    expect(xpForLevel(99)).toBe(13034431);
    expect(xpForLevel(120)).toBe(104273167);
  });

  it('maps XP back to a level and measures the exact remainder', () => {
    expect(levelForXp(13034431)).toBe(99);
    expect(levelForXp(13034430)).toBe(98);
    expect(xpBetween(10000000, { level: 99 })).toBe(3034431);
    expect(xpBetween(11805729, { level: 99 })).toBe(1228702);
  });
});
