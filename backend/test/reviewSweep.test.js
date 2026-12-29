// backend/scripts/review-sweep.js -- the Goal 2 audit's scanner (issue
// #1444). The suite covers the page census (the six maintenance flags, the
// byte-level backstop, every balanced Mmgtable block's Exclude verdict, the
// MMGWarning-alone rule), the rule order (flagged > exclude > listed's price
// branch > unexplained listing), the entry spelling the ledger accepts, the
// wrapper-shaped batch file rendering, the emission chaining (boundary pin,
// exclusions, the unreadable-page hard stop), and the check re-run over the
// combined ledger. The wiki client is stubbed at the module boundary: no
// test here reaches the network (the offline guard fails the suite if one
// did), while the census helpers stay the real implementations.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

jest.mock('../src/services/wiki', () => {
  const actual = jest.requireActual('../src/services/wiki');
  return { ...actual, apiGet: jest.fn(), fetchRawPage: jest.fn(), resolveTitles: jest.fn() };
});

const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();

const reviewLedger = require('../src/services/reviewLedger');
const wiki = require('../src/services/wiki');
const { getDatabase } = require('../src/models/database');
const { ensureMethodColumns } = require('../src/services/methodsSeed');
const { rowIdentityKey } = require('../scripts/review-batch');
const sweep = require('../scripts/review-sweep');

// --- Fixture -----------------------------------------------------------------

const CLEAN_PAGE = 'Money making guide/Fletching logs';
const FLAG_PAGE = 'Money making guide/Tagged cleanup';
const EXCLUDE_PAGE = 'Money making guide/Excluded bananas';
const LISTED_PRICE_PAGE = 'Money making guide/Picking somethings';
const LISTED_UNEXPLAINED_PAGE = 'Money making guide/Overpriced picks';
const WARNING_PAGE = 'Money making guide/Warned picks';
const REDIRECT_PAGE = 'Money making guide/Old guide name';
const REDIRECT_TARGET = 'Money making guide/Redirection target';
const MISSING_PAGE = 'Money making guide/Gone forever';
const RECIPE_PAGE = 'Steel bar';
// The frost-dragon shape: the flag word sits behind braces the census's
// balanced walk cannot reach, so only the byte-level backstop surfaces it.
const BYTE_FLAG_PAGE = 'Money making guide/Tabbered equipment guide';
// The #1459 page: one invocation that never closes sits above an Exclude
// block; the census must skip the opening, record it and still read the
// block (the page is not listed in the obsolete category, so the Exclude
// rule alone decides).
const BROKEN_OPENING_PAGE = 'Money making guide/Malformed opening';
// The unreadable page is a recipe page whose name sorts after every other
// fixture row, so the scan emits everything else and hard-stops on it last.
const UNREADABLE_PAGE = 'Thorium bar';

// Page names sort so the guides' pages come before the methods' pages and
// the unreadable page is last: the scan emits every other row and hard-stops
// before the unreadable one.
const WIKITEXTS = {
  [CLEAN_PAGE]: '{{Mmgtable\n|Activity = Fletching logs\n|Skill = Fletching\n}}\nSome guide text.',
  [FLAG_PAGE]: '{{Cleanup|As it is not a recurring money making guide, it should account for disassembly.}}\n{{Mmgtable|Activity = Tagged cleanup}}',
  [EXCLUDE_PAGE]:
    '{{Mmgtable\n|Activity = Excluded bananas (first tab)\n}}\n{{Mmgtable\n|Activity = Excluded bananas (second tab)\n|Exclude = Yes\n}}',
  [LISTED_PRICE_PAGE]: '{{Mmgtable\n|Activity = Picking somethings\n}}',
  [LISTED_UNEXPLAINED_PAGE]: '{{Mmgtable\n|Activity = Overpriced picks\n}}',
  [WARNING_PAGE]:
    '{{Mmgtable\n|Activity = Warned picks\n}}\n{{MMGWarning|Be wary, prices can change on this method heavily affecting profitability.}}',
  [REDIRECT_PAGE]: '{{Mmgtable\n|Activity = Redirection target\n}}',
  [MISSING_PAGE]: '',
  [RECIPE_PAGE]: 'A smithing recipe page. {{Recipe|Steel bar}} No flags here.',
  [BYTE_FLAG_PAGE]:
    "{{Mmgtable\n|Activity = Tabbered equipment guide\n}}\n{{{{ broken\n{{incomplete|It doesn't work when you actually use it.}}",
  [BROKEN_OPENING_PAGE]:
    '{{Quote|This template is never closed\n{{Mmgtable\n|Activity = Malformed opening\n| Exclude = Yes\n}}',
  [UNREADABLE_PAGE]: '' // fetchRawPage throws for this one; the text never lands
};

const RENDERED_HTML = {
  [LISTED_PRICE_PAGE]: '<table><tr><th>Profit</th><td>-12,345</td></tr></table>',
  [LISTED_UNEXPLAINED_PAGE]: '<table><tr><th>Profit</th><td>500</td></tr></table>'
};

// The live members of Category:Obsolete money making guides: the excluded
// page (the template files Exclude pages there), and the two price-branch
// pages -- one rendering a negative profit (explained) and one a positive
// one (unexplained).
const CATEGORY_MEMBERS = [EXCLUDE_PAGE, LISTED_PRICE_PAGE, LISTED_UNEXPLAINED_PAGE];

const RESOLVED = {
  [CLEAN_PAGE]: { title: CLEAN_PAGE, page_id: 501, pageId: 501, missing: false, url: null },
  [FLAG_PAGE]: { title: FLAG_PAGE, page_id: 511, pageId: 511, missing: false, url: null },
  [EXCLUDE_PAGE]: { title: EXCLUDE_PAGE, page_id: 510, pageId: 510, missing: false, url: null },
  [LISTED_PRICE_PAGE]: { title: LISTED_PRICE_PAGE, page_id: 520, pageId: 520, missing: false, url: null },
  [LISTED_UNEXPLAINED_PAGE]: { title: LISTED_UNEXPLAINED_PAGE, page_id: 521, pageId: 521, missing: false, url: null },
  [WARNING_PAGE]: { title: WARNING_PAGE, page_id: 540, pageId: 540, missing: false, url: null },
  // A redirect: the canonical page keeps its id under the new title.
  [REDIRECT_PAGE]: { title: REDIRECT_TARGET, page_id: 530, pageId: 530, missing: false, url: null },
  [REDIRECT_TARGET]: { title: REDIRECT_TARGET, page_id: 530, pageId: 530, missing: false, url: null },
  [MISSING_PAGE]: { title: null, page_id: null, pageId: null, missing: true, url: null },
  [RECIPE_PAGE]: { title: RECIPE_PAGE, page_id: 901, pageId: 901, missing: false, url: null },
  [UNREADABLE_PAGE]: { title: UNREADABLE_PAGE, page_id: 599, pageId: 599, missing: false, url: null },
  [BYTE_FLAG_PAGE]: { title: BYTE_FLAG_PAGE, page_id: 560, pageId: 560, missing: false, url: null },
  [BROKEN_OPENING_PAGE]: { title: BROKEN_OPENING_PAGE, page_id: 570, pageId: 570, missing: false, url: null }
};

function stubWiki({ withUnreadablePage = true } = {}) {
  wiki.resolveTitles.mockImplementation(async (titles) => {
    const list = Array.isArray(titles) ? titles : [titles];
    return new Map(
      list.map((title) => [
        title,
        RESOLVED[title] || { title: null, page_id: null, pageId: null, missing: true, url: null }
      ])
    );
  });
  wiki.fetchRawPage.mockImplementation(async (title) => {
    if (withUnreadablePage && title === UNREADABLE_PAGE) {
      throw new Error('Unexpected parse response shape (wiki parse): {}');
    }
    if (!(title in WIKITEXTS)) throw new Error('Wiki API error: missingtitle');
    return WIKITEXTS[title];
  });
  wiki.apiGet.mockImplementation(async (params) => {
    if (params.list === 'categorymembers') {
      return {
        query: { categorymembers: CATEGORY_MEMBERS.map((title) => ({ title })) },
        continue: undefined
      };
    }
    if (params.action === 'parse' && params.prop === 'text') {
      return { parse: { text: RENDERED_HTML[params.page] ?? '<p>no profit header</p>' } };
    }
    throw new Error(`unexpected apiGet call: ${JSON.stringify(params)}`);
  });
}

// The throwaway database, with the columns the app adds at startup.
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

insertGuide({ id: 41, wiki_key: EXCLUDE_PAGE, name: 'Excluded bananas', wiki_page_id: 510, wiki_revision_id: 5101 });
insertGuide({ id: 42, wiki_key: CLEAN_PAGE, name: 'Fletching logs', wiki_page_id: 501, wiki_revision_id: 5001 });
insertGuide({ id: 43, wiki_key: LISTED_PRICE_PAGE, name: 'Picking somethings', wiki_page_id: 520, wiki_revision_id: 5201 });
insertGuide({ id: 44, wiki_key: REDIRECT_PAGE, name: 'Old guide name', wiki_page_id: 530, wiki_revision_id: 5301 });
insertGuide({ id: 45, wiki_key: MISSING_PAGE, name: 'Gone forever', wiki_page_id: null, wiki_revision_id: 5501 });
insertGuide({ id: 46, wiki_key: WARNING_PAGE, name: 'Warned picks', wiki_page_id: 540, wiki_revision_id: 5401 });
insertGuide({ id: 47, wiki_key: BROKEN_OPENING_PAGE, name: 'Malformed opening', wiki_page_id: 570, wiki_revision_id: 5701 });

