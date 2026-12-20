// The RuneScape Wiki's Farming yield formulation, transcribed in
// src/services/farmingYield.js, pinned to the page's own numbers:
// the worked example from the Farming page ("Full formulation", read
// 2026-12-20), the harvest-lives grid, the low/high pair bonus table and
// the outfit save table, plus the edge behaviour the formulation implies.
const {
  COMPOST_LIVES_BONUS,
  PLANT_POWER_LIVES_BONUS,
  OUTFIT_SAVE_PCT,
  harvestLives,
  lowHighBonusPct,
  statRoll,
  chanceToSave,
  expectedYieldExact,
  expectedYield,
  expectedYieldFor
} = require('../src/services/farmingYield');

// The page's worked example: farming level 50, potatoes (low/high pair
// 101/180), a supercomposted patch (5 lives). Without boosts the stat roll
// is 140 and the expected yield 1280/115; with magic secateurs the pair
// becomes ⌊101 × 1.1⌋ = 111 and ⌊180 × 1.1⌋ = 198, the stat roll 154 and
// the expected yield 1280/101.
const EXAMPLE = { low: 101, high: 180, level: 50, compost: 'supercompost' };

describe('farmingYield tables (as shipped constants)', () => {
  it('carries the harvest lives compost bonuses (+1/+2/+3)', () => {
    expect(COMPOST_LIVES_BONUS).toEqual({ none: 0, compost: 1, supercompost: 2, ultracompost: 3 });
  });

  it('carries the plant power life bonuses for 1/2/4/7/10 seeds', () => {
    expect(PLANT_POWER_LIVES_BONUS).toEqual({ 1: 0, 2: 2, 4: 5, 7: 9, 10: 12 });
  });

  it('carries the outfit save chances (crop farmer 5%, master farmer 10%)', () => {
    expect(OUTFIT_SAVE_PCT).toEqual({ none: 0, crop: 5, master: 10 });
  });
});

describe('harvestLives', () => {
  // §4.3's table, cell for cell: compost rows × seed-count columns.
  const GRID = {
    none: [3, 5, 8, 12, 15],
    compost: [4, 6, 9, 13, 16],
    supercompost: [5, 7, 10, 14, 17],
    ultracompost: [6, 8, 11, 15, 18]
  };
  const SEED_COUNTS = [1, 2, 4, 7, 10];

  it('reproduces the page’s harvest lives grid cell for cell', () => {
    for (const [compost, row] of Object.entries(GRID)) {
      SEED_COUNTS.forEach((seeds, column) => {
        expect(harvestLives({ compost, seedsPlanted: seeds })).toBe(row[column]);
      });
    }
  });

  it('adds the same bonuses on top of a seed’s own base lives', () => {
    // The lives base is the seed's own (the standard lives crops carry 3);
    // a row with a different base shifts the whole grid.
    expect(harvestLives({ compost: 'ultracompost', seedsPlanted: 10, baseLives: 4 })).toBe(19);
    expect(harvestLives({ compost: 'none', seedsPlanted: 1, baseLives: 3 })).toBe(3);
  });

  it('answers null for compost, seed counts or bases it does not know', () => {
    expect(harvestLives({ compost: 'magic compost' })).toBeNull();
    expect(harvestLives({ seedsPlanted: 3 })).toBeNull();
    expect(harvestLives({ baseLives: 2.5 })).toBeNull();
    expect(harvestLives({ baseLives: -1 })).toBeNull();
  });
});

describe('lowHighBonusPct', () => {
  // §4.4.1's table, row by row (low/high, in percentage points).
  it('reproduces the page’s bonus table', () => {
    expect(lowHighBonusPct()).toEqual({ lowPct: 0, highPct: 0 });
    expect(lowHighBonusPct({ amulet: true })).toEqual({ lowPct: 0, highPct: 8 });
    expect(lowHighBonusPct({ amulet: true, ringOfWhispers: true })).toEqual({
      lowPct: 0,
      highPct: 9
    });
    expect(lowHighBonusPct({ secateurs: true })).toEqual({ lowPct: 10, highPct: 10 });
    expect(lowHighBonusPct({ secateurs: true, ringOfWhispers: true })).toEqual({
      lowPct: 11,
      highPct: 11
    });
  });

  it('never stacks the amulet with the secateurs (largest wins)', () => {
    expect(lowHighBonusPct({ secateurs: true, amulet: true })).toEqual({
      lowPct: 10,
      highPct: 10
    });
    expect(lowHighBonusPct({ secateurs: true, amulet: true, ringOfWhispers: true })).toEqual({
      lowPct: 11,
      highPct: 11
    });
  });

  it('answers null for a non-boolean flag', () => {
    expect(lowHighBonusPct({ secateurs: 'yes' })).toBeNull();
  });
});

