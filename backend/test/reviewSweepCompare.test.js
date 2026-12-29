// backend/scripts/review-sweep.js compare -- the field-by-field re-read of
// the sweep-verified method rows (issue #1458). The one-pass sweep verified
// its entries on "page exists, no flag"; compare re-reads each sweep-verified
// METHOD entry's page through the Bucket client the harvest itself reads and
// compares the stored row against it: page id, name, category, members flag,
// stated profit, requirements, with a redirect's target named beside them.
// The suite pins the scope (a recipe entry, a hand-written review and a
// sweep-written outdated entry are never requested), the request budget (one
// Bucket read per page), the drift report's stored-vs-page values, the
// unmatched and missing-page findings, the cache reuse, and that compare
// writes nothing into the ledger folder. The wiki and Bucket clients are
// stubbed at the module boundary: no test here reaches the network (the
// offline guard fails the suite if one did), and the census read path is
// rejected outright -- compare never takes it.
'use strict';

const fs = require('fs');
const path = require('path');

jest.mock('../src/services/wiki', () => {
  const actual = jest.requireActual('../src/services/wiki');
  return { ...actual, apiGet: jest.fn(), fetchRawPage: jest.fn(), resolveTitles: jest.fn() };
});
jest.mock('../src/services/wikiBucket', () => {
  const actual = jest.requireActual('../src/services/wikiBucket');
  return { ...actual, fetchAllRows: jest.fn() };
});

const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();

const reviewLedger = require('../src/services/reviewLedger');
const wiki = require('../src/services/wiki');
const wikiBucket = require('../src/services/wikiBucket');
const { getDatabase } = require('../src/models/database');
const { ensureMethodColumns } = require('../src/services/methodsSeed');
const sweep = require('../scripts/review-sweep');

// --- Fixture -----------------------------------------------------------------

const CLEAN_PAGE = 'Money making guide/Compare clean';
const TWO_VARIANT_PAGE = 'Money making guide/Compare two variants';
const RENAMED_PAGE = 'Money making guide/Compare old name';
const RENAME_TARGET = 'Money making guide/Compare new name';
const IDDRIFT_PAGE = 'Money making guide/Compare moved id';
const FACTDRIFT_PAGE = 'Money making guide/Compare drifted facts';
const VARIANTGONE_PAGE = 'Money making guide/Compare variant gone';
const MISSING_PAGE = 'Money making guide/Compare gone';
const UNREADABLE_PAGE = 'Money making guide/Compare unreadable';
const RECIPE_PAGE = 'Compare recipe page';
const HAND_PAGE = 'Money making guide/Compare hand verified';
const OUTDATED_PAGE = 'Money making guide/Compare outdated';
const UNMATCHED_PAGE = 'Money making guide/Compare unmatched';

// The page each Bucket read lands on: a redirect is followed, the way the
// harvest itself reads today's page.
const BUCKET_ROWS = {
  [CLEAN_PAGE]: [
    {
      page_name: CLEAN_PAGE,
      json: JSON.stringify({ members: 'Yes', category: 'gathering', prices: { default_value: '1234567', default_kph: '500' } }),
      skill: [],
      obsolete: false
    }
  ],
  [TWO_VARIANT_PAGE]: [
    {
      page_name: TWO_VARIANT_PAGE,
      json: JSON.stringify({ version: 'A', members: 'Yes', category: 'combat', prices: { default_value: '100' } }),
      skill: [],
      obsolete: false
    },
    {
      page_name: TWO_VARIANT_PAGE,
      json: JSON.stringify({ version: 'B', members: 'No', category: 'combat', prices: { default_value: '200' } }),
      skill: [],
      obsolete: false
    }
  ],
  [RENAME_TARGET]: [
    {
      page_name: RENAME_TARGET,
      json: JSON.stringify({ members: 'Yes', category: 'gathering', prices: { default_value: '500' } }),
      skill: [],
      obsolete: false
    }
  ],
  [IDDRIFT_PAGE]: [
    {
      page_name: IDDRIFT_PAGE,
      json: JSON.stringify({ members: 'Yes', category: 'combat', prices: { default_value: '77' } }),
      skill: [],
      obsolete: false
    }
  ],
  [FACTDRIFT_PAGE]: [
    {
      page_name: FACTDRIFT_PAGE,
      json: JSON.stringify({
        members: 'No',
        category: 'Collecting',
        prices: { default_value: '999' },
        quest: '<span data-mmg-quest="Dragon Slayer"></span>'
      }),
      skill: [],
      obsolete: false
    }
  ],
  [VARIANTGONE_PAGE]: [
    {
      page_name: VARIANTGONE_PAGE,
      json: JSON.stringify({ version: 'New label', members: 'Yes', category: 'combat', prices: { default_value: '10' } }),
      skill: [],
      obsolete: false
    }
  ],
  [UNREADABLE_PAGE]: [] // fetchAllRows throws for this one; the rows never land
};

