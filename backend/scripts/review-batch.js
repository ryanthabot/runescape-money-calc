#!/usr/bin/env node
'use strict';

// The full audit's tooling (Goal 2, issue #1253). The review ledger
// (src/data/method-reviews.json) and the service that applies it
// (src/services/reviewLedger.js) exist, but nothing told a reviewer which
// entries still need review, in what order, or whether a finished batch came
// out complete. This script is that tooling, over a data directory given by
// RS_CALC_DATA_DIR (resolved the same way models/database.js resolves it):
//
//   node backend/scripts/review-batch.js list
//     Every wiki-sourced row the ledger manages -- methods and their variants
//     (wiki-mmg), wiki recipes (wiki-recipe) and wiki guides -- that still
//     needs review: review_status is 'unreviewed', or its review_reason is
//     'source changed since review' (a reviewed entry whose source moved on
//     returns to unreviewed). One JSON line per row, ordered by kind, then
//     page, then version, all compared by UTF-16 code units so the list is
//     the same on every machine and every run over the same data. The
//     identityKey names the row exactly the way the ledger matches it: a
//     repeated label's later row ('label #2') and a label-less row (hash
//     variant_key) spell their occurrence in the key's tail, so an entry
//     written from the worksheet verifies that row alone. Seeds, custom
//     methods and guide copies are never listed: they are not wiki-sourced
//     review targets.
//
//   node backend/scripts/review-batch.js batch <n> [--size 30]
//     Batch n's worksheet as one JSON document { batch, size, total, count,
//     afterIdentityKey, lastIdentityKey, rows } -- the worksheet pasted into
//     the batch's issue, whose lastIdentityKey the batch file records. When
//     the shipped batch folder already holds batch-<n>.json, the worksheet
//     is exactly that file's own range (a re-key reproduces the batch's rows
//     even though the list has moved); otherwise it is the first --size rows
//     after the last merged batch's last identityKey. Nothing is ever
//     written under backend/.
//
//   node backend/scripts/review-batch.js validate [<file>] --batch <n> [--size 30] [--shipped]
//     Applies a ledger to a COPY of the data directory (a temp folder; the
//     live database is never opened for writing) and reports, as one JSON
//     document: batch rows still 'unreviewed' (the unfinished work), the
//     batch's 'outdated' and 'duplicate' rows (honest review results,
//     reported separately and never a failure), ledger entries that matched
//     no row, ledger entries whose wikiRevisionId no longer equals the row's
//     recorded fingerprint ('source changed since review' -- such a row is
//     back to unreviewed, so it fails its own batch there), and the duplicate
//     count among the rows the app serves. A batch is complete when every row
//     is reviewed; 'outdated' and 'duplicate' are review results, not
//     failures. Exit code 1 when a batch row is still unreviewed, any entry
//     matched nothing, or the ledger itself does not hold together, 2 on a
//     usage error, 0 on a complete batch.
//
//     Two forms. Without --shipped, <file> is the whole ledger (a
//     method-reviews.json with every entry in it) and batch n stays the
//     n-th --size slice of the list -- the legacy form, where no batch files
//     exist to pin boundaries to. With --shipped, the ledger is the shipped
//     one the app loads -- the main file (backend/src/data/method-reviews.json,
//     or RS_CALC_REVIEW_LEDGER) plus every *.json in the
//     backend/src/data/method-reviews/ folder beside it, in file-name order --
//     and <file>, when given, is the batch file under review, appended after
//     the folder's files; a file that already sits in the folder is not added
//     twice. An audit batch's pull request adds one batch-<n>.json there, so
//     this is the form that validates it as merged.
//
// Batch ownership is pinned to identityKeys, not to row indices (issue
// #1439): batch n owns every list row whose identityKey sorts strictly after
// the last identityKey of the previous merged batch -- the greatest batch
// number below n in the shipped folder -- and up to batch n's own end
// boundary: the lastIdentityKey its batch-<n>.json records (the worksheet
// stamps it; the file carries it), or, for a file that records none (every
// batch merged before the pin), the greatest identityKey among its entries.
// IdentityKeys are stable, so a row the wiki adds or removes mid-list shifts
// no merged batch's rows: a row added inside a merged batch's range is that
// batch's unfinished work (record it in a revision of its file), and the
// next cut simply begins where the last merged batch ended. A batch with no
// batch-<n>.json in the folder and none named on the command line has no
// recorded end to own up to, so validate answers exit 2 for it; `batch <n>`
// is how its worksheet is seen.
//
// No command writes the live database: list and batch open it through a
// read-only handle (a read-only WAL open may still lay an empty -wal and a
// small -shm beside the file -- the database bytes themselves are never
// touched), validate works only on the copy it makes in a temp folder.
//
// The audit procedure this serves is in README.md (Development, "The wiki
// content audit"): run a methods harvest and a guides sync by hand against a
// scratch RS_CALC_DATA_DIR, `list` for the count, `batch <n>` for the
// worksheet (cut after the last merged batch's last identityKey, or, when
// batch-<n>.json is already in the folder, exactly that file's own range),
// write the batch as backend/src/data/method-reviews/batch-<n>.json (one
// entry per line, in the worksheet's order, with the worksheet's
// lastIdentityKey recorded beside them) and `validate --shipped` on
// it before opening the pull request -- one pull request per batch of about
// 30 entries, adding exactly one batch file and touching nothing else under
// backend/; batch n is cut only after batch n-1 has merged, since a new
// batch begins where the last merged one ended.
//
// The pure parts (parseArgs, listRows, toOutputRow, compareRows, sliceBatch,
// sliceRange, parseBatchNumber, batchBoundary, versionLabel, rowIdentityKey,
// resolveDataDir, runValidate, shippedLedger and the constants
// DEFAULT_BATCH_SIZE, CHANGED_REASON, USAGE) are exported for
// backend/test/reviewBatch.test.js; requiring this file runs nothing.
// fileBoundary, numberedBatchFiles and batchRangeBounds are exported too, so
// backend/scripts/review-sweep.js (the Goal 2 audit's scanner) chains its own
// emitted batches from the same merged boundaries instead of deriving a
// second copy of the ownership rule.

