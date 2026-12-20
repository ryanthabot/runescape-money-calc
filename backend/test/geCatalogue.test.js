const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/upstreamPolite', () => ({ politeGet: jest.fn() }));

const geCatalogue = require('../src/services/geCatalogue');
const { politeGet } = require('../src/services/upstreamPolite');
const recordedPage = require('./fixtures/ge-catalogue-items.json');
const recordedCategoryPage = require('./fixtures/ge-catalogue-category.json');
const UnreadableError = geCatalogue.UnreadableCatalogueResponse;

// The recorded live page shapes (both recorded 2026-12-20, category 1 — the
// sibling fixture of the items walk):
// - ge-catalogue-category.json — category.json: the honest answer carries
//   every documented letter ('#' first, then a-z) exactly once, zero-count
//   letters included — 16 non-zero counts summing to the same 89 the items
//   fixture's total carries — each entry exactly {letter, items} beside the
//   empty `types` array;
// - ge-catalogue-items.json — items.json (alpha a, page 1): total 89 is the
//   whole category's count, the page carries the letter's 6 items of which
//   the fixture keeps 3, and members is the string "true"/"false".

beforeEach(() => {
  politeGet.mockReset();
});

const DOCUMENTED_LETTERS = ['#', ...'abcdefghijklmnopqrstuvwxyz'.split('')];

// The letter inventory the walk tests build on: the recorded live category
// fixture (every documented letter as an entry, zero-count ones included —
// the shape category.json must answer). Overrides set the non-zero counts a
// test needs; every other letter walks as documented-empty.
function documentedAlpha(overrides = {}) {
  return recordedCategoryPage.alpha.map((entry) => ({
    letter: entry.letter,
    items: overrides[entry.letter] || 0
  }));
}

function itemsUrlBody(pages) {
  // Answer items.json pages in order; the last body repeats past the end.
  politeGet.mockImplementation(async (url) => {
    const u = new URL(url);
    if (!u.pathname.endsWith('/items.json')) {
      throw new Error(`unexpected URL: ${url}`);
    }
    const page = Number(u.searchParams.get('page'));
    const body = pages[Math.min(page, pages.length) - 1];
    return { data: body };
  });
}

describe('geCatalogue URL builders', () => {
  it('builds items URLs with the encoded # alpha and 1-based pages', () => {
    expect(geCatalogue.buildItemsUrl(1, 'a', 1)).toBe(
      'https://secure.runescape.com/m=itemdb_rs/api/catalogue/items.json?category=1&alpha=a&page=1'
    );
    expect(geCatalogue.buildItemsUrl(9, '#', 12)).toBe(
      'https://secure.runescape.com/m=itemdb_rs/api/catalogue/items.json?category=9&alpha=%23&page=12'
    );
  });

  it('builds category URLs', () => {
    expect(geCatalogue.buildCategoryUrl(41)).toBe(
      'https://secure.runescape.com/m=itemdb_rs/api/catalogue/category.json?category=41'
    );
  });
});