const RESOLVED = {
  [CLEAN_PAGE]: { title: CLEAN_PAGE, page_id: 600, pageId: 600, missing: false, url: null },
  [TWO_VARIANT_PAGE]: { title: TWO_VARIANT_PAGE, page_id: 602, pageId: 602, missing: false, url: null },
  // A redirect: the canonical page keeps its id under the new title, so the
  // rename surfaces as name drift alone.
  [RENAMED_PAGE]: { title: RENAME_TARGET, page_id: 601, pageId: 601, missing: false, url: null },
  [IDDRIFT_PAGE]: { title: IDDRIFT_PAGE, page_id: 621, pageId: 621, missing: false, url: null },
  [FACTDRIFT_PAGE]: { title: FACTDRIFT_PAGE, page_id: 603, pageId: 603, missing: false, url: null },
  [VARIANTGONE_PAGE]: { title: VARIANTGONE_PAGE, page_id: 604, pageId: 604, missing: false, url: null },
  [MISSING_PAGE]: { title: null, page_id: null, pageId: null, missing: true, url: null },
  [UNREADABLE_PAGE]: { title: UNREADABLE_PAGE, page_id: 606, pageId: 606, missing: false, url: null }
};

// The history note a sweep-written status carries (evidence only: since
// #1456 compare identifies the sweep's own entries by their entry-level
// `reviewer` field, never by note text).
const SWEEP_NOTE =
  'sweep verdict (backend/scripts/review-sweep.js, runescape.wiki read live through services/wiki.js under the shared politeness budget): the page is clean';

function sweepEntry(overrides) {
  return {
    kind: 'method',
    identity: { game: 'rs3', page: null, version: null },
    status: 'verified',
    reviewer: 'review-sweep',
    reviewedAt: '2026-12-29',
    wikiRevisionId: 947887565,
    reason: null,
    duplicateOf: null,
    history: [{ status: 'verified', at: '2026-12-29', by: 'review-sweep', note: SWEEP_NOTE }],
    ...overrides
  };
}

const ENTRIES = [
  sweepEntry({ identity: { game: 'rs3', page: CLEAN_PAGE, version: null, variantKey: 'clean-hash', pageId: 600 } }),
  sweepEntry({ identity: { game: 'rs3', page: TWO_VARIANT_PAGE, version: 'A', pageId: 602 } }),
  sweepEntry({ identity: { game: 'rs3', page: TWO_VARIANT_PAGE, version: 'B', pageId: 602 } }),
  sweepEntry({ identity: { game: 'rs3', page: RENAMED_PAGE, version: null, variantKey: 'renamed-hash', pageId: 601 } }),
  sweepEntry({ identity: { game: 'rs3', page: IDDRIFT_PAGE, version: null, variantKey: 'iddrift-hash', pageId: 620 } }),
  sweepEntry({ identity: { game: 'rs3', page: FACTDRIFT_PAGE, version: null, variantKey: 'factdrift-hash', pageId: 603 } }),
  sweepEntry({ identity: { game: 'rs3', page: VARIANTGONE_PAGE, version: 'Old label', pageId: 604 } }),
  sweepEntry({ identity: { game: 'rs3', page: MISSING_PAGE, version: null, variantKey: 'gone-hash', pageId: 605 } }),
  sweepEntry({ identity: { game: 'rs3', page: UNREADABLE_PAGE, version: null, variantKey: 'unreadable-hash', pageId: 606 } }),
  // Out of compare's scope, each with its own page: a recipe the sweep
  // verified, a hand-written review, a sweep-written outdated status, and a
  // sweep-verified method whose stored row this data directory does not hold.
  sweepEntry({
    kind: 'recipe',
    identity: { game: 'rs3', page: RECIPE_PAGE, version: null, variantKey: 'recipe-hash', pageId: 901 }
  }),
  sweepEntry({
    identity: { game: 'rs3', page: HAND_PAGE, version: null, variantKey: 'hand-hash', pageId: 607 },
    // A hand review: its own reviewer in the field — the field compare reads
    // to tell the sweep's entries from hand ones (issue #1456) — and its own
    // history record.
    reviewer: 'factory-audit',
    history: [
      {
        status: 'verified',
        at: '2026-12-29',
        by: 'factory-audit',
        note: 'hand review: the page was re-read and every reviewed field is unchanged'
      }
    ]
  }),
  sweepEntry({
    identity: { game: 'rs3', page: OUTDATED_PAGE, version: null, variantKey: 'outdated-hash', pageId: 608 },
    status: 'outdated',
    reason: 'The wiki tags the page with a maintenance flag ({{Obsolete}}).',
    history: [
      { status: 'outdated', at: '2026-12-29', by: 'factory-audit', note: `${SWEEP_NOTE}; the row is flipped to outdated` }
    ]
  }),
  sweepEntry({ identity: { game: 'rs3', page: UNMATCHED_PAGE, version: null, variantKey: 'unmatched-hash', pageId: 699 } })
];

