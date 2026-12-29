const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const cost = require('../src/services/disassemblyCost');

// Live-shaped junk array from the bucket for Black dagger (item level 25):
// the base chance at the item's own level, then one entry per junk-reduction
// research tier (Module:Disassembly material calculator).
const BLACK_DAGGER_JUNK = [72.5, 71.775, 70.325, 68.875, 67.425, 65.975, 63.8, 62.35, 60.175, 58];

describe('junkChance (the wiki\'s junk(lv) formula)', () => {
  it('is 100 - 1.1 x level below 75', () => {
    expect(cost.junkChance(1)).toBe(98.9);
    expect(cost.junkChance(25)).toBe(72.5);
    expect(cost.junkChance(74)).toBeCloseTo(100 - 1.1 * 74, 10);
  });

  it('reads the 75-and-above table entry by entry', () => {
    expect(cost.junkChance(75)).toBe(4.2);
    expect(cost.junkChance(80)).toBe(2.3);
    expect(cost.junkChance(89)).toBe(0.3);
    for (const [level, value] of Object.entries(cost.JUNK_PAST_75)) {
      expect(cost.junkChance(Number(level))).toBe(value);
    }
  });

  it('is 0 from level 90 up', () => {
    expect(cost.junkChance(90)).toBe(0);
    expect(cost.junkChance(99)).toBe(0);
    expect(cost.junkChance(120)).toBe(0);
  });

  it('is 0 for augmented items at any level', () => {
    expect(cost.junkChance(1, true)).toBe(0);
    expect(cost.junkChance(25, true)).toBe(0);
  });

  it('treats a non-numeric level as 1', () => {
    expect(cost.junkChance(undefined)).toBe(98.9);
    expect(cost.junkChance('nope')).toBe(98.9);
  });
});

describe('junkTier and junkAtLevel (the row\'s own table)', () => {
  it('unlocks one tier per research threshold reached', () => {
    expect(cost.JUNK_RESEARCH_TIERS).toEqual([34, 49, 64, 69, 78, 83, 91, 95, 105]);
    expect(cost.junkTier(1)).toBe(0);
    expect(cost.junkTier(33)).toBe(0);
    expect(cost.junkTier(34)).toBe(1);
    expect(cost.junkTier(48)).toBe(1);
    expect(cost.junkTier(49)).toBe(2);
    expect(cost.junkTier(63)).toBe(2);
    expect(cost.junkTier(64)).toBe(3);
    expect(cost.junkTier(69)).toBe(4);
    expect(cost.junkTier(78)).toBe(5);
    expect(cost.junkTier(83)).toBe(6);
    expect(cost.junkTier(91)).toBe(7);
    expect(cost.junkTier(95)).toBe(8);
    expect(cost.junkTier(105)).toBe(9);
    expect(cost.junkTier(120)).toBe(9);
  });

  it('answers tier 0, the wiki\'s base numbers, with no research', () => {
    expect(cost.junkAtLevel(BLACK_DAGGER_JUNK, 1)).toBe(72.5);
    expect(cost.junkAtLevel(BLACK_DAGGER_JUNK, 33)).toBe(72.5);
  });

  it('selects the row\'s entry for the player\'s level', () => {
    expect(cost.junkAtLevel(BLACK_DAGGER_JUNK, 34)).toBe(71.775);
    expect(cost.junkAtLevel(BLACK_DAGGER_JUNK, 99)).toBe(60.175);
    expect(cost.junkAtLevel(BLACK_DAGGER_JUNK, 105)).toBe(58);
    // Beyond the table's last tier: the last entry, never undefined.
    expect(cost.junkAtLevel(BLACK_DAGGER_JUNK, 120)).toBe(58);
  });

  it('is 0 for augmented items whatever the table says', () => {
    expect(cost.junkAtLevel(BLACK_DAGGER_JUNK, 99, { augmented: true })).toBe(0);
  });

  it('falls back to the ITEM\'s level when the row has no table', () => {
    // The regression: the player's level must never feed the per-item formula.
    expect(cost.junkAtLevel(null, 99, { itemLevel: 25 })).toBe(72.5);
    expect(cost.junkAtLevel([], 90, { itemLevel: 1 })).toBe(98.9);
  });
});

describe('parseSpecialEntry', () => {
  it('reads the bucket\'s object shape, chance in percent', () => {
    const entry = cost.parseSpecialEntry(
      { 'Knightly components': { chance: 100, quantity: 1 } },
      'Knightly components'
    );
    expect(entry).toEqual({ quantity: 1, numerator: 100, denominator: 100, fraction: 1 });
    expect(cost.parseSpecialEntry(
      { 'Knightly components': { chance: 50, quantity: 2 } },
      'Knightly'
    )).toEqual({ quantity: 2, numerator: 50, denominator: 100, fraction: 0.5 });
  });

  it('answers null for an object with no matching component', () => {
    expect(cost.parseSpecialEntry({ 'Knightly components': { chance: 100 } }, 'Precise components')).toBeNull();
    expect(cost.parseSpecialEntry({}, 'Knightly components')).toBeNull();
  });

  it('keeps an object entry with no chance as an unknown fraction', () => {
    expect(cost.parseSpecialEntry({ 'Knightly components': { quantity: 3 } }, 'Knightly components'))
      .toEqual({ quantity: 3, numerator: null, denominator: null, fraction: null });
  });

  it('still parses the template string shape', () => {
    expect(cost.parseSpecialEntry('Enhancing components [2] {1/8}', 'Enhancing components'))
      .toEqual({ quantity: 2, numerator: 1, denominator: 8, fraction: 0.125 });
    expect(cost.parseSpecialEntry('Knightly components {25}', 'Knightly components'))
      .toEqual({ quantity: 1, numerator: 1, denominator: 4, fraction: 0.25 });
    expect(cost.parseSpecialEntry('Knightly[1]', 'Knightly components'))
      .toEqual({ quantity: 1, numerator: null, denominator: null, fraction: null });
  });
});