describe('geCatalogue parseCategoryPage', () => {
  it('parses the recorded live category page', () => {
    const parsed = geCatalogue.parseCategoryPage(recordedCategoryPage);
    expect(parsed.ok).toBe(true);
    // The live order is '#' first, then a-z.
    expect(parsed.letters.map((entry) => entry.letter)).toEqual(DOCUMENTED_LETTERS);
    for (const { count } of parsed.letters) {
      expect(Number.isInteger(count)).toBe(true);
      expect(count).toBeGreaterThanOrEqual(0);
    }
  });

  it('the recorded fixture itself carries the whole documented letter set, once each', () => {
    // A re-recorded fixture that loses (or repeats) a letter fails here —
    // independently of the parser — before any walk test builds on it.
    const letters = recordedCategoryPage.alpha.map((entry) => entry.letter);
    expect([...letters].sort()).toEqual([...DOCUMENTED_LETTERS].sort());
  });

  it('parses the documented alpha counts, zero-count letters included', () => {
    const parsed = geCatalogue.parseCategoryPage({ types: [], alpha: documentedAlpha({ a: 6, b: 11 }) });
    expect(parsed).toEqual({
      ok: true,
      letters: DOCUMENTED_LETTERS.map((letter) => ({
        letter,
        count: letter === 'a' ? 6 : letter === 'b' ? 11 : 0
      }))
    });
  });

  it('rejects and names the documented letters the alpha omits', () => {
    const parsed = geCatalogue.parseCategoryPage({
      alpha: documentedAlpha().filter((entry) => entry.letter !== 'm' && entry.letter !== 'q')
    });
    expect(parsed.ok).toBe(false);
    expect(parsed.reason).toBe('alpha is missing letters: m, q');
  });

  // The audit is pinned per letter over the whole documented set: omitting
  // any one letter rejects, naming that letter. Generated from the
  // documented set itself (not the fixture, which the completeness test
  // above pins to the same set), so a bad re-record cannot shrink the pin.
  it.each(DOCUMENTED_LETTERS)(
    'rejects the page whose alpha omits %s and names that letter',
    (letter) => {
      const parsed = geCatalogue.parseCategoryPage({
        alpha: documentedAlpha().filter((entry) => entry.letter !== letter)
      });
      expect(parsed.ok).toBe(false);
      expect(parsed.reason).toBe(`alpha is missing letters: ${letter}`);
    }
  );

  it('rejects and names a repeated documented letter', () => {
    const parsed = geCatalogue.parseCategoryPage({
      alpha: [...documentedAlpha(), { letter: 'a', items: 3 }]
    });
    expect(parsed.ok).toBe(false);
    expect(parsed.reason).toBe('alpha repeats letters: a');
  });

  it.each([
    ['a non-object body', 'nope'],
    ['a null body', null],
    ['a missing alpha', { types: [] }],
    ['a non-array alpha', { alpha: 'a-z' }],
    ['a non-object alpha entry', { alpha: ['a'] }],
    ['an entry without a letter', { alpha: [{ items: 1 }] }],
    ['an entry with a non-integer count', { alpha: [{ letter: 'a', items: 'many' }] }],
    ['an entry with a negative count', { alpha: [{ letter: 'a', items: -1 }] }]
  ])('rejects %s', (_name, body) => {
    const parsed = geCatalogue.parseCategoryPage(body);
    expect(parsed.ok).toBe(false);
    expect(parsed.reason).toBeTruthy();
  });
});