// The throwaway database, with the columns the app adds at startup.
const db = getDatabase();
ensureMethodColumns(db);
reviewLedger.ensureReviewColumns(db);

function insertMethodRow(row) {
  db.prepare(
    `INSERT INTO methods (slug, name, source, category, members, requirements, stated_profit,
                          wiki_page, wiki_page_id, wiki_revision_id, version, version_label,
                          variant_label, variant_key, wiki_url, review_status, review_reason)
     VALUES (@slug, @name, @source, @category, @members, @requirements, @stated_profit,
             @wiki_page, @wiki_page_id, @wiki_revision_id, @version, @version_label,
             @variant_label, @variant_key, @wiki_url, @review_status, @review_reason)`
  ).run({
    slug: null,
    source: 'wiki-mmg',
    category: null,
    members: 1,
    requirements: '[]',
    stated_profit: null,
    wiki_page: null,
    wiki_page_id: null,
    wiki_revision_id: null,
    version: null,
    version_label: null,
    variant_label: null,
    variant_key: null,
    wiki_url: null,
    review_status: 'verified',
    review_reason: null,
    ...row
  });
}

insertMethodRow({
  name: 'Compare clean',
  category: 'gathering',
  members: 1,
  stated_profit: 1234567,
  wiki_page: CLEAN_PAGE,
  wiki_page_id: 600,
  wiki_revision_id: 6001,
  variant_key: 'clean-hash'
});
insertMethodRow({
  name: 'Compare two variants (A)',
  category: 'combat',
  members: 1,
  stated_profit: 100,
  wiki_page: TWO_VARIANT_PAGE,
  wiki_page_id: 602,
  wiki_revision_id: 6021,
  version: 'A',
  version_label: 'A',
  variant_label: 'A',
  variant_key: 'A'
});
insertMethodRow({
  name: 'Compare two variants (B)',
  category: 'combat',
  members: 0,
  stated_profit: 200,
  wiki_page: TWO_VARIANT_PAGE,
  wiki_page_id: 602,
  wiki_revision_id: 6021,
  version: 'B',
  version_label: 'B',
  variant_label: 'B',
  variant_key: 'B'
});
insertMethodRow({
  name: 'Compare old name',
  category: 'gathering',
  members: 1,
  stated_profit: 500,
  wiki_page: RENAMED_PAGE,
  wiki_page_id: 601,
  wiki_revision_id: 6031,
  variant_key: 'renamed-hash'
});
insertMethodRow({
  name: 'Compare moved id',
  category: 'combat',
  members: 1,
  stated_profit: 77,
  wiki_page: IDDRIFT_PAGE,
  wiki_page_id: 620,
  wiki_revision_id: 6041,
  variant_key: 'iddrift-hash'
});
insertMethodRow({
  name: 'Compare drifted facts',
  category: 'combat',
  members: 1,
  stated_profit: 111,
  wiki_page: FACTDRIFT_PAGE,
  wiki_page_id: 603,
  wiki_revision_id: 6051,
  variant_key: 'factdrift-hash'
});
insertMethodRow({
  name: 'Compare variant gone (Old label)',
  category: 'combat',
  members: 1,
  stated_profit: 10,
  wiki_page: VARIANTGONE_PAGE,
  wiki_page_id: 604,
  wiki_revision_id: 6061,
  version: 'Old label',
  version_label: 'Old label',
  variant_label: 'Old label',
  variant_key: 'Old label'
});
insertMethodRow({
  name: 'Compare gone',
  category: 'gathering',
  members: 1,
  stated_profit: 12,
  wiki_page: MISSING_PAGE,
  wiki_page_id: 605,
  wiki_revision_id: 6071,
  variant_key: 'gone-hash'
});
insertMethodRow({
  name: 'Compare unreadable',
  category: 'gathering',
  members: 1,
  stated_profit: 13,
  wiki_page: UNREADABLE_PAGE,
  wiki_page_id: 606,
  wiki_revision_id: 6081,
  variant_key: 'unreadable-hash'
});
insertMethodRow({
  name: 'Compare recipe page row',
  source: 'wiki-recipe',
  wiki_page: RECIPE_PAGE,
  wiki_page_id: 901,
  wiki_revision_id: 9001,
  variant_key: 'recipe-hash'
});
insertMethodRow({
  name: 'Compare hand verified',
  wiki_page: HAND_PAGE,
  wiki_page_id: 607,
  wiki_revision_id: 6091,
  variant_key: 'hand-hash'
});
insertMethodRow({
  name: 'Compare outdated',
  wiki_page: OUTDATED_PAGE,
  wiki_page_id: 608,
  wiki_revision_id: 6101,
  variant_key: 'outdated-hash'
});
// No row for UNMATCHED_PAGE: the ledger entry names an identity this data
// directory does not hold.