insertMethod({
  id: 21,
  name: 'Tagged cleanup (method)',
  source: 'wiki-mmg',
  wiki_page: FLAG_PAGE,
  variant_key: 'cleanup-hash',
  wiki_page_id: 511,
  wiki_revision_id: 5111
});
// The list's row order is not monotone in identityKey: a labelled row sorts
// after a label-less hash row of the same page in the list (version null
// first) but before it by key ('z...' > 'cleanup-hash' tail aside, the point
// is the two orders differ). The emission must walk keys, not list rows.
insertMethod({
  id: 24,
  name: 'Overpriced picks (labelled)',
  source: 'wiki-mmg',
  wiki_page: LISTED_UNEXPLAINED_PAGE,
  version: 'crossbow',
  version_label: 'crossbow',
  variant_label: 'crossbow',
  variant_key: 'crossbow',
  wiki_page_id: 521,
  wiki_revision_id: 5212
});
insertMethod({
  id: 22,
  name: 'Excluded bananas (method)',
  source: 'wiki-mmg',
  wiki_page: EXCLUDE_PAGE,
  variant_key: 'exclude-hash',
  wiki_page_id: 510,
  wiki_revision_id: 5102
});
insertMethod({
  id: 23,
  name: 'Overpriced picks (method)',
  source: 'wiki-mmg',
  wiki_page: LISTED_UNEXPLAINED_PAGE,
  variant_key: 'overpriced-hash',
  wiki_page_id: 521,
  wiki_revision_id: 5211
});
insertMethod({
  id: 30,
  name: 'Smelt a steel bar',
  source: 'wiki-recipe',
  wiki_page: RECIPE_PAGE,
  variant_key: 'recipe-hash-1',
  wiki_page_id: 901,
  wiki_revision_id: 9001
});
insertMethod({
  id: 32,
  name: 'Smelt a steel bar (again)',
  source: 'wiki-recipe',
  wiki_page: RECIPE_PAGE,
  variant_key: 'recipe-hash-2',
  wiki_page_id: 901,
  wiki_revision_id: 9001
});
insertMethod({
  id: 33,
  name: 'Unreadable page (recipe)',
  source: 'wiki-recipe',
  wiki_page: UNREADABLE_PAGE,
  variant_key: 'unreadable-hash',
  wiki_page_id: 599,
  wiki_revision_id: 5991
});
// Never swept: a seed, a custom method, a guide copy.
insertMethod({ id: 10, name: 'A seed method', source: 'seed', slug: 'seed-slug' });
insertMethod({ id: 11, name: 'My own method', source: 'custom' });
insertGuide({ id: 12, wiki_key: 'Money making guide/My copy', origin: 'copy', name: 'My copy' });

// The fixture shipped ledger: a main file with no entries and one shipped
// batch whose entries sort below every fixture row, so the scan chains from
// its boundary. The entries are guide-kind: guide identityKeys sort before
// every method and recipe key, so the boundary sits before all of the
// fixture's rows whatever their kind. Outdated entries keep the check re-run
// away from a page no row of this fixture reads.
const LEDGER_DIR = path.join(dataDir, 'ledger-fixture');
const MAIN_LEDGER = path.join(LEDGER_DIR, 'method-reviews.json');
const BATCH_FOLDER = path.join(LEDGER_DIR, 'method-reviews');
const outdatedEntry = (page) => ({
  kind: 'guide',
  identity: { game: 'rs3', page, version: null, pageId: 400 },
  status: 'outdated',
  reviewer: 'factory-audit',
  reviewedAt: '2026-12-27',
  wikiRevisionId: 400,
  reason: 'fixture entry: the shipped batch the scan chains from',
  duplicateOf: null,
  history: [{ status: 'outdated', at: '2026-12-27', by: 'factory-audit', note: 'fixture' }]
});

beforeAll(() => {
  process.env.RS_CALC_REVIEW_LEDGER = MAIN_LEDGER;
  fs.mkdirSync(BATCH_FOLDER, { recursive: true });
  fs.writeFileSync(
    MAIN_LEDGER,
    JSON.stringify({ version: 1, entries: [] }, null, 2),
    'utf8'
  );
  const first = {
    batch: 1,
    reviewer: 'factory-audit',
    reviewedAt: '2026-12-27',
    _review: 'Fixture shipped batch.',
    entries: [
      outdatedEntry('Money making guide/Aardvark'),
      outdatedEntry('Money making guide/Beacon')
    ]
  };
  fs.writeFileSync(
    path.join(BATCH_FOLDER, 'batch-001.json'),
    `{\n  "batch": 1,\n  "reviewer": "factory-audit",\n  "reviewedAt": "2026-12-27",\n  "_review": "Fixture shipped batch.",\n  "entries": [\n    ${JSON.stringify(first.entries[0])},\n    ${JSON.stringify(first.entries[1])}\n  ]\n}\n`,
    'utf8'
  );
  stubWiki();
});

// --- parseArgs ----------------------------------------------------------------

describe('parseArgs', () => {
  it('parses the scan command and its defaults', () => {
    expect(sweep.parseArgs(['scan'])).toMatchObject({
      command: 'scan',
      size: 30,
      from: null,
      reviewer: 'factory-audit',
      errors: []
    });
  });

  it('parses every scan flag', () => {
    expect(
      sweep.parseArgs([
        'scan',
        '--out',
        'C:\\tmp\\out',
        '--size',
        '12',
        '--from',
        '45',
        '--exclude',
        'inflight.json',
        '--cache',
        'cache.json',
        '--report',
        'report.json',
        '--reviewer',
        'someone'
      ])
    ).toMatchObject({
      command: 'scan',
      out: 'C:\\tmp\\out',
      size: 12,
      from: 45,
      exclude: 'inflight.json',
      cache: 'cache.json',
      report: 'report.json',
      reviewer: 'someone'
    });
  });

  it('parses the check command', () => {
    expect(sweep.parseArgs(['check', '--cache', 'cache.json'])).toMatchObject({
      command: 'check',
      cache: 'cache.json',
      errors: []
    });
  });

  it('reports the malformed invocations', () => {
    expect(sweep.parseArgs(['sweep']).errors[0]).toContain('unknown command');
    expect(sweep.parseArgs(['scan', '--size', '0']).errors[0]).toContain('--size');
    expect(sweep.parseArgs(['scan', '--from', 'x']).errors[0]).toContain('--from');
    expect(sweep.parseArgs(['scan', '--exclude']).errors[0]).toContain('--exclude');
    expect(sweep.parseArgs(['scan', 'stray']).errors[0]).toContain('unexpected argument');
    expect(sweep.parseArgs(['--help']).help).toBe(true);
  });
});

// --- The page census ------------------------------------------------------------

describe('normalizeTemplateName', () => {
  it('normalizes the invocation name the way the census compares it', () => {
    expect(sweep.normalizeTemplateName('Cleanup|fix me')).toBe('cleanup');
    expect(sweep.normalizeTemplateName('Template:Rfd')).toBe('rfd');
    expect(sweep.normalizeTemplateName('Under construction')).toBe('under construction');
    expect(sweep.normalizeTemplateName('Mmgtable recurring')).toBe('mmgtable recurring');
  });
});

describe('censusWikitext', () => {
  it('finds each of the six maintenance flags, case and namespace aside', () => {
    const text = '{{obsolete}} {{Outdated price}} {{Template:Cleanup|x}} {{Under construction}} {{Incomplete}} {{Rfd|reason}}';
    const census = sweep.censusWikitext(text);
    expect(census.flags.map((flag) => flag.name).sort()).toEqual([
      'cleanup',
      'incomplete',
      'obsolete',
      'rfd',
      'under construction'
    ]);
    // Outdated price is a different template: the flag word must match the
    // whole name, not a prefix -- in the census and in the byte backstop.
    expect(census.flags.some((flag) => flag.name === 'outdated')).toBe(false);
    expect(census.flagByteHits).toEqual(['obsolete']);
  });

  it('never counts a flag word in prose', () => {
    const census = sweep.censusWikitext('This method is outdated since an update. No braces here.');
    expect(census.flags).toEqual([]);
    expect(census.flagByteHits).toEqual([]);
    expect(census.invocations).toBe(0);
  });

  it('surfaces a flag the brace walk cannot reach through the byte backstop', () => {
    // The flag invocation itself never closes, so no balanced invocation
    // carries the name; the byte scan still finds the opening behind the
    // unbalanced braces (#1449's frost-dragon shape -- there the page ends
    // inside the unclosed tag, so there is nothing balanced to census).
    const census = sweep.censusWikitext('{{{{ broken\n{{Cleanup|still seen');
    expect(census.flags).toEqual([]);
    expect(census.flagByteHits).toEqual(['cleanup']);
  });

  it('reads Exclude on every balanced Mmgtable block, not only the first', () => {
    // The #1415 tabbed-page case: the first block is clean, the later one
    // carries Exclude = Yes.
    const census = sweep.censusWikitext(WIKITEXTS[EXCLUDE_PAGE]);
    expect(census.mmgBlocks).toEqual([{ exclude: false }, { exclude: true }]);
    expect(census.excludeBlocks).toHaveLength(1);
  });

  it('treats Exclude = no and other keys as no exclusion', () => {
    const census = sweep.censusWikitext('{{Mmgtable|Activity = x|Exclude = no}} {{Mmgtable|Excluded = yes}}');
    expect(census.mmgBlocks).toEqual([{ exclude: false }, { exclude: false }]);
    expect(census.excludeBlocks).toHaveLength(0);
  });

  it('counts invocations and captures MMGWarning cautions', () => {
    const census = sweep.censusWikitext(WIKITEXTS[WARNING_PAGE]);
    expect(census.invocations).toBe(2);
    expect(census.mmgWarnings).toHaveLength(1);
    expect(census.mmgWarnings[0]).toContain('Be wary');
  });
});

// --- Unbalanced invocations (issue #1459) -----------------------------------------

