const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const { pageSourceRevisionId } = require('../src/services/wikiHarvest');

// Issue #787: the page fingerprint is what a verified ledger entry records as
// its source state, so it must not depend on the machine's locale. The variant
// keys are sorted by code unit; under en-US collation 'a' sorts before 'B',
// while code units put 'B' (66) before 'a' (97).
//
// Issue #1308: the payload is the harvested method's reviewed content only.
// The wiki's stated profit is their live Grand Exchange snapshot and moves on
// every refresh; a review of the method must not lapse for that. Identity and
// derived fields (slug_base, wiki_url, wiki_page, wiki_page_id, source) are
// excluded too: a rename or a backfilled page id is not a content change.

// One harvested money-making-guide method, with every field the harvest
// writes; overrides patch it per test.
function mmgMethod(overrides = {}) {
  return {
    slug_base: 'mmg-fletching-logs',
    name: 'Fletching logs',
    variant_label: undefined,
    skill: 'Fletching',
    category: 'Processing',
    members: false,
    description: 'Fletching logs',
    requirements: [{ type: 'skill', label: 'Fletching 1' }],
    inputs: [{ id: 1511, name: 'Logs', quantity: 1 }],
    outputs: [{ id: 48, name: 'Arrow shaft', quantity: 15 }],
    base_xp: 0,
    iterations_per_hour: 100,
    stated_profit: 231000,
    wiki_url: 'https://runescape.wiki/w/Money_making_guide/Fletching_logs',
    wiki_page: 'Money making guide/Fletching logs',
    version: null,
    version_label: null,
    variant_key: 'k1',
    intensity: null,
    source: 'wiki-mmg',
    ...overrides
  };
}

function recipeMethod(overrides = {}) {
  return {
    slug_base: 'wr-steel-bar',
    name: 'Steel bar',
    skill: 'Smithing',
    category: 'production',
    members: false,
    description: null,
    requirements: [{ type: 'skill', label: 'Smithing 30' }],
    inputs: [
      { id: 440, name: 'Iron ore', quantity: 1 },
      { id: 453, name: 'Coal', quantity: 2 }
    ],
    outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }],
    base_xp: 17.5,
    iterations_per_hour: null,
    wiki_url: 'https://runescape.wiki/w/Steel_bar',
    wiki_page: 'Steel bar',
    variant_key: 'k1',
    version: null,
    version_label: null,
    variant_label: null,
    intensity: null,
    source: 'wiki-recipe',
    ...overrides
  };
}

describe('pageSourceRevisionId', () => {
  it('sorts variant keys by code unit, not locale collation', () => {
    const methods = [{ variant_key: 'a' }, { variant_key: 'B' }];
    // sha256 of the reviewed-content payload ({"variant_key":"B"} first), not
    // of the raw objects. The localeCompare order would swap the two.
    expect(pageSourceRevisionId(methods)).toBe(3523272943);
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

  it('moves when a reviewed-content field of a variant changes', () => {
    const before = pageSourceRevisionId([mmgMethod({ variant_key: 'a' })]);
    for (const change of [
      mmgMethod({ variant_key: 'a', name: 'Fletching any logs' }),
      mmgMethod({ variant_key: 'a', requirements: [{ type: 'skill', label: 'Fletching 2' }] }),
      mmgMethod({ variant_key: 'a', inputs: [{ id: 1521, name: 'Oak logs', quantity: 1 }] }),
      mmgMethod({ variant_key: 'a', members: true }),
      mmgMethod({ variant_key: 'a', description: 'Fletching logs (per kill)' })
    ]) {
      expect(pageSourceRevisionId([change])).not.toBe(before);
    }
  });

  // The defect #1308 fixes: the wiki's price bot rewrites the stated profit of
  // its money-making guides as GE prices move. A fingerprint that covered it
  // would return every reviewed entry of the page to unreviewed on every
  // refresh, and the audit could never converge.
  it('does not move when only the stated profit changes', () => {
    const cheap = pageSourceRevisionId([mmgMethod({ stated_profit: 100 })]);
    const dear = pageSourceRevisionId([mmgMethod({ stated_profit: 987654321 })]);
    const gone = pageSourceRevisionId([mmgMethod({ stated_profit: null })]);
    expect(dear).toBe(cheap);
    expect(gone).toBe(cheap);
  });

  // The defect #1493 fixes: the wiki computes an entry's fixed_cost from its
  // components' GE prices at render time, so a price re-render rewrites the
  // stored figures with no edit to the page. The entry's {id, name, quantity}
  // shape is the reviewed content; the price rides beside it.
  it('does not move when only an entry fixed_cost changes, and hashes the shape beside it', () => {
    const cheap = pageSourceRevisionId([
      mmgMethod({ inputs: [{ id: 1511, name: 'Logs', quantity: 1, fixed_cost: 252291.80357143 }] })
    ]);
    const dear = pageSourceRevisionId([
      mmgMethod({ inputs: [{ id: 1511, name: 'Logs', quantity: 1, fixed_cost: 254184.60119048 }] })
    ]);
    const bare = pageSourceRevisionId([mmgMethod({ inputs: [{ id: 1511, name: 'Logs', quantity: 1 }] })]);
    expect(dear).toBe(cheap);
    // The strip is price-blind, not shape-blind: the same entry without the
    // price field hashes to the same value.
    expect(bare).toBe(cheap);
    // ...but the quantity beside it is still reviewed content.
    expect(
      pageSourceRevisionId([mmgMethod({ inputs: [{ id: 1511, name: 'Logs', quantity: 2, fixed_cost: 252291.80357143 }] })])
    ).not.toBe(cheap);
  });

  it('does not move for identity or derived fields either', () => {
    const base = pageSourceRevisionId([mmgMethod()]);
    for (const renamed of [
      mmgMethod({ wiki_page: 'Money making guide/Fletching logs (renamed)' }),
      mmgMethod({ wiki_page_id: 900409 }),
      mmgMethod({ slug_base: 'mmg-anything' }),
      mmgMethod({
        wiki_url: 'https://runescape.wiki/w/Money_making_guide/Fletching_logs_(renamed)'
      })
    ]) {
      expect(pageSourceRevisionId([renamed])).toBe(base);
    }
  });

  it('covers a recipe reviewed content and carries no price-derived field', () => {
    // A materials change moves it...
    const before = pageSourceRevisionId([recipeMethod()]);
    expect(pageSourceRevisionId([recipeMethod({ inputs: [recipeMethod().inputs[0]] })])).not.toBe(before);
    // ...and recipes carry no stated profit at all: a stray price field on the
    // object cannot move the fingerprint, for them or for a money-making row.
    expect(pageSourceRevisionId([recipeMethod({ stated_profit: 42 })])).toBe(before);
    expect(pageSourceRevisionId([recipeMethod({ stated_profit: null })])).toBe(before);
  });

  it('always answers a positive integer, for empty and malformed input too', () => {
    for (const input of [[], null, [null], [{}], [{ variant_key: null }]]) {
      const id = pageSourceRevisionId(input);
      expect(Number.isInteger(id)).toBe(true);
      expect(id).toBeGreaterThan(0);
    }
  });
});