// --- Environment -------------------------------------------------------------

const LEDGER_ENV = 'RS_CALC_REVIEW_LEDGER';
const previousLedgerEnv = process.env[LEDGER_ENV];
let ledgerFile;
let ledgerFolder;

beforeAll(() => {
  ledgerFile = path.join(dataDir, 'compare-ledger.json');
  ledgerFolder = path.join(dataDir, 'method-reviews');
  fs.mkdirSync(ledgerFolder, { recursive: true });
  fs.writeFileSync(ledgerFile, `${JSON.stringify({ version: 1, entries: ENTRIES }, null, 2)}\n`, 'utf8');
  process.env[LEDGER_ENV] = ledgerFile;
});

afterAll(() => {
  if (previousLedgerEnv === undefined) delete process.env[LEDGER_ENV];
  else process.env[LEDGER_ENV] = previousLedgerEnv;
});

function stubClients() {
  wiki.resolveTitles.mockImplementation(async (titles) => {
    const list = Array.isArray(titles) ? titles : [titles];
    return new Map(
      list.map((title) => [
        title,
        RESOLVED[title] || { title: null, page_id: null, pageId: null, missing: true, url: null }
      ])
    );
  });
  // compare re-reads pages through the Bucket client alone: the census read
  // path must never fire.
  wiki.apiGet.mockRejectedValue(new Error('compare must not read pages through the census path'));
  wiki.fetchRawPage.mockRejectedValue(new Error('compare must not read pages through the census path'));
  wikiBucket.fetchAllRows.mockImplementation(async (bucket, select, options) => {
    expect(bucket).toBe('money_making_guide');
    const page = options.where.value;
    // The unreadable page's read fails, the way an unreadable response does;
    // every other fixture page answers its rows.
    if (page === UNREADABLE_PAGE) throw new Error(`unexpected Bucket read for ${JSON.stringify(page)}`);
    if (!(page in BUCKET_ROWS)) throw new Error(`unexpected Bucket read for ${JSON.stringify(page)}`);
    return BUCKET_ROWS[page];
  });
}

beforeEach(() => {
  wiki.resolveTitles.mockReset();
  wiki.apiGet.mockReset();
  wiki.fetchRawPage.mockReset();
  wikiBucket.fetchAllRows.mockReset();
  stubClients();
});

function requestedPages() {
  return wikiBucket.fetchAllRows.mock.calls.map((call) => call[2].where.value);
}

function findDrifted(report, identityKey) {
  return report.drifted.find((item) => item.identityKey === identityKey) || null;
}

// --- The compare run ---------------------------------------------------------