describe('masterModifiedChance', () => {
  it('applies the rare/uncommon/ancient +20% and caps at 1', () => {
    expect(cost.masterModifiedChance(0.5, { isRareUncommonAncient: true })).toBeCloseTo(0.6, 12);
    expect(cost.masterModifiedChance(0.9, { isRareUncommonAncient: true })).toBe(1);
  });

  it('uses the master modifier for common materials, else leaves it alone', () => {
    expect(cost.masterModifiedChance(0.5, { masterModifier: 0.8 })).toBeCloseTo(0.4, 12);
    expect(cost.masterModifiedChance(0.5, {})).toBe(0.5);
    expect(cost.masterModifiedChance(0.5)).toBe(0.5);
  });
});

describe('expectedMaterials, costPerMaterial and materialsPerHour', () => {
  it('folds junk out of the chance times quantity', () => {
    expect(cost.expectedMaterials({ junk: 72.5, chance: 0.35, quantity: 8 })).toBeCloseTo(0.77, 12);
    expect(cost.expectedMaterials({ chance: 1, quantity: 1 })).toBe(1);
  });

  it('guards cost per material', () => {
    expect(cost.costPerMaterial({ price: 240, itemQuantity: 1, expected: 0.77 }))
      .toBeCloseTo(311.68831168831167, 10);
    expect(cost.costPerMaterial({ price: 240, expected: 0.77 })).toBeCloseTo(311.68831168831167, 10);
    expect(cost.costPerMaterial({ price: null, expected: 0.77 })).toBeNull();
    expect(cost.costPerMaterial({ price: 240, expected: 0 })).toBeNull();
    expect(cost.costPerMaterial({ price: 240, expected: NaN })).toBeNull();
    expect(cost.costPerMaterial({})).toBeNull();
  });

  it('extrapolates 3000 disassemblies an hour', () => {
    expect(cost.materialsPerHour(0.77)).toBeCloseTo(2310, 10);
    expect(cost.materialsPerHour(1)).toBe(3000);
  });
});

describe('chanceForCategory', () => {
  it('reads the per-category table first', () => {
    expect(cost.chanceForCategory('dagger', 'base')).toBeCloseTo(0.35, 12);
  });

  it('resolves a compound category through its base form (the bucket\'s "dagger 6")', () => {
    // The bucket states compound categories for items whose material-roll
    // count differs from their category's own (Archaeology artefacts among
    // them); the wiki's own data module files each under its base category
    // and shares the chances.
    expect(cost.baseCategoryName('dagger 6')).toBe('dagger');
    expect(cost.baseCategoryName('magic 24')).toBe('magic');
    expect(cost.baseCategoryName('2h sword')).toBe('2h sword');
    expect(cost.chanceForCategory('dagger 6', 'base')).toBeCloseTo(0.35, 12);
    expect(cost.chanceForCategory('dagger 6', 'precise')).toBeCloseTo(0.03, 12);
    // The base form of "magic 24" is no category in the table: null without
    // a raw table, the profile's own weights with one.
    expect(cost.chanceForCategory('magic 24', 'cover')).toBeNull();
    expect(cost.chanceForCategory('magic 24', 'cover', {
      'Cover parts': 35,
      'Magic parts': 30
    })).toBeCloseTo(35 / 65, 12);
    // The base category's master modifier answers the same way.
    expect(cost.masterModifierForCategory('dagger 6')).toBeCloseTo(94 / 95, 12);
    expect(cost.masterModifierForCategory('magic 24', 0.99)).toBeCloseTo(0.99, 12);
  });

  it('falls back to raw_json.materials by display name', () => {
    expect(cost.chanceForCategory('unlisted-category', 'crafted', {
      'Crafted parts': 13,
      'Magic parts': 85
    })).toBeCloseTo(13 / 98, 12);
  });

  it('answers null when neither source knows the component', () => {
    expect(cost.chanceForCategory('unlisted-category', 'crafted', { 'Magic parts': 85 })).toBeNull();
    expect(cost.chanceForCategory('unlisted-category', 'crafted', null)).toBeNull();
    expect(cost.chanceForCategory('unlisted-category', 'crafted', { 'Crafted parts': 0 })).toBeNull();
  });
});

describe('isRareUncommonAncient', () => {
  it('is true only for the rare, uncommon and ancient components', () => {
    expect(cost.isRareUncommonAncient('powerful')).toBe(true); // uncommon
    expect(cost.isRareUncommonAncient('refined')).toBe(true); // rare
    expect(cost.isRareUncommonAncient('base')).toBe(false);
    expect(cost.isRareUncommonAncient('simple')).toBe(false);
    expect(cost.isRareUncommonAncient('not-a-material')).toBe(false);
  });
});