describe('statRoll', () => {
  it('gives the worked example’s stat roll of 140', () => {
    expect(statRoll({ low: 101, high: 180, level: 50 })).toBe(140);
  });

  it('applies pair bonuses floored per value (101→111, 180→198 with secateurs)', () => {
    expect(statRoll({ low: 101, high: 180, level: 50, lowPct: 10, highPct: 10 })).toBe(154);
    // The same 111/198 pair supplied directly lands on the same roll.
    expect(statRoll({ low: 111, high: 198, level: 50 })).toBe(154);
  });

  it('floors each /98 term individually, as the wiki’s calculator does', () => {
    // 99 at level 50: ⌊99·49/98⌋ + ⌊99·49/98⌋ = 49 + 49 = 98, while
    // flooring the sum would answer 99 — the two readings differ here, and
    // the wiki's jagex_interpolate floors the terms.
    expect(statRoll({ low: 99, high: 99, level: 50 })).toBe(98);
  });

  it('caps the level at 99 (level 120 rolls like 99)', () => {
    expect(statRoll({ low: 101, high: 180, level: 99 })).toBe(180);
    expect(statRoll({ low: 101, high: 180, level: 120 })).toBe(180);
    expect(statRoll({ low: 101, high: 180, level: 99, lowPct: 10, highPct: 10 })).toBe(198);
  });

  it('at level 1 the roll is the (floored) low value', () => {
    expect(statRoll({ low: 101, high: 180, level: 1 })).toBe(101);
  });

  it('answers null for junk inputs', () => {
    expect(statRoll({ low: 101, high: 180, level: 0 })).toBeNull();
    expect(statRoll({ low: 101, high: 180, level: '50' })).toBeNull();
    expect(statRoll({ low: 101.5, high: 180, level: 50 })).toBeNull();
    expect(statRoll({ low: 101, high: -180, level: 50 })).toBeNull();
    expect(statRoll({ low: 101, high: 180, level: 50, lowPct: '10' })).toBeNull();
    expect(statRoll({ low: 101, high: 180, level: 50, highPct: 10.5 })).toBeNull();
    expect(statRoll()).toBeNull();
  });
});

describe('chanceToSave', () => {
  it('is (statRoll + 1)/256 — 141/256 for the worked example', () => {
    expect(chanceToSave(140)).toBe(141 / 256);
    expect(chanceToSave(154)).toBe(155 / 256);
  });

  it('answers null for junk', () => {
    expect(chanceToSave('140')).toBeNull();
    expect(chanceToSave(-1)).toBeNull();
    expect(chanceToSave(1.5)).toBeNull();
  });
});

describe('expectedYieldExact', () => {
  it('pins the worked example: the page quotes 1280/115, reduced to 256/23', () => {
    // The page quotes the yield as 1280/115 (its lives·256 form); the exact
    // fraction this module answers is the same number, fully reduced.
    expect(expectedYieldExact({ lives: 5, statRoll: 140 })).toEqual({
      numerator: 256,
      denominator: 23
    });
    expect(expectedYield({ lives: 5, statRoll: 140 })).toBe(1280 / 115);
  });

  it('pins the worked example with secateurs: the page quotes 1280/101', () => {
    // Already coprime, so the fraction is exactly the page's quoted form.
    expect(expectedYieldExact({ lives: 5, statRoll: 154 })).toEqual({
      numerator: 1280,
      denominator: 101
    });
  });

  it('folds the outfit save in as the formulation’s p_outfit, reduced', () => {
    // 256·(100·5 − 5) / (115 × 95) = 126720/10925 = 25344/2185
    expect(expectedYieldExact({ lives: 5, statRoll: 140, outfitSavePct: 5 })).toEqual({
      numerator: 25344,
      denominator: 2185
    });
    // 256·(100·5 − 10) / (115 × 90) = 125440/10350 = 12544/1035
    expect(expectedYieldExact({ lives: 5, statRoll: 140, outfitSavePct: 10 })).toEqual({
      numerator: 12544,
      denominator: 1035
    });
  });

  it('answers null for a stat roll of 255 or more (chance to save 1)', () => {
    expect(expectedYieldExact({ lives: 5, statRoll: 255 })).toBeNull();
    expect(expectedYieldExact({ lives: 5, statRoll: 300 })).toBeNull();
  });

  it('answers null for junk', () => {
    expect(expectedYieldExact({ lives: 0, statRoll: 140 })).toBeNull();
    expect(expectedYieldExact({ lives: 5, statRoll: 1.5 })).toBeNull();
    expect(expectedYieldExact({ lives: 5, statRoll: 140, outfitSavePct: 200 })).toBeNull();
    expect(expectedYieldExact()).toBeNull();
  });
});