const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const reviewLedger = require('../src/services/reviewLedger');
const { ensureMethodColumns } = require('../src/services/methodsSeed');
const { pageUrl } = require('../src/services/wiki');
const { compareCodeUnits } = require('../src/services/compareCodeUnits');
const dataDirGuard = require('./data-dir-guard');

const DB_FILENAME = 'runescape_calc.db';
const DEFAULT_BATCH_SIZE = 30;
// What applyReviewLedger writes on a row whose recorded source state no
// longer matches its verified entry's wikiRevisionId.
const CHANGED_REASON = 'source changed since review';

const USAGE = `Usage:
  node backend/scripts/review-batch.js list
  node backend/scripts/review-batch.js batch <n> [--size 30]
  node backend/scripts/review-batch.js validate [<file>] --batch <n> [--size 30] [--shipped]

The data directory comes from RS_CALC_DATA_DIR. Without it the script
refuses to run instead of falling through to the default directory
(%APPDATA%\\runescape-calc\\data, else backend/data) - the app's real
database; RS_CALC_ALLOW_DEFAULT_DATA_DIR=1 marks a default-directory run as
deliberate (issue #1490).

  list      One JSON line per wiki-sourced row that still needs review
            (methods, variants, recipes, guides; never seeds, custom methods
            or guide copies), ordered by kind, page and version in UTF-16
            code-unit order.
  batch     Batch n's worksheet: when the shipped batch folder already holds
            batch-<n>.json, exactly that file's own range (a re-key
            reproduces the batch's rows even though the list has moved);
            otherwise the first --size rows after the last merged batch's
            last identityKey. One JSON document carrying the range's
            afterIdentityKey and lastIdentityKey.
  validate  Apply a ledger to a copy of the data directory and report batch
            rows still unreviewed, the batch's outdated and duplicate rows
            (review results, not failures), entries that matched no row,
            entries whose source changed since the review, and the duplicate
            count. A batch is complete when every row is reviewed; 'outdated'
            and 'duplicate' count as reviewed. Exit code 0 on a complete
            batch, 1 when a batch row is still unreviewed, an entry matched
            nothing or the ledger does not hold together, 2 on a usage error.

  Without --shipped, <file> is the whole ledger to apply and batch n is the
  n-th --size slice of the list (the legacy form). With --shipped, the ledger
  is the shipped one (backend/src/data/method-reviews.json plus every *.json
  in backend/src/data/method-reviews/ in file-name order;
  RS_CALC_REVIEW_LEDGER overrides the main file and moves the folder beside
  it), <file> is the batch file under review, appended after the folder's
  files (a batch file that already sits in the folder is not added twice, so
  it may be named by path or left out -- then it must already sit in the
  folder), and batch n's rows run from just after the previous merged batch's
  last identityKey through the last identityKey in batch-n's own file. A
  batch with no file in the folder and none named has nothing to validate:
  exit 2.

The data directory must hold a harvested database (run the app or its
harvest once against it first).`;

// --- Argument parsing (pure) -----------------------------------------------

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function parseIntFlag(value) {
  if (typeof value !== 'string' || value.trim() === '') return NaN;
  return Number(value);
}

/**
 * Parses the command line. Returns { command, ledger, batch, size, shipped,
 * help, errors } -- errors is non-empty when the invocation is malformed; the
 * caller prints the usage and exits 2.
 *
 * @param {string[]} argv process.argv.slice(2)
 */
