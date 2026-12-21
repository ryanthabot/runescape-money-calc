const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const { pageSourceRevisionId } = require('../src/services/wikiHarvest');

// Issue #787: the page fingerprint is what a verified ledger entry records as
// its source state, so it must not depend on the machine's locale. The variant
// keys are sorted by code unit; under en-US collation 'a' sorts before 'B',
// while code units put 'B' (66) before 'a' (97).

describe('pageSourceRevisionId', () => {
  it('sorts variant keys by code unit, not locale collation', () => {
    const methods = [{ variant_key: 'a' }, { variant_key: 'B' }];
    // sha256('[{"variant_key":"B"},{"variant_key":"a"}]') first 8 hex digits.
    // The localeCompare order would give 3732592115 on an en-US machine.
    expect(pageSourceRevisionId(methods)).toBe(3486328414);
  });

  it('is independent of the input order', () => {
    const page = [
      { variant_key: 'with knife', name: 'Fletching logs' },
      { variant_key: 'Free-to-play', name: 'Fletching logs' },
      { variant_key: 'a1b2c3d4e5f60718', name: 'Fletching logs' }
    ];
    const expected = pageSourceRevisionId(page);
    for (const permutation of [
      [page[1], page[2], page[0]],
      [page[2], page[0], page[1]],
      [page[2], page[1], page[0]]
    ]) {
      expect(pageSourceRevisionId(permutation)).toBe(expected);
    }
  });

  it('moves when a variant changes', () => {
    const before = pageSourceRevisionId([{ variant_key: 'a' }, { variant_key: 'b' }]);
    const after = pageSourceRevisionId([{ variant_key: 'a' }, { variant_key: 'b', level: 2 }]);
    expect(after).not.toBe(before);
  });

  it('always answers a positive integer, for empty and malformed input too', () => {
    for (const input of [[], null, [null], [{}], [{ variant_key: null }]]) {
      const id = pageSourceRevisionId(input);
      expect(Number.isInteger(id)).toBe(true);
      expect(id).toBeGreaterThan(0);
    }
  });
});
