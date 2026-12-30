const fs = require('fs');
const path = require('path');

const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();

// The ledger the app reads in this suite: a fixture written into the
// throwaway data directory, so the repository file is never touched. The
// override is read when the ledger is loaded.
const LEDGER_PATH = path.join(dataDir, 'method-reviews.json');
const METHOD_PAGE = 'Money making guide/Stringing bows';
const VARIANT_PAGE = 'Money making guide/Fletching logs';
const SIBLING_PAGE = 'Money making guide/Dual label ledger page';
const RECIPE_PAGE = 'Steel bar';
const GUIDE_PAGE = 'Money making guide/Buying feathers';
const OTHER_GUIDE_PAGE = 'Money making guide/Agility';

const FIXTURE_LEDGER = {
  version: 1,
  entries: [
    {
      kind: 'method',
      identity: { game: 'rs3', page: METHOD_PAGE, version: null },
      status: 'verified',
      reviewer: 'Reviewer One',
      reviewedAt: '2026-12-20',
      wikiRevisionId: 1234567,
      reason: null,
      duplicateOf: null,
      history: [
        { status: 'verified', at: '2026-12-20', by: 'Reviewer One', note: 'checked the inputs' }
      ]
    },
    {
      kind: 'method',
      identity: { game: 'rs3', page: VARIANT_PAGE, version: 'with knife' },
      status: 'verified',
      reviewer: 'Reviewer Two',
      reviewedAt: '2026-12-20',
      wikiRevisionId: 2234567,
      reason: null,
      duplicateOf: null,
      history: [
        { status: 'verified', at: '2026-12-20', by: 'Reviewer Two', note: 'the knife variant' }
      ]
    },
    {
      kind: 'recipe',
      identity: { game: 'rs3', page: RECIPE_PAGE, version: null },
      status: 'outdated',
      reviewer: null,
      reviewedAt: '2026-12-19',
      wikiRevisionId: null,
      reason: 'the wiki now prices coal differently',
      duplicateOf: null,
      history: [{ status: 'outdated', at: '2026-12-19', by: 'Reviewer Two', note: 'wiki moved on' }]
    },
    {
      kind: 'guide',
      identity: { game: 'rs3', page: GUIDE_PAGE, version: null },
      status: 'duplicate',
      reviewer: 'Reviewer One',
      reviewedAt: '2026-12-18',
      wikiRevisionId: null,
      reason: null,
      duplicateOf: `method:rs3:${METHOD_PAGE}:`,
      history: [
        { status: 'duplicate', at: '2026-12-18', by: 'Reviewer One', note: 'same method as the mmg row' }
      ]
    },
    {
      kind: 'method',
      identity: { seed: 'headless-shafts' },
      status: 'verified',
      reviewer: 'Reviewer Three',
      reviewedAt: '2026-12-17',
      wikiRevisionId: 7654321,
      reason: null,
      duplicateOf: null,
      history: [{ status: 'verified', at: '2026-12-17', by: 'Reviewer Three', note: 'seed checked' }]
    }
  ]
};
fs.writeFileSync(LEDGER_PATH, JSON.stringify(FIXTURE_LEDGER, null, 2));
process.env.RS_CALC_REVIEW_LEDGER = LEDGER_PATH;

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
const mockFetchGuideIndex = jest.fn();
const mockFetchGuidePage = jest.fn();
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: mockFetchGuideIndex,
  fetchGuidePage: mockFetchGuidePage,
  // methodView links items through the wiki's page URL helper.
  pageUrl: (title) => `https://runescape.wiki/w/${encodeURIComponent(title)}`,
  MAX_CONCURRENT: 3
}));
// Harvests and syncs schedule a background pending-titles pass through the
// real wiki client: answer it from this stub instead of the network.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const { fetchAllRows } = require('../src/services/wikiBucket');
const { getDatabase } = require('../src/models/database');
const reviewLedger = require('../src/services/reviewLedger');
const wikiTitles = require('../src/services/wikiTitles');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// --- Harvest / sync fixtures ------------------------------------------------

const RECIPE_ROWS = [
  {
    page_name: RECIPE_PAGE,
    production_json: JSON.stringify({
      skill: true,
      members: 'No',
      outputs: [{ name: 'Steel bar', quantity: '1' }],
      materials: [
        { name: 'Iron ore', quantity: '1' },
        { name: 'Coal', quantity: '2' }
      ],
      skills: [{ name: 'Smithing', level: '30', experience: '17.5' }]
    })
  }
];

function mmgRow(pageName, data) {
  return { page_name: pageName, json: JSON.stringify(data) };
}

const MMG_ROWS = [
  mmgRow(METHOD_PAGE, {
    activity: 'Stringing [[bow]]s',
    inputs: [{ name: 'Bowstring', qty: 1, isph: false, pricetype: 'gemw' }],
    outputs: [{ name: 'Maple longbow', qty: 1, isph: false, pricetype: 'gemw' }],
    members: false,
    prices: { default_kph: 100 },
    xp: [],
    category: 'Processing'
  }),
  mmgRow(VARIANT_PAGE, {
    activity: 'Fletching logs',
    version: 'with knife',
    inputs: [{ name: 'Maple logs', qty: 1, isph: false, pricetype: 'gemw' }],
    outputs: [{ name: 'Maple longbow', qty: 1, isph: false, pricetype: 'gemw' }],
    members: false,
    prices: { default_kph: 100 },
    xp: [],
    category: 'Processing'
  }),
  mmgRow(VARIANT_PAGE, {
    activity: 'Fletching logs',
    version: 'without knife',
    inputs: [{ name: 'Magic logs', qty: 1, isph: false, pricetype: 'gemw' }],
    outputs: [{ name: 'Maple longbow', qty: 1, isph: false, pricetype: 'gemw' }],
    members: false,
    prices: { default_kph: 80 },
    xp: [],
    category: 'Processing'
  }),
  // The shape #1199/#1222 established: the wiki repeats a version label across
  // a page's variant rows. Both rows store version/version_label 'with knife';
  // only variant_key tells them apart ('with knife', 'with knife #2').
  mmgRow(SIBLING_PAGE, {
    activity: 'Two setups sharing one wiki label (ledger)',
    version: 'with knife',
    inputs: [{ name: 'Maple logs', qty: 1, isph: false, pricetype: 'gemw' }],
    outputs: [{ name: 'Maple longbow', qty: 1, isph: false, pricetype: 'gemw' }],
    members: false,
    prices: { default_kph: 100 },
    xp: [],
    category: 'Processing'
  }),
  mmgRow(SIBLING_PAGE, {
    activity: 'Two setups sharing one wiki label (ledger, second table row)',
    version: 'with knife',
    inputs: [{ name: 'Maple logs', qty: 1, isph: false, pricetype: 'gemw' }],
    outputs: [{ name: 'Maple longbow', qty: 3, isph: false, pricetype: 'gemw' }],
    members: false,
    prices: { default_kph: 80 },
    xp: [],
    category: 'Processing'
  })
];

