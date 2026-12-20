const chances = require('../src/services/disassemblyChances');

// The data file transcribes Module:Disassembly material calculator/data (read
// 2026-12-20). The derived numbers are pinned to the wiki's own arithmetic,
// and — the strong cross-check — to the mastermod values the harvested
// bucket rows state per item (services/disassemblyHarvest stores it in
// raw_json), which the wiki module computed from this same table:
//   runes      (Air rune):             0.9959183673469387
//   default    (Manual, Iban's staff): 0.997979797979798
//   food       (Cabbage):              0.9938144329896907
//   jewellery  (Onyx amulet):          0.9894736842105263

describe('disassembly chances data file', () => {
  it('carries its wiki attribution', () => {
    expect(chances.DATA.sourceUrl).toBe(
      'https://runescape.wiki/w/Module:Disassembly_material_calculator/data'
    );
    expect(chances.DATA.raritySourceUrl).toBe(
      'https://runescape.wiki/w/Module:Disassemble/matinfo'
    );
    expect(chances.DATA.accessed).toBe('2026-12-20');
    expect(chances.DATA.attribution).toBe('Data from the RuneScape Wiki');
  });

  it('knows every material its categories use', () => {
    for (const category of chances.categoryNames()) {
      for (const material of Object.keys(chances.materialWeights(category))) {
        expect(chances.DATA.materialRarity[material]).toBeDefined();
      }
    }
  });

  it('records matinfo Lua semantics: refined is rare (last assignment wins)', () => {
    expect(chances.DATA.materialRarity.refined).toBe('rare');
    expect(chances.DATA.materialRarity.simple).toBe('common');
    expect(chances.DATA.materialRarity.powerful).toBe('uncommon');
  });

  it('has positive weights and finite derived numbers for every category', () => {
    expect(chances.categoryNames().length).toBeGreaterThanOrEqual(70);
    for (const category of chances.categoryNames()) {
      const weights = chances.materialWeights(category);
      expect(Object.keys(weights).length).toBeGreaterThan(0);
      for (const weight of Object.values(weights)) {
        expect(Number.isFinite(weight)).toBe(true);
        expect(weight).toBeGreaterThan(0);
      }
      expect(chances.totalFor(category)).toBeGreaterThan(0);
      expect(chances.masterModifierFor(category)).toBeGreaterThan(0);
    }
  });
});

describe('the wiki module\'s derivation', () => {
  it('sums each category\'s weights for its total', () => {
    expect(chances.totalFor('runes')).toBe(100);
    expect(chances.totalFor('charms')).toBe(1);
    // The module's own exceptions are kept as-is, not normalized to 100.
    expect(chances.totalFor('crystal tool')).toBe(150);
    expect(chances.totalFor('gizmo')).toBe(245);
  });

  it('reproduces the master modifier the bucket rows state per item', () => {
    // Pinned bit-for-bit against the wiki's own stated values (see header).
    expect(chances.masterModifierFor('runes')).toBe(0.9959183673469387);
    expect(chances.masterModifierFor('default')).toBe(0.997979797979798);
    expect(chances.masterModifierFor('food')).toBe(0.9938144329896907);
    expect(chances.masterModifierFor('jewellery')).toBe(0.9894736842105263);
  });

  it('gives a one-kind category modifier 1', () => {
    expect(chances.masterModifierFor('charms')).toBe(1);
    expect(chances.masterModifierFor('ores')).toBe(1);
    expect(chances.masterModifierFor('spider eye')).toBe(1);
  });

  it('derives the crystal tool modifier exactly (150 total, 50 non-common)', () => {
    // (150 − 50×1.2) / 100 = 0.9
    expect(chances.masterModifierFor('crystal tool')).toBe(0.9);
  });

  it('scales a material share against its category total', () => {
    expect(chances.chanceFor('runes', 'magic')).toBe(0.85);
    expect(chances.chanceFor('crystal tool', 'crystal')).toBeCloseTo(70 / 150, 15);
    expect(chances.chanceFor('runes', 'nope')).toBeNull();
    expect(chances.chanceFor('nope', 'magic')).toBeNull();
  });

  it('answers null for categories the wiki does not list', () => {
    // The bucket carries item categories (like the Warpriest tiers' hybrid
    // boots) the chance table does not list; those rows resolve through
    // their own raw_json weights, not this table.
    expect(chances.hasCategory('hybrid boots')).toBe(false);
    expect(chances.totalFor('hybrid boots')).toBeNull();
    expect(chances.masterModifierFor('hybrid boots')).toBeNull();
    expect(chances.hasCategory('runes')).toBe(true);
  });

  it('classifies rarity exactly as the module\'s common check does', () => {
    expect(chances.isCommon('simple')).toBe(true);
    expect(chances.isCommon('magic')).toBe(true);
    expect(chances.isCommon('powerful')).toBe(false);
    expect(chances.isCommon('refined')).toBe(false);
    expect(chances.isCommon('material-not-in-matinfo')).toBe(false);
  });
});