describe('geCatalogue parseItemsPage', () => {
  it('parses the recorded live page', () => {
    const parsed = geCatalogue.parseItemsPage(recordedPage);
    expect(parsed.ok).toBe(true);
    expect(parsed.total).toBe(89); // the whole category's count, not the letter slice's
    expect(parsed.items).toEqual([
      { id: 4798, name: 'Adamant brutal', members: true },
      { id: 810, name: 'Adamant dart', members: false },
      { id: 829, name: 'Adamant javelin', members: false }
    ]);
    expect(parsed.skipped).toBe(0);
  });

  it('normalises a boolean members flag too', () => {
    const parsed = geCatalogue.parseItemsPage({
      total: 1,
      items: [{ id: 5, name: 'B', members: false, type: 'Ammo' }, { id: 6, name: 'C', members: true }]
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.items).toEqual([
      { id: 5, name: 'B', members: false },
      { id: 6, name: 'C', members: true }
    ]);
  });

  it('skips junk rows while keeping the good ones', () => {
    const parsed = geCatalogue.parseItemsPage({
      total: 5,
      items: [
        null,
        'junk',
        { name: 'No id', members: 'true' },
        { id: 0, name: 'Zero id' },
        { id: 7, name: '   ', members: 'false' },
        { id: 7, name: 'Good item', members: 'false' }
      ]
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.items).toEqual([{ id: 7, name: 'Good item', members: false }]);
    expect(parsed.skipped).toBe(5);
  });

  it.each([
    ['a non-object body', 42],
    ['a missing total', { items: [] }],
    ['a non-numeric total', { total: 'many', items: [] }],
    ['a negative total', { total: -1, items: [] }],
    ['a missing items array', { total: 0 }]
  ])('rejects %s', (_name, body) => {
    const parsed = geCatalogue.parseItemsPage(body);
    expect(parsed.ok).toBe(false);
    expect(parsed.reason).toBeTruthy();
  });
});

describe('geCatalogue fetchCategoryLetter', () => {
  it('fetches exactly the documented count of pages and reports every request', async () => {
    const page = (items, total) => ({ total, items });
    const item = (id) => ({ id, name: `Item ${id}`, members: 'false' });
    // 25 items -> 3 documented pages (12 + 12 + 1); the walk stops after page 3.
    itemsUrlBody([
      page([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(item), 89),
      page([13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24].map(item), 89),
      page([25].map(item), 89),
      page([], 89)
    ]);
    let requests = 0;
    const rows = await geCatalogue.fetchCategoryLetter(1, 'a', 3, () => requests++);
    expect(politeGet).toHaveBeenCalledTimes(3);
    expect(politeGet.mock.calls.map(([url]) => url)).toEqual([
      geCatalogue.buildItemsUrl(1, 'a', 1),
      geCatalogue.buildItemsUrl(1, 'a', 2),
      geCatalogue.buildItemsUrl(1, 'a', 3)
    ]);
    expect(requests).toBe(3);
    expect(rows.rows.map((row) => row.id)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]
    );
    expect(rows.skipped).toBe(0);
  });

  it('stops early when a page answers empty (the count lied downward)', async () => {
    const item = (id) => ({ id, name: `Item ${id}`, members: 'false' });
    itemsUrlBody([
      { total: 89, items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(item) },
      { total: 89, items: [] } // documented count said 2 pages, the letter ended sooner
    ]);
    const rows = await geCatalogue.fetchCategoryLetter(1, 'a', 2);
    expect(politeGet).toHaveBeenCalledTimes(2);
    expect(rows.rows).toHaveLength(12);
  });

  it('stops when itemsSeen reaches the category total (the count lied upward)', async () => {
    const item = (id) => ({ id, name: `Item ${id}`, members: 'false' });
    // Every page answers 12 items: the letter's documented count (10 pages)
    // lied upward, but the category total (30) bounds the walk at 3 pages.
    const page = { total: 30, items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(item) };
    itemsUrlBody([page, page, page]);
    const rows = await geCatalogue.fetchCategoryLetter(1, 'a', 10);
    expect(politeGet).toHaveBeenCalledTimes(3);
    expect(rows.rows).toHaveLength(36);
  });

  it('bounds a runaway walk at the absolute per-letter page cap', async () => {
    const item = (id) => ({ id, name: `Item ${id}`, members: 'false' });
    // A lying documented count (100000 pages) plus pages that always answer
    // 12 items and a lying total (1000000): only the absolute cap ends the
    // walk, and it does.
    const page = { total: 1000000, items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(item) };
    itemsUrlBody([page, page, page, page]);
    const rows = await geCatalogue.fetchCategoryLetter(1, 'a', 100000);
    expect(politeGet).toHaveBeenCalledTimes(geCatalogue.MAX_PAGES_PER_LETTER);
    expect(rows.rows).toHaveLength(geCatalogue.MAX_PAGES_PER_LETTER * 12);
  });

  it('rejects on a malformed-but-200 page instead of reading it as empty', async () => {
    const item = (id) => ({ id, name: `Item ${id}`, members: 'true' });
    itemsUrlBody([
      { total: 89, items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(item) },
      { items: [] } // no total: unreadable, not empty
    ]);
    await expect(geCatalogue.fetchCategoryLetter(1, 'a', 2)).rejects.toThrow(
      /Malformed catalogue items page \(category 1, alpha a, page 2\)/
    );
    expect(politeGet).toHaveBeenCalledTimes(2);
  });

  it('keeps every request single-flight', async () => {
    const item = (id) => ({ id, name: `Item ${id}`, members: 'false' });
    let inFlight = 0;
    let maxInFlight = 0;
    politeGet.mockImplementation(async (url) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve(); // yield: an overlapping walk would interleave here
      inFlight--;
      const page = Number(new URL(url).searchParams.get('page'));
      return {
        data: {
          total: 40,
          items: page === 3 ? [item(25), item(26)] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(item)
        }
      };
    });
    await geCatalogue.fetchCategoryLetter(1, 'a', 3);
    expect(maxInFlight).toBe(1);
    expect(politeGet).toHaveBeenCalledTimes(3);
  });
});

describe('geCatalogue fetchCategory', () => {
  function answerCategory(alphaCounts, itemsPages) {
    politeGet.mockImplementation(async (url) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/category.json')) {
        return { data: { types: [], alpha: alphaCounts } };
      }
      const alpha = u.searchParams.get('alpha');
      const page = Number(u.searchParams.get('page'));
      const pages = itemsPages[alpha] || [];
      return { data: pages[Math.min(page, pages.length) - 1] };
    });
  }

  it('walks only the letters the documented counts call non-empty', async () => {
    const item = (id) => ({ id, name: `Item ${id}`, members: 'false' });
    // Category total 15: 'a' carries 1 item (a short first page), 'b' 14
    // (a full page plus a short one), '#' and 'z' are empty.
    const fullPage = { total: 15, items: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(item) };
    answerCategory(documentedAlpha({ a: 1, b: 14 }), {
        a: [{ total: 15, items: [item(1)] }],
        b: [fullPage, { total: 15, items: [item(14), item(15)] }]
      }
    );
    let requests = 0;
    const result = await geCatalogue.fetchCategory(1, () => requests++);
    // One category.json + one page per non-empty letter (b's second page is
    // short, so the letter ends without an empty-page probe).
    expect(politeGet).toHaveBeenCalledTimes(4);
    expect(requests).toBe(4);
    expect(result.rows.map((row) => row.id)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15
    ]);
    expect(result.skipped).toBe(0);
    const letters = politeGet.mock.calls
      .map(([url]) => new URL(url))
      .filter((u) => u.pathname.endsWith('/items.json'))
      .map((u) => u.searchParams.get('alpha'));
    expect(letters).toEqual(['a', 'b', 'b']); // '#' and 'z' never fetched
  });

  it('skips letters outside the documented set and counts their items', async () => {
    const item = (id) => ({ id, name: `Item ${id}`, members: 'false' });
    answerCategory(
      [...documentedAlpha({ a: 1 }), { letter: 'É', items: 5 }],
      { a: [{ total: 1, items: [item(1)] }] }
    );
    const result = await geCatalogue.fetchCategory(1);
    expect(result.rows.map((row) => row.id)).toEqual([1]);
    expect(result.skipped).toBe(5); // the undocumented letter's items
    const letters = politeGet.mock.calls
      .map(([url]) => new URL(url))
      .filter((u) => u.pathname.endsWith('/items.json'))
      .map((u) => u.searchParams.get('alpha'));
    expect(letters).toEqual(['a']);
  });

  it('rejects on a malformed category page', async () => {
    answerCategory('nope', {});
    await expect(geCatalogue.fetchCategory(1)).rejects.toThrow(
      /Malformed catalogue category page \(category 1\)/
    );
    expect(politeGet).toHaveBeenCalledTimes(1); // items.json never fetched
  });

  it('rejects when category.json omits a documented letter, instead of resolving under-filled', async () => {
    const item = (id) => ({ id, name: `Item ${id}`, members: 'false' });
    // 'm' has an item, but category.json leaves its entry out entirely. The
    // walk must reject rather than silently never fetch 'm' and resolve with
    // the under-filled set the harvest would then store.
    answerCategory(
      documentedAlpha({ a: 1 }).filter((entry) => entry.letter !== 'm'),
      { a: [{ total: 1, items: [item(1)] }] }
    );
    await expect(geCatalogue.fetchCategory(1)).rejects.toThrow(
      /Malformed catalogue category page \(category 1\): alpha is missing letters: m/
    );
  });
});