// The hand batches' rule was "every template, every table": one malformed
// invocation must not blind the census to everything after it. The census
// used to stop at the first unbalanced `{{`, so an Exclude block below it was
// never seen and the page's entries came out verified.
describe('an invocation that never closes (issue #1459)', () => {
  const BROKEN_ABOVE_EXCLUDE =
    '{{Quote|This template is never closed\n{{Mmgtable\n|Activity = Broken opening\n| Exclude = Yes\n}}';
  const BROKEN_FLAG_ABOVE_EXCLUDE =
    '{{Cleanup|Tagged by a bot, never closed\n{{Mmgtable\n|Activity = Broken cleanup\n| Exclude = Yes\n}}';

  it('keeps classifying blocks after an invocation that never closes', () => {
    const census = sweep.censusWikitext(BROKEN_ABOVE_EXCLUDE);
    expect(census.mmgBlocks).toEqual([{ exclude: true }]);
    expect(census.excludeBlocks).toHaveLength(1);
    expect(census.skipped).toEqual([
      { position: 0, text: expect.stringContaining('{{Quote') }
    ]);
  });

  it('finds an Exclude block below an unclosed flag invocation', () => {
    const census = sweep.censusWikitext(BROKEN_FLAG_ABOVE_EXCLUDE);
    expect(census.mmgBlocks).toEqual([{ exclude: true }]);
    expect(census.excludeBlocks).toHaveLength(1);
  });

  it('counts a balanced nested invocation inside a block as one block and skips nothing', () => {
    const census = sweep.censusWikitext(
      '{{Mmgtable\n|Activity = Nested\n|Item1 = {{lc:Adamantite bar}}\n| Exclude = Yes\n}}'
    );
    expect(census.mmgBlocks).toEqual([{ exclude: true }]);
    expect(census.excludeBlocks).toHaveLength(1);
    expect(census.invocations).toBe(1);
    expect(census.skipped).toEqual([]);
  });

  it('flips a page with an unclosed invocation above its Exclude block to outdated', () => {
    // The issue's headline: the census used to stop at the malformed
    // invocation, the Exclude rule never saw the block, and the entries came
    // out verified.
    const census = sweep.censusWikitext(BROKEN_ABOVE_EXCLUDE);
    const verdict = sweep.pageVerdict(census, { listed: false, renderedProfits: [] });
    expect(verdict).toBe('exclude');
    const entry = sweep.buildEntry(
      { kind: 'guide', page: BROKEN_OPENING_PAGE, version: null, variantKey: null, pageId: 570, wikiRevisionId: 5701 },
      { verdict, pageId: 570, census, listed: false, renderedProfits: [], redirect: null },
      { reviewer: 'factory-audit', today: '2026-12-28' }
    );
    expect(entry.status).toBe('outdated');
    expect(entry.reason).toContain('Exclude = Yes');
  });

  it('censuses a balanced flag behind an invocation that never closes', () => {
    // After the skip the walk continues, so a well-formed invocation below
    // the malformed opening is classified as itself (MediaWiki matches the
    // innermost braces the same way).
    const census = sweep.censusWikitext('{{{{ broken\n{{Cleanup|still seen}}');
    expect(census.flags.map((flag) => flag.name)).toEqual(['cleanup']);
    expect(census.invocations).toBe(1);
    expect(census.skipped).toHaveLength(2);
  });

  it('bounds the raw text a skipped invocation records', () => {
    const census = sweep.censusWikitext(
      '{{Cleanup|' + 'x'.repeat(5000) + '\n{{Mmgtable\n| Exclude = Yes\n}}'
    );
    expect(census.skipped).toHaveLength(1);
    expect(census.skipped[0].position).toBe(0);
    expect(census.skipped[0].text.length).toBe(sweep.SKIPPED_INVOCATION_TEXT_LIMIT);
    expect(census.skipped[0].text).toContain('{{Cleanup');
    // The block below the malformed opening is still censused.
    expect(census.mmgBlocks).toEqual([{ exclude: true }]);
  });
});

describe('readRenderedProfits', () => {
  it('reads every rendered table Profit figure in order', () => {
    const html =
      '<table><tr><th>Profit</th><td>1,000</td></tr></table>' +
      '<table><tr><th>Profit</th><td>−2,500</td></tr></table>' +
      '<table><tr><th>Profit</th><td><span class="something">15</span></td></tr></table>';
    expect(sweep.readRenderedProfits(html)).toEqual([1000, -2500, 15]);
  });

  it('answers null for a Profit cell with no readable figure and [] for no html', () => {
    const html = '<table><tr><th>Profit</th><td>depends</td></tr></table>';
    expect(sweep.readRenderedProfits(html)).toEqual([null]);
    expect(sweep.readRenderedProfits('')).toEqual([]);
    expect(sweep.readRenderedProfits(null)).toEqual([]);
  });
});

describe('pageVerdict', () => {
  const clean = sweep.censusWikitext('{{Mmgtable|Activity = x}}');

  it('puts a flag above everything else', () => {
    const flagged = sweep.censusWikitext('{{Cleanup|fix}} {{Mmgtable|Exclude = Yes}}');
    expect(sweep.pageVerdict(flagged, { listed: true, renderedProfit: 10 })).toBe('flagged');
  });

  it('puts an Exclude block above the price branch', () => {
    const excluded = sweep.censusWikitext('{{Mmgtable|Exclude = Yes}}');
    expect(sweep.pageVerdict(excluded, { listed: true, renderedProfit: 10 })).toBe('exclude');
    expect(sweep.pageVerdict(excluded, { listed: true, renderedProfit: -10 })).toBe('exclude');
  });

  it('splits the listed pages into the price branch and the unexplained listings', () => {
    expect(sweep.pageVerdict(clean, { listed: true, renderedProfits: [-12345] })).toBe('listed-price');
    expect(sweep.pageVerdict(clean, { listed: true, renderedProfits: [] })).toBe('listed-price');
    // A table that renders no readable profit is itself "not above zero":
    // the listing stays explained even when the readable tables are positive
    // (the batch-044 null precedent, applied per table).
    expect(sweep.pageVerdict(clean, { listed: true, renderedProfits: [null, 15] })).toBe('listed-price');
    expect(sweep.pageVerdict(clean, { listed: true, renderedProfits: [-5, 100] })).toBe('listed-price');
    expect(sweep.pageVerdict(clean, { listed: true, renderedProfits: [500] })).toBe('listed-unexplained');
    expect(sweep.pageVerdict(clean, { listed: true, renderedProfits: [100, 200, 300] })).toBe('listed-unexplained');
  });

  it('answers clean for an unlisted page without flags and reads MMGWarning alone as no flag', () => {
    expect(sweep.pageVerdict(clean, {})).toBe('clean');
    const warned = sweep.censusWikitext('{{Mmgtable}} {{MMGWarning|Be wary}}');
    expect(sweep.pageVerdict(warned, {})).toBe('clean');
  });
});

// --- Rows and entries -----------------------------------------------------------

describe('rowIdentity', () => {
  it('spells a whole-page version as null and carries the resolved page id', () => {
    const identity = sweep.rowIdentity(
      { kind: 'method', page: 'Money making guide/X', version: null, variantKey: 'x-hash', pageId: 7 },
      99
    );
    expect(identity).toEqual({ game: 'rs3', page: 'Money making guide/X', version: null, pageId: 99, variantKey: 'x-hash' });
  });

  it('keeps the row page title (not the redirect target) and drops a null page id', () => {
    const identity = sweep.rowIdentity(
      { kind: 'method', page: 'Money making guide/Old name', version: 'v', variantKey: null, pageId: null },
      null
    );
    expect(identity).toEqual({ game: 'rs3', page: 'Money making guide/Old name', version: 'v' });
  });

  it('gives a guide neither version nor variant key', () => {
    const identity = sweep.rowIdentity(
      { kind: 'guide', page: 'Money making guide/Y', version: null, variantKey: null, pageId: 5 },
      5
    );
    expect(identity).toEqual({ game: 'rs3', page: 'Money making guide/Y', version: null, pageId: 5 });
    expect(identity.variantKey).toBeUndefined();
  });

  it('matches review-batch.js rowIdentityKey for the same row', () => {
    const row = { kind: 'method', page: 'Money making guide/Z', version: 'with knife', variantKey: 'with knife #2', pageId: 12 };
    const entry = { kind: row.kind, identity: sweep.rowIdentity(row, 12) };
    expect(reviewLedger.identityKey(entry)).toBe(
      rowIdentityKey(row.kind, row.page, row.version, row.variantKey)
    );
  });
});

