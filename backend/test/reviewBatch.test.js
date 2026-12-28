const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();

const { getDatabase } = require('../src/models/database');
const { ensureMethodColumns } = require('../src/services/methodsSeed');
const reviewLedger = require('../src/services/reviewLedger');
const { isWikiPageUrl } = require('../../shared/wikiUrl');
const { pageUrl } = require('../src/services/wiki');
const {
  DEFAULT_BATCH_SIZE,
  CHANGED_REASON,
  parseArgs,
  compareRows,
  sliceBatch,
  listRows,
  toOutputRow,
  runValidate
} = require('../scripts/review-batch');

const SCRIPT_PATH = path.join(__dirname, '..', 'scripts', 'review-batch.js');

const MMG_PAGE = 'Money making guide/Fletching logs';
const OTHER_MMG_PAGE = 'Money making guide/Smelting steel bars';
const VERIFIED_PAGE = 'Money making guide/Already verified';
const RECIPE_PAGE = 'Steel bar';
const GUIDE_PAGE_A = 'Money making guide/Agility';
const GUIDE_PAGE_B = 'Money making guide/Buying feathers';
const NO_SUCH_PAGE = 'Money making guide/No such page';

// --- Fixture -----------------------------------------------------------------

// The throwaway database, with the columns the app adds at startup (the
// schema files record them; the PRAGMA-guarded steps create them).
const db = getDatabase();
ensureMethodColumns(db);
reviewLedger.ensureReviewColumns(db);

function insertMethod(row) {
  db.prepare(
    `INSERT INTO methods (id, slug, name, source, wiki_page, version, version_label, variant_label,
                          variant_key, wiki_page_id, wiki_revision_id, wiki_url, review_status, review_reason)
     VALUES (@id, @slug, @name, @source, @wiki_page, @version, @version_label, @variant_label,
             @variant_key, @wiki_page_id, @wiki_revision_id, @wiki_url, @review_status, @review_reason)`
  ).run({
    slug: null,
    wiki_page: null,
    version: null,
    version_label: null,
    variant_label: null,
    variant_key: null,
    wiki_page_id: null,
    wiki_revision_id: null,
    wiki_url: null,
    review_status: 'unreviewed',
    review_reason: null,
    ...row
  });
}

function insertGuide(row) {
  db.prepare(
    `INSERT INTO guides (id, wiki_key, origin, name, wiki_page_id, wiki_revision_id,
                         review_status, review_reason)
     VALUES (@id, @wiki_key, @origin, @name, @wiki_page_id, @wiki_revision_id,
             @review_status, @review_reason)`
  ).run({
    wiki_key: null,
    origin: 'wiki',
    wiki_page_id: null,
    wiki_revision_id: null,
    review_status: 'unreviewed',
    review_reason: null,
    ...row
  });
}

// Insertion order deliberately unrelated to the list's order: guides last,
// recipe rows out of order, two recipes sharing one identity -- a list that
// followed insertion order (or left ties to chance) fails here. Variant rows
// store the keys the harvest writes: a label's first occurrence owns the bare
// key, a repeated label's later row 'with knife #2', and a label-less row an
// input/output hash.
insertMethod({
  id: 20,
  name: 'Fletching logs (with knife)',
  source: 'wiki-mmg',
  wiki_page: MMG_PAGE,
  version: 'with knife',
  version_label: 'with knife',
  variant_label: 'with knife',
  variant_key: 'with knife',
  wiki_page_id: 9001,
  wiki_revision_id: 2001
});
insertMethod({
  id: 23,
  name: 'Fletching logs (with knife, again)',
  source: 'wiki-mmg',
  wiki_page: MMG_PAGE,
  version: 'with knife',
  version_label: 'with knife',
  variant_label: 'with knife',
  variant_key: 'with knife #2',
  wiki_page_id: 9001,
  wiki_revision_id: 2003
});
insertMethod({
  id: 21,
  name: 'Fletching logs (without knife)',
  source: 'wiki-mmg',
  wiki_page: MMG_PAGE,
  version: 'without knife',
  version_label: 'without knife',
  variant_label: 'without knife',
  variant_key: 'without knife',
  wiki_page_id: 9001,
  wiki_revision_id: 2002
});
insertMethod({
  id: 22,
  name: 'Smelting steel bars',
  source: 'wiki-mmg',
  wiki_page: OTHER_MMG_PAGE,
  variant_key: 'smelt-hash',
  wiki_page_id: 9002,
  wiki_revision_id: 1001
});
insertMethod({
  id: 30,
  name: 'Smelt a steel bar',
  source: 'wiki-recipe',
  wiki_page: RECIPE_PAGE,
  variant_key: 'recipe-hash-1',
  wiki_page_id: 9003,
  wiki_revision_id: 3001
});
insertMethod({
  id: 32,
  name: 'Smelt a steel bar (again)',
  source: 'wiki-recipe',
  wiki_page: RECIPE_PAGE,
  variant_key: 'recipe-hash-2',
  wiki_page_id: 9003,
  wiki_revision_id: 3001
});
// Never listed: a seed, a custom method, a guide copy -- and a wiki row the
// ledger already verified whose source has not moved on.
insertMethod({ id: 10, name: 'Smelting steel bars (seed)', source: 'seed', slug: 'steel-bars' });
insertMethod({ id: 11, name: 'My own method', source: 'custom' });
insertMethod({
  id: 13,
  name: 'Already verified',
  source: 'wiki-mmg',
  wiki_page: VERIFIED_PAGE,
  variant_key: 'verified-hash',
  wiki_page_id: 9004,
  wiki_revision_id: 5150,
  review_status: 'verified'
});
insertGuide({ id: 41, wiki_key: GUIDE_PAGE_A, name: 'Agility', wiki_page_id: 9101, wiki_revision_id: 4002 });
insertGuide({ id: 40, wiki_key: GUIDE_PAGE_B, name: 'Buying feathers', wiki_page_id: 9102, wiki_revision_id: 4001 });
insertGuide({ id: 12, wiki_key: 'Money making guide/My copy', origin: 'copy', name: 'My copy of Buying feathers' });

