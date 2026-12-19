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

// The exact curve above the wiki table, computed with BigInt integer
// arithmetic only, never by calling the module. Each term of the running
// sum is floor(l + 300 * 2^(l/7)) with l = level - 1, and that equals
// l + iroot7(300^7 * 2^l): (300 * 2^(l/7))^7 = 300^7 * 2^l, the 7th power
// is strictly increasing on the positives, so the integer 7th root of
// 300^7 * 2^l is exactly floor(300 * 2^(l/7)). The root below is a binary
// search, written separately from the module's Newton iteration, so the
// two cannot share a bug.
function independentSeventhRoot(x) {
  if (x < 2n) return x;
  let hi = 2n;
  while (hi ** 7n <= x) hi *= 2n; // hi^7 > x and (hi / 2)^7 <= x
  let lo = hi / 2n; // lo^7 <= x < hi^7
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (mid ** 7n <= x) lo = mid;
    else hi = mid;
  }
  return lo; // lo^7 <= x < (lo + 1)^7
}

// EXACT_XP[level] for levels 1..306 (306 so the level beyond MAX_LEVEL is
// available to prove the range boundary): the running BigInt sum of the
// exact terms, divided by 4 once at the end, exactly as the module does.
const EXACT_XP = (function () {
  const table = [0n, 0n];
  let sum = 0n;
  let power = 300n ** 7n; // 300^7 * 2^l, doubled for each term
  for (let level = 2; level <= 306; level++) {
    power *= 2n;
    sum += BigInt(level - 1) + independentSeventhRoot(power);
    table.push(sum / 4n);
  }
  return table;
})();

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

    it('matches an independently computed exact curve for levels 121-304', () => {
      const mismatches = [];
      for (let level = 121; level <= MAX_LEVEL; level++) {
        if (xpForLevel(level) !== Number(EXACT_XP[level])) {
          mismatches.push({
            level,
            module: xpForLevel(level),
            exact: Number(EXACT_XP[level])
          });
        }
      }
      expect(mismatches).toEqual([]);
    });

    it('pins exact values above level 120, including 268, 280, 300 and 304', () => {
      // Every literal here except 280 appears in the review of #304's
      // published exact values; 280 comes from the independent method above
      // and was already correct in #304 (it is not in its mismatch list).
      expect(xpForLevel(126)).toBe(188884740);
      expect(xpForLevel(200)).toBe(287416243706);
      expect(xpForLevel(250)).toBe(40618656793231);
      expect(xpForLevel(267)).toBe(218674631980491);
      expect(xpForLevel(268)).toBe(241436368075368);
      expect(xpForLevel(280)).toBe(792235155815484);
      expect(xpForLevel(300)).toBe(5740369026216698);
      expect(xpForLevel(303)).toBe(7725963778162498);
      expect(xpForLevel(304)).toBe(8530155590491893);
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

    it('documents MAX_LEVEL as the last level whose XP fits a safe integer', () => {
      // The exact curve puts xp(304) at 8,530,155,590,491,893 (inside
      // Number.MAX_SAFE_INTEGER) and xp(305) beyond it, so 304 is the last
      // level the module can answer for.
      expect(MAX_LEVEL).toBe(304);
      expect(EXACT_XP[304] <= BigInt(MAX_XP)).toBe(true);
      expect(EXACT_XP[305] > BigInt(MAX_XP)).toBe(true);
      expect(Number(EXACT_XP[305])).toBe(9418055337467110);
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

    it('is the inverse of xpForLevel at every level boundary above the wiki table', () => {
      // The inputs are the independently computed exact boundaries, so a
      // table value even 1 XP off maps the true start of a level to the
      // level below it (the knock-on the review of #304 found).
      for (let level = 121; level <= MAX_LEVEL; level++) {
        expect(levelForXp(Number(EXACT_XP[level]))).toBe(level);
        expect(levelForXp(Number(EXACT_XP[level]) - 1)).toBe(level - 1);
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

    it('targets the exact requirements of levels above 120', () => {
      expect(xpBetween(0, { level: 121 })).toBe(Number(EXACT_XP[121]));
      expect(xpBetween(0, { level: 268 })).toBe(241436368075368);
      expect(xpBetween(0, { level: 304 })).toBe(8530155590491893);
      expect(xpBetween(Number(EXACT_XP[300]), { level: 304 })).toBe(
        Number(EXACT_XP[304] - EXACT_XP[300])
      );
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