describe('buildEntry', () => {
  const census = sweep.censusWikitext(WIKITEXTS[CLEAN_PAGE]);

  it('builds a verified entry the ledger validator accepts', () => {
    const entry = sweep.buildEntry(
      { kind: 'method', page: CLEAN_PAGE, version: null, variantKey: 'hash', pageId: 501, wikiRevisionId: 5001 },
      { verdict: 'clean', pageId: 501, census, listed: false, renderedProfit: null, redirect: null },
      { reviewer: 'factory-audit', today: '2026-12-28' }
    );
    expect(entry.status).toBe('verified');
    expect(entry.wikiRevisionId).toBe(5001);
    expect(entry.reason).toBeNull();
    expect(entry.history[entry.history.length - 1].status).toBe('verified');
    // The entry-level reviewer is the explicit sweep marker check identifies
    // the sweep by (issue #1456); the run's own reviewer stays on the
    // history record's `by`, as on a hand batch.
    expect(entry.reviewer).toBe(sweep.SWEEP_REVIEWER);
    expect(entry.history[0].by).toBe('factory-audit');
    const problems = reviewLedger.validateLedger({ version: 1, entries: [entry] });
    expect(problems).toEqual([]);
  });

  it('builds an outdated entry whose reason quotes the flag', () => {
    const flagged = sweep.censusWikitext(WIKITEXTS[FLAG_PAGE]);
    const entry = sweep.buildEntry(
      { kind: 'guide', page: FLAG_PAGE, version: null, variantKey: null, pageId: 511, wikiRevisionId: 5111 },
      { verdict: 'flagged', pageId: 511, census: flagged, listed: false, renderedProfit: null, redirect: null },
      { reviewer: 'factory-audit', today: '2026-12-28' }
    );
    expect(entry.status).toBe('outdated');
    expect(entry.reason).toContain('maintenance flag');
    expect(entry.reason).toContain('Cleanup');
    expect(entry.history[0].note).toContain('{{Cleanup');
    const problems = reviewLedger.validateLedger({ version: 1, entries: [entry] });
    expect(problems).toEqual([]);
  });

  it('records the price-branch figures on a listed page that stays verified', () => {
    const listed = sweep.censusWikitext(WIKITEXTS[LISTED_PRICE_PAGE]);
    const entry = sweep.buildEntry(
      { kind: 'guide', page: LISTED_PRICE_PAGE, version: null, variantKey: null, pageId: 520, wikiRevisionId: 5201 },
      { verdict: 'listed-price', pageId: 520, census: listed, listed: true, renderedProfits: [-12345], redirect: null },
      { reviewer: 'factory-audit', today: '2026-12-28' }
    );
    expect(entry.status).toBe('verified');
    expect(entry.history[0].note).toContain('-12345');
    expect(entry.history[0].note).toContain('batch-018 precedent');
  });

  it('names the unexplained listing figures in the outdated reason', () => {
    const listed = sweep.censusWikitext(WIKITEXTS[LISTED_UNEXPLAINED_PAGE]);
    const entry = sweep.buildEntry(
      { kind: 'method', page: LISTED_UNEXPLAINED_PAGE, version: null, variantKey: 'hash', pageId: 521, wikiRevisionId: 5211 },
      { verdict: 'listed-unexplained', pageId: 521, census: listed, listed: true, renderedProfits: [500], redirect: null },
      { reviewer: 'factory-audit', today: '2026-12-28' }
    );
    expect(entry.status).toBe('outdated');
    expect(entry.reason).toContain('unexplained');
    expect(entry.reason).toContain('500');
  });

  it('names the redirect target and the MMGWarning rule in the note', () => {
    const warned = sweep.censusWikitext(WIKITEXTS[WARNING_PAGE]);
    const entry = sweep.buildEntry(
      { kind: 'guide', page: WARNING_PAGE, version: null, variantKey: null, pageId: 540, wikiRevisionId: 5401 },
      { verdict: 'clean', pageId: 540, census: warned, listed: false, renderedProfit: null, redirect: REDIRECT_TARGET },
      { reviewer: 'factory-audit', today: '2026-12-28' }
    );
    expect(entry.history[0].note).toContain('redirects to');
    expect(entry.history[0].note).toContain('MMGWarning-alone rule');
  });
});

describe('buildReason', () => {
  it('covers the missing, flagged, exclude and unexplained verdicts and refuses the others', () => {
    const flagged = sweep.censusWikitext(WIKITEXTS[FLAG_PAGE]);
    const excluded = sweep.censusWikitext(WIKITEXTS[EXCLUDE_PAGE]);
    expect(sweep.buildReason('missing')).toContain('missing');
    expect(sweep.buildReason('flagged', { census: flagged })).toContain('{{Cleanup');
    expect(sweep.buildReason('exclude', { census: excluded })).toContain('Exclude = Yes');
    expect(sweep.buildReason('listed-unexplained', { renderedProfits: [500] })).toContain('500');
    expect(() => sweep.buildReason('clean')).toThrow();
    expect(() => sweep.buildReason('listed-price')).toThrow();
  });
});

// --- Batch file rendering ---------------------------------------------------------

describe('renderBatchFile', () => {
  const entry = sweep.buildEntry(
    { kind: 'method', page: CLEAN_PAGE, version: null, variantKey: 'hash', pageId: 501, wikiRevisionId: 5001 },
    { verdict: 'clean', pageId: 501, census: sweep.censusWikitext(WIKITEXTS[CLEAN_PAGE]), listed: false, renderedProfit: null, redirect: null },
    { reviewer: 'factory-audit', today: '2026-12-28' }
  );

  it('renders the wrapper shape the ledger reads: header, one entry per line, the boundary last', () => {
    const body = sweep.renderBatchFile({
      batch: 45,
      reviewer: 'factory-audit',
      reviewedAt: '2026-12-28',
      reviewNote: 'The sweep note.',
      entries: [entry],
      lastIdentityKey: 'method:rs3:Money making guide/Fletching logs:hash'
    });
    const data = JSON.parse(body);
    expect(data.batch).toBe(45);
    expect(data._review).toBe('The sweep note.');
    expect(data.lastIdentityKey).toContain('Fletching logs');
    // One entry per line: exactly one line opens with an entry object.
    const lines = body.split('\n');
    const entryLines = lines.filter((line) => line.trim().startsWith('{"kind"'));
    expect(entryLines).toHaveLength(1);
    // The entry line parses to the same entry.
    expect(JSON.parse(entryLines[0])).toEqual(entry);
  });

  it('omits the boundary when there is none', () => {
    const body = sweep.renderBatchFile({
      batch: 1,
      reviewer: 'r',
      reviewedAt: '2026-12-28',
      reviewNote: '',
      entries: [],
      lastIdentityKey: null
    });
    expect(JSON.parse(body).lastIdentityKey).toBeUndefined();
  });

  it('round-trips through the ledger validator beside the shipped entries', () => {
    const body = sweep.renderBatchFile({
      batch: 2,
      reviewer: 'factory-audit',
      reviewedAt: '2026-12-28',
      reviewNote: 'note',
      entries: [entry],
      lastIdentityKey: 'method:rs3:Money making guide/Fletching logs:hash'
    });
    const shipped = JSON.parse(fs.readFileSync(path.join(BATCH_FOLDER, 'batch-001.json'), 'utf8'));
    const merged = { version: 1, entries: [...shipped.entries, JSON.parse(body).entries[0]] };
    expect(reviewLedger.validateLedger(merged)).toEqual([]);
  });
});

// --- The batch file's _review note --------------------------------------------------

describe('buildReviewNote', () => {
  const OPTIONS = { reviewer: 'factory-audit', today: '2026-12-29', excludeSource: null, categoryMembers: 135 };

  function note(batchNumber, batchPages, pages) {
    return sweep.buildReviewNote(
      { batch: batchNumber, verified: 1, outdated: 1, pages: batchPages },
      pages,
      OPTIONS
    );
  }

  it('names the listing and the batch-018 rule for a listed page with no flag and no Exclude block', () => {
    const census = sweep.censusWikitext(WIKITEXTS[LISTED_PRICE_PAGE]);
    const text = note(
      45,
      new Map([[LISTED_PRICE_PAGE, 1]]),
      new Map([[LISTED_PRICE_PAGE, { census, listed: true, renderedProfits: [-12345] }]])
    );
    // The sentence names the listing found, with the filing reason the hand
    // batches give, instead of asserting "(no Exclude ...)" about every
    // listed page.
    expect(text).toContain(
      `Pages the live ${sweep.OBSOLETE_CATEGORY} lists (Template:Mmgtable files a page there whenever a block's computed profit is not above zero as well as when Exclude is set): ${LISTED_PRICE_PAGE} (rendered stated profits -12345 gp/hour; no flag, no Exclude block - the listing is the price fact, the row stays verified per the batch-018 precedent)`
    );
    // The rule tail states both branches of the hand batches' rule.
    expect(text).toContain(
      "a listing that comes from the price branch alone, with no flag and no Exclude block, stays verified per the batch-018 precedent, while a listing beside a flag or an Exclude block files the page's rows outdated under that signal's rule."
    );
  });

  it('says a flag also stands on a listed page and files its rows outdated under the flag rule', () => {
    const census = sweep.censusWikitext('{{Cleanup|fix}}\n{{Mmgtable|Activity = Flagged and listed}}');
    const text = note(
      46,
      new Map([[FLAG_PAGE, 1]]),
      new Map([[FLAG_PAGE, { census, listed: true, renderedProfits: [-10] }]])
    );
    expect(text).toContain(
      `${FLAG_PAGE} (rendered stated profits -10 gp/hour; a maintenance flag also stands - the rows file outdated under the flag rule)`
    );
    // The scanner's other notes stay as they are.
    expect(text).toContain('No block on any page of this batch carries Exclude.');
  });

  it('says an Exclude block also stands on a listed page instead of claiming no Exclude', () => {
    // The shipped batch-045 shape: the page is listed and carries Exclude = Yes,
    // yet the old sentence claimed "(no Exclude ...)" about it.
    const census = sweep.censusWikitext(WIKITEXTS[EXCLUDE_PAGE]);
    const text = note(
      45,
      new Map([[EXCLUDE_PAGE, 1]]),
      new Map([[EXCLUDE_PAGE, { census, listed: true, renderedProfits: [null, 5452800] }]])
    );
    expect(text).toContain(
      `${EXCLUDE_PAGE} (rendered stated profits no readable figure, 5452800 gp/hour; an Exclude block also stands - the rows file outdated per the batch-006 rule)`
    );
    expect(text).not.toContain('no Exclude, computed profit not above zero');
  });

  it('names both signals when a listed page carries a flag and an Exclude block', () => {
    const census = sweep.censusWikitext('{{Rfd}}\n{{Mmgtable|Exclude = Yes}}');
    const text = note(
      45,
      new Map([[EXCLUDE_PAGE, 1]]),
      new Map([[EXCLUDE_PAGE, { census, listed: true, renderedProfits: [] }]])
    );
    expect(text).toContain('a maintenance flag and an Exclude block also stand - the rows file outdated under those rules');
  });

  it('never calls an unexplained listing a price-branch verification', () => {
    const census = sweep.censusWikitext(WIKITEXTS[LISTED_UNEXPLAINED_PAGE]);
    const text = note(
      45,
      new Map([[LISTED_UNEXPLAINED_PAGE, 1]]),
      new Map([[LISTED_UNEXPLAINED_PAGE, { census, listed: true, renderedProfits: [500] }]])
    );
    expect(text).toContain(
      `${LISTED_UNEXPLAINED_PAGE} (rendered stated profits 500 gp/hour; no flag, no Exclude block, but every rendered table states a profit above zero - an unexplained listing, the rows file outdated)`
    );
  });

  it('annotates each listed page of a mixed batch with its own case', () => {
    const priceCensus = sweep.censusWikitext(WIKITEXTS[LISTED_PRICE_PAGE]);
    const flaggedCensus = sweep.censusWikitext('{{Cleanup|fix}}\n{{Mmgtable|Activity = x}}');
    const text = note(
      45,
      new Map([[LISTED_PRICE_PAGE, 1], [FLAG_PAGE, 1]]),
      new Map([
        [LISTED_PRICE_PAGE, { census: priceCensus, listed: true, renderedProfits: [-12345] }],
        [FLAG_PAGE, { census: flaggedCensus, listed: true, renderedProfits: [-10] }]
      ])
    );
    expect(text).toContain('; Money making guide/Tagged cleanup (rendered stated profits -10 gp/hour; a maintenance flag also stands');
    expect(text).toContain(': Money making guide/Picking somethings (rendered stated profits -12345 gp/hour; no flag, no Exclude block');
  });

  it('keeps the no-listed-pages branch wording', () => {
    const census = sweep.censusWikitext(WIKITEXTS[CLEAN_PAGE]);
    const text = note(
      45,
      new Map([[CLEAN_PAGE, 1]]),
      new Map([[CLEAN_PAGE, { census, listed: false, renderedProfits: [] }]])
    );
    expect(text).toContain('No page of this batch rides the category price branch.');
    expect(text).not.toContain('Pages the live');
  });
});