function parseArgs(argv) {
  const args = {
    command: null,
    ledger: null,
    batch: null,
    size: DEFAULT_BATCH_SIZE,
    shipped: false,
    help: false,
    errors: []
  };
  const [first] = argv;

  if (first === '--help' || first === '-h') {
    args.help = true;
    return args;
  }
  if (first !== 'list' && first !== 'batch' && first !== 'validate') {
    args.errors.push(`unknown command ${JSON.stringify(first ?? '')}; expected list, batch or validate`);
    return args;
  }
  args.command = first;

  const positional = [];
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--size') {
      const value = parseIntFlag(argv[i + 1]);
      if (!isPositiveInteger(value)) {
        args.errors.push('--size must be a positive integer');
      } else {
        args.size = value;
      }
      i += 1;
    } else if (arg === '--batch') {
      const value = parseIntFlag(argv[i + 1]);
      if (!isPositiveInteger(value)) {
        args.errors.push('--batch must be a positive integer');
      } else {
        args.batch = value;
      }
      i += 1;
    } else if (arg === '--shipped') {
      args.shipped = true;
    } else {
      positional.push(arg);
    }
  }

  if (first === 'batch' || first === 'validate') {
    // `batch <n>` takes n as its positional; validate names the batch with
    // --batch so the ledger file can take the positional slot.
    if (first === 'batch') {
      const n = parseIntFlag(positional.shift());
      if (!isPositiveInteger(n)) args.errors.push('batch needs a positive batch number: batch <n>');
      else args.batch = n;
    } else {
      if (!isPositiveInteger(args.batch)) args.errors.push('validate needs --batch <n>: which batch the ledger should complete');
      const ledger = positional.shift();
      // Without --shipped the file is the whole ledger; with it the file is
      // the batch under review and may be omitted (when it already sits in
      // the batch folder, --shipped alone validates it as merged).
      if (!ledger && !args.shipped) {
        args.errors.push(
          'validate needs the path of the ledger file to apply, or --shipped for the shipped ledger (the main file plus the batch folder)'
        );
      } else if (ledger) {
        args.ledger = ledger;
      }
    }
  }
  if (positional.length > 0) {
    args.errors.push(`unexpected argument ${JSON.stringify(positional[0])}`);
  }
  return args;
}

// --- Data directory ----------------------------------------------------------

// models/database.js's resolution chain, under the issue #1490 guard
// (scripts/data-dir-guard.js): an unset RS_CALC_DATA_DIR refuses instead of
// falling through to the default directory - the app's real database - and
// RS_CALC_ALLOW_DEFAULT_DATA_DIR=1 marks a default-directory run as
// deliberate. The app's own start never comes through here.
function resolveDataDir() {
  return dataDirGuard.requireSafeDataDir().dataDir;
}

// The script's own handle, deliberately not models/database's cached opener:
// its getDatabase() logs to stdout (which would corrupt the JSON output) and
// opens read-write. list and batch read read-only; validate opens its copy.
function openDatabase(dataDir, { readonly = false } = {}) {
  const dbPath = path.join(dataDir, DB_FILENAME);
  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `no database at ${dbPath}; run the methods harvest and the guides sync against this data directory first`
    );
  }
  return new Database(dbPath, readonly ? { readonly: true } : undefined);
}

// --- The audit list ----------------------------------------------------------

// The wiki's version label of a folded variant: one label stored beside its
// aliases (methods.version / version_label / variant_label), null for a row
// that is its whole page. Recipes carry none -- their variant_key is an
// input/output hash, not a label.
//
// The emitted value is null, never '', for a whole page: the ledger's
// VERSION_MATCH compares the entry's version against the row's label columns
// with `? IS NULL OR version = ? ...`, so null is the whole page and an
// identity carrying '' would match no row at all. The identityKey's trailing
// empty segment is identityKey's own spelling of null, not a value to echo
// back into an entry.
function versionLabel(row) {
  if (row.version != null) return String(row.version);
  if (row.version_label != null) return String(row.version_label);
  if (row.variant_label != null) return String(row.variant_label);
  return null;
}

// The ledger's own key for a row: produced by reviewLedger.identityKey, never
// a second copy of that format. A method/recipe row's identity is its wiki
// version label -- except when the row's stored variant_key is not that label
// (a repeated label's later row stores 'label #2', a label-less row an
// input/output hash): the ledger's VERSION_MATCH matches an entry's version
// against the row's variant_key alone, so such a row is named exactly by
// identity.variantKey, and the key spells the occurrence in its tail.
// Guides have no variant key.
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function rowIdentityKey(kind, page, version, variantKey) {
  const identity = { game: 'rs3', page, version: version == null ? null : String(version) };
  if (
    kind !== 'guide' &&
    isNonEmptyString(variantKey) &&
    variantKey.trim() !== (version == null ? '' : String(version))
  ) {
    identity.variantKey = variantKey.trim();
  }
  return reviewLedger.identityKey({ kind, identity });
}