describe('geCatalogue fetchWholeCatalogue', () => {
  it('sweeps every documented category and tags rows with the walk category', async () => {
    politeGet.mockImplementation(async (url) => {
      const u = new URL(url);
      const category = u.searchParams.get('category');
      if (u.pathname.endsWith('/category.json')) {
        return { data: { types: [], alpha: documentedAlpha({ a: category === '0' ? 1 : 0 }) } };
      }
      return { data: { total: 1, items: [{ id: 4798, name: 'Adamant brutal', members: 'true' }] } };
    });
    let requests = 0;
    const result = await geCatalogue.fetchWholeCatalogue(() => requests++);
    // One category.json per documented category (51) + one page for the one
    // non-empty letter.
    expect(politeGet).toHaveBeenCalledTimes(52);
    expect(requests).toBe(52);
    expect(result.requests).toBe(52);
    expect(result.rows).toEqual([
      { category_id: 0, item_id: 4798, name: 'Adamant brutal', members: true }
    ]);
    expect(result.skipped).toBe(0);
  });

  it('rejects without partial rows when any category fails', async () => {
    politeGet.mockImplementation(async (url) => {
      const u = new URL(url);
      const category = Number(u.searchParams.get('category'));
      if (u.pathname.endsWith('/category.json')) {
        // Category 2 answers a malformed body; everything else is well-formed.
        if (category === 2) return { data: { alpha: 'broken' } };
        return { data: { types: [], alpha: documentedAlpha() } };
      }
      return { data: { total: 0, items: [] } };
    });
    await expect(geCatalogue.fetchWholeCatalogue()).rejects.toThrow(UnreadableError);
    // The walk died on category 2: categories 0 and 1 were fetched, 3+ never were.
    const categories = politeGet.mock.calls
      .map(([url]) => Number(new URL(url).searchParams.get('category')))
      .filter((c) => Number.isFinite(c));
    expect(categories).toEqual([0, 1, 2]);
  });
});