const auditKeys = () => listRows(db).map((row) => toOutputRow(row).identityKey);

// --- parseArgs -----------------------------------------------------------------

describe('parseArgs', () => {
  it('parses the three commands', () => {
    expect(parseArgs(['list'])).toMatchObject({ command: 'list', errors: [] });
    expect(parseArgs(['batch', '2'])).toMatchObject({ command: 'batch', batch: 2, size: DEFAULT_BATCH_SIZE });
    expect(parseArgs(['batch', '2', '--size', '5'])).toMatchObject({ command: 'batch', batch: 2, size: 5 });
    expect(parseArgs(['validate', 'C:\\tmp\\ledger.json', '--batch', '3'])).toMatchObject({
      command: 'validate',
      ledger: 'C:\\tmp\\ledger.json',
      batch: 3
    });
  });

  it('parses the validate forms', () => {
    expect(parseArgs(['validate', 'C:\\tmp\\ledger.json', '--batch', '3'])).toMatchObject({
      command: 'validate',
      ledger: 'C:\\tmp\\ledger.json',
      batch: 3,
      shipped: false
    });
    // --shipped: the shipped ledger is the base; the positional batch file is
    // optional (the batch under review may already sit in the folder).
    expect(parseArgs(['validate', 'batch-001.json', '--batch', '3', '--shipped'])).toMatchObject({
      command: 'validate',
      ledger: 'batch-001.json',
      batch: 3,
      shipped: true
    });
    expect(parseArgs(['validate', '--shipped', '--batch', '3'])).toMatchObject({
      command: 'validate',
      ledger: null,
      batch: 3,
      shipped: true,
      errors: []
    });
  });

  it('reports the malformed invocations', () => {
    expect(parseArgs(['harvest']).errors[0]).toContain('unknown command');
    expect(parseArgs(['batch']).errors[0]).toContain('batch needs a positive batch number');
    expect(parseArgs(['batch', '0']).errors[0]).toContain('batch needs a positive batch number');
    expect(parseArgs(['batch', 'x']).errors[0]).toContain('batch needs a positive batch number');
    expect(parseArgs(['validate', 'ledger.json']).errors[0]).toContain('validate needs --batch');
    expect(parseArgs(['validate', '--batch', '1']).errors[0]).toContain('--shipped');
    expect(parseArgs(['validate', '--shipped']).errors[0]).toContain('validate needs --batch');
    expect(parseArgs(['list', '--size', '0']).errors[0]).toContain('--size must be a positive integer');
    expect(parseArgs(['list', '--batch', 'oops']).errors[0]).toContain('--batch must be a positive integer');
    expect(parseArgs(['list', 'extra']).errors[0]).toContain('unexpected argument');
  });

  it('answers --help without errors', () => {
    expect(parseArgs(['--help'])).toMatchObject({ help: true, errors: [] });
    expect(parseArgs(['-h']).help).toBe(true);
  });
});

// --- The list ------------------------------------------------------------------