// Total order over the audit rows: kind, then page, then version, all by
// UTF-16 code units (the one machine-read ordering, services/compareCodeUnits.js
// -- localeCompare would reorder the list under another OS locale), the row id
// last so two rows sharing an identity (two recipes on one page) still keep a
// fixed place. The sort is therefore independent of insertion order.
function compareRows(a, b) {
  const kind = compareCodeUnits(a.kind, b.kind);
  if (kind !== 0) return kind;
  const page = compareCodeUnits(a.page || '', b.page || '');
  if (page !== 0) return page;
  const version = compareCodeUnits(a.version || '', b.version || '');
  if (version !== 0) return version;
  return a.id - b.id;
}

// Every wiki-sourced row the ledger manages that still needs review, over an
// open database handle: methods with source 'wiki-mmg' or 'wiki-recipe' and
// guides with origin 'wiki' whose review_status is 'unreviewed' or whose
// review_reason is 'source changed since review'. A row the ledger reviewed
// and whose source has not moved on ('verified', or a deliberate 'outdated'/
// 'duplicate') is not audit work and stays out. Internal rows carry the table
// and id so validate can re-read them after applying a ledger; the JSON
// output is toOutputRow's.
function listRows(db) {
  const methods = db
    .prepare(
      `SELECT id, source, name, wiki_page, version, version_label, variant_label, variant_key,
              wiki_page_id, wiki_revision_id, review_status, review_reason
         FROM methods
        WHERE source IN ('wiki-mmg', 'wiki-recipe')
          AND (review_status = 'unreviewed' OR review_reason = ?)
        ORDER BY id`
    )
    .all(CHANGED_REASON);
  const guides = db
    .prepare(
      `SELECT id, name, wiki_key, wiki_page_id, wiki_revision_id, review_status, review_reason
         FROM guides
        WHERE origin = 'wiki'
          AND (review_status = 'unreviewed' OR review_reason = ?)
        ORDER BY id`
    )
    .all(CHANGED_REASON);

  const rows = [];
  for (const row of methods) {
    // A wiki row without its page title has no ledger identity to review
    // against; the harvest always writes one, so this only skips damage.
    if (!row.wiki_page) continue;
    rows.push({
      table: 'methods',
      id: row.id,
      kind: row.source === 'wiki-recipe' ? 'recipe' : 'method',
      page: row.wiki_page,
      version: versionLabel(row),
      variantKey: row.variant_key,
      pageId: row.wiki_page_id,
      wikiRevisionId: row.wiki_revision_id,
      title: row.name,
      reviewStatus: row.review_status,
      reviewReason: row.review_reason
    });
  }
  for (const row of guides) {
    if (!row.wiki_key) continue;
    rows.push({
      table: 'guides',
      id: row.id,
      kind: 'guide',
      page: row.wiki_key,
      version: null,
      variantKey: null,
      pageId: row.wiki_page_id,
      wikiRevisionId: row.wiki_revision_id,
      title: row.name,
      reviewStatus: row.review_status,
      reviewReason: row.review_reason
    });
  }
  return rows.sort(compareRows);
}

// The one JSON shape of a listed row, exactly the fields the worksheet needs.
// identityKey names the row exactly: for a repeated label's later row or a
// label-less row it spells the variant_key in the tail (see rowIdentityKey),
// so the entry a reviewer writes from the worksheet addresses that row alone.
function toOutputRow(row) {
  return {
    kind: row.kind,
    identityKey: rowIdentityKey(row.kind, row.page, row.version, row.variantKey),
    page: row.page,
    version: row.version,
    pageId: row.pageId,
    wikiRevisionId: row.wikiRevisionId,
    // The canonical page address, built the one way methods and guides
    // already build it (services/wiki.js pageUrl) -- the form
    // shared/wikiUrl.js accepts.
    url: pageUrl(row.page),
    title: row.title
  };
}

// Rows (n-1)*size .. n*size-1 of the ordered list -- the legacy whole-ledger
// form's slice. The audit's own batches are not cut by index (issue #1439):
// sliceRange pins them to identityKey boundaries, which survive a list that
// gains or loses rows mid-audit.
function sliceBatch(rows, n, size) {
  const start = (n - 1) * size;
  return rows.slice(start, start + size);
}

// The batch number of an audit batch file name: batch-041.json -> 41. Any
// other name (a worksheet, notes) names no batch.
function parseBatchNumber(fileName) {
  const match = /^batch-(\d+)\.json$/.exec(fileName);
  return match ? Number.parseInt(match[1], 10) : null;
}