// --- Emission chaining -------------------------------------------------------------

describe('chainStart', () => {
  it('chains from the previous merged batch own boundary and numbers the next batch', () => {
    const folderFiles = require('../scripts/review-batch').numberedBatchFiles(BATCH_FOLDER);
    const start = sweep.chainStart(folderFiles, 2);
    expect(start.batch).toBe(2);
    expect(start.afterKey).toBe('guide:rs3:Money making guide/Beacon:');
  });

  it('starts from the beginning of the list when no shipped batch exists', () => {
    const start = sweep.chainStart([], 1);
    expect(start).toEqual({ batch: 1, afterKey: null });
  });
});

describe('nextChunk', () => {
  const keyed = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => ({ row: { id: k }, key: k }));

  it('takes size rows strictly after the boundary', () => {
    const chunk = sweep.nextChunk(keyed, 'a', 3, new Set(), new Set());
    expect(chunk.rows.map(({ key }) => key)).toEqual(['b', 'c', 'd']);
    expect(chunk.lastKey).toBe('d');
    expect(chunk.stoppedAt).toBeNull();
  });

  it('skips excluded keys without spending the chunk on them', () => {
    const chunk = sweep.nextChunk(keyed, null, 3, new Set(['a', 'c']), new Set());
    expect(chunk.rows.map(({ key }) => key)).toEqual(['b', 'd', 'e']);
  });

  it('hard-stops at a stop key and emits nothing at or after it', () => {
    const chunk = sweep.nextChunk(keyed, 'a', 10, new Set(), new Set(['e']));
    expect(chunk.rows.map(({ key }) => key)).toEqual(['b', 'c', 'd']);
    expect(chunk.lastKey).toBe('d');
    expect(chunk.stoppedAt).toBe('e');
  });
});

// --- The scan over the fixture ------------------------------------------------------

describe('runScan', () => {
  let report;
  const cacheFile = path.join(dataDir, 'sweep-cache.json');
  const reportFile = path.join(dataDir, 'sweep-report.json');

  beforeAll(async () => {
    stubWiki();
    const result = await sweep.runScan({
      dataDir,
      out: BATCH_FOLDER,
      size: 5,
      cache: cacheFile,
      report: reportFile,
      reviewer: 'factory-audit'
    });
    expect(result.code).toBe(0);
    report = result.report;
  });

  it('emits chained batches from the shipped boundary at the requested size', () => {
    expect(report.startBatch).toBe(2);
    expect(report.afterIdentityKey).toBe('guide:rs3:Money making guide/Beacon:');
    const names = report.batchesWritten.map((batch) => batch.file);
    expect(names).toEqual(['batch-002.json', 'batch-003.json', 'batch-004.json']);
    const sizes = report.batchesWritten.map((batch) => batch.entries);
    expect(sizes).toEqual([5, 5, 3]);
  });

  it('walks the keys in their own order: strictly increasing across every file', () => {
    // The list's row order is not monotone in identityKey (the labelled
    // 'crossbow' row sorts after the hash row in the list but before it by
    // key), so a list-order walk would skip and re-emit keys. The files must
    // hold every above-boundary key exactly once, strictly increasing, with
    // no key skipped even where the two orders disagree.
    const { compareCodeUnits } = require('../src/services/compareCodeUnits');
    const all = [];
    for (const batch of report.batchesWritten) {
      const data = JSON.parse(fs.readFileSync(path.join(BATCH_FOLDER, batch.file), 'utf8'));
      for (const entry of data.entries) all.push(reviewLedger.identityKey(entry));
    }
    for (let i = 1; i < all.length; i += 1) {
      expect(compareCodeUnits(all[i - 1], all[i])).toBeLessThan(0);
    }
    // The labelled and hash rows of one page both landed, in key order.
    const overpriced = all.filter((key) => key.startsWith('method:rs3:Money making guide/Overpriced picks:'));
    expect(overpriced).toEqual([
      'method:rs3:Money making guide/Overpriced picks:crossbow',
      'method:rs3:Money making guide/Overpriced picks:overpriced-hash'
    ]);
  });

  it('records each file lastIdentityKey as its last entry identityKey', () => {
    for (const batch of report.batchesWritten) {
      const data = JSON.parse(fs.readFileSync(path.join(BATCH_FOLDER, batch.file), 'utf8'));
      expect(data.lastIdentityKey).toBe(batch.lastIdentityKey);
      const lastEntry = data.entries[data.entries.length - 1];
      expect(reviewLedger.identityKey(lastEntry)).toBe(batch.lastIdentityKey);
      // The entries are one per line, in the audit list's order.
      const body = fs.readFileSync(path.join(BATCH_FOLDER, batch.file), 'utf8');
      const entryLines = body.split('\n').filter((line) => line.trim().startsWith('{"kind"'));
      expect(entryLines).toHaveLength(data.entries.length);
    }
  });

  it('marks every emitted entry with the sweep reviewer field; the wrapper keeps the run reviewer', () => {
    // The explicit marker (issue #1456): check identifies the sweep's own
    // entries by this field alone, never by note text.
    for (const batch of report.batchesWritten) {
      const data = JSON.parse(fs.readFileSync(path.join(BATCH_FOLDER, batch.file), 'utf8'));
      expect(data.reviewer).toBe('factory-audit');
      for (const entry of data.entries) {
        expect(entry.reviewer).toBe(sweep.SWEEP_REVIEWER);
        expect(entry.history[0].by).toBe('factory-audit');
      }
    }
  });

  it('classifies the fixture pages by the audit rules', () => {
    const keys = [];
    for (const batch of report.batchesWritten) {
      const data = JSON.parse(fs.readFileSync(path.join(BATCH_FOLDER, batch.file), 'utf8'));
      for (const entry of data.entries) keys.push(entry);
    }
    const byKey = new Map(keys.map((entry) => [reviewLedger.identityKey(entry), entry]));

    // Clean pages: verified (the guide and the recipe rows of Steel bar).
    expect(byKey.get('guide:rs3:Money making guide/Fletching logs:').status).toBe('verified');
    expect(byKey.get('recipe:rs3:Steel bar:recipe-hash-1').status).toBe('verified');
    // A flagged page: outdated with the flag quoted.
    const flagged = byKey.get('method:rs3:Money making guide/Tagged cleanup:cleanup-hash');
    expect(flagged.status).toBe('outdated');
    expect(flagged.reason).toContain('Cleanup');
    // The Exclude page (its second block carries the flag): outdated.
    expect(byKey.get('method:rs3:Money making guide/Excluded bananas:exclude-hash').status).toBe('outdated');
    expect(byKey.get('guide:rs3:Money making guide/Excluded bananas:').status).toBe('outdated');
    // The #1459 page: the Exclude block below the unclosed invocation is
    // still censused, so the rows are outdated per the batch-006 rule.
    const brokenOpening = byKey.get('guide:rs3:Money making guide/Malformed opening:');
    expect(brokenOpening.status).toBe('outdated');
    expect(brokenOpening.reason).toContain('Exclude = Yes');
    // The listed price branch: verified, the figure recorded.
    const listed = byKey.get('guide:rs3:Money making guide/Picking somethings:');
    expect(listed.status).toBe('verified');
    expect(listed.history[0].note).toContain('-12345');
    // The unexplained listing: outdated.
    expect(byKey.get('method:rs3:Money making guide/Overpriced picks:overpriced-hash').status).toBe('outdated');
    // MMGWarning alone: verified.
    expect(byKey.get('guide:rs3:Money making guide/Warned picks:').status).toBe('verified');
    // A redirect: verified, the target named.
    const redirected = byKey.get('guide:rs3:Money making guide/Old guide name:');
    expect(redirected.status).toBe('verified');
    expect(redirected.history[0].note).toContain('Redirection target');
    // A missing page: outdated.
    expect(byKey.get('guide:rs3:Money making guide/Gone forever:').status).toBe('outdated');
  });

  it('hard-stops at the unreadable page and reports what it left behind', () => {
    expect(report.stoppedAt).toBe('recipe:rs3:Thorium bar:unreadable-hash');
    expect(report.pagesUnreadable.map((page) => page.page)).toEqual([UNREADABLE_PAGE]);
    expect(report.totals.entries).toBe(13);
    // No emitted batch spans the gap: every recorded boundary sorts before
    // the stopped row.
    for (const batch of report.batchesWritten) {
      const { compareCodeUnits } = require('../src/services/compareCodeUnits');
      expect(compareCodeUnits(batch.lastIdentityKey, report.stoppedAt)).toBeLessThan(0);
    }
    // The stopped row is left above the stop, owned by no shipped batch.
    expect(report.leftAboveStop).toBe(1);
  });

  it('counts the shipped-range rows it leaves for their own batches revisions', () => {
    // No fixture row sits inside batch-001's range, so nothing is left for a
    // revision -- the accounting still ran.
    expect(report.leftForBatchRevisions).toEqual({});
  });

  it('writes the page cache the check re-run reads', () => {
    const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    expect(cache.category.members).toEqual(CATEGORY_MEMBERS);
    expect(cache.pages[CLEAN_PAGE].census.mmgBlocks).toHaveLength(1);
    expect(cache.pages[LISTED_PRICE_PAGE].listed).toBe(true);
    expect(cache.pages[LISTED_PRICE_PAGE].renderedProfits).toEqual([-12345]);
    expect(cache.pages[MISSING_PAGE].missing).toBe(true);
    // The skipped invocation rides the census into the cache (#1459).
    expect(cache.pages[BROKEN_OPENING_PAGE].census.skipped).toHaveLength(1);
  });

  it('names the invocations that never closed in the scan report and the batch note', () => {
    expect(report.skippedInvocations).toEqual([
      { page: BROKEN_OPENING_PAGE, position: 0, text: expect.stringContaining('{{Quote') }
    ]);
    // The batch file's _review note names the skip too: the ledger entry's
    // evidence shows the census walked past a malformed opening.
    const note = JSON.parse(fs.readFileSync(path.join(BATCH_FOLDER, 'batch-002.json'), 'utf8'))._review;
    expect(note).toContain('Malformed opening (position 0');
    expect(note).toContain('census continuing past them');
  });

  it('totals the verdicts across the written files', () => {
    // 13 entries: verified are the clean, price-branch, warning, redirect
    // and recipe rows; outdated are the flag, exclude (x2), malformed
    // opening, unexplained (both Overpriced picks rows) and missing rows.
    // The unreadable page's row stays behind the stop.
    expect(report.totals).toEqual({ entries: 13, verified: 6, outdated: 7 });
  });
});