describe('expectedYield', () => {
  it('divides the exact fraction: 1280/115 and 1280/101 for the example', () => {
    expect(expectedYield({ lives: 5, statRoll: 140 })).toBe(1280 / 115);
    expect(expectedYield({ lives: 5, statRoll: 154 })).toBe(1280 / 101);
  });

  it('answers Infinity, not a number folded down, when no life is ever lost', () => {
    expect(expectedYield({ lives: 5, statRoll: 255 })).toBe(Infinity);
  });

  it('keeps invalid inputs null so no answer differs from no limit', () => {
    expect(expectedYield({ lives: 0, statRoll: 140 })).toBeNull();
    expect(expectedYield({ lives: 5, statRoll: '140' })).toBeNull();
    expect(expectedYield()).toBeNull();
  });
});

describe('expectedYieldFor (the whole formulation in one call)', () => {
  it('reproduces the page’s worked example to the digit, without boosts', () => {
    expect(expectedYieldFor(EXAMPLE)).toEqual({
      lives: 5,
      statRoll: 140,
      chanceToSave: 141 / 256,
      expectedYield: 1280 / 115,
      expectedYieldExact: { numerator: 256, denominator: 23 },
      unbounded: false
    });
  });

  it('reproduces the worked example with magic secateurs to the digit', () => {
    expect(expectedYieldFor({ ...EXAMPLE, secateurs: true })).toEqual({
      lives: 5,
      statRoll: 154,
      chanceToSave: 155 / 256,
      expectedYield: 1280 / 101,
      expectedYieldExact: { numerator: 1280, denominator: 101 },
      unbounded: false
    });
  });

  it('composes every table at once (plant power, amulet with ring, master farmer)', () => {
    // 7 seeds: 3 + 9 = 12 base lives, +3 ultracompost = 15 lives.
    // Amulet + ring: high +9% only → ⌊180·109/100⌋ = 196.
    // Level 99: roll = 0 + ⌊196·98/98⌋ = 196. Master farmer saves 10%.
    const answer = expectedYieldFor({
      low: 101,
      high: 180,
      level: 99,
      compost: 'ultracompost',
      seedsPlanted: 7,
      amulet: true,
      ringOfWhispers: true,
      outfit: 'master'
    });
    expect(answer.lives).toBe(15);
    expect(answer.statRoll).toBe(196);
    // 256·(1500 − 10) / (59 × 90) = 381440/5310 = 38144/531
    expect(answer.expectedYieldExact).toEqual({ numerator: 38144, denominator: 531 });
  });

  it('answers unbounded when the chance to save reaches 1', () => {
    const answer = expectedYieldFor({ low: 0, high: 255, level: 99 });
    expect(answer.unbounded).toBe(true);
    expect(answer.expectedYield).toBe(Infinity);
    expect(answer.expectedYieldExact).toBeNull();
  });

  it('answers null for a predetermined-yield crop (no base lives)', () => {
    // The formulation covers harvest-lives crops; a seed whose own base is
    // 0 lives is the wiki's own calculator branching away from it.
    expect(expectedYieldFor({ ...EXAMPLE, baseLives: 0 })).toBeNull();
  });

  it('guards a positional null options object (never throws on null.x)', () => {
    expect(expectedYieldFor(null)).toBeNull();
  });

  it('answers null for outfits, composts, seed counts or levels it does not know', () => {
    expect(expectedYieldFor({ ...EXAMPLE, outfit: 'tree' })).toBeNull();
    expect(expectedYieldFor({ ...EXAMPLE, compost: 'broadcast' })).toBeNull();
    expect(expectedYieldFor({ ...EXAMPLE, seedsPlanted: 5 })).toBeNull();
    expect(expectedYieldFor({ ...EXAMPLE, level: 0 })).toBeNull();
    expect(expectedYieldFor({ ...EXAMPLE, secateurs: 'equipped' })).toBeNull();
  });
});