const GUIDE_PAGES = {
  [GUIDE_PAGE]: {
    name: 'Buying feathers',
    category: 'Collecting',
    members: false,
    profitPerHourStated: 4204000,
    requirements: [],
    description: 'Feathers are always in demand.',
    wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Buying_feathers',
    rawWikitext: '{{Mmgtable recurring|Activity=Buying feathers}}'
  },
  [OTHER_GUIDE_PAGE]: {
    name: 'Agility',
    category: null,
    members: null,
    profitPerHourStated: null,
    requirements: [],
    description: null,
    wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Agility',
    rawWikitext: 'some legacy wikitext'
  }
};

function setBuckets() {
  fetchAllRows.mockImplementation((bucket) =>
    Promise.resolve(bucket === 'recipe' ? RECIPE_ROWS : bucket === 'money_making_guide' ? MMG_ROWS : [])
  );
}

async function harvest() {
  const before = (await request(app).get('/api/methods/harvest-status')).body.last_success?.harvested_at;
  const res = await request(app).post('/api/methods/harvest');
  expect(res.status).toBe(202);
  const deadline = Date.now() + 10000;
  for (;;) {
    const body = (await request(app).get('/api/methods/harvest-status')).body;
    if (body.status === 'done' && body.last_success?.harvested_at !== before) return body;
    if (Date.now() > deadline) throw new Error(`harvest did not finish: ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function syncGuides() {
  mockFetchGuideIndex.mockResolvedValue(
    Object.keys(GUIDE_PAGES).map((key) => ({ key, url: `https://runescape.wiki/w/${key}` }))
  );
  mockFetchGuidePage.mockImplementation((key) =>
    Promise.resolve(JSON.parse(JSON.stringify(GUIDE_PAGES[key])))
  );
  const res = await request(app).post('/api/guides/sync');
  expect(res.status).toBe(202);
  const deadline = Date.now() + 10000;
  for (;;) {
    const body = (await request(app).get('/api/guides/sync-status')).body;
    if (body.status !== 'syncing') {
      expect(body.status).toBe('done');
      return body;
    }
    if (Date.now() > deadline) throw new Error(`sync did not finish: ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Every stored review field, per row: what an apply must leave alone when it
// changes nothing.
function reviewSnapshot() {
  const db = getDatabase();
  return {
    methods: db
      .prepare('SELECT id, slug, review_status, reviewed_at, review_reason, duplicate_of FROM methods ORDER BY id')
      .all(),
    guides: db
      .prepare('SELECT id, wiki_key, review_status, reviewed_at, review_reason, duplicate_of FROM guides ORDER BY id')
      .all()
  };
}

function methodByPage(page, version = null) {
  return getDatabase()
    .prepare('SELECT * FROM methods WHERE wiki_page = ? AND (? IS NULL OR version = ?)')
    .get(page, version, version);
}

// --- The shipped file -------------------------------------------------------

describe('the shipped method review ledger', () => {
  it('is valid, documents its format and ships no entries yet', () => {
    const shipped = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'src', 'data', 'method-reviews.json'), 'utf8')
    );
    expect(shipped.version).toBe(1);
    expect(Array.isArray(shipped.entries)).toBe(true);
    expect(shipped.entries).toEqual([]);
    // The format is documented at the top: statuses, the entry shape and an
    // example that is not an entry.
    expect(Object.keys(shipped._format.statuses).sort()).toEqual([
      'duplicate',
      'outdated',
      'unreviewed',
      'verified'
    ]);
    expect(shipped._format.example.kind).toBe('method');
    expect(reviewLedger.validateLedger(shipped)).toEqual([]);

    // The ledger CI validates is the one the app loads (issue #1274): the
    // main file plus every *.json in backend/src/data/method-reviews/ — the
    // folder every full-audit batch-<n>.json pull request writes. An
    // unparseable or shapeless batch file fails here, named by loadLedger,
    // instead of merging unseen and shipping a ledger that fails closed for
    // every user (the gap the PR #1285 review proved: a planted bad batch
    // left the whole backend suite green when only the main file was read).
    const combined = reviewLedger.loadLedger(reviewLedger.SHIPPED_LEDGER, { reload: true });
    expect(reviewLedger.validateLedger(combined)).toEqual([]);
  });

  it('marks exactly the sweep-written entries with the sweep reviewer field, so the check reads no note prefix (#1456)', () => {
    // review-sweep.js check identifies the sweep's own entries by the
    // entry-level `reviewer` field alone (issue #1456); until the field
    // existed it matched the sweep's history-note prefix, and the #1456
    // migration marked exactly that rule's set. Pin the bijection over the
    // shipped ledger: the field and the former rule classify identically,
    // so the check re-judges the same entries before and after the
    // migration. The prefix here is the migration's recorded oracle, not
    // check logic. The scripts are required here, not at the top of the
    // file: this suite's wiki mock factory above names consts declared
    // later, and an eager require would run it before they exist.
    const sweep = require('../scripts/review-sweep');
    const sweepMigration = require('../scripts/mark-sweep-entries');
    const combined = reviewLedger.loadLedger(reviewLedger.SHIPPED_LEDGER, { reload: true });
    let marked = 0;
    for (const entry of combined.entries) {
      const last =
        Array.isArray(entry.history) && entry.history.length > 0 ? entry.history[entry.history.length - 1] : null;
      const note = last && typeof last.note === 'string' ? last.note : '';
      if (entry.reviewer === sweep.SWEEP_REVIEWER) {
        marked += 1;
        expect(note.startsWith(sweepMigration.MIGRATION_NOTE_PREFIX)).toBe(true);
      } else {
        expect(note.startsWith(sweepMigration.MIGRATION_NOTE_PREFIX)).toBe(false);
      }
    }
    expect(marked).toBeGreaterThan(0);
  });
});

// --- Validation -------------------------------------------------------------

function validEntry(overrides = {}) {
  return {
    kind: 'method',
    identity: { game: 'rs3', page: 'Money making guide/Example', version: null },
    status: 'verified',
    reviewer: 'Reviewer',
    reviewedAt: '2026-12-21',
    wikiRevisionId: 42,
    reason: null,
    duplicateOf: null,
    history: [{ status: 'verified', at: '2026-12-21', by: 'Reviewer', note: 'checked' }],
    ...overrides
  };
}

const problemPaths = (entries) =>
  reviewLedger.validateLedger({ version: 1, entries }).map((problem) => problem.path);

describe('validateLedger', () => {
  it('accepts a well-formed entry, page id included', () => {
    expect(
      reviewLedger.validateLedger({
        version: 1,
        entries: [validEntry({ identity: { game: 'rs3', page: 'P', version: 'v1', pageId: 123 } })]
      })
    ).toEqual([]);
  });

  it('reports an unknown kind and an unknown status at their entry path', () => {
    expect(problemPaths([validEntry({ kind: 'boss' })])).toContain('entries[0].kind');
    expect(problemPaths([validEntry({ status: 'maybe' })])).toContain('entries[0].status');
  });

  it('reports verified without a reviewer, a date or a revision', () => {
    expect(problemPaths([validEntry({ reviewer: null })])).toContain('entries[0].reviewer');
    expect(problemPaths([validEntry({ reviewedAt: null })])).toContain('entries[0].reviewedAt');
    expect(problemPaths([validEntry({ reviewedAt: '21/12/2026' })])).toContain('entries[0].reviewedAt');
    expect(problemPaths([validEntry({ wikiRevisionId: null })])).toContain('entries[0].wikiRevisionId');
  });

  it('reports a malformed reviewedAt on an outdated or duplicate entry', () => {
    const target = validEntry();
    for (const status of ['outdated', 'duplicate']) {
      const entry = validEntry({
        identity: { game: 'rs3', page: `Money making guide/Malformed ${status}`, version: null },
        status,
        reason: status === 'outdated' ? 'the wiki moved on' : null,
        duplicateOf: status === 'duplicate' ? reviewLedger.identityKey(target) : null,
        reviewedAt: '21/12/2026',
        history: []
      });
      expect(problemPaths([target, entry])).toContain('entries[1].reviewedAt');
    }
  });

  it('reports outdated without a reason', () => {
    expect(problemPaths([validEntry({ status: 'outdated', reason: null, history: [] })])).toContain(
      'entries[0].reason'
    );
  });

  it('reports duplicate without duplicateOf, or pointing at no entry', () => {
    expect(problemPaths([validEntry({ status: 'duplicate', duplicateOf: null, history: [] })])).toContain(
      'entries[0].duplicateOf'
    );
    expect(
      problemPaths([validEntry({ status: 'duplicate', duplicateOf: 'method:rs3:No such entry:', history: [] })])
    ).toContain('entries[0].duplicateOf');

    // A target that exists is fine.
    const target = validEntry();
    const duplicate = validEntry({
      identity: { game: 'rs3', page: 'Money making guide/Duplicate', version: null },
      status: 'duplicate',
      duplicateOf: reviewLedger.identityKey(target),
      history: []
    });
    expect(problemPaths([target, duplicate])).toEqual([]);
  });

  it('reports an identity that appears twice', () => {
    const paths = problemPaths([validEntry(), validEntry()]);
    expect(paths).toContain('entries[1].identity');
  });

  it('reports a page id that is not a positive integer', () => {
    for (const pageId of [0, -3, 1.5, '123']) {
      expect(
        problemPaths([validEntry({ identity: { game: 'rs3', page: 'P', version: null, pageId } })])
      ).toContain('entries[0].identity.pageId');
    }
  });

  it('reports a variantKey that is not a non-empty string, or that a guide carries', () => {
    expect(
      problemPaths([validEntry({ identity: { game: 'rs3', page: 'P', version: 'v', variantKey: '' } })])
    ).toContain('entries[0].identity.variantKey');
    expect(
      problemPaths([validEntry({ identity: { game: 'rs3', page: 'P', version: 'v', variantKey: 7 } })])
    ).toContain('entries[0].identity.variantKey');
    expect(
      problemPaths([validEntry({ kind: 'guide', identity: { game: 'rs3', page: 'P', variantKey: 'x' } })])
    ).toContain('entries[0].identity.variantKey');
    // Absent and null are fine; so is a variantKey beside its version.
    expect(
      problemPaths([validEntry({ identity: { game: 'rs3', page: 'P', version: 'v', variantKey: 'v #2' } })])
    ).toEqual([]);
    expect(
      problemPaths([validEntry({ identity: { game: 'rs3', page: 'P', version: null, variantKey: null } })])
    ).toEqual([]);
  });

  it('lets two entries of one page differ by variantKey alone', () => {
    const bare = validEntry({ identity: { game: 'rs3', page: 'P', version: 'v' } });
    const repeat = validEntry({
      identity: { game: 'rs3', page: 'P', version: 'v', variantKey: 'v #2' },
      reviewer: 'Reviewer Two',
      history: [{ status: 'verified', at: '2026-12-21', by: 'Reviewer Two' }]
    });
    expect(reviewLedger.identityKey(bare)).toBe('method:rs3:P:v');
    expect(reviewLedger.identityKey(repeat)).toBe('method:rs3:P:v #2');
    expect(problemPaths([bare, repeat])).toEqual([]);
  });

  it('reports a history that ends on another status', () => {
    const paths = problemPaths([
      validEntry({ history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }] })
    ]);
    expect(paths).toContain('entries[0].history[0].status');
  });

  it('reports the ledger-level problems', () => {
    expect(reviewLedger.validateLedger({ version: 2, entries: [] }).map((p) => p.path)).toContain('version');
    expect(reviewLedger.validateLedger({ version: 1 }).map((p) => p.path)).toContain('entries');
    expect(reviewLedger.validateLedger(null)).toEqual([{ path: '', message: 'the ledger must be an object' }]);
  });
});

// --- Applying it ------------------------------------------------------------

describe('applying the review ledger', () => {
  beforeAll(async () => {
    setBuckets();
    await harvest();
    await syncGuides();
    // The methods list seeds the built-in methods first (and applies the
    // ledger after them); the seed assertions below read those rows.
    await request(app).get('/api/methods?origin=seed');

    // Record the harvested source state in the ledger's verified entries, so
    // the revision check passes for rows whose source has not changed.
    const db = getDatabase();
    const methodRev = db.prepare('SELECT wiki_revision_id FROM methods WHERE wiki_page = ?').get(METHOD_PAGE);
    const variantRev = db.prepare("SELECT wiki_revision_id FROM methods WHERE wiki_page = ? AND version = ?").get(VARIANT_PAGE, 'with knife');
    const seedRev = db.prepare("SELECT wiki_revision_id FROM methods WHERE slug = 'headless-shafts'").get();
    if (methodRev && methodRev.wiki_revision_id != null) FIXTURE_LEDGER.entries[0].wikiRevisionId = methodRev.wiki_revision_id;
    if (variantRev && variantRev.wiki_revision_id != null) FIXTURE_LEDGER.entries[1].wikiRevisionId = variantRev.wiki_revision_id;
    if (seedRev && seedRev.wiki_revision_id != null) FIXTURE_LEDGER.entries[4].wikiRevisionId = seedRev.wiki_revision_id;
    fs.writeFileSync(LEDGER_PATH, JSON.stringify(FIXTURE_LEDGER, null, 2));
    reviewLedger.loadLedger(LEDGER_PATH, { reload: true });
    reviewLedger.applyReviewLedger({ db, ledger: FIXTURE_LEDGER });
  }, 30000);

  it('sets the statuses of matching methods, variants, recipes, guides and seeds', () => {
    const method = methodByPage(METHOD_PAGE);
    expect(method).toMatchObject({
      review_status: 'verified',
      reviewed_at: '2026-12-20',
      review_reason: null,
      duplicate_of: null
    });

    // A versioned entry labels only its own variant; the sibling stays
    // unreviewed.
    expect(methodByPage(VARIANT_PAGE, 'with knife')).toMatchObject({ review_status: 'verified' });
    expect(methodByPage(VARIANT_PAGE, 'without knife')).toMatchObject({ review_status: 'unreviewed' });

    expect(methodByPage(RECIPE_PAGE)).toMatchObject({
      review_status: 'outdated',
      review_reason: 'the wiki now prices coal differently'
    });

    const guide = getDatabase().prepare('SELECT * FROM guides WHERE wiki_key = ?').get(GUIDE_PAGE);
    expect(guide).toMatchObject({
      review_status: 'duplicate',
      duplicate_of: `method:rs3:${METHOD_PAGE}:`
    });
    const otherGuide = getDatabase().prepare('SELECT * FROM guides WHERE wiki_key = ?').get(OTHER_GUIDE_PAGE);
    expect(otherGuide.review_status).toBe('unreviewed');

    const seed = getDatabase().prepare("SELECT * FROM methods WHERE slug = 'headless-shafts'").get();
    expect(seed).toMatchObject({ review_status: 'verified', reviewed_at: '2026-12-17' });
  });

  it('changes nothing when applied a second time', () => {
    const before = reviewSnapshot();
    const result = reviewLedger.applyReviewLedger();
    expect(result.applied).toBe(true);
    expect(reviewSnapshot()).toEqual(before);
  });

  it('stores the history date when a reviewed entry has no reviewedAt', () => {
    const entry = validEntry({
      kind: 'recipe',
      identity: { game: 'rs3', page: RECIPE_PAGE, version: null },
      status: 'outdated',
      reason: 'the wiki moved on',
      reviewedAt: undefined,
      history: [{ status: 'outdated', at: '2026-12-15', by: 'Reviewer' }]
    });
    try {
      const result = reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
      expect(result.applied).toBe(true);
      expect(methodByPage(RECIPE_PAGE)).toMatchObject({
        review_status: 'outdated',
        reviewed_at: '2026-12-15'
      });
    } finally {
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  it('keeps the statuses through a second harvest that upserts the same identities', async () => {
    const idsBefore = getDatabase().prepare('SELECT id, slug FROM methods ORDER BY id').all();
    const before = reviewSnapshot();

    setBuckets();
    await harvest();

    expect(getDatabase().prepare('SELECT id, slug FROM methods ORDER BY id').all()).toEqual(idsBefore);
    expect(reviewSnapshot()).toEqual(before);
  }, 30000);

  it('does not apply a malformed reviewedAt on an outdated entry', () => {
    const before = reviewSnapshot();
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const invalid = {
        version: 1,
        entries: [
          validEntry({
            kind: 'recipe',
            identity: { game: 'rs3', page: RECIPE_PAGE, version: null },
            status: 'outdated',
            reason: 'the wiki moved on',
            reviewedAt: '21/12/2026',
            history: []
          })
        ]
      };
      const result = reviewLedger.applyReviewLedger({ ledger: invalid });

      expect(result.applied).toBe(false);
      expect(result.problems.map((p) => p.path)).toContain('entries[0].reviewedAt');
      expect(reviewSnapshot()).toEqual(before);
    } finally {
      error.mockRestore();
    }
  });

  it('changes no row and logs every problem when the ledger is invalid', () => {
    const before = reviewSnapshot();
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const invalid = {
        version: 1,
        entries: [
          validEntry({ status: 'bogus' }),
          validEntry({ identity: { game: 'rs3', page: 'Another page', version: null }, status: 'outdated' })
        ]
      };
      const result = reviewLedger.applyReviewLedger({ ledger: invalid });

      expect(result.applied).toBe(false);
      expect(result.problems.map((p) => p.path)).toEqual(
        expect.arrayContaining(['entries[0].status', 'entries[1].reason'])
      );
      const logged = error.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('entries[0].status');
      expect(logged).toContain('entries[1].reason');
      expect(reviewSnapshot()).toEqual(before);
    } finally {
      error.mockRestore();
    }
  });

  // --- Stale entries --------------------------------------------------------

  it('still matches when its page title is padded, the way identityKey trims it', () => {
    const padded = {
      version: 1,
      entries: [
        validEntry({
          identity: { game: 'rs3', page: `  ${METHOD_PAGE}  `, version: null },
          status: 'outdated',
          reason: 'padded page title',
          history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }]
        })
      ]
    };
    const result = reviewLedger.applyReviewLedger({ ledger: padded });
    expect(result.applied).toBe(true);
    expect(methodByPage(METHOD_PAGE)).toMatchObject({
      review_status: 'outdated',
      review_reason: 'padded page title'
    });
    expect(result.unmatched).toEqual([]);
    // Put the fixture statuses back for the suites that read them next.
    reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
  });

  it('is returned and logged while a present entry still applies', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const absent = validEntry({
        identity: { game: 'rs3', page: 'Money making guide/No such page', version: null }
      });
      const present = validEntry({
        kind: 'guide',
        identity: { game: 'rs3', page: OTHER_GUIDE_PAGE, version: null },
        status: 'outdated',
        reason: 'the guide moved on',
        history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }]
      });
      const result = reviewLedger.applyReviewLedger({
        ledger: { version: 1, entries: [absent, present] }
      });

      expect(result.applied).toBe(true);
      expect(result.matched).toBe(1);
      expect(result.unmatched).toEqual(['method:rs3:Money making guide/No such page:']);
      expect(
        getDatabase()
          .prepare('SELECT review_status, review_reason FROM guides WHERE wiki_key = ?')
          .get(OTHER_GUIDE_PAGE)
      ).toEqual({ review_status: 'outdated', review_reason: 'the guide moved on' });
      const logged = error.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('Money making guide/No such page');
      expect(logged).not.toContain(OTHER_GUIDE_PAGE);
    } finally {
      error.mockRestore();
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  it('logs one summary line per application for the unmatched entries, not one line per entry', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const absent = (page) =>
        validEntry({
          identity: { game: 'rs3', page, version: null },
          status: 'outdated',
          reason: 'no such page',
          history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }]
        });
      const pages = [
        'Money making guide/No such page a',
        'Money making guide/No such page b',
        'Money making guide/No such page c',
        'Money making guide/No such page d',
        'Money making guide/No such page e',
        'Money making guide/No such page f',
        'Money making guide/No such page g'
      ];
      const result = reviewLedger.applyReviewLedger({
        ledger: { version: 1, entries: pages.map(absent) }
      });

      expect(result.applied).toBe(true);
      expect(result.unmatched).toHaveLength(pages.length);
      const lines = error.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.includes('unmatched'));
      // One summary line: the count and the first few identity keys, never
      // one console.error per entry — on a database with no harvested rows
      // every shipped entry is unmatched, and the per-entry logging alone
      // pushed the backend test suite past CI's job timeout (#1449).
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`${pages.length} unmatched`);
      for (const page of pages.slice(0, 5)) expect(lines[0]).toContain(page);
      for (const page of pages.slice(5)) expect(lines[0]).not.toContain(page);
    } finally {
      error.mockRestore();
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  // --- Source-state (revision) guard --------------------------------------

  it('does not verify a wiki row whose recorded source state is null', () => {
    const db = getDatabase();
    const row = db.prepare('SELECT wiki_revision_id FROM methods WHERE wiki_page = ?').get(METHOD_PAGE);
    const previous = row ? row.wiki_revision_id : null;
    db.prepare('UPDATE methods SET wiki_revision_id = NULL WHERE wiki_page = ?').run(METHOD_PAGE);
    try {
      const entry = validEntry({
        identity: { game: 'rs3', page: METHOD_PAGE, version: null },
        status: 'verified',
        wikiRevisionId: 999999
      });
      reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
      expect(methodByPage(METHOD_PAGE)).toMatchObject({
        review_status: 'unreviewed',
        review_reason: null
      });
    } finally {
      db.prepare('UPDATE methods SET wiki_revision_id = ? WHERE wiki_page = ?').run(previous, METHOD_PAGE);
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  it('leaves a wiki row unreviewed with a reason when the verified entry revision is stale', () => {
    const db = getDatabase();
    const row = db.prepare('SELECT wiki_revision_id FROM methods WHERE wiki_page = ?').get(METHOD_PAGE);
    const recorded = row ? row.wiki_revision_id : null;
    const stale = (recorded == null ? 0 : recorded) + 1;
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const entry = validEntry({
        identity: { game: 'rs3', page: METHOD_PAGE, version: null },
        status: 'verified',
        wikiRevisionId: stale
      });
      reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
      expect(methodByPage(METHOD_PAGE)).toMatchObject({
        review_status: 'unreviewed',
        review_reason: 'source changed since review'
      });
    } finally {
      error.mockRestore();
      warn.mockRestore();
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  // Only `verified` is gated by the recorded source state (DOCUMENTATION.md,
  // method-reviews.json's _format): outdated and duplicate make no claim about
  // the current source, so a recorded revision that differs from the entry's
  // must not stop them.
  it('applies outdated and duplicate entries whatever the recorded source state is', () => {
    const db = getDatabase();
    const method = db.prepare('SELECT wiki_revision_id FROM methods WHERE wiki_page = ?').get(METHOD_PAGE);
    const variant = db
      .prepare('SELECT wiki_revision_id FROM methods WHERE wiki_page = ? AND version = ?')
      .get(VARIANT_PAGE, 'with knife');
    const staleFor = (row) => (row && row.wiki_revision_id != null ? row.wiki_revision_id : 1000) + 1;
    const variantTarget = `method:rs3:${VARIANT_PAGE}:with knife`;
    try {
      const outdated = validEntry({
        identity: { game: 'rs3', page: VARIANT_PAGE, version: 'with knife' },
        status: 'outdated',
        reviewer: null,
        reviewedAt: '2026-12-21',
        reason: 'the wiki moved on',
        wikiRevisionId: staleFor(variant),
        history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }]
      });
      const duplicate = validEntry({
        identity: { game: 'rs3', page: METHOD_PAGE, version: null },
        status: 'duplicate',
        duplicateOf: variantTarget,
        wikiRevisionId: staleFor(method),
        history: [{ status: 'duplicate', at: '2026-12-21', by: 'Reviewer' }]
      });
      const result = reviewLedger.applyReviewLedger({
        ledger: { version: 1, entries: [outdated, duplicate] }
      });

      expect(result.applied).toBe(true);
      expect(result.matched).toBe(2);
      expect(methodByPage(METHOD_PAGE)).toMatchObject({
        review_status: 'duplicate',
        duplicate_of: variantTarget
      });
      expect(methodByPage(VARIANT_PAGE, 'with knife')).toMatchObject({
        review_status: 'outdated',
        review_reason: 'the wiki moved on'
      });
    } finally {
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  // --- Page-id identity (issue #753) -----------------------------------------

  const outdatedEntry = (identity, reason, overrides = {}) =>
    validEntry({
      identity,
      status: 'outdated',
      reviewer: null,
      reviewedAt: null,
      wikiRevisionId: null,
      reason,
      history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }],
      ...overrides
    });

  it('matches a method by its stored page id after the page was renamed', () => {
    const db = getDatabase();
    const row = methodByPage(METHOD_PAGE);
    const original = db.prepare('SELECT wiki_page, wiki_page_id FROM methods WHERE id = ?').get(row.id);
    db.prepare('UPDATE methods SET wiki_page = ?, wiki_page_id = ? WHERE id = ?').run(
      'Money making guide/The old title',
      424242,
      row.id
    );
    try {
      const result = reviewLedger.applyReviewLedger({
        ledger: {
          version: 1,
          entries: [
            outdatedEntry(
              { game: 'rs3', page: METHOD_PAGE, version: null, pageId: 424242 },
              'the page was renamed'
            )
          ]
        }
      });

      expect(result.matched).toBe(1);
      expect(result.unmatched).toEqual([]);
      expect(db.prepare('SELECT review_status, review_reason FROM methods WHERE id = ?').get(row.id)).toEqual({
        review_status: 'outdated',
        review_reason: 'the page was renamed'
      });
    } finally {
      db.prepare('UPDATE methods SET wiki_page = ?, wiki_page_id = ? WHERE id = ?').run(
        original.wiki_page,
        original.wiki_page_id,
        row.id
      );
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  it('matches a guide by its stored page id after the page was renamed', () => {
    const db = getDatabase();
    const guide = db
      .prepare('SELECT id, wiki_key, wiki_page_id FROM guides WHERE wiki_key = ?')
      .get(OTHER_GUIDE_PAGE);
    db.prepare('UPDATE guides SET wiki_key = ?, wiki_page_id = ? WHERE id = ?').run(
      'Money making guide/The old guide title',
      525252,
      guide.id
    );
    try {
      const result = reviewLedger.applyReviewLedger({
        ledger: {
          version: 1,
          entries: [
            outdatedEntry(
              { game: 'rs3', page: OTHER_GUIDE_PAGE, pageId: 525252 },
              'the guide page was renamed',
              { kind: 'guide' }
            )
          ]
        }
      });

      expect(result.matched).toBe(1);
      expect(result.unmatched).toEqual([]);
      expect(db.prepare('SELECT review_status, review_reason FROM guides WHERE id = ?').get(guide.id)).toEqual({
        review_status: 'outdated',
        review_reason: 'the guide page was renamed'
      });
    } finally {
      db.prepare('UPDATE guides SET wiki_key = ?, wiki_page_id = ? WHERE id = ?').run(
        guide.wiki_key,
        guide.wiki_page_id,
        guide.id
      );
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  it('does not fall back to the title when the stored page id disagrees', () => {
    const db = getDatabase();
    const row = methodByPage(METHOD_PAGE);
    const original = db.prepare('SELECT wiki_page_id FROM methods WHERE id = ?').get(row.id);
    db.prepare('UPDATE methods SET wiki_page_id = ? WHERE id = ?').run(999111, row.id);
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = reviewLedger.applyReviewLedger({
        ledger: {
          version: 1,
          entries: [
            outdatedEntry(
              { game: 'rs3', page: METHOD_PAGE, version: null, pageId: 999222 },
              'a stale page id'
            )
          ]
        }
      });

      expect(result.matched).toBe(0);
      expect(result.unmatched).toEqual([`method:rs3:${METHOD_PAGE}:`]);
      expect(methodByPage(METHOD_PAGE).review_status).toBe('unreviewed');
      expect(error.mock.calls.map((call) => String(call[0])).join('\n')).toContain(METHOD_PAGE);
    } finally {
      error.mockRestore();
      db.prepare('UPDATE methods SET wiki_page_id = ? WHERE id = ?').run(original.wiki_page_id, row.id);
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  it('still matches by title when the entry has no page id', () => {
    const db = getDatabase();
    const row = methodByPage(METHOD_PAGE);
    const original = db.prepare('SELECT wiki_page_id FROM methods WHERE id = ?').get(row.id);
    db.prepare('UPDATE methods SET wiki_page_id = ? WHERE id = ?').run(777333, row.id);
    try {
      const result = reviewLedger.applyReviewLedger({
        ledger: {
          version: 1,
          entries: [
            outdatedEntry({ game: 'rs3', page: METHOD_PAGE, version: null }, 'an entry from before ids')
          ]
        }
      });

      expect(result.matched).toBe(1);
      expect(methodByPage(METHOD_PAGE)).toMatchObject({
        review_status: 'outdated',
        review_reason: 'an entry from before ids'
      });
    } finally {
      db.prepare('UPDATE methods SET wiki_page_id = ? WHERE id = ?').run(original.wiki_page_id, row.id);
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  it('keeps the version filter when matching by page id', () => {
    const db = getDatabase();
    const rows = db.prepare('SELECT id, wiki_page_id FROM methods WHERE wiki_page = ?').all(VARIANT_PAGE);
    try {
      db.prepare('UPDATE methods SET wiki_page_id = ? WHERE wiki_page = ?').run(888444, VARIANT_PAGE);
      const result = reviewLedger.applyReviewLedger({
        ledger: {
          version: 1,
          entries: [
            outdatedEntry(
              { game: 'rs3', page: VARIANT_PAGE, version: 'with knife', pageId: 888444 },
              'only the knife variant'
            )
          ]
        }
      });

      expect(result.matched).toBe(1);
      expect(methodByPage(VARIANT_PAGE, 'with knife')).toMatchObject({
        review_status: 'outdated',
        review_reason: 'only the knife variant'
      });
      expect(methodByPage(VARIANT_PAGE, 'without knife').review_status).toBe('unreviewed');
    } finally {
      for (const row of rows) {
        db.prepare('UPDATE methods SET wiki_page_id = ? WHERE id = ?').run(row.wiki_page_id, row.id);
      }
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    }
  });

  // --- Same-labelled siblings (issues #1199, #1222, #1232) -------------------
  //
  // SIBLING_PAGE stores two wiki-mmg rows that share the wiki's version label
  // 'with knife' and differ only in variant_key ('with knife', 'with knife
  // #2'). One ledger entry is one review of one occurrence: it may label the
  // occurrence its identity names exactly, never its same-labelled sibling.

  describe('a version entry and its same-labelled siblings (#1232)', () => {
    const storedSiblings = () =>
      getDatabase()
        .prepare(
          'SELECT id, variant_key, wiki_revision_id FROM methods WHERE wiki_page = ? ORDER BY variant_key'
        )
        .all(SIBLING_PAGE);

    afterEach(() => {
      reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
    });

    it('verifies only the occurrence it names, not its same-labelled sibling', () => {
      const rows = storedSiblings();
      expect(rows.map((r) => r.variant_key)).toEqual(['with knife', 'with knife #2']);
      // One review of the bare-key occurrence; the page-grain revision both
      // rows share is recorded, so a sibling cannot be told apart by it.
      const entry = validEntry({
        identity: { game: 'rs3', page: SIBLING_PAGE, version: 'with knife' },
        wikiRevisionId: rows[0].wiki_revision_id
      });
      const result = reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });

      expect(result.applied).toBe(true);
      expect(result.matched).toBe(1);
      const statusOf = (id) =>
        getDatabase().prepare('SELECT review_status FROM methods WHERE id = ?').get(id).review_status;
      expect(statusOf(rows[0].id)).toBe('verified');
      expect(statusOf(rows[1].id)).toBe('unreviewed');
    });

    it('matches an entry that names the sibling occurrence by its variantKey', () => {
      const rows = storedSiblings();
      const entry = validEntry({
        identity: { game: 'rs3', page: SIBLING_PAGE, version: 'with knife', variantKey: 'with knife #2' },
        wikiRevisionId: rows[1].wiki_revision_id
      });
      const result = reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });

      expect(result.applied).toBe(true);
      expect(result.matched).toBe(1);
      const statusOf = (id) =>
        getDatabase().prepare('SELECT review_status FROM methods WHERE id = ?').get(id).review_status;
      expect(statusOf(rows[1].id)).toBe('verified');
      expect(statusOf(rows[0].id)).toBe('unreviewed');
    });

    it('keeps a page-wide entry covering every variant of the page, siblings included', () => {
      const rows = storedSiblings();
      const entry = validEntry({
        identity: { game: 'rs3', page: SIBLING_PAGE, version: null },
        wikiRevisionId: rows[0].wiki_revision_id
      });
      const result = reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });

      expect(result.applied).toBe(true);
      expect(result.matched).toBe(2);
      const statusOf = (id) =>
        getDatabase().prepare('SELECT review_status FROM methods WHERE id = ?').get(id).review_status;
      expect(statusOf(rows[0].id)).toBe('verified');
      expect(statusOf(rows[1].id)).toBe('verified');
    });

    it('applies an occurrence-specific status over a page-wide one in either file order', () => {
      const rows = storedSiblings();
      const pageWide = validEntry({
        identity: { game: 'rs3', page: SIBLING_PAGE, version: null },
        wikiRevisionId: rows[0].wiki_revision_id
      });
      const sibling = validEntry({
        identity: { game: 'rs3', page: SIBLING_PAGE, version: 'with knife', variantKey: 'with knife #2' },
        status: 'outdated',
        reviewer: null,
        reviewedAt: null,
        wikiRevisionId: null,
        reason: 'the sibling moved on',
        history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }]
      });
      const statusOf = (id) =>
        getDatabase().prepare('SELECT review_status FROM methods WHERE id = ?').get(id).review_status;

      reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [pageWide, sibling] } });
      expect(statusOf(rows[1].id)).toBe('outdated');
      expect(statusOf(rows[0].id)).toBe('verified');

      reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [sibling, pageWide] } });
      expect(statusOf(rows[1].id)).toBe('outdated');
      expect(statusOf(rows[0].id)).toBe('verified');
    });
  });
});

// --- The API fields ---------------------------------------------------------

describe('review fields in the API', () => {
  it('are on the method list and detail, and null for a custom method', async () => {
    const list = await request(app).get('/api/methods?origin=wiki&limit=200');
    expect(list.status).toBe(200);
    const listed = list.body.methods.find((m) => m.wiki_page === METHOD_PAGE);
    expect(listed).toMatchObject({
      review_status: 'verified',
      reviewed_at: '2026-12-20',
      review_reason: null,
      duplicate_of: null
    });

    const detail = await request(app).get(`/api/methods/${listed.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.method).toMatchObject({
      review_status: 'verified',
      reviewed_at: '2026-12-20',
      review_reason: null,
      duplicate_of: null
    });

    const created = await request(app)
      .post('/api/methods')
      .send({
        name: 'My own method',
        skill: 'Smithing',
        category: 'production',
        members: false,
        inputs: [{ id: 453, quantity: 2 }],
        outputs: [{ id: 2353, quantity: 1 }],
        base_xp: 10,
        iterations_per_hour: 120
      });
    expect(created.status).toBe(201);
    expect(created.body.method).toMatchObject({
      source: 'custom',
      review_status: null,
      reviewed_at: null,
      review_reason: null,
      duplicate_of: null
    });

    const customDetail = await request(app).get(`/api/methods/${created.body.method.id}`);
    expect(customDetail.body.method).toMatchObject({
      review_status: null,
      reviewed_at: null,
      review_reason: null,
      duplicate_of: null
    });
  });

  it('are on the guide list and detail, and null for a copy', async () => {
    const list = await request(app).get('/api/guides?limit=100');
    expect(list.status).toBe(200);
    const listed = list.body.guides.find((g) => g.wiki_key === GUIDE_PAGE);
    expect(listed).toMatchObject({
      review_status: 'duplicate',
      reviewed_at: '2026-12-18',
      review_reason: null,
      duplicate_of: `method:rs3:${METHOD_PAGE}:`
    });

    const detail = await request(app).get(`/api/guides/${listed.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ review_status: 'duplicate', reviewed_at: '2026-12-18' });

    const copy = await request(app).post(`/api/guides/${listed.id}/duplicate`);
    expect(copy.status).toBe(201);
    expect(copy.body.guide).toMatchObject({
      origin: 'copy',
      review_status: null,
      reviewed_at: null,
      review_reason: null,
      duplicate_of: null
    });
    const copyDetail = await request(app).get(`/api/guides/${copy.body.guide.id}`);
    expect(copyDetail.body).toMatchObject({
      origin: 'copy',
      review_status: null,
      reviewed_at: null,
      review_reason: null,
      duplicate_of: null
    });
  });
});




describe('ledger entry ordering (regression)', () => {
  beforeAll(async () => {
    setBuckets();
    await harvest();
    await syncGuides();
    await request(app).get('/api/methods?origin=seed');
  }, 30000);

  it('applies a page-wide entry and a variant entry in either file order with the same result', () => {
    const revRow = getDatabase().prepare('SELECT wiki_revision_id FROM methods WHERE wiki_page = ?').get(VARIANT_PAGE);
    const rev = revRow && revRow.wiki_revision_id != null ? revRow.wiki_revision_id : 99;
    const pageWideVerified = {
      kind: 'method',
      identity: { game: 'rs3', page: VARIANT_PAGE, version: null },
      status: 'verified',
      reviewer: 'Reviewer',
      reviewedAt: '2026-12-21',
      wikiRevisionId: rev,
      reason: null,
      duplicateOf: null,
      history: [{ status: 'verified', at: '2026-12-21', by: 'Reviewer' }]
    };
    const variantOutdated = {
      kind: 'method',
      identity: { game: 'rs3', page: VARIANT_PAGE, version: 'with knife' },
      status: 'outdated',
      reviewer: null,
      reviewedAt: null,
      wikiRevisionId: null,
      reason: 'wiki moved on',
      duplicateOf: null,
      history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }]
    };

    reviewLedger.applyReviewLedger({
      ledger: { version: 1, entries: [pageWideVerified, variantOutdated] }
    });
    const first = {
      withKnife: methodByPage(VARIANT_PAGE, 'with knife').review_status,
      withoutKnife: methodByPage(VARIANT_PAGE, 'without knife').review_status
    };

    reviewLedger.applyReviewLedger({
      ledger: { version: 1, entries: [variantOutdated, pageWideVerified] }
    });
    const second = {
      withKnife: methodByPage(VARIANT_PAGE, 'with knife').review_status,
      withoutKnife: methodByPage(VARIANT_PAGE, 'without knife').review_status
    };

    expect(first).toEqual({ withKnife: 'outdated', withoutKnife: 'verified' });
    expect(second).toEqual(first);

    const pageWideOutdated = {
      ...pageWideVerified,
      status: 'outdated',
      reason: 'wiki moved on',
      reviewer: null,
      reviewedAt: null,
      wikiRevisionId: null,
      history: [{ status: 'outdated', at: '2026-12-21', by: 'Reviewer' }]
    };
    const variantVerified = {
      ...variantOutdated,
      status: 'verified',
      reason: null,
      reviewer: 'Reviewer',
      reviewedAt: '2026-12-21',
      wikiRevisionId: rev,
      history: [{ status: 'verified', at: '2026-12-21', by: 'Reviewer' }]
    };

    reviewLedger.applyReviewLedger({
      ledger: { version: 1, entries: [pageWideOutdated, variantVerified] }
    });
    const third = {
      withKnife: methodByPage(VARIANT_PAGE, 'with knife').review_status,
      withoutKnife: methodByPage(VARIANT_PAGE, 'without knife').review_status
    };

    reviewLedger.applyReviewLedger({
      ledger: { version: 1, entries: [variantVerified, pageWideOutdated] }
    });
    const fourth = {
      withKnife: methodByPage(VARIANT_PAGE, 'with knife').review_status,
      withoutKnife: methodByPage(VARIANT_PAGE, 'without knife').review_status
    };

    expect(third).toEqual({ withKnife: 'verified', withoutKnife: 'outdated' });
    expect(fourth).toEqual(third);
  });
});

// --- The batch folder beside the main file (issue #1274) ---------------------
//
// The ledger is the main file plus the batch folder beside it: every *.json
// in <the main file's dir>/method-reviews/ is appended, in file-name order,
// after the main file's entries, and the whole combined ledger is validated
// before anything is applied. An audit batch lands there as one file per
// pull request, so two batches cut from the same master cannot both insert
// into backend/src/data/method-reviews.json and conflict.

describe('the batch folder beside the main file', () => {
  const BATCH_MAIN_DIR = path.join(dataDir, 'ledger-main-with-folder');
  const BATCH_MAIN = path.join(BATCH_MAIN_DIR, 'method-reviews.json');
  const BATCH_FOLDER = path.join(BATCH_MAIN_DIR, 'method-reviews');
  // The folder beside the fixture ledger: the default path applyReviewLedger
  // reads (RS_CALC_REVIEW_LEDGER is LEDGER_PATH at module scope).
  const DEFAULT_FOLDER = path.join(dataDir, 'method-reviews');

  const batchEntry = (page, overrides = {}) => ({
    kind: 'method',
    identity: { game: 'rs3', page, version: null },
    status: 'outdated',
    reviewer: null,
    reviewedAt: '2026-12-26',
    wikiRevisionId: null,
    reason: 'the batch folder says so',
    duplicateOf: null,
    history: [{ status: 'outdated', at: '2026-12-26', by: 'Batch Reviewer' }],
    ...overrides
  });

  const writeBatch = (folder, name, data) => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, name),
      typeof data === 'string' ? data : JSON.stringify(data, null, 2)
    );
  };

  afterEach(() => {
    fs.rmSync(BATCH_FOLDER, { recursive: true, force: true });
    fs.rmSync(DEFAULT_FOLDER, { recursive: true, force: true });
    fs.rmSync(BATCH_MAIN_DIR, { recursive: true, force: true });
    reviewLedger.applyReviewLedger({ ledger: FIXTURE_LEDGER });
  });

  it('appends every batch file’s entries to the main file’s, in file-name order', () => {
    fs.mkdirSync(BATCH_MAIN_DIR, { recursive: true });
    const main = { version: 1, entries: [batchEntry('Money making guide/Main file page')] };
    fs.writeFileSync(BATCH_MAIN, JSON.stringify(main, null, 2));
    writeBatch(BATCH_FOLDER, 'notes.txt', 'not json, and not a .json file');
    // Written out of name order on purpose: the read order is the names'.
    writeBatch(BATCH_FOLDER, 'batch-002.json', { entries: [batchEntry('Money making guide/Second batch')] });
    writeBatch(BATCH_FOLDER, 'batch-001.json', {
      entries: [batchEntry('Money making guide/First batch'), batchEntry('Money making guide/First batch, second entry')]
    });
    writeBatch(BATCH_FOLDER, 'batch-010.json', { entries: [batchEntry('Money making guide/Tenth batch')] });

    const loaded = reviewLedger.loadLedger(BATCH_MAIN, { reload: true });
    expect(loaded.entries.map((entry) => entry.identity.page)).toEqual([
      'Money making guide/Main file page',
      'Money making guide/First batch',
      'Money making guide/First batch, second entry',
      'Money making guide/Second batch',
      'Money making guide/Tenth batch'
    ]);
    // The envelope comes from the main file alone, and the whole validates.
    expect(loaded.version).toBe(1);
    expect(reviewLedger.validateLedger(loaded)).toEqual([]);
  });

  it('is the main file exactly, when no batch folder exists', () => {
    const onDisk = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    expect(reviewLedger.loadLedger(LEDGER_PATH, { reload: true })).toEqual(onDisk);
  });

  it('applies a valid batch file’s statuses after the main file’s entries', () => {
    // The 'without knife' variant has no entry in the fixture ledger, so the
    // batch file's entry is the only one that can set its status.
    writeBatch(DEFAULT_FOLDER, 'batch-001.json', {
      entries: [batchEntry(VARIANT_PAGE, { version: 'without knife' })]
    });
    const result = reviewLedger.applyReviewLedger();

    expect(result.applied).toBe(true);
    expect(result.entries).toBe(FIXTURE_LEDGER.entries.length + 1);
    const row = methodByPage(VARIANT_PAGE, 'without knife');
    expect(row).toMatchObject({ review_status: 'outdated', review_reason: 'the batch folder says so' });
  });

  it('fails the whole ledger on a duplicate identity that spans the main file and a batch file', () => {
    // Same identity as the fixture ledger's first entry.
    writeBatch(DEFAULT_FOLDER, 'batch-001.json', { entries: [batchEntry(METHOD_PAGE)] });
    const before = reviewSnapshot();
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = reviewLedger.applyReviewLedger();

      expect(result.applied).toBe(false);
      const duplicate = result.problems.find((problem) => problem.message.includes('already used by'));
      expect(duplicate).toMatchObject({ path: `entries[${FIXTURE_LEDGER.entries.length}].identity` });
      expect(duplicate.message).toContain(`method:rs3:${METHOD_PAGE}:`);
      const logged = error.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('already used by');
      expect(reviewSnapshot()).toEqual(before);
    } finally {
      error.mockRestore();
    }
  });

  it('fails the whole ledger on a duplicate identity across two batch files', () => {
    writeBatch(DEFAULT_FOLDER, 'batch-001.json', { entries: [batchEntry('Money making guide/Both batches')] });
    writeBatch(DEFAULT_FOLDER, 'batch-002.json', { entries: [batchEntry('Money making guide/Both batches')] });
    const before = reviewSnapshot();
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = reviewLedger.applyReviewLedger();

      expect(result.applied).toBe(false);
      const duplicate = result.problems.find((problem) => problem.message.includes('already used by'));
      expect(duplicate).toMatchObject({
        path: `entries[${FIXTURE_LEDGER.entries.length + 1}].identity`,
        message: expect.stringContaining('method:rs3:Money making guide/Both batches:')
      });
      expect(reviewSnapshot()).toEqual(before);
    } finally {
      error.mockRestore();
    }
  });

  it('fails the whole ledger when a batch file does not parse', () => {
    writeBatch(DEFAULT_FOLDER, 'batch-001.json', '{"entries": [oops');
    const before = reviewSnapshot();
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = reviewLedger.applyReviewLedger();

      expect(result.applied).toBe(false);
      const logged = error.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('batch-001.json');
      expect(reviewSnapshot()).toEqual(before);
    } finally {
      error.mockRestore();
    }
  });

  it('fails the whole ledger when a batch file has no entries array', () => {
    writeBatch(DEFAULT_FOLDER, 'batch-001.json', { batch: 1, note: 'a worksheet, not a ledger' });
    const before = reviewSnapshot();
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = reviewLedger.applyReviewLedger();

      expect(result.applied).toBe(false);
      const logged = error.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('entries array');
      expect(reviewSnapshot()).toEqual(before);
    } finally {
      error.mockRestore();
    }
  });
});
