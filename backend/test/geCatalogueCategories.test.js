const geCatalogueCategories = require('../src/data/geCatalogueCategories');

// The wiki-documented GE category constants are one shared list: routes/market.js
// serves it as the curated tables and services/geCatalogue.js walks it to
// harvest the catalogue. It ships frozen so a consumer's accidental mutation
// cannot reshape the taxonomy mid-process (#535).

describe('geCatalogueCategories', () => {
  it('is a frozen list of frozen entries', () => {
    expect(Object.isFrozen(geCatalogueCategories)).toBe(true);
    expect(geCatalogueCategories).toHaveLength(51);
    for (const category of geCatalogueCategories) {
      expect(Object.isFrozen(category)).toBe(true);
    }
  });

  it('answers the same taxonomy after a mutation attempt', () => {
    const before = geCatalogueCategories.map((category) => ({ ...category }));
    try {
      geCatalogueCategories[0].name = 'Renamed';
      geCatalogueCategories[0].id = 999;
      geCatalogueCategories.push({ id: 51, name: 'Extra' });
    } catch {
      // A strict-mode caller throws on a frozen write; a sloppy one silently
      // ignores it. Either is fine: the list must come back unchanged.
    }
    expect(geCatalogueCategories.map((category) => ({ ...category }))).toEqual(before);
    expect(geCatalogueCategories).toHaveLength(51);
  });
});
