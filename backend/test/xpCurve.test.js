'use strict';

const {
  levelForXp,
  xpForLevel,
  xpBetween,
  MAX_LEVEL,
  MAX_XP
} = require('../../shared/xpCurve');

// The RuneScape Wiki's published experience table, levels 1-120, as a fixed
// record: index 0 is level 1. It is never fetched from the wiki here. Level 99
// is 13,034,431 XP and the entries above it are the virtual levels.
const WIKI_XP = [
  // 1-10
  0, 83, 174, 276, 388, 512, 650, 801, 969, 1154,
  // 11-20
  1358, 1584, 1833, 2107, 2411, 2746, 3115, 3523, 3973, 4470,
  // 21-30
  5018, 5624, 6291, 7028, 7842, 8740, 9730, 10824, 12031, 13363,
  // 31-40
  14833, 16456, 18247, 20224, 22406, 24815, 27473, 30408, 33648, 37224,
  // 41-50
  41171, 45529, 50339, 55649, 61512, 67983, 75127, 83014, 91721, 101333,
  // 51-60
  111945, 123660, 136594, 150872, 166636, 184040, 203254, 224466, 247886, 273742,
  // 61-70
  302288, 333804, 368599, 407015, 449428, 496254, 547953, 605032, 668051, 737627,
  // 71-80
  814445, 899257, 992895, 1096278, 1210421, 1336443, 1475581, 1629200, 1798808, 1986068,
  // 81-90
  2192818, 2421087, 2673114, 2951373, 3258594, 3597792, 3972294, 4385776, 4842295, 5346332,
  // 91-100
  5902831, 6517253, 7195629, 7944614, 8771558, 9684577, 10692629, 11805606, 13034431, 14391160,
  // 101-110
  15889109, 17542976, 19368992, 21385073, 23611006, 26068632, 28782069, 31777943, 35085654, 38737661,
  // 111-120
  42769801, 47221641, 52136869, 57563718, 63555443, 70170840, 77474828, 85539082, 94442737, 104273167
];

describe('xpCurve', () => {
  describe('xpForLevel', () => {
    it('is 0 XP at level 1', () => {
      expect(xpForLevel(1)).toBe(0);
    });

    it('reproduces the wiki table exactly for levels 1-120', () => {
      WIKI_XP.forEach((xp, index) => {
        expect(xpForLevel(index + 1)).toBe(xp);
      });
    });

    it('pins the documented checkpoints', () => {
      expect(xpForLevel(2)).toBe(83);
      expect(xpForLevel(10)).toBe(1154);
      expect(xpForLevel(50)).toBe(101333);
      expect(xpForLevel(70)).toBe(737627);
      expect(xpForLevel(92)).toBe(6517253);
      expect(xpForLevel(99)).toBe(13034431);
      // Virtual levels above 99 continue the same curve.
      expect(xpForLevel(100)).toBe(14391160);
      expect(xpForLevel(120)).toBe(104273167);
    });

    it('strictly increases and stays a whole number', () => {
      for (let level = 2; level <= 120; level++) {
        expect(xpForLevel(level)).toBeGreaterThan(xpForLevel(level - 1));
        expect(Number.isInteger(xpForLevel(level))).toBe(true);
      }
    });

    it('covers exactly the levels whose requirement fits a safe integer', () => {
      expect(xpForLevel(MAX_LEVEL)).toBeLessThanOrEqual(MAX_XP);
      expect(() => xpForLevel(MAX_LEVEL + 1)).toThrow(RangeError);
    });

    it('rejects levels outside 1..MAX_LEVEL', () => {
      expect(() => xpForLevel(0)).toThrow(RangeError);
      expect(() => xpForLevel(-1)).toThrow(RangeError);
      expect(() => xpForLevel(2.5)).toThrow(TypeError);
      expect(() => xpForLevel('99')).toThrow(TypeError);
    });
  });

  describe('levelForXp', () => {
    it('starts at level 1', () => {
      expect(levelForXp(0)).toBe(1);
      expect(levelForXp(82)).toBe(1);
      expect(levelForXp(83)).toBe(2);
    });

    it('is the inverse of xpForLevel at every level boundary', () => {
      for (let level = 1; level <= 120; level++) {
        expect(levelForXp(xpForLevel(level))).toBe(level);
        if (level > 1) {
          expect(levelForXp(xpForLevel(level) - 1)).toBe(level - 1);
        }
      }
    });

    it('keeps the level partway through it', () => {
      expect(levelForXp(13034430)).toBe(98);
      expect(levelForXp(13034431)).toBe(99);
      expect(levelForXp(13034432)).toBe(99);
      expect(levelForXp(104273167)).toBe(120);
    });

    it('reaches MAX_LEVEL at MAX_XP', () => {
      expect(levelForXp(MAX_XP)).toBe(MAX_LEVEL);
    });

    it('rejects XP outside 0..MAX_XP', () => {
      expect(() => levelForXp(-1)).toThrow(RangeError);
      expect(() => levelForXp(MAX_XP + 1)).toThrow(RangeError);
      expect(() => levelForXp(1.5)).toThrow(TypeError);
      expect(() => levelForXp('0')).toThrow(TypeError);
    });
  });

  describe('xpBetween', () => {
    it('is the exact difference between two XP totals', () => {
      expect(xpBetween(1000000, 2000000)).toBe(1000000);
      expect(xpBetween(2000000, 1000000)).toBe(-1000000);
      expect(xpBetween(0, 0)).toBe(0);
    });

    it('targets a level with { level }', () => {
      expect(xpBetween(0, { level: 1 })).toBe(0);
      expect(xpBetween(0, { level: 99 })).toBe(13034431);
      expect(xpBetween(10000000, { level: 99 })).toBe(3034431);
      expect(xpBetween(0, { level: 120 })).toBe(104273167);
    });

    it('keeps the exact remainder partway through a level', () => {
      // Level 98 starts at 11,805,606 XP; 123 XP into it, level 99 needs...
      expect(xpForLevel(98) + 123).toBe(11805729);
      expect(xpBetween(xpForLevel(98) + 123, { level: 99 })).toBe(1228702);
      expect(xpBetween(11805729, 13034431)).toBe(1228702);
    });

    it('is 0 at the target and signed past it', () => {
      expect(xpBetween(13034431, { level: 99 })).toBe(0);
      expect(xpBetween(13034432, { level: 99 })).toBe(-1);
    });

    it('rejects invalid points and targets', () => {
      expect(() => xpBetween(-1, 0)).toThrow(RangeError);
      expect(() => xpBetween(0, -1)).toThrow(RangeError);
      expect(() => xpBetween(0, { level: 0 })).toThrow(RangeError);
      expect(() => xpBetween(0, {})).toThrow(TypeError);
      expect(() => xpBetween(0, null)).toThrow(TypeError);
    });
  });
});