describe('the audit list', () => {
  it('lists exactly the rows that still need review, in code-unit order', () => {
    // guide < method < recipe (code units); page then version inside a kind;
    // the id breaks the tie of rows sharing a version label (20/23) or a
    // label-less page (30/32). The fixture was inserted in a different
    // order, so this pins independence from it.
    expect(listRows(db).map((row) => row.id)).toEqual([41, 40, 20, 23, 21, 22, 30, 32]);
    expect(auditKeys()).toEqual([
      `guide:rs3:${GUIDE_PAGE_A}:`,
      `guide:rs3:${GUIDE_PAGE_B}:`,
      `method:rs3:${MMG_PAGE}:with knife`,
      `method:rs3:${MMG_PAGE}:with knife #2`,
      `method:rs3:${MMG_PAGE}:without knife`,
      `method:rs3:${OTHER_MMG_PAGE}:smelt-hash`,
      `recipe:rs3:${RECIPE_PAGE}:recipe-hash-1`,
      `recipe:rs3:${RECIPE_PAGE}:recipe-hash-2`
    ]);
  });

  it('never lists a seed, a custom method, a guide copy or an already-verified row', () => {
    const ids = listRows(db).map((row) => row.id);
    expect(ids).not.toContain(10); // source 'seed'
    expect(ids).not.toContain(11); // source 'custom'
    expect(ids).not.toContain(12); // guides.origin 'copy'
    expect(ids).not.toContain(13); // verified, source unchanged
  });

  // Its status alone would hide this row: only the 'source changed since
  // review' reason clause puts a verified row back on the list.
  it('lists a verified row whose review went stale, through its reason', () => {
    db.prepare('UPDATE methods SET review_reason = ? WHERE id = 13').run(CHANGED_REASON);
    try {
      const ids = listRows(db).map((row) => row.id);
      expect(ids).toContain(13);
      // ...at its sorted place: 'Already verified' sorts before 'Buying feathers'.
      expect(ids).toEqual([41, 40, 13, 20, 23, 21, 22, 30, 32]);
    } finally {
      db.prepare('UPDATE methods SET review_reason = NULL WHERE id = 13').run();
    }
  });

  it('emits the ledger identity, the fingerprint and the canonical address', () => {
    const rows = listRows(db);
    const variant = toOutputRow(rows.find((row) => row.id === 20));
    expect(variant).toEqual({
      kind: 'method',
      identityKey: `method:rs3:${MMG_PAGE}:with knife`,
      page: MMG_PAGE,
      version: 'with knife',
      pageId: 9001,
      wikiRevisionId: 2001,
      url: 'https://runescape.wiki/w/Money%20making%20guide/Fletching%20logs',
      title: 'Fletching logs (with knife)'
    });
    // A repeated label's later row spells its occurrence in the key's tail,
    // the way the ledger's VERSION_MATCH addresses it (issue #1265).
    const sibling = toOutputRow(rows.find((row) => row.id === 23));
    expect(sibling.identityKey).toBe(`method:rs3:${MMG_PAGE}:with knife #2`);
    expect(sibling.version).toBe('with knife');
    // A label-less row (a hash variant_key) is named exactly by its hash.
    const labelLess = toOutputRow(rows.find((row) => row.id === 22));
    expect(labelLess.identityKey).toBe(`method:rs3:${OTHER_MMG_PAGE}:smelt-hash`);
    expect(labelLess.version).toBeNull();
    const recipe = toOutputRow(rows.find((row) => row.id === 30));
    expect(recipe.identityKey).toBe(`recipe:rs3:${RECIPE_PAGE}:recipe-hash-1`);
    expect(recipe.version).toBeNull();
    const guide = toOutputRow(rows.find((row) => row.id === 41));
    expect(guide.identityKey).toBe(`guide:rs3:${GUIDE_PAGE_A}:`);
    expect(guide.version).toBeNull();
    expect(guide.wikiRevisionId).toBe(4002);
  });

  it('emits only addresses the shared wiki guard accepts', () => {
    for (const row of listRows(db)) {
      const output = toOutputRow(row);
      expect(isWikiPageUrl(output.url)).toBe(true);
      expect(output.url).toBe(pageUrl(row.page));
    }
  });

  it('orders by code units with the id as the last tie-break', () => {
    // 'guide' < 'method' < 'recipe'; 'with knife' < 'without knife' — both by
    // code units, not the locale.
    expect(compareRows({ kind: 'guide', page: 'z', version: '', id: 1 }, { kind: 'recipe', page: 'a', version: '', id: 2 })).toBeLessThan(0);
    expect(
      compareRows(
        { kind: 'method', page: MMG_PAGE, version: 'with knife', id: 1 },
        { kind: 'method', page: MMG_PAGE, version: 'without knife', id: 2 }
      )
    ).toBeLessThan(0);
    expect(compareRows({ kind: 'method', page: 'p', version: null, id: 7 }, { kind: 'method', page: 'p', version: null, id: 3 })).toBe(4);
    // A scrambled copy sorts back to the same order: the order is a property
    // of the rows, not of how they arrived.
    const rows = listRows(db);
    const scrambled = [...rows].reverse();
    expect([...scrambled].sort(compareRows)).toEqual(rows);
  });
});

// --- Batches -------------------------------------------------------------------

