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

  it('reports the malformed invocations', () => {
    expect(parseArgs(['harvest']).errors[0]).toContain('unknown command');
    expect(parseArgs(['batch']).errors[0]).toContain('batch needs a positive batch number');
    expect(parseArgs(['batch', '0']).errors[0]).toContain('batch needs a positive batch number');
    expect(parseArgs(['batch', 'x']).errors[0]).toContain('batch needs a positive batch number');
    expect(parseArgs(['validate', 'ledger.json']).errors[0]).toContain('validate needs --batch');
    expect(parseArgs(['validate', '--batch', '1']).errors[0]).toContain('validate needs the path');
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
      unverifiedRows: [],
      unmatchedEntries: [],
      changedSources: [],
      duplicateCount: 0,
      ok: true
    });
  });

  it('fails on an unverified batch row', () => {
    const { code, report } = runValidate({ dataDir, ledgerFile: writeLedger([]), batch: 1 });
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.unverifiedRows).toHaveLength(8);
    for (const row of report.unverifiedRows) {
      expect(row.reviewStatus).toBe('unreviewed');
      expect(row.identityKey).toEqual(expect.any(String));
    }
    // Nothing matched nothing, and nothing changed source: the unverified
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
    expect(report.unverifiedRows).toEqual([]);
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
    const unverified = report.unverifiedRows.find(
      (row) => row.identityKey === `method:rs3:${OTHER_MMG_PAGE}:smelt-hash`
    );
    expect(unverified).toMatchObject({ reviewStatus: 'unreviewed', reviewReason: CHANGED_REASON });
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
    expect(report).toMatchObject({ size: 3, count: 3, duplicateCount: 1, unverifiedRows: [], ok: true });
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
    expect(report.unverifiedRows).toHaveLength(8);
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