// A batch's end boundary derived from its entries: the greatest identityKey
// among them, in the list's own UTF-16 code-unit order. An entryless (or
// unreadable-identity) file has no boundary, and null means "to the end of
// the list".
function batchBoundary(entries) {
  let last = null;
  for (const entry of Array.isArray(entries) ? entries : []) {
    let key;
    try {
      key = reviewLedger.identityKey(entry);
    } catch {
      continue;
    }
    if (typeof key !== 'string' || key === '') continue;
    if (last === null || compareCodeUnits(key, last) > 0) last = key;
  }
  return last;
}

// A batch file's own recorded end: the worksheet's lastIdentityKey, copied
// into the file when it is written (README, "The wiki content audit", step
// 4). The recorded value holds while the file's entries are still being
// written, so an unfinished batch fails its own validation instead of
// leaking its unreviewed tail into the next batch's range. Every batch
// merged before issue #1439 carries no field; for those (and any file that
// records nothing usable) the boundary is derived from the entries, which
// for a complete file is the same row.
function fileBoundary(data) {
  return data && typeof data.lastIdentityKey === 'string' && data.lastIdentityKey !== ''
    ? data.lastIdentityKey
    : null;
}

// Whether a row key sits in (afterKey, lastKey]: null afterKey starts at the
// beginning of the list, null lastKey runs to its end.
function inRange(key, afterKey, lastKey) {
  if (afterKey !== null && compareCodeUnits(key, afterKey) <= 0) return false;
  if (lastKey !== null && compareCodeUnits(key, lastKey) > 0) return false;
  return true;
}

// Every list row whose identityKey sits in (afterKey, lastKey], in list
// order -- batch n's rows under the boundary pin (issue #1439). A row the
// wiki adds inside the range is the range owner's unfinished work; it never
// shifts another batch's rows.
function sliceRange(rows, afterKey, lastKey) {
  return rows
    .filter((row) =>
      inRange(rowIdentityKey(row.kind, row.page, row.version, row.variantKey), afterKey, lastKey)
    )
    .map((row) => row);
}

// Every numbered batch file of the shipped folder, ascending by batch
// number, with the entries its file carries: the merged batches whose last
// identityKeys pin the ranges. A folder that is absent contributes nothing;
// a numbered file that cannot be read or parsed is the ledger's own problem
// and is raised under its name.
function numberedBatchFiles(folder) {
  let names;
  try {
    names = fs.readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter((entry) => entry.isFile() && parseBatchNumber(entry.name) !== null)
    .map((entry) => ({ name: entry.name, number: parseBatchNumber(entry.name) }))
    .sort((a, b) => a.number - b.number)
    .map((entry) => {
      const file = path.join(folder, entry.name);
      let data;
      try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (readError) {
        throw new Error(`${file}: ${readError.message}`);
      }
      const entries =
        data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.entries)
          ? data.entries
          : [];
      return { number: entry.number, file, entries, lastIdentityKey: fileBoundary(data) };
    });
}

// The boundaries of batch n's range over the shipped folder's numbered
// files: just after the greatest batch number below n's end boundary,
// through ownLastKey -- batch n's own recorded (or entry-derived) boundary.
function batchRangeBounds(folderFiles, batch, ownLastKey) {
  let prevNumber = null;
  for (const file of folderFiles) {
    if (file.number < batch && (prevNumber === null || file.number > prevNumber)) {
      prevNumber = file.number;
    }
  }
  const prevFile = prevNumber === null ? null : folderFiles.find((file) => file.number === prevNumber);
  return {
    afterKey: prevFile ? ownBoundary(prevFile) : null,
    lastKey: ownLastKey
  };
}

// A batch's own end boundary: its recorded lastIdentityKey when the file
// pins one, else the greatest identityKey among its entries.
const ownBoundary = (ownFile) => ownFile.lastIdentityKey ?? batchBoundary(ownFile.entries);

// --- validate ----------------------------------------------------------------