describe('sliceBatch', () => {
  it('cuts the ordered list into non-overlapping, gap-free batches', () => {
    const rows = listRows(db);
    const size = 3;
    const batches = [];
    for (let n = 1; batches.flat().length < rows.length; n += 1) {
      const slice = sliceBatch(rows, n, size);
      if (slice.length === 0) break;
      batches.push(slice);
    }
    expect(batches.map((batch) => batch.map((row) => row.id))).toEqual([
      [41, 40, 20],
      [23, 21, 22],
      [30, 32]
    ]);
    // No overlap, no gap, last batch short: concatenating them is the list.
    expect(batches.flat()).toEqual(rows);
    // A batch past the end is empty, so the walk stops.
    expect(sliceBatch(rows, 4, 3)).toEqual([]);
    // The default size covers a short list in one batch.
    expect(sliceBatch(rows, 1, DEFAULT_BATCH_SIZE)).toEqual(rows);
  });
});

// --- validate ------------------------------------------------------------------

// A verified entry for one row of the fixture database, matched the way the
// ledger matches it.
function verifiedEntry(kind, page, revision, overrides = {}) {
  const { version = null, ...rest } = overrides;
  return {
    kind,
    identity: { game: 'rs3', page, version },
    status: 'verified',
    reviewer: 'Test Reviewer',
    reviewedAt: '2026-12-27',
    wikiRevisionId: revision,
    reason: null,
    duplicateOf: null,
    history: [{ status: 'verified', at: '2026-12-27', by: 'Test Reviewer', note: 'checked against the page' }],
    ...rest
  };
}

// Verifies every row of the fixture's batch 1 (the whole list): the two
// Steel bar recipes share one page-wide entry, as the ledger matches them,
// while the repeated 'with knife' label needs its own occurrence entry
// ('with knife #2') -- issue #1265's matching.
function completeEntries() {
  return [
    verifiedEntry('guide', GUIDE_PAGE_A, 4002),
    verifiedEntry('guide', GUIDE_PAGE_B, 4001),
    verifiedEntry('method', MMG_PAGE, 2001, { version: 'with knife' }),
    verifiedEntry('method', MMG_PAGE, 2003, { version: 'with knife #2' }),
    verifiedEntry('method', MMG_PAGE, 2002, { version: 'without knife' }),
    verifiedEntry('method', OTHER_MMG_PAGE, 1001),
    verifiedEntry('recipe', RECIPE_PAGE, 3001)
  ];
}

// An honest non-verified decision is finished work (issue #1301): the
// ledger's statuses are verified, outdated, duplicate and unreviewed, and a
// row the reviewer recorded 'outdated' or 'duplicate' was reviewed. Either
// entry below replaces the batch's Smelting steel bars decision, so the
// batch is truthful without being all-verified.
const OUTDATED_ENTRY = {
  kind: 'method',
  identity: { game: 'rs3', page: OTHER_MMG_PAGE, version: null },
  status: 'outdated',
  reviewer: null,
  reviewedAt: '2026-12-27',
  wikiRevisionId: null,
  reason: 'the wiki flags the page obsolete: the portable well is gone',
  duplicateOf: null,
  history: [{ status: 'outdated', at: '2026-12-27', by: 'Test Reviewer', note: 'the wiki itself flags it' }]
};

const DUPLICATE_ENTRY = {
  kind: 'method',
  identity: { game: 'rs3', page: OTHER_MMG_PAGE, version: null },
  status: 'duplicate',
  reviewer: null,
  reviewedAt: '2026-12-27',
  wikiRevisionId: null,
  reason: null,
  duplicateOf: `method:rs3:${MMG_PAGE}:with knife`,
  history: [{ status: 'duplicate', at: '2026-12-27', by: 'Test Reviewer' }]
};

const entriesWithOne = (entry) =>
  completeEntries().map((candidate) => (candidate.identity.page === OTHER_MMG_PAGE ? entry : candidate));