describe('review-sweep compare', () => {
  it('reports drifted rows with stored and page values and exit code 0 (drift is a queue, not a gate)', async () => {
    const { code, report } = await sweep.runCompare({ dataDir });
    expect(code).toBe(0);
    expect(report.mode).toBe('compare');
    expect(report.clean).toBe(false);
    expect(report.entriesSelected).toBe(10);
    expect(report.entriesMatched).toBe(9);
    expect(report.entriesUnmatched).toEqual(['method:rs3:Money making guide/Compare unmatched:unmatched-hash']);
    expect(report.rowsCompared).toBe(9);
    expect(report.rowsUnchanged).toBe(3);
    expect(report.driftedCount).toBe(6);
  });

  it('a drifted name is reported with the stored and page values, the redirect named', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    const item = findDrifted(report, `method:rs3:${RENAMED_PAGE}:renamed-hash`);
    expect(item).not.toBeNull();
    expect(item.live.redirect).toBe(RENAME_TARGET);
    expect(item.drifts).toEqual([
      {
        field: 'name',
        stored: 'Compare old name',
        page: 'Compare new name',
        detail: `the stored title now redirects to ${JSON.stringify(RENAME_TARGET)}`
      }
    ]);
  });

  it('an unchanged row is not reported', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    expect(findDrifted(report, `method:rs3:${CLEAN_PAGE}:clean-hash`)).toBeNull();
    expect(findDrifted(report, `method:rs3:${TWO_VARIANT_PAGE}:A`)).toBeNull();
    expect(findDrifted(report, `method:rs3:${TWO_VARIANT_PAGE}:B`)).toBeNull();
  });

  it('a page id move is reported for the row and for the ledger identity, with no redirect detail', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    const item = findDrifted(report, `method:rs3:${IDDRIFT_PAGE}:iddrift-hash`);
    expect(item.drifts).toEqual([
      { field: 'pageId', stored: 620, page: 621 },
      { field: 'identityPageId', stored: 620, page: 621 }
    ]);
  });

  it('a drifted category, members flag, stated profit and requirements are each reported', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    const item = findDrifted(report, `method:rs3:${FACTDRIFT_PAGE}:factdrift-hash`);
    expect(item.drifts).toEqual([
      { field: 'category', stored: 'combat', page: 'gathering' },
      { field: 'members', stored: true, page: false },
      { field: 'statedProfit', stored: 111, page: 999 },
      { field: 'requirements', stored: [], page: [{ type: 'quest', label: 'Dragon Slayer' }] }
    ]);
  });

  it('a variant the page no longer offers is reported once, naming what the page offers now', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    const item = findDrifted(report, `method:rs3:${VARIANTGONE_PAGE}:Old label`);
    expect(item.drifts).toEqual([
      {
        field: 'variant',
        stored: 'Old label',
        page: 'New label',
        detail: 'no variant row with this row\u2019s version label remains on the page'
      }
    ]);
  });

  it('a missing page is reported and never requested', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    const item = findDrifted(report, `method:rs3:${MISSING_PAGE}:gone-hash`);
    expect(item.drifts).toEqual([{ field: 'page', stored: MISSING_PAGE, page: 'missing', detail: 'the wiki answers the page as missing' }]);
    expect(requestedPages()).not.toContain(MISSING_PAGE);
  });

  it('an unreadable page is reported, not fatal', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    const item = findDrifted(report, `method:rs3:${UNREADABLE_PAGE}:unreadable-hash`);
    expect(item.drifts[0].field).toBe('page');
    expect(item.drifts[0].page).toBe('unreadable');
    expect(item.drifts[0].detail).toContain('unexpected Bucket read');
  });

  it('a recipe entry is never requested', async () => {
    await sweep.runCompare({ dataDir });
    expect(requestedPages()).not.toContain(RECIPE_PAGE);
    expect(JSON.stringify(wikiBucket.fetchAllRows.mock.calls)).not.toContain(RECIPE_PAGE);
  });

  it('a hand-verified entry is never requested', async () => {
    await sweep.runCompare({ dataDir });
    expect(JSON.stringify(wikiBucket.fetchAllRows.mock.calls)).not.toContain(HAND_PAGE);
  });

  it('a sweep-written outdated entry is never requested (compare reads only verified entries)', async () => {
    await sweep.runCompare({ dataDir });
    expect(JSON.stringify(wikiBucket.fetchAllRows.mock.calls)).not.toContain(OUTDATED_PAGE);
  });

  it('an entry whose stored row is gone is unmatched and never requested', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    expect(report.entriesUnmatched).toContain(`method:rs3:${UNMATCHED_PAGE}:unmatched-hash`);
    expect(JSON.stringify(wikiBucket.fetchAllRows.mock.calls)).not.toContain(UNMATCHED_PAGE);
    expect(findDrifted(report, `method:rs3:${UNMATCHED_PAGE}:unmatched-hash`)).toBeNull();
  });

  it('makes one request per page under the limiter, entries sharing a page included', async () => {
    const { report } = await sweep.runCompare({ dataDir });
    const pages = requestedPages();
    // Two entries share TWO_VARIANT_PAGE; the rename is read on its target.
    // The targets are read in their own code-unit order.
    expect(pages).toEqual([
      CLEAN_PAGE,
      FACTDRIFT_PAGE,
      IDDRIFT_PAGE,
      RENAME_TARGET,
      TWO_VARIANT_PAGE,
      UNREADABLE_PAGE,
      VARIANTGONE_PAGE
    ]);
    // The harvest's own select rides every read.
    expect(wikiBucket.fetchAllRows.mock.calls[0][1]).toEqual(['page_name', 'json', 'skill', 'obsolete']);
    // The unreadable page's read fails, so six of the seven targets answer.
    expect(report.pagesRead).toBe(pages.length - 1);
    expect(report.pagesMissing).toBe(1);
    // The page-id resolution rides one batched resolveTitles pass.
    expect(wiki.resolveTitles).toHaveBeenCalledTimes(1);
  });

  it('never writes to the ledger folder or the ledger file', async () => {
    const ledgerBefore = fs.readFileSync(ledgerFile, 'utf8');
    const folderBefore = fs.readdirSync(ledgerFolder).sort();
    await sweep.runCompare({ dataDir });
    expect(fs.readFileSync(ledgerFile, 'utf8')).toBe(ledgerBefore);
    expect(fs.readdirSync(ledgerFolder).sort()).toEqual(folderBefore);
    expect(folderBefore).toEqual([]);
  });

  it('--report writes the report file and --cache makes a re-run cost no second read', async () => {
    const reportFile = path.join(dataDir, 'compare-report.json');
    const cacheFile = path.join(dataDir, 'compare-cache.json');
    const first = await sweep.runCompare({ dataDir, report: reportFile, cache: cacheFile });
    expect(first.code).toBe(0);
    const written = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    expect(written.mode).toBe('compare');
    expect(written.driftedCount).toBe(first.report.driftedCount);
    expect(fs.existsSync(cacheFile)).toBe(true);

    wikiBucket.fetchAllRows.mockClear();
    const second = await sweep.runCompare({ dataDir, report: reportFile, cache: cacheFile });
    expect(wikiBucket.fetchAllRows).toHaveBeenCalledTimes(1); // only the unreadable page retries
    // The six readable pages ride the cache; a failed read is never cached.
    expect(second.report.pagesFromCache).toBe(first.report.pagesRead);
    expect(second.report.drifted).toEqual(first.report.drifted);
  });
});