// The ledger --shipped applies: the shipped one the app loads -- the main
// file (reviewLedger.ledgerFile: RS_CALC_REVIEW_LEDGER, else the repository
// file) plus every *.json in the batch folder beside it, exactly as
// reviewLedger.loadLedger concatenates them -- with the batch file under
// review, when one is named, appended after the folder's files. A named file
// that already sits in the batch folder is not added twice: loadLedger read
// it, and a second copy would duplicate every identity and fail the ledger.
//
// Alongside { ledger, label } it returns the shipped folder's numbered batch
// files (numberedBatchFiles) and the appended file, so the caller can pin
// batch n's range to the merged batches' last identityKeys (issue #1439) --
// or { error } for a file that cannot be read (a usage problem), or
// { label, problems } for content that does not parse or has no entries
// array (the ledger does not hold together).
function shippedLedger(batchFile) {
  const mainFile = path.resolve(reviewLedger.ledgerFile());
  const folder = reviewLedger.batchDirFor(mainFile);
  const label = `${mainFile} + ${folder}`;
  let ledger;
  try {
    // reload: true, so a run sees the folder as it is on disk and not a
    // process-long cache of an earlier run's files.
    ledger = reviewLedger.loadLedger(mainFile, { reload: true });
  } catch (error) {
    return { label, problems: [{ path: '', message: error.message }] };
  }
  let folderFiles;
  try {
    folderFiles = numberedBatchFiles(folder);
  } catch (error) {
    return { label, problems: [{ path: '', message: error.message }] };
  }
  if (!batchFile) return { ledger, label, folderFiles, appendedFile: null };

  const batchPath = path.resolve(batchFile);
  const sameDir = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (sameDir(path.dirname(batchPath), path.resolve(folder))) {
    return {
      ledger,
      label: `${label} (the named batch file is already in the folder)`,
      folderFiles,
      appendedFile: null
    };
  }
  let raw;
  try {
    raw = fs.readFileSync(batchPath, 'utf8');
  } catch (error) {
    return { error: `could not read the batch file ${batchPath}: ${error.message}` };
  }
  let entries;
  let data;
  try {
    data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.entries)) {
      throw new Error('must be an object with an entries array');
    }
    entries = data.entries;
  } catch (error) {
    return { label, problems: [{ path: '', message: `${batchPath}: ${error.message}` }] };
  }
  return {
    ledger: { ...ledger, entries: [...ledger.entries, ...entries] },
    label: `${label} + ${batchPath}`,
    folderFiles,
    appendedFile: { file: batchPath, entries, lastIdentityKey: fileBoundary(data) }
  };
}

function changedSourceRows(db) {
  const changed = [];
  const statements = [
    [
      `SELECT id, source, wiki_page, version, version_label, variant_label, variant_key, wiki_revision_id
         FROM methods WHERE review_reason = ?`,
      'methods'
    ],
    [`SELECT id, wiki_key, wiki_revision_id FROM guides WHERE review_reason = ?`, 'guides']
  ];
  for (const [sql, table] of statements) {
    for (const row of db.prepare(sql).all(CHANGED_REASON)) {
      const kind = table === 'guides' ? 'guide' : row.source === 'wiki-recipe' ? 'recipe' : 'method';
      const page = table === 'guides' ? row.wiki_key : row.wiki_page;
      if (!page) continue;
      changed.push({
        identityKey: rowIdentityKey(
          kind,
          page,
          table === 'guides' ? null : versionLabel(row),
          table === 'guides' ? null : row.variant_key
        ),
        page,
        recorded: row.wiki_revision_id
      });
    }
  }
  return changed.sort((a, b) => compareCodeUnits(a.identityKey, b.identityKey));
}

/**
 * Applies the ledger to a copy of the data directory and reports what the
 * batch still owes. The live database is never opened: the whole data
 * directory is copied into a fresh temp folder and only the copy is written
 * (the ledger apply, its PRAGMA-guarded column steps and SQLite's own
 * journals all land there).
 *
 * With shipped: true the ledger is the shipped one -- the main file plus the
 * batch folder -- with ledgerFile, when given, the batch file under review
 * appended after it (see shippedLedger). Without it, ledgerFile is the whole
 * ledger to apply.
 *
 * Returns { code, report } -- code 0 on a complete batch (every row
 * reviewed; 'outdated' and 'duplicate' are review results, not failures), 1
 * when a batch row is still unreviewed, an entry matched nothing, or the
 * ledger itself does not hold together -- or { code: 2, error } on a usage
 * problem (unreadable ledger file, no database in the data directory, or a
 * --shipped batch with no batch-<n>.json in the folder and none named).
 *
 * @param {{ dataDir: string, ledgerFile?: string, batch: number, size?: number, shipped?: boolean }} options
 */