// --- The check re-run ----------------------------------------------------------------

describe('sweepWroteStatus', () => {
  const cleanCensus = { invocations: 1, flags: [], flagByteHits: [], mmgBlocks: [], excludeBlocks: [], mmgWarnings: [] };

  it('answers true for an entry carrying the sweep reviewer field, whatever its note says', () => {
    // The field is the fact (issue #1456): a sweep entry whose history note
    // was edited -- here to a wording that matches no prefix -- is still
    // the sweep's standing status, and an older hand note below the sweep's
    // record changes nothing either.
    const entry = {
      status: 'verified',
      reviewer: sweep.SWEEP_REVIEWER,
      history: [
        { status: 'verified', at: '2026-12-28', by: 'factory-audit', note: 'page re-read live by hand' },
        { status: 'verified', at: '2026-12-29', by: 'factory-audit', note: 'note edited by hand; no longer the sweep wording' }
      ]
    };
    expect(sweep.sweepWroteStatus(entry)).toBe(true);
  });

  it('answers false for a hand review whose note begins with the sweep former note prefix', () => {
    // The rule check applied until #1456 matched this prefix in the note's
    // text. A hand reviewer who writes a note that opens the same way is
    // still hand: only the field decides.
    expect(
      sweep.sweepWroteStatus({
        status: 'verified',
        reviewer: 'factory-audit',
        history: [
          {
            status: 'verified',
            at: '2026-12-28',
            by: 'factory-audit',
            note: sweep.buildHistoryNote('clean', { census: cleanCensus })
          }
        ]
      })
    ).toBe(false);
  });

  it('answers false for a hand-written entry, an absent reviewer and no entry', () => {
    expect(
      sweep.sweepWroteStatus({
        status: 'verified',
        reviewer: 'factory-audit',
        history: [{ status: 'verified', at: '2026-12-28', by: 'factory-audit', note: 'page re-read live (runescape.wiki): ...' }]
      })
    ).toBe(false);
    expect(sweep.sweepWroteStatus({ status: 'verified', history: [] })).toBe(false);
    expect(sweep.sweepWroteStatus({ status: 'verified' })).toBe(false);
    expect(sweep.sweepWroteStatus(null)).toBe(false);
  });
});