describe('runValidate', () => {
  // applyReviewLedger logs unmatched entries and changed sources to stderr;
  // the report is the assertion surface here.
  let errorSpy;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  const LEDGER_PATH = path.join(dataDir, 'batch-ledger.json');

  function writeLedger(entries) {
    fs.writeFileSync(LEDGER_PATH, JSON.stringify({ version: 1, entries }, null, 2));
    return LEDGER_PATH;
  }

  it('passes a complete batch and reports the counts', () => {
    const { code, report } = runValidate({
      dataDir,
      ledgerFile: writeLedger(completeEntries()),
      batch: 1
    });
    expect(code).toBe(0);
    expect(report).toMatchObject({
      batch: 1,
      size: DEFAULT_BATCH_SIZE,
      total: 8,
      count: 8,
      unreviewedRows: [],
      resolvedWithStatus: [],
      unmatchedEntries: [],
      changedSources: [],
      duplicateCount: 0,
      ok: true
    });
  });

  it('counts an honest outdated row as finished work and names it separately', () => {
    const { code, report } = runValidate({
      dataDir,
      ledgerFile: writeLedger(entriesWithOne(OUTDATED_ENTRY)),
      batch: 1
    });
    expect(code).toBe(0);
    expect(report.ok).toBe(true);
    // The unfinished work is the rows still 'unreviewed': an outdated row is
    // not unfinished.
    expect(report.unreviewedRows).toEqual([]);
    // The decision is still reported, so a reviewer sees every non-verified
    // row of the batch without the run failing.
    expect(report.resolvedWithStatus).toEqual([
      {
        identityKey: `method:rs3:${OTHER_MMG_PAGE}:smelt-hash`,
        title: 'Smelting steel bars',
        reviewStatus: 'outdated',
        reviewReason: 'the wiki flags the page obsolete: the portable well is gone'
      }
    ]);
    expect(report.unmatchedEntries).toEqual([]);
    expect(report.changedSources).toEqual([]);
  });

  it('counts an honest duplicate row as finished work and names it separately', () => {
    const { code, report } = runValidate({
      dataDir,
      ledgerFile: writeLedger(entriesWithOne(DUPLICATE_ENTRY)),
      batch: 1
    });
    expect(code).toBe(0);
    expect(report.ok).toBe(true);
    expect(report.unreviewedRows).toEqual([]);
    expect(report.resolvedWithStatus).toEqual([
      {
        identityKey: `method:rs3:${OTHER_MMG_PAGE}:smelt-hash`,
        title: 'Smelting steel bars',
        reviewStatus: 'duplicate',
        reviewReason: null
      }
    ]);
    // The duplicate shows in the served-rows count too -- informational,
    // never a failure of the batch that recorded it honestly.
    expect(report.duplicateCount).toBe(1);
  });

  it('fails while a batch row is unreviewed and lists it as unfinished', () => {
    const missingWithoutKnife = completeEntries().filter(
      (entry) => entry.identity.version !== 'without knife'
    );
    const { code, report } = runValidate({ dataDir, ledgerFile: writeLedger(missingWithoutKnife), batch: 1 });
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.unreviewedRows).toEqual([
      {
        identityKey: `method:rs3:${MMG_PAGE}:without knife`,
        title: 'Fletching logs (without knife)',
        reviewStatus: 'unreviewed',
        reviewReason: null
      }
    ]);
    expect(report.resolvedWithStatus).toEqual([]);
  });

  it('fails while every batch row is unreviewed (no entries)', () => {
    const { code, report } = runValidate({ dataDir, ledgerFile: writeLedger([]), batch: 1 });
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.unreviewedRows).toHaveLength(8);
    for (const row of report.unreviewedRows) {
      expect(row.reviewStatus).toBe('unreviewed');
      expect(row.identityKey).toEqual(expect.any(String));
    }
    // Nothing matched nothing, and nothing changed source: the unreviewed
    // rows are the only failure.
    expect(report.unmatchedEntries).toEqual([]);
    expect(report.changedSources).toEqual([]);
  });

  it('fails when an entry matches no row, even with the batch verified', () => {
    const { code, report } = runValidate({
      dataDir,
      ledgerFile: writeLedger([...completeEntries(), verifiedEntry('method', NO_SUCH_PAGE, 1)]),
      batch: 1
    });
    expect(code).toBe(1);
    expect(report.unreviewedRows).toEqual([]);
    expect(report.unmatchedEntries).toEqual([`method:rs3:${NO_SUCH_PAGE}:`]);
    expect(report.ok).toBe(false);
  });

  it('fails on a changed fingerprint and names the recorded state', () => {
    const stale = completeEntries().map((entry) =>
      entry.identity.page === OTHER_MMG_PAGE ? { ...entry, wikiRevisionId: 1002 } : entry
    );
    const { code, report } = runValidate({ dataDir, ledgerFile: writeLedger(stale), batch: 1 });
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    const changed = report.changedSources.find((row) => row.page === OTHER_MMG_PAGE);
    expect(changed).toEqual({
      identityKey: `method:rs3:${OTHER_MMG_PAGE}:smelt-hash`,
      page: OTHER_MMG_PAGE,
      recorded: 1001
    });
    const unreviewed = report.unreviewedRows.find(
      (row) => row.identityKey === `method:rs3:${OTHER_MMG_PAGE}:smelt-hash`
    );
    expect(unreviewed).toMatchObject({ reviewStatus: 'unreviewed', reviewReason: CHANGED_REASON });
  });

  it('fails on a changed source outside the batch too', () => {
    // Batch 1 (size 3) is complete on its own rows -- but the ledger's entry
    // for a row outside it carries a stale fingerprint. 'no changed sources'
    // is part of ok wherever the stale row sits (issue #1301).
    const stale = [
      verifiedEntry('guide', GUIDE_PAGE_A, 4002),
      verifiedEntry('guide', GUIDE_PAGE_B, 4001),
      verifiedEntry('method', MMG_PAGE, 2001, { version: 'with knife' }),
      verifiedEntry('method', OTHER_MMG_PAGE, 1002) // the row recorded 1001
    ];
    const { code, report } = runValidate({ dataDir, ledgerFile: writeLedger(stale), batch: 1, size: 3 });
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    // The batch's own rows are all resolved -- the changed source is the
    // only failure.
    expect(report.unreviewedRows).toEqual([]);
    expect(report.resolvedWithStatus).toEqual([]);
    expect(report.changedSources).toEqual([
      { identityKey: `method:rs3:${OTHER_MMG_PAGE}:smelt-hash`, page: OTHER_MMG_PAGE, recorded: 1001 }
    ]);
  });

  it('reports the duplicate count among the rows the app serves, without failing the batch', () => {
    // Batch 1 with size 3 is the two guides and the first method; a duplicate
    // pair outside the batch (the Smelting page duplicates the with-knife
    // entry) is reported but is not this batch's failure.
    const duplicateEntry = {
      kind: 'method',
      identity: { game: 'rs3', page: OTHER_MMG_PAGE, version: null },
      status: 'duplicate',
      reviewer: 'Test Reviewer',
      reviewedAt: '2026-12-27',
      wikiRevisionId: null,
      reason: null,
      duplicateOf: `method:rs3:${MMG_PAGE}:with knife`,
      history: [{ status: 'duplicate', at: '2026-12-27', by: 'Test Reviewer' }]
    };
    const { code, report } = runValidate({
      dataDir,
      ledgerFile: writeLedger([
        verifiedEntry('guide', GUIDE_PAGE_A, 4002),
        verifiedEntry('guide', GUIDE_PAGE_B, 4001),
        verifiedEntry('method', MMG_PAGE, 2001, { version: 'with knife' }),
        duplicateEntry
      ]),
      batch: 1,
      size: 3
    });
    expect(code).toBe(0);
    expect(report).toMatchObject({ size: 3, count: 3, duplicateCount: 1, unreviewedRows: [], ok: true });
  });

  it('fails a ledger that does not validate', () => {
    const invalid = completeEntries().map((entry) =>
      entry.identity.page === OTHER_MMG_PAGE ? { ...entry, reviewer: null } : entry
    );
    const { code, report } = runValidate({ dataDir, ledgerFile: writeLedger(invalid), batch: 1 });
    expect(code).toBe(1);
    expect(report.problems.length).toBeGreaterThan(0);
    expect(report.ok).toBe(false);
  });

  it('never writes the live database: the ledger lands on the copy only', () => {
    const liveBefore = {
      method: db.prepare('SELECT review_status FROM methods WHERE id = 22').get(),
      guide: db.prepare('SELECT review_status FROM guides WHERE id = 41').get()
    };
    runValidate({ dataDir, ledgerFile: writeLedger(completeEntries()), batch: 1 });
    expect(db.prepare('SELECT review_status FROM methods WHERE id = 22').get()).toEqual(liveBefore.method);
    expect(db.prepare('SELECT review_status FROM guides WHERE id = 41').get()).toEqual(liveBefore.guide);
    expect(liveBefore.method.review_status).toBe('unreviewed');
  });

  it('answers usage problems with exit 2', () => {
    const missingLedger = runValidate({ dataDir, ledgerFile: path.join(dataDir, 'nope.json'), batch: 1 });
    expect(missingLedger.code).toBe(2);
    expect(missingLedger.error).toContain('could not read the ledger file');

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-review-empty-'));
    try {
      const missingDb = runValidate({ dataDir: emptyDir, ledgerFile: LEDGER_PATH, batch: 1 });
      expect(missingDb.code).toBe(2);
      expect(missingDb.error).toContain('no database at');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});

// --- validate --shipped (issue #1274) ------------------------------------------

describe('runValidate with --shipped', () => {
  let errorSpy;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
    delete process.env.RS_CALC_REVIEW_LEDGER;
    fs.rmSync(path.join(dataDir, 'shipped-ledger'), { recursive: true, force: true });
    fs.rmSync(path.join(dataDir, 'outside-batch.json'), { force: true });
  });

  // The shipped ledger is resolved the way the app resolves it: the main file
  // (here through RS_CALC_REVIEW_LEDGER, so the test owns it) plus the batch
  // folder beside it.
  const SHIPPED_DIR = path.join(dataDir, 'shipped-ledger');
  const SHIPPED_MAIN = path.join(SHIPPED_DIR, 'method-reviews.json');
  const SHIPPED_FOLDER = path.join(SHIPPED_DIR, 'method-reviews');

  function writeShippedMain(entries, raw) {
    fs.mkdirSync(SHIPPED_DIR, { recursive: true });
    fs.writeFileSync(SHIPPED_MAIN, raw ?? JSON.stringify({ version: 1, entries }, null, 2));
    fs.rmSync(SHIPPED_FOLDER, { recursive: true, force: true });
    process.env.RS_CALC_REVIEW_LEDGER = SHIPPED_MAIN;
    return SHIPPED_MAIN;
  }

  function writeShippedBatch(name, entries) {
    fs.mkdirSync(SHIPPED_FOLDER, { recursive: true });
    fs.writeFileSync(path.join(SHIPPED_FOLDER, name), JSON.stringify({ entries }, null, 2));
  }

  it('applies the shipped ledger — main file plus batch folder — and passes a complete batch', () => {
    writeShippedMain([]);
    writeShippedBatch('batch-001.json', completeEntries());
    const { code, report } = runValidate({ dataDir, batch: 1, shipped: true });

    expect(code).toBe(0);
    expect(report.ok).toBe(true);
    expect(report.unreviewedRows).toEqual([]);
    expect(report.unmatchedEntries).toEqual([]);
    // The report names what was applied: the main file and the batch folder.
    expect(report.ledger).toContain('shipped-ledger');
    expect(report.ledger).toContain(path.join('method-reviews'));
  });

  it('adds a batch file named beside the shipped ledger exactly once — doubling it would fail', () => {
    writeShippedMain([]);
    const inFolder = path.join(SHIPPED_FOLDER, 'batch-001.json');
    writeShippedBatch('batch-001.json', completeEntries());

    // The file under review sits in the folder: loadLedger already read it,
    // and adding it a second time would duplicate every identity and fail.
    const inside = runValidate({ dataDir, ledgerFile: inFolder, batch: 1, shipped: true });
    expect(inside.code).toBe(0);
    expect(inside.report.ok).toBe(true);
    expect(inside.report.ledger).toContain('already in the folder');
  });

  it('appends a batch file named outside the folder', () => {
    // No batch folder: the shipped ledger is the empty main file, so the
    // batch is complete only when the named file was appended and applied.
    writeShippedMain([]);
    const outside = path.join(dataDir, 'outside-batch.json');
    fs.writeFileSync(outside, JSON.stringify({ entries: completeEntries() }, null, 2));
    const appended = runValidate({ dataDir, ledgerFile: outside, batch: 1, shipped: true });
    expect(appended.code).toBe(0);
    expect(appended.report.ok).toBe(true);
    expect(appended.report.ledger).toContain('outside-batch.json');
  });

  it('fails with exit 1 when the shipped ledger itself does not hold together', () => {
    writeShippedMain([], '{"version": 1, "entries": [oops');
    const { code, report } = runValidate({ dataDir, batch: 1, shipped: true });

    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.problems[0].message).toContain(SHIPPED_MAIN);
  });

  it('answers a batch file that cannot be read with exit 2', () => {
    writeShippedMain([]);
    const missing = runValidate({
      dataDir,
      ledgerFile: path.join(dataDir, 'no-such-batch.json'),
      batch: 1,
      shipped: true
    });
    expect(missing.code).toBe(2);
    expect(missing.error).toContain('could not read the batch file');
  });
});