function runValidate({ dataDir, ledgerFile, batch, size = DEFAULT_BATCH_SIZE, shipped = false }) {
  let ledger;
  let ledgerLabel;
  // Batch n's range bounds: null/null is the whole list (the legacy form and
  // the first batch alike). The shipped form pins them to the merged batches'
  // last identityKeys (issue #1439).
  let afterKey = null;
  let lastKey = null;
  if (shipped) {
    const resolved = shippedLedger(ledgerFile);
    if (resolved.error) return { code: 2, error: resolved.error };
    if (resolved.problems) {
      return {
        code: 1,
        report: {
          ledger: resolved.label,
          dataDir: path.resolve(dataDir),
          batch,
          size,
          afterIdentityKey: null,
          lastIdentityKey: null,
          problems: resolved.problems,
          ok: false
        }
      };
    }
    ({ ledger, label: ledgerLabel } = resolved);
    // The batch's own file pins where its rows end: the folder's batch-n
    // file, else the file named on the command line. When neither exists
    // there is nothing to validate -- `batch <n>` is how an uncut batch's
    // worksheet is seen -- so this is a usage problem, not a failing batch.
    const folderFiles = resolved.folderFiles || [];
    const ownInFolder = folderFiles.find((file) => file.number === batch);
    const ownFile = ownInFolder || resolved.appendedFile || null;
    if (!ownFile) {
      const mainFile = path.resolve(reviewLedger.ledgerFile());
      return {
        code: 2,
        error: `no batch-${batch}.json in the batch folder beside ${mainFile} and no batch file named: a batch validates only as its own written file (batch ${batch} cuts its worksheet)`
      };
    }
    ({ afterKey, lastKey } = batchRangeBounds(folderFiles, batch, ownBoundary(ownFile)));
  } else {
    const ledgerPath = path.resolve(ledgerFile);
    try {
      ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    } catch (error) {
      return { code: 2, error: `could not read the ledger file ${ledgerPath}: ${error.message}` };
    }
    ledgerLabel = ledgerPath;
  }
  const dbPath = path.join(dataDir, DB_FILENAME);
  if (!fs.existsSync(dbPath)) {
    return {
      code: 2,
      error: `no database at ${dbPath}; run the methods harvest and the guides sync against this data directory first`
    };
  }

  const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-review-'));
  fs.cpSync(dataDir, copyDir, { recursive: true });
  let db;
  try {
    // A plain handle on the copy, deliberately not models/database's cached
    // opener: the live data directory stays untouched for the whole run.
    db = new Database(path.join(copyDir, DB_FILENAME));
    ensureMethodColumns(db); // identity columns (a pre-#19 database copied as-is)
    const rows = listRows(db); // the list the batches were cut from, ids intact
    // The shipped form owns its rows by identityKey boundaries; the legacy
    // whole-ledger form keeps the n-th --size slice.
    const batchRows = shipped ? sliceRange(rows, afterKey, lastKey) : sliceBatch(rows, batch, size);
    const result = reviewLedger.applyReviewLedger({ db, ledger });

    const report = {
      ledger: ledgerLabel,
      dataDir: path.resolve(dataDir),
      batch,
      size,
      afterIdentityKey: afterKey,
      lastIdentityKey: lastKey,
      total: rows.length,
      count: batchRows.length,
      unreviewedRows: [],
      resolvedWithStatus: [],
      unmatchedEntries: [],
      changedSources: [],
      duplicateCount: 0,
      ok: false
    };
    if (!result.applied) {
      // The ledger never touched the copy: report its problems and fail.
      report.problems = result.problems;
      return { code: 1, report };
    }

    const getStatus = {
      methods: db.prepare('SELECT review_status, review_reason FROM methods WHERE id = ?'),
      guides: db.prepare('SELECT review_status, review_reason FROM guides WHERE id = ?')
    };
    const nowByRow = batchRows.map((row) => ({ row, now: getStatus[row.table].get(row.id) }));
    const toStatusRow = ({ row, now }) => ({
      identityKey: rowIdentityKey(row.kind, row.page, row.version, row.variantKey),
      title: row.title,
      reviewStatus: now ? now.review_status : null,
      reviewReason: now ? now.review_reason : null
    });
    // The batch's unfinished work: a row still 'unreviewed' -- it matched no
    // entry, or its verified entry's source moved on -- or one whose status
    // could not be read.
    report.unreviewedRows = nowByRow
      .filter(({ now }) => !now || now.review_status === 'unreviewed')
      .map(toStatusRow);
    // An honest 'outdated' or 'duplicate' is finished review work, not
    // unfinished: the reviewer recorded it deliberately (issue #1301). It is
    // reported so a reviewer still sees every non-verified decision of the
    // batch, without failing the run.
    report.resolvedWithStatus = nowByRow
      .filter(({ now }) => now && (now.review_status === 'outdated' || now.review_status === 'duplicate'))
      .map(toStatusRow);
    report.unmatchedEntries = [...result.unmatched].sort((a, b) => compareCodeUnits(a, b));
    // A verified entry whose wikiRevisionId no longer equals the row's
    // recorded fingerprint: applyReviewLedger left the row unreviewed with
    // 'source changed since review'. `recorded` is the fingerprint to copy
    // into the ledger entry (or the prompt to re-check the page).
    report.changedSources = changedSourceRows(db);
    // The duplicate count the user is shown: every row the app serves that
    // the ledger marks duplicate (seeds included -- they are visible too).
    report.duplicateCount =
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM methods WHERE source IN ('seed', 'wiki-mmg', 'wiki-recipe') AND review_status = 'duplicate'"
        )
        .get().c +
      db.prepare("SELECT COUNT(*) AS c FROM guides WHERE origin = 'wiki' AND review_status = 'duplicate'").get().c;
    // A batch is complete when every row is reviewed: nothing left
    // 'unreviewed' and no entry matched nothing, with the ledger itself
    // holding together (duplicate identities and other ledger problems fail
    // earlier, through report.problems). 'outdated' and 'duplicate' are
    // review results, not failures. A changed source outside the batch is
    // reported above but is another batch's work, not this one's failure --
    // a stale row inside the batch is back to 'unreviewed' and fails here.
    report.ok = report.unreviewedRows.length === 0 && report.unmatchedEntries.length === 0;
    return { code: report.ok ? 0 : 1, report };
  } finally {
    if (db) db.close();
    fs.rmSync(copyDir, { recursive: true, force: true });
  }
}