describe('runCheck', () => {
  it('accepts the combined ledger the scan just wrote, reading the sweep cache', async () => {
    stubWiki();
    wiki.fetchRawPage.mockClear();
    wiki.resolveTitles.mockClear();
    wiki.apiGet.mockClear();
    const result = await sweep.runCheck({ cache: path.join(dataDir, 'sweep-cache.json') });
    expect(result.code).toBe(0);
    expect(result.report.ok).toBe(true);
    expect(result.report.ledgerProblems).toEqual([]);
    expect(result.report.violations).toEqual([]);
    expect(result.report.verifiedChecked).toBe(6);
    // Every verified status there is the sweep's own verdict: nothing is
    // hand-reviewed, so nothing stands over the scanner.
    expect(result.report.handReviewedChecked).toBe(0);
    expect(result.report.handReviewStanding).toEqual([]);
    // The cache covered every verified page: no page fetch, no category fetch.
    expect(wiki.fetchRawPage).not.toHaveBeenCalled();
    expect(wiki.apiGet).not.toHaveBeenCalled();
    expect(result.report.pagesFetched).toBe(0);
    // None of the verified pages carries a malformed invocation; the check
    // names skipped invocations for the pages it examines (#1459).
    expect(result.report.skippedInvocations).toEqual([]);
  });

  it('validates the ledger holds together', async () => {
    const result = await sweep.runCheck({ cache: path.join(dataDir, 'sweep-cache.json') });
    expect(result.report.ledgerProblems).toEqual([]);
    expect(result.report.entriesTotal).toBe(15); // 2 shipped + 13 swept
  });

  it('leaves a hand-reviewed verified entry alone on a live page: the disagreement is standing, never a violation', async () => {
    // The frost-dragon case (issue #1449): a hand batch weighed the flag's
    // placement and ruled the row verified; the byte-level backstop still
    // finds the flag word today. The hand review stands -- the mechanical
    // disagreements are named in handReviewStanding, the check stays green,
    // and nothing is flipped. Only disagreements about a page that still
    // EXISTS stand: a gone or unreadable page is reported as a violation in
    // the tests below (issue #1455) -- the hand review was of a page that no
    // longer describes anything.
    const handEntry = (overrides) => ({
      kind: 'method',
      identity: { game: 'rs3', page: BYTE_FLAG_PAGE, version: null },
      status: 'verified',
      reviewer: 'factory-audit',
      reviewedAt: '2026-12-28',
      wikiRevisionId: 42,
      reason: null,
      duplicateOf: null,
      history: [
        {
          status: 'verified',
          at: '2026-12-28',
          by: 'factory-audit',
          note: 'page re-read live (runescape.wiki): the flag word sits inside the recommended-equipment tabber, a note on the equipment list, not over the method the row mirrors, so the row stays verified with the caution quoted'
        }
      ],
      ...overrides
    });
    const handBatch = {
      batch: 11,
      reviewer: 'factory-audit',
      reviewedAt: '2026-12-28',
      _review: 'Fixture hand-reviewed batch (issue #1449).',
      entries: [
        handEntry({ kind: 'guide', identity: { game: 'rs3', page: BYTE_FLAG_PAGE, version: null, pageId: 560 } }),
        handEntry({ identity: { game: 'rs3', page: FLAG_PAGE, version: null, variantKey: 'hand-flag-hash', pageId: 511 } }),
        handEntry({ identity: { game: 'rs3', page: EXCLUDE_PAGE, version: null, variantKey: 'hand-exclude-hash', pageId: 510 } }),
        handEntry({ identity: { game: 'rs3', page: CLEAN_PAGE, version: null, variantKey: 'hand-clean-hash', pageId: 501 } }),
        handEntry({ identity: { game: 'rs3', page: BROKEN_OPENING_PAGE, version: null, variantKey: 'hand-broken-hash', pageId: 570 } })
      ]
    };
    const handFile = path.join(BATCH_FOLDER, 'batch-011.json');
    fs.writeFileSync(
      handFile,
      `{\n  "batch": 11,\n  "entries": [\n    ${handBatch.entries.map((entry) => JSON.stringify(entry)).join(',\n    ')}\n  ]\n}\n`,
      'utf8'
    );
    try {
      stubWiki();
      const result = await sweep.runCheck({ cache: path.join(dataDir, 'hand-review-cache.json') });
      expect(result.code).toBe(0);
      expect(result.report.ok).toBe(true);
      expect(result.report.violations).toEqual([]);
      expect(result.report.handReviewedChecked).toBe(5);
      // Four mechanical disagreements named, the clean page absent.
      const standing = result.report.handReviewStanding;
      expect(standing.map((item) => item.rule).sort()).toEqual([
        'exclude-block',
        'exclude-block',
        'maintenance-flag',
        'maintenance-flag'
      ]);
      // The skipped invocations on the freshly fetched pages are recorded in
      // the check output (#1459): named, never a violation -- the
      // broken-opening page's Quote, and the frost-dragon page's two
      // unclosed `{{` openings (whose census continues to the balanced
      // {{incomplete}} behind them).
      expect(result.report.skippedInvocations).toEqual([
        { page: BROKEN_OPENING_PAGE, position: 0, text: expect.stringContaining('{{Quote') },
        { page: BYTE_FLAG_PAGE, position: 51, text: expect.stringContaining('{{incomplete') },
        { page: BYTE_FLAG_PAGE, position: 53, text: expect.stringContaining('{{ broken') }
      ]);
      const byteFlag = standing.find((item) => item.rule === 'maintenance-flag' && item.page === BYTE_FLAG_PAGE);
      expect(byteFlag.evidence).toContain('incomplete');
      const braceFlag = standing.find((item) => item.rule === 'maintenance-flag' && item.page === FLAG_PAGE);
      expect(braceFlag.evidence).toContain('Cleanup');
      for (const item of standing) {
        expect(typeof item.identityKey).toBe('string');
        expect(item.identityKey.length).toBeGreaterThan(0);
      }
      expect(standing.find((item) => item.page === CLEAN_PAGE)).toBeUndefined();
    } finally {
      fs.unlinkSync(handFile);
    }
  });

  it('identifies sweep entries by the reviewer field alone: a hand note with the sweep prefix stands, an edited sweep note still violates', async () => {
    // The #1456 acceptance pair: the note text is never identity. A hand
    // review whose note happens to open with the sweep's former note prefix
    // stands over the scanner (named, never a violation); a sweep entry
    // whose note was edited is still the sweep's, and its disagreement is a
    // violation.
    const cleanCensus = { invocations: 1, flags: [], flagByteHits: [], mmgBlocks: [], excludeBlocks: [], mmgWarnings: [] };
    const sweepNote = sweep.buildHistoryNote('clean', { census: cleanCensus });
    const entry = (reviewer, note, identity, wikiRevisionId) => ({
      kind: 'method',
      identity,
      status: 'verified',
      reviewer,
      reviewedAt: '2026-12-28',
      wikiRevisionId,
      reason: null,
      duplicateOf: null,
      history: [{ status: 'verified', at: '2026-12-28', by: 'factory-audit', note }]
    });
    const handPrefixFile = path.join(BATCH_FOLDER, 'batch-012.json');
    fs.writeFileSync(
      handPrefixFile,
      `{\n  "batch": 12,\n  "entries": [\n    ${JSON.stringify(
        entry(
          'factory-audit',
          sweepNote,
          { game: 'rs3', page: BYTE_FLAG_PAGE, version: null, variantKey: 'hand-prefix-hash', pageId: 560 },
          61
        )
      )}\n  ]\n}\n`,
      'utf8'
    );
    const editedNoteFile = path.join(BATCH_FOLDER, 'batch-013.json');
    fs.writeFileSync(
      editedNoteFile,
      `{\n  "batch": 13,\n  "entries": [\n    ${JSON.stringify(
        entry(
          sweep.SWEEP_REVIEWER,
          'note edited by hand; no longer the sweep wording',
          { game: 'rs3', page: FLAG_PAGE, version: null, variantKey: 'edited-note-hash', pageId: 511 },
          62
        )
      )}\n  ]\n}\n`,
      'utf8'
    );
    try {
      stubWiki();
      const result = await sweep.runCheck({ cache: path.join(dataDir, 'field-only-cache.json') });
      expect(result.code).toBe(1);
      // The hand-prefixed review stands: named in handReviewStanding, never
      // a violation.
      expect(result.report.handReviewStanding.map((item) => item.page)).toEqual([BYTE_FLAG_PAGE]);
      expect(result.report.handReviewStanding[0].rule).toBe('maintenance-flag');
      expect(result.report.handReviewStanding[0].evidence).toContain('incomplete');
      // The edited-note sweep entry is re-judged mechanically: a violation.
      expect(result.report.violations.map((item) => item.page)).toEqual([FLAG_PAGE]);
      expect(result.report.violations[0].rule).toBe('maintenance-flag');
      expect(result.report.violations[0].evidence).toContain('Cleanup');
      expect(result.report.handReviewedChecked).toBe(1);
    } finally {
      fs.unlinkSync(handPrefixFile);
      fs.unlinkSync(editedNoteFile);
    }
  });

  it('fails on a verified entry whose page carries a flag, an unexplained listing, an Exclude block or a gone page', async () => {
    // A shipped batch with verified entries that today's pages contradict.
    // The entries carry the sweep reviewer field -- the marker the scan
    // writes (issue #1456) -- so each disagreement is a violation; the
    // notes' wording is never read (one entry's note is hand-shaped here,
    // one is the sweep's own, and both are re-judged alike).
    const sweepVerifiedNote = sweep.buildHistoryNote('clean', {
      census: { invocations: 1, flags: [], flagByteHits: [], mmgBlocks: [], excludeBlocks: [], mmgWarnings: [] }
    });
    const violating = {
      batch: 9,
      reviewer: 'factory-audit',
      reviewedAt: '2026-12-01',
      _review: 'Fixture violating batch.',
      entries: [
        {
          kind: 'guide',
          identity: { game: 'rs3', page: FLAG_PAGE, version: null, pageId: 511 },
          status: 'verified',
          reviewer: sweep.SWEEP_REVIEWER,
          reviewedAt: '2026-12-01',
          wikiRevisionId: 1,
          reason: null,
          duplicateOf: null,
          history: [{ status: 'verified', at: '2026-12-01', by: 'factory-audit', note: sweepVerifiedNote }]
        },
        {
          kind: 'method',
          identity: { game: 'rs3', page: LISTED_UNEXPLAINED_PAGE, version: null, variantKey: 'overpriced-hash', pageId: 521 },
          status: 'verified',
          reviewer: sweep.SWEEP_REVIEWER,
          reviewedAt: '2026-12-01',
          wikiRevisionId: 2,
          reason: null,
          duplicateOf: null,
          history: [{ status: 'verified', at: '2026-12-01', by: 'factory-audit', note: 'note edited by hand; no longer the sweep wording' }]
        },
        {
          kind: 'guide',
          identity: { game: 'rs3', page: EXCLUDE_PAGE, version: null, pageId: 510 },
          status: 'verified',
          reviewer: sweep.SWEEP_REVIEWER,
          reviewedAt: '2026-12-01',
          wikiRevisionId: 4,
          reason: null,
          duplicateOf: null,
          history: [{ status: 'verified', at: '2026-12-01', by: 'factory-audit', note: sweepVerifiedNote }]
        },
        {
          kind: 'guide',
          identity: { game: 'rs3', page: MISSING_PAGE, version: null, pageId: null },
          status: 'verified',
          reviewer: sweep.SWEEP_REVIEWER,
          reviewedAt: '2026-12-01',
          wikiRevisionId: 3,
          reason: null,
          duplicateOf: null,
          history: [{ status: 'verified', at: '2026-12-01', by: 'factory-audit', note: sweepVerifiedNote }]
        }
      ]
    };
    fs.writeFileSync(
      path.join(BATCH_FOLDER, 'batch-009.json'),
      `{\n  "batch": 9,\n  "entries": [\n    ${violating.entries.map((entry) => JSON.stringify(entry)).join(',\n    ')}\n  ]\n}\n`,
      'utf8'
    );
    stubWiki();
    // No cache: the check fetches the pages itself.
    const result = await sweep.runCheck({ cache: path.join(dataDir, 'check-cache.json') });
    expect(result.code).toBe(1);
    expect(result.report.ok).toBe(false);
    expect(result.report.handReviewStanding).toEqual([]);
    const rules = result.report.violations.map((violation) => violation.rule).sort();
    expect(rules).toEqual(['exclude-block', 'maintenance-flag', 'page-missing', 'unexplained-listing']);
    // The flag violation names the template invocation.
    const flag = result.report.violations.find((violation) => violation.rule === 'maintenance-flag');
    expect(flag.evidence).toContain('Cleanup');
    const unexplained = result.report.violations.find((violation) => violation.rule === 'unexplained-listing');
    expect(unexplained.evidence).toContain('500');
  });

  it('surfaces the ledger problems instead of checking a broken ledger', async () => {
    // A duplicate identity across two files fails the combined ledger.
    const shipped = JSON.parse(fs.readFileSync(path.join(BATCH_FOLDER, 'batch-009.json'), 'utf8'));
    fs.writeFileSync(
      path.join(BATCH_FOLDER, 'batch-010.json'),
      JSON.stringify({ batch: 10, entries: [shipped.entries[0]] }, null, 2),
      'utf8'
    );
    const result = await sweep.runCheck({});
    expect(result.code).toBe(1);
    expect(result.report.ledgerProblems.length).toBeGreaterThan(0);
    expect(result.report.ledgerProblems[0].message).toContain('already used by');
    // Clean the fixture folder up for any later reader: batch-009 stayed in
    // place only for this test to read its shipped entries.
    fs.unlinkSync(path.join(BATCH_FOLDER, 'batch-010.json'));
    fs.unlinkSync(path.join(BATCH_FOLDER, 'batch-009.json'));
  });

  // --- A hand review cannot stand over a page that is gone (issue #1455) ----
  //
  // The hand-standing rule (issue #1449) is for a mechanical disagreement
  // about a page that still exists. A verified entry whose page fetch fails
  // -- the wiki answers it missing, redirects it to a different page, or the
  // read comes back empty -- describes nothing anymore, so the check names it
  // as a violation whatever the hand batch wrote. Entries with other statuses
  // stay untouched (a vanished page only weakens a `verified`), and a live,
  // unflagged page stays silent, as before.

  // A hand batch's entry, in the shape the audit's hand-written batches use:
  // the latest history note is the hand review's own, not the sweep's
  // verdict, so the entry counts as hand-reviewed.
  const handEntry = (overrides) => ({
    kind: 'method',
    identity: { game: 'rs3', page: CLEAN_PAGE, version: null },
    status: 'verified',
    reviewer: 'factory-audit',
    reviewedAt: '2026-12-28',
    wikiRevisionId: 42,
    reason: null,
    duplicateOf: null,
    history: [
      {
        status: 'verified',
        at: '2026-12-28',
        by: 'factory-audit',
        note: 'page re-read live (runescape.wiki): the hand review read this page and ruled the row verified'
      }
    ],
    ...overrides
  });

  function writeBatchFile(number, entries) {
    const file = path.join(BATCH_FOLDER, `batch-${String(number).padStart(3, '0')}.json`);
    fs.writeFileSync(
      file,
      `{\n  "batch": ${number},\n  "entries": [\n    ${entries.map((entry) => JSON.stringify(entry)).join(',\n    ')}\n  ]\n}\n`,
      'utf8'
    );
    return file;
  }

  it('violates a hand-verified entry whose page fetch 404s and names it', async () => {
    const gone = handEntry({
      identity: { game: 'rs3', page: MISSING_PAGE, version: null, variantKey: 'hand-gone-hash', pageId: null }
    });
    const file = writeBatchFile(12, [gone]);
    try {
      stubWiki();
      const result = await sweep.runCheck({});
      expect(result.code).toBe(1);
      expect(result.report.ok).toBe(false);
      // The vanished page is a violation, never a standing record: the hand
      // review was of a page that no longer exists.
      expect(result.report.handReviewStanding).toEqual([]);
      expect(result.report.violations).toEqual([
        {
          identityKey: 'method:rs3:Money making guide/Gone forever:hand-gone-hash',
          page: MISSING_PAGE,
          rule: 'page-missing',
          evidence: 'the wiki answers the page as missing'
        }
      ]);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it('leaves a hand-verified entry whose page is live and unflagged silent, as today', async () => {
    const live = handEntry({
      identity: { game: 'rs3', page: CLEAN_PAGE, version: null, variantKey: 'hand-live-hash', pageId: 501 }
    });
    const file = writeBatchFile(17, [live]);
    try {
      stubWiki();
      const result = await sweep.runCheck({});
      expect(result.code).toBe(0);
      expect(result.report.ok).toBe(true);
      expect(result.report.violations).toEqual([]);
      // Silent means no record anywhere: a clean live page is no disagreement,
      // so the hand row lands in neither list.
      expect(result.report.handReviewStanding).toEqual([]);
      expect(result.report.unchecked).toEqual([]);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it('leaves a hand-written outdated entry whose page is gone untouched', async () => {
    // A vanished page only weakens a `verified`: an `outdated` hand entry is
    // not verified, and the check never re-judges one.
    const gone = {
      kind: 'method',
      identity: { game: 'rs3', page: MISSING_PAGE, version: null, variantKey: 'hand-outdated-gone-hash', pageId: null },
      status: 'outdated',
      reviewer: 'factory-audit',
      reviewedAt: '2026-12-28',
      wikiRevisionId: 42,
      reason: 'the hand review found the method already gone from the page',
      duplicateOf: null,
      history: [
        {
          status: 'outdated',
          at: '2026-12-28',
          by: 'factory-audit',
          note: 'page re-read live (runescape.wiki): the hand review filed the row outdated'
        }
      ]
    };
    const file = writeBatchFile(14, [gone]);
    try {
      stubWiki();
      const result = await sweep.runCheck({});
      expect(result.code).toBe(0);
      expect(result.report.ok).toBe(true);
      expect(result.report.violations).toEqual([]);
      expect(result.report.handReviewStanding).toEqual([]);
      expect(result.report.unchecked).toEqual([]);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it('violates a hand-verified entry whose page the wiki cannot read', async () => {
    // An empty read: the client's own failure is the evidence quoted.
    const unreadable = handEntry({
      kind: 'recipe',
      identity: { game: 'rs3', page: UNREADABLE_PAGE, version: null, variantKey: 'hand-unreadable-hash', pageId: 599 }
    });
    const file = writeBatchFile(15, [unreadable]);
    try {
      stubWiki();
      const result = await sweep.runCheck({});
      expect(result.code).toBe(1);
      expect(result.report.handReviewStanding).toEqual([]);
      expect(result.report.violations).toEqual([
        {
          identityKey: 'recipe:rs3:Thorium bar:hand-unreadable-hash',
          page: UNREADABLE_PAGE,
          rule: 'page-unreadable',
          evidence: 'Unexpected parse response shape (wiki parse): {}'
        }
      ]);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it('violates a hand-verified entry whose page now redirects to a different page', async () => {
    // A rename keeps the page id and the review stands; a redirect to a
    // DIFFERENT page means the reviewed page is gone and its title now leads
    // somewhere the hand review never read. The entry pins page 999; the
    // stored title resolves to page 530.
    const redirected = handEntry({
      identity: { game: 'rs3', page: REDIRECT_PAGE, version: null, variantKey: 'hand-redirected-hash', pageId: 999 }
    });
    const file = writeBatchFile(16, [redirected]);
    try {
      stubWiki();
      const result = await sweep.runCheck({});
      expect(result.code).toBe(1);
      expect(result.report.handReviewStanding).toEqual([]);
      expect(result.report.violations).toEqual([
        {
          identityKey: 'method:rs3:Money making guide/Old guide name:hand-redirected-hash',
          page: REDIRECT_PAGE,
          rule: 'page-redirected',
          evidence:
            'the stored title redirects to "Money making guide/Redirection target" (page 530), not the page the entry reviewed (page 999)'
        }
      ]);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it('reports a verified entry the cache does not cover as unchecked when running offline over --cache', async () => {
    // With a cache the re-run is offline: no live read. A hand-verified row
    // whose page the cache does not hold is named as unchecked with a
    // non-zero exit -- never fetched live, never passed silently (issue
    // #1455). A sweep-written row the cache does not hold is unchecked the
    // same way.
    const full = JSON.parse(fs.readFileSync(path.join(dataDir, 'sweep-cache.json'), 'utf8'));
    const covered = new Set([CLEAN_PAGE, RECIPE_PAGE, LISTED_PRICE_PAGE, WARNING_PAGE, REDIRECT_PAGE]);
    const partial = { fetchedAt: full.fetchedAt, category: full.category, pages: {} };
    for (const [title, state] of Object.entries(full.pages)) {
      if (covered.has(title)) partial.pages[title] = state;
    }
    const partialCache = path.join(dataDir, 'partial-cache.json');
    fs.writeFileSync(partialCache, JSON.stringify(partial), 'utf8');
    const entries = [
      handEntry({
        identity: { game: 'rs3', page: CLEAN_PAGE, version: null, variantKey: 'hand-cache-clean', pageId: 501 }
      }),
      handEntry({
        identity: { game: 'rs3', page: MISSING_PAGE, version: null, variantKey: 'hand-cache-gone', pageId: null }
      }),
      handEntry({
        identity: { game: 'rs3', page: FLAG_PAGE, version: null, variantKey: 'sweep-cache-flag', pageId: 511 },
        // A sweep-written row (the entry-level reviewer marker, issue #1456):
        // unchecked is identification-independent, but this entry is meant
        // to be the sweep's, so it carries the marker a sweep entry has.
        reviewer: sweep.SWEEP_REVIEWER,
        history: [
          {
            status: 'verified',
            at: '2026-12-28',
            by: 'factory-audit',
            note: sweep.buildHistoryNote('clean', {
              census: { invocations: 1, flags: [], flagByteHits: [], mmgBlocks: [], excludeBlocks: [], mmgWarnings: [] }
            })
          }
        ]
      })
    ];
    const file = writeBatchFile(13, entries);
    try {
      stubWiki();
      wiki.resolveTitles.mockClear();
      wiki.fetchRawPage.mockClear();
      wiki.apiGet.mockClear();
      const result = await sweep.runCheck({ cache: partialCache });
      expect(result.code).toBe(1);
      expect(result.report.ok).toBe(false);
      // Offline: no request left this process -- the cache is the only
      // evidence, so an uncovered page cannot silently become a pass.
      expect(wiki.resolveTitles).not.toHaveBeenCalled();
      expect(wiki.fetchRawPage).not.toHaveBeenCalled();
      expect(wiki.apiGet).not.toHaveBeenCalled();
      expect(result.report.pagesFetched).toBe(0);
      expect(result.report.violations).toEqual([]);
      expect(result.report.unchecked.map((item) => item.identityKey).sort()).toEqual([
        'method:rs3:Money making guide/Gone forever:hand-cache-gone',
        'method:rs3:Money making guide/Tagged cleanup:sweep-cache-flag'
      ]);
      for (const item of result.report.unchecked) {
        expect(item.rule).toBe('page-not-in-cache');
        expect(item.evidence).toContain('cache');
      }
      // The covered hand row was checked from the cache and stays silent.
      expect(result.report.handReviewStanding).toEqual([]);
    } finally {
      fs.unlinkSync(file);
      fs.unlinkSync(partialCache);
    }
  });

  it('reports a page whose resolve could not run as unchecked instead of faking a missing page', async () => {
    // A resolve that throws (a transport failure) is not a missing page: the
    // entry is named unchecked with the failure, and the run fails -- it is
    // never judged on a faked answer, and a hand review cannot stand over it.
    stubWiki();
    wiki.resolveTitles.mockImplementationOnce(async () => {
      throw new Error('socket hang up');
    });
    // The first verified page in the check's order is Fletching logs.
    const result = await sweep.runCheck({});
    expect(result.code).toBe(1);
    expect(result.report.ok).toBe(false);
    expect(result.report.violations).toEqual([]);
    expect(result.report.unchecked).toEqual([
      {
        identityKey: 'guide:rs3:Money making guide/Fletching logs:',
        page: CLEAN_PAGE,
        rule: 'page-unresolved',
        evidence: 'socket hang up'
      }
    ]);
  });
});

// --- The command line ------------------------------------------------------------------

describe('the command line', () => {
  const SCRIPT = path.join(__dirname, '..', 'scripts', 'review-sweep.js');

  it('answers --help with the usage and exit 0, touching no network', () => {
    const result = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('Usage:');
    expect(result.stderr).toContain('scan');
    expect(result.stderr).toContain('check');
  });

  it('answers a malformed invocation with exit 2', () => {
    const result = spawnSync(process.execPath, [SCRIPT, 'sweep'], { encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unknown command');
  });
});