// --- The pure helpers --------------------------------------------------------

describe('compare pure helpers', () => {
  it('storedNameBase strips one trailing parenthetical, the harvest\u2019s own suffix', () => {
    expect(sweep.storedNameBase('Incense sticks (Kwuarm)')).toBe('Incense sticks');
    expect(sweep.storedNameBase('Fletching logs')).toBe('Fletching logs');
    expect(sweep.storedNameBase('Name (label) (2)')).toBe('Name (label)');
  });

  it('deriveMmgRowFields derives the compared fields through the harvest\u2019s own parsers', () => {
    const row = {
      page_name: 'Money making guide/Killing something',
      json: JSON.stringify({
        version: 'Members',
        members: 'No',
        category: 'Collecting',
        prices: { default_value: '4567.4' },
        quest: '<span data-mmg-quest="recipe for disaster"></span>'
      }),
      obsolete: false
    };
    expect(sweep.deriveMmgRowFields(row)).toEqual({
      versionLabel: 'Members',
      name: 'Killing something',
      category: 'gathering',
      members: false,
      statedProfit: 4567,
      requirements: [{ type: 'quest', label: 'Recipe for disaster' }]
    });
  });

  it('deriveMmgRowFields returns null for a row the harvest would skip', () => {
    expect(sweep.deriveMmgRowFields({ page_name: 'X', json: '{}', obsolete: 1 })).toBeNull();
    expect(sweep.deriveMmgRowFields({ page_name: 'X', json: 'not json', obsolete: false })).toBeNull();
    expect(sweep.deriveMmgRowFields(null)).toBeNull();
  });

  it('compareStoredRow reports nothing for a row whose variant still carries the same facts', () => {
    const row = {
      id: 1,
      name: 'Killing something (Members)',
      category: 'gathering',
      members: 1,
      requirements: '[]',
      stated_profit: 4567,
      version: 'Members',
      wiki_page_id: 5
    };
    const derived = [
      {
        versionLabel: 'Members',
        name: 'Killing something',
        category: 'gathering',
        members: true,
        statedProfit: 4567,
        requirements: []
      }
    ];
    expect(
      sweep.compareStoredRow(row, derived, { livePageId: 5, identityPageId: 5, redirect: null })
    ).toEqual([]);
  });

  it('compareStoredRow tolerates a suffix the sibling set changed but reports a base rename', () => {
    const row = {
      id: 1,
      name: 'Killing something (Free-to-play)',
      category: 'gathering',
      members: 0,
      requirements: '[]',
      stated_profit: null,
      version: null,
      wiki_page_id: 5
    };
    const derived = [
      { versionLabel: null, name: 'Killing something', category: 'gathering', members: false, statedProfit: null, requirements: [] }
    ];
    expect(
      sweep.compareStoredRow(row, derived, { livePageId: 5, identityPageId: 5, redirect: null })
    ).toEqual([]);
    const renamed = derived.map((d) => ({ ...d, name: 'Killing something else' }));
    const drifts = sweep.compareStoredRow(row, renamed, { livePageId: 5, identityPageId: 5, redirect: null });
    expect(drifts).toEqual([{ field: 'name', stored: 'Killing something (Free-to-play)', page: 'Killing something else' }]);
  });

  it('compareStoredRow does not drift a name that is the page title\u2019s own parenthetical tail', () => {
    // The wiki page is titled "Smithing rune bolts (unf)"; the harvest stored
    // that tail verbatim (the row's real shape in the shipped ledger, whose
    // mechanical strip once reported it -- the #1458 real run's one finding).
    const row = {
      id: 1,
      name: 'Smithing rune bolts (unf)',
      category: 'processing',
      members: 0,
      requirements: JSON.stringify([{ type: 'skill', label: 'Smithing 50' }]),
      stated_profit: null,
      version: null,
      wiki_page_id: 716411
    };
    const derived = [
      {
        versionLabel: null,
        name: 'Smithing rune bolts (unf)',
        category: 'processing',
        members: false,
        statedProfit: null,
        requirements: [{ type: 'skill', label: 'Smithing 50' }]
      }
    ];
    expect(
      sweep.compareStoredRow(row, derived, { livePageId: 716411, identityPageId: 716411, redirect: null })
    ).toEqual([]);
    // A tail-only difference is the harvest's suffix mechanics, not page
    // drift: without a redirect the Bucket answers the queried title
    // verbatim, so the page tail cannot change under compare's read. A full
    // base rename drifts (the redirect test above), and its item names the
    // redirect.
    const retailed = derived.map((d) => ({ ...d, name: 'Smithing rune bolts (fp)' }));
    expect(
      sweep.compareStoredRow(row, retailed, { livePageId: 716411, identityPageId: 716411, redirect: null })
    ).toEqual([]);
  });
});

// --- The command surface -----------------------------------------------------

describe('compare command parsing', () => {
  it('parseArgs accepts compare with its flags', () => {
    const args = sweep.parseArgs(['compare', '--report', 'r.json', '--cache', 'c.json']);
    expect(args.command).toBe('compare');
    expect(args.report).toBe('r.json');
    expect(args.cache).toBe('c.json');
    expect(args.errors).toEqual([]);
  });

  it('the usage text names compare', () => {
    expect(sweep.USAGE).toContain('compare');
    expect(sweep.USAGE).toContain('--report <file>] [--cache <file>]');
  });

  it('an unknown command still names the three commands', () => {
    const args = sweep.parseArgs(['nope']);
    expect(args.errors).toEqual(['unknown command "nope"; expected scan, check or compare']);
  });
});