// --- Commands ----------------------------------------------------------------

function listCommand(db) {
  for (const row of listRows(db)) {
    console.log(JSON.stringify(toOutputRow(row)));
  }
}

function batchCommand(db, n, size) {
  const rows = listRows(db);
  // The shipped folder's merged batches pin where batch n starts (issue
  // #1439): just after the greatest batch number below n's last identityKey.
  const folderFiles = numberedBatchFiles(reviewLedger.batchDirFor(path.resolve(reviewLedger.ledgerFile())));
  const ownInFolder = folderFiles.find((file) => file.number === n);
  let afterKey = null;
  let lastKey = null;
  let slice;
  let effectiveSize = size;
  if (ownInFolder) {
    // The folder already holds batch-n's file: re-cut exactly its own range,
    // whatever the list's indices say now -- a re-key reproduces the rows
    // the file reviews even though the list has moved under the audit.
    lastKey = ownBoundary(ownInFolder);
    afterKey = batchRangeBounds(folderFiles, n, lastKey).afterKey;
    slice = sliceRange(rows, afterKey, lastKey);
    effectiveSize = null;
  } else {
    // A new batch: the first --size rows after the previous merged batch's
    // last identityKey (the list's beginning before the first batch).
    afterKey = batchRangeBounds(folderFiles, n, null).afterKey;
    const keyed = rows.map((row) => ({
      row,
      key: rowIdentityKey(row.kind, row.page, row.version, row.variantKey)
    }));
    const startIndex =
      afterKey === null ? 0 : keyed.findIndex(({ key }) => compareCodeUnits(key, afterKey) > 0);
    const start = startIndex === -1 ? keyed.length : startIndex;
    slice = keyed.slice(start, start + size).map(({ row }) => row);
    const lastRow = slice[slice.length - 1];
    lastKey = lastRow
      ? rowIdentityKey(lastRow.kind, lastRow.page, lastRow.version, lastRow.variantKey)
      : null;
  }
  console.log(
    JSON.stringify(
      {
        batch: n,
        size: effectiveSize,
        total: rows.length,
        count: slice.length,
        afterIdentityKey: afterKey,
        lastIdentityKey: lastKey,
        rows: slice.map(toOutputRow)
      },
      null,
      2
    )
  );
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help || args.errors.length > 0) {
    for (const error of args.errors) console.error(`review-batch: ${error}`);
    console.error(USAGE);
    process.exitCode = args.errors.length > 0 ? 2 : 0;
    return;
  }

  // The issue #1490 guard answers before anything opens: an unset
  // RS_CALC_DATA_DIR without the deliberate override is a refusal (exit 2),
  // never a fall-through to the default data directory.
  let dataDir;
  try {
    dataDir = resolveDataDir();
  } catch (error) {
    console.error(`review-batch: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  if (args.command === 'list' || args.command === 'batch') {
    let db;
    try {
      db = openDatabase(dataDir, { readonly: true });
    } catch (error) {
      console.error(`review-batch: ${error.message}`);
      process.exitCode = 2;
      return;
    }
    try {
      if (args.command === 'list') listCommand(db);
      else batchCommand(db, args.batch, args.size);
    } catch (error) {
      // A shipped batch file that cannot be read or parsed is a usage
      // problem: name it, answer 2.
      console.error(`review-batch: ${error.message}`);
      process.exitCode = 2;
    } finally {
      db.close();
    }
    return;
  }
  const { code, report, error } = runValidate({
    dataDir,
    ledgerFile: args.ledger,
    batch: args.batch,
    size: args.size,
    shipped: args.shipped
  });
  if (error) {
    console.error(`review-batch: ${error}`);
    process.exitCode = 2;
    return;
  }
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = code;
}

module.exports = {
  DEFAULT_BATCH_SIZE,
  CHANGED_REASON,
  USAGE,
  parseArgs,
  resolveDataDir,
  versionLabel,
  rowIdentityKey,
  compareRows,
  listRows,
  toOutputRow,
  sliceBatch,
  sliceRange,
  parseBatchNumber,
  batchBoundary,
  fileBoundary,
  numberedBatchFiles,
  batchRangeBounds,
  shippedLedger,
  runValidate
};

if (require.main === module) main(process.argv.slice(2));