// --- The CLI -------------------------------------------------------------------

describe('the review-batch CLI', () => {
  function runScript(cliArgs) {
    return spawnSync(process.execPath, [SCRIPT_PATH, ...cliArgs], {
      env: { ...process.env, RS_CALC_DATA_DIR: dataDir },
      encoding: 'utf8'
    });
  }

  it('list prints one JSON line per row, in the audit order', () => {
    const result = runScript(['list']);
    expect(result.status).toBe(0);
    const lines = result.stdout.split('\n').filter((line) => line.trim() !== '');
    expect(lines).toHaveLength(8);
    expect(lines.map((line) => JSON.parse(line).identityKey)).toEqual(auditKeys());
    // Pure data on stdout: every line is one JSON object.
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });

  it('batch prints the worksheet document', () => {
    const result = runScript(['batch', '1', '--size', '2']);
    expect(result.status).toBe(0);
    const worksheet = JSON.parse(result.stdout);
    expect(worksheet).toMatchObject({ batch: 1, size: 2, total: 8, count: 2 });
    expect(worksheet.rows.map((row) => row.identityKey)).toEqual(auditKeys().slice(0, 2));
  });

  it('validate prints the report and carries the exit code', () => {
    const ledgerPath = path.join(dataDir, 'cli-ledger.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({ version: 1, entries: [] }));
    const failed = runScript(['validate', ledgerPath, '--batch', '1']);
    expect(failed.status).toBe(1);
    const report = JSON.parse(failed.stdout);
    expect(report).toMatchObject({ batch: 1, ok: false });
    expect(report.unreviewedRows).toHaveLength(8);
  });

  it('validate exits 0 when the batch holds an honest outdated row (issue #1301)', () => {
    const ledgerPath = path.join(dataDir, 'cli-outdated-ledger.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({ version: 1, entries: entriesWithOne(OUTDATED_ENTRY) }));
    const passed = runScript(['validate', ledgerPath, '--batch', '1']);
    expect(passed.status).toBe(0);
    const report = JSON.parse(passed.stdout);
    expect(report.ok).toBe(true);
    expect(report.unreviewedRows).toEqual([]);
    expect(report.resolvedWithStatus).toHaveLength(1);
    expect(report.resolvedWithStatus[0]).toMatchObject({
      identityKey: `method:rs3:${OTHER_MMG_PAGE}:smelt-hash`,
      reviewStatus: 'outdated'
    });
  });

  describe('validate --shipped', () => {
    const SHIPPED_DIR = path.join(dataDir, 'cli-shipped-ledger');
    const SHIPPED_MAIN = path.join(SHIPPED_DIR, 'method-reviews.json');
    const SHIPPED_FOLDER = path.join(SHIPPED_DIR, 'method-reviews');

    function runShipped(cliArgs) {
      return spawnSync(process.execPath, [SCRIPT_PATH, ...cliArgs], {
        env: {
          ...process.env,
          RS_CALC_DATA_DIR: dataDir,
          RS_CALC_REVIEW_LEDGER: SHIPPED_MAIN
        },
        encoding: 'utf8'
      });
    }

    afterEach(() => {
      fs.rmSync(SHIPPED_DIR, { recursive: true, force: true });
    });

    it('passes a complete batch cut into the folder, and reports the ledger it applied', () => {
      fs.mkdirSync(SHIPPED_DIR, { recursive: true });
      fs.writeFileSync(SHIPPED_MAIN, JSON.stringify({ version: 1, entries: [] }, null, 2));
      fs.mkdirSync(SHIPPED_FOLDER, { recursive: true });
      fs.writeFileSync(
        path.join(SHIPPED_FOLDER, 'batch-001.json'),
        JSON.stringify({ entries: completeEntries() }, null, 2)
      );

      const result = runShipped(['validate', '--shipped', '--batch', '1']);
      expect(result.status).toBe(0);
      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({ batch: 1, ok: true, unreviewedRows: [], unmatchedEntries: [] });
      expect(report.ledger).toContain(SHIPPED_MAIN);
      expect(report.ledger).toContain('method-reviews');
    });

    it('exits 1 while a batch row is unreviewed when the folder holds no batch', () => {
      fs.mkdirSync(SHIPPED_DIR, { recursive: true });
      fs.writeFileSync(SHIPPED_MAIN, JSON.stringify({ version: 1, entries: [] }, null, 2));

      const failed = runShipped(['validate', '--shipped', '--batch', '1']);
      expect(failed.status).toBe(1);
      const report = JSON.parse(failed.stdout);
      expect(report.ok).toBe(false);
      expect(report.unreviewedRows).toHaveLength(8);
    });

    it('appends a batch file named outside the folder', () => {
      fs.mkdirSync(SHIPPED_DIR, { recursive: true });
      fs.writeFileSync(SHIPPED_MAIN, JSON.stringify({ version: 1, entries: [] }, null, 2));
      const outside = path.join(dataDir, 'cli-outside-batch.json');
      fs.writeFileSync(outside, JSON.stringify({ entries: completeEntries() }, null, 2));
      try {
        const result = runShipped(['validate', outside, '--batch', '1', '--shipped']);
        expect(result.status).toBe(0);
        expect(JSON.parse(result.stdout).ledger).toContain('cli-outside-batch.json');
      } finally {
        fs.rmSync(outside, { force: true });
      }
    });

    it('exits 2 when the named batch file does not exist', () => {
      fs.mkdirSync(SHIPPED_DIR, { recursive: true });
      fs.writeFileSync(SHIPPED_MAIN, JSON.stringify({ version: 1, entries: [] }, null, 2));
      const missing = runShipped(['validate', path.join(dataDir, 'nope.json'), '--batch', '1', '--shipped']);
      expect(missing.status).toBe(2);
      expect(missing.stderr).toContain('could not read the batch file');
    });
  });

  it('exits 2 on a malformed invocation, with the usage on stderr', () => {
    const unknown = runScript(['harvest']);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('unknown command');
    expect(unknown.stderr).toContain('Usage:');

    const noBatch = runScript(['validate', 'some-ledger.json']);
    expect(noBatch.status).toBe(2);
    expect(noBatch.stderr).toContain('validate needs --batch');

    const noNumber = runScript(['batch']);
    expect(noNumber.status).toBe(2);
    expect(noNumber.stderr).toContain('batch needs a positive batch number');
  });

  it('answers --help with exit 0', () => {
    const result = runScript(['--help']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('Usage:');
  });
});
