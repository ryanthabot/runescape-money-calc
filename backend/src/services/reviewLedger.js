// The method review ledger (Goal 2): backend/src/data/method-reviews.json
// gives every wiki-sourced method, variant, guide and recipe a status --
// verified, outdated, duplicate or unreviewed -- and this service applies it
// to the stored rows.
//
// The ledger is a repository file, not user data: it ships with the app
// (RS_CALC_REVIEW_LEDGER overrides the path for a test or a local preview).
// Since issue #1274 it is the main file plus the batch folder beside it:
// every *.json in backend/src/data/method-reviews/ is appended, in file-name
// order, after the main file's entries, so the full audit's batches (one
// batch-<n>.json per pull request) merge without touching the main file or
// each other. It is applied after a methods harvest, after a completed
// guides sync, after the built-in seeds are inserted and on the startup
// refresh, so a status survives the harvest that re-upserts its row.
//
// Validation comes first, always: a ledger with problems is logged and never
// applied, so a malformed entry can never relabel a row. The whole combined
// ledger validates -- a duplicate identity that spans two files fails, and
// one bad batch file (unreadable, or without an entries array) fails the
// whole ledger. Applying a valid ledger is idempotent -- every managed row is
// reset to unreviewed and then the entries are written -- so applying it
// twice changes nothing.
//
// A page-wide entry (version null, no variantKey) matches every variant of its page.
// A version entry names exactly one occurrence: the row whose stored variant_key
// equals its version label (the label's first occurrence on the page owns it
// bare) or, when the entry carries identity.variantKey, that key -- a repeated
// label's later rows ('label #2') stay at their existing status until an entry
// names them. Variant-specific entries are applied after page-wide ones, so a
// variant-specific status wins regardless of file order.
const fs = require('fs');
const path = require('path');

const { getDatabase } = require('../models/database');

const SHIPPED_LEDGER = path.join(__dirname, '..', 'data', 'method-reviews.json');
// The audit's batch files (issue #1274) sit beside the main file, named for
// their batch number: batch-001.json, batch-002.json, ... One audit pull
// request adds exactly one such file and touches nothing else under backend/.
const BATCH_FOLDER_NAME = 'method-reviews';

const KINDS = ['method', 'guide', 'recipe'];
const STATUSES = ['verified', 'outdated', 'duplicate', 'unreviewed'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// The occurrence a method entry names, as the rows store it: the stored
// variant_key -- the entry's identity.variantKey when it carries one, else its
// version label (which the label's first occurrence on the page owns bare).
// Null matches the whole page.
const VERSION_MATCH = '(? IS NULL OR variant_key = ?)';

// Review columns added to methods and guides. Kept here rather than in the
// migration because SQLite has no ADD COLUMN IF NOT EXISTS and a migration
// file is executed twice by the migration tests (once to build the old-way
// database, once through the runner); 026_method_reviews.sql records the step.
const REVIEW_COLUMNS = [
  ['review_status', "TEXT NOT NULL DEFAULT 'unreviewed'"],
  ['reviewed_at', 'TEXT'],
  ['review_reason', 'TEXT'],
  ['duplicate_of', 'TEXT'],
  ['wiki_revision_id', 'INTEGER']
];
// The stable wiki identity beside the review state (issue #753): the page id
// a row mirrors, so matching survives a rename. Added by the same idempotent
// PRAGMA-guarded step; 028_wiki_page_identity.sql records it.
const IDENTITY_COLUMNS = [['wiki_page_id', 'INTEGER']];
const IDENTITY_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_methods_wiki_page_id ON methods(wiki_page_id)',
  'CREATE INDEX IF NOT EXISTS idx_guides_wiki_page_id ON guides(wiki_page_id)'
];
const ensuredHandles = new WeakSet();

let cachedLedger = null; // { file, data } -- loadLedger's own cache; the apply re-reads

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function isDate(value) {
  return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function ledgerFile() {
  return process.env.RS_CALC_REVIEW_LEDGER || SHIPPED_LEDGER;
}

// The batch folder of a ledger main file: beside it, named method-reviews.
function batchDirFor(mainFile) {
  return path.join(path.dirname(mainFile), BATCH_FOLDER_NAME);
}

// One batch file: an object with an entries array whose items have the main
// file's entry shape. Its other fields are the batch's own worksheet notes;
// the combined ledger's version and _format come from the main file alone.
function readBatchFile(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.entries)) {
    throw new Error(`${file} must be an object with an entries array`);
  }
  return data.entries;
}

// Every batch file's entries, in file-name order (code units, the order the
// zero-padded batch-<n>.json names sort in). A folder that is absent or holds
// no *.json contributes nothing, and anything else in the folder (notes, a
// worksheet .txt) is not a ledger.
function readBatchFiles(dir) {
  let names;
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort()
    .map((name) => readBatchFile(path.join(dir, name)));
}

// Read the ledger: the main file, then every batch file in its folder,
// concatenated in file-name order after the main file's entries. An explicit
// path or {reload: true} bypasses the cache (the committed file's own
// validation test re-reads it on every run). A main file whose entries are
// not an array is returned as-is, so validateLedger reports the main file's
// own problem instead of a mask made of the batch files.
function loadLedger(filePath = ledgerFile(), { reload = false } = {}) {
  const file = path.resolve(filePath);
  if (!reload && cachedLedger && cachedLedger.file === file) return cachedLedger.data;
  let main;
  try {
    main = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    // Name the file, the way readBatchFile does: the apply logs the message,
    // and a ledger of several files has to say which one is unreadable.
    throw new Error(`${file}: ${error.message}`);
  }
  const batchEntries = readBatchFiles(batchDirFor(file));
  const data =
    !Array.isArray(main.entries) || batchEntries.length === 0
      ? main
      : { ...main, entries: [...main.entries, ...batchEntries.flat()] };
  cachedLedger = { file, data };
  return data;
}

// A readable key for an entry's identity: what duplicateOf stores. Seeds are
// their slug; a wiki row is its kind, game, canonical page title and version
// (empty for a whole page) -- or the entry's variantKey when it names one
// specific occurrence of a repeated label ("label #2") or of a label-less row.
function identityKey(entry) {
  const kind = entry && KINDS.includes(entry.kind) ? entry.kind : 'entry';
  const identity = (entry && entry.identity) || {};
  if (isNonEmptyString(identity.seed)) return `${kind}:seed:${identity.seed.trim()}`;
  const page = isNonEmptyString(identity.page) ? identity.page.trim() : '';
  const version = isNonEmptyString(identity.variantKey)
    ? identity.variantKey.trim()
    : identity.version == null
      ? ''
      : String(identity.version);
  return `${kind}:${identity.game || 'rs3'}:${page}:${version}`;
}

function validateIdentity(identity, at, kind, problems) {
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) {
    problems.push({ path: `${at}.identity`, message: 'identity must be an object' });
    return false;
  }
  if (identity.seed !== undefined && identity.seed !== null) {
    if (!isNonEmptyString(identity.seed)) {
      problems.push({ path: `${at}.identity.seed`, message: 'seed must be a non-empty string' });
      return false;
    }
    if (kind !== 'method') {
      problems.push({ path: `${at}.identity.seed`, message: 'a seed identity belongs to kind "method"' });
      return false;
    }
    return true;
  }
  let valid = true;
  if (identity.game !== 'rs3') {
    problems.push({ path: `${at}.identity.game`, message: 'game must be "rs3"' });
    valid = false;
  }
  if (!isNonEmptyString(identity.page)) {
    problems.push({
      path: `${at}.identity.page`,
      message: 'page must be the non-empty canonical wiki page title'
    });
    valid = false;
  }
  if (identity.version !== undefined && identity.version !== null && typeof identity.version !== 'string') {
    problems.push({ path: `${at}.identity.version`, message: 'version must be a string or null' });
    valid = false;
  }
  if (identity.pageId !== undefined && identity.pageId !== null && !isPositiveInteger(identity.pageId)) {
    problems.push({ path: `${at}.identity.pageId`, message: 'pageId must be a positive integer' });
    valid = false;
  }
  if (
    identity.variantKey !== undefined &&
    identity.variantKey !== null &&
    !isNonEmptyString(identity.variantKey)
  ) {
    problems.push({ path: `${at}.identity.variantKey`, message: 'variantKey must be a non-empty string' });
    valid = false;
  }
  if (kind === 'guide') {
    if (identity.version != null) {
      problems.push({ path: `${at}.identity.version`, message: 'a guide identity has no version' });
      valid = false;
    }
    if (identity.variantKey != null) {
      problems.push({ path: `${at}.identity.variantKey`, message: 'a guide identity has no variant key' });
      valid = false;
    }
  }
  return valid;
}

function validateHistory(history, at, status, problems) {
  if (history === undefined || history === null) return;
  if (!Array.isArray(history)) {
    problems.push({ path: `${at}.history`, message: 'history must be an array' });
    return;
  }
  history.forEach((change, index) => {
    const changeAt = `${at}.history[${index}]`;
    if (!change || typeof change !== 'object' || Array.isArray(change)) {
      problems.push({ path: changeAt, message: 'history entries must be objects' });
      return;
    }
    if (!STATUSES.includes(change.status)) {
      problems.push({ path: `${changeAt}.status`, message: `unknown status ${JSON.stringify(change.status)}` });
    }
    if (!isDate(change.at)) {
      problems.push({ path: `${changeAt}.at`, message: 'at must be a YYYY-MM-DD date' });
    }
    if (!isNonEmptyString(change.by)) {
      problems.push({ path: `${changeAt}.by`, message: 'by must name who made the change' });
    }
    if (change.note !== undefined && change.note !== null && typeof change.note !== 'string') {
      problems.push({ path: `${changeAt}.note`, message: 'note must be a string or null' });
    }
  });
  const last = history[history.length - 1];
  if (last && STATUSES.includes(status) && STATUSES.includes(last.status) && last.status !== status) {
    problems.push({
      path: `${at}.history[${history.length - 1}].status`,
      message: `history ends on ${JSON.stringify(last.status)} but the entry status is ${JSON.stringify(status)}`
    });
  }
}

// Every problem, each with the path of the entry (or field) it is about:
// [{ path, message }]. A pure function: no file or database access.
function validateLedger(data) {
  const problems = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return [{ path: '', message: 'the ledger must be an object' }];
  }
  if (data.version !== 1) {
    problems.push({ path: 'version', message: 'version must be 1' });
  }
  if (!Array.isArray(data.entries)) {
    problems.push({ path: 'entries', message: 'entries must be an array' });
    return problems;
  }

  const identities = new Map(); // identity key -> index of the valid entry
  const entryHasIdentity = [];
  data.entries.forEach((entry, index) => {
    const at = `entries[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push({ path: at, message: 'entries must be objects' });
      entryHasIdentity[index] = false;
      return;
    }
    if (!KINDS.includes(entry.kind)) {
      problems.push({ path: `${at}.kind`, message: `unknown kind ${JSON.stringify(entry.kind)}` });
    }
    entryHasIdentity[index] = validateIdentity(entry.identity, at, entry.kind, problems);

    if (!STATUSES.includes(entry.status)) {
      problems.push({ path: `${at}.status`, message: `unknown status ${JSON.stringify(entry.status)}` });
    } else {
      if (entry.status === 'verified') {
        if (!isNonEmptyString(entry.reviewer)) {
          problems.push({ path: `${at}.reviewer`, message: 'verified needs a reviewer' });
        }
        if (!isPositiveInteger(entry.wikiRevisionId)) {
          problems.push({ path: `${at}.wikiRevisionId`, message: 'verified needs a positive wiki revision id' });
        }
      }
      // reviewedAt is required for verified and optional for the other
      // statuses, but a present one is always a YYYY-MM-DD day: reviewValues
      // stores it (or falls back to history's last at) in reviewed_at.
      if (entry.reviewedAt !== undefined && entry.reviewedAt !== null && !isDate(entry.reviewedAt)) {
        problems.push({ path: `${at}.reviewedAt`, message: 'reviewedAt must be a YYYY-MM-DD date' });
      } else if (entry.status === 'verified' && !isDate(entry.reviewedAt)) {
        problems.push({ path: `${at}.reviewedAt`, message: 'verified needs a YYYY-MM-DD reviewedAt' });
      }
      if (entry.status === 'outdated' && !isNonEmptyString(entry.reason)) {
        problems.push({ path: `${at}.reason`, message: 'outdated needs a reason' });
      }
      if (entry.status === 'duplicate' && !isNonEmptyString(entry.duplicateOf)) {
        problems.push({ path: `${at}.duplicateOf`, message: 'duplicate needs the entry it duplicates' });
      }
    }
    validateHistory(entry.history, at, entry.status, problems);

    if (entryHasIdentity[index]) {
      const key = identityKey(entry);
      if (identities.has(key)) {
        problems.push({
          path: `${at}.identity`,
          message: `identity ${key} is already used by entries[${identities.get(key)}]`
        });
      } else {
        identities.set(key, index);
      }
    }
  });

  // duplicateOf names another entry's identity, so it can only be checked
  // once every identity is known.
  data.entries.forEach((entry, index) => {
    if (!entry || entry.status !== 'duplicate' || !isNonEmptyString(entry.duplicateOf)) return;
    if (!identities.has(entry.duplicateOf)) {
      problems.push({
        path: `entries[${index}].duplicateOf`,
        message: `${JSON.stringify(entry.duplicateOf)} does not match any entry identity`
      });
    }
  });

  return problems;
}

// Add the review columns to methods and guides if this database lacks them.
// Idempotent and re-runnable: a PRAGMA check per table, once per handle.
function ensureReviewColumns(db) {
  if (ensuredHandles.has(db)) return;
  for (const table of ['methods', 'guides']) {
    const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [name, ddl] of [...REVIEW_COLUMNS, ...IDENTITY_COLUMNS]) {
      if (!existing.has(name)) {
        db.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`).run();
      }
    }
  }
  for (const sql of IDENTITY_INDEXES) db.prepare(sql).run();
  ensuredHandles.add(db);
}

// The values an entry writes onto its rows.
function reviewValues(entry) {
  const last =
    Array.isArray(entry.history) && entry.history.length > 0 ? entry.history[entry.history.length - 1] : null;
  return {
    status: entry.status,
    reviewedAt: entry.status === 'unreviewed' ? null : entry.reviewedAt || (last && last.at) || null,
    reason: entry.status === 'outdated' ? entry.reason : null,
    duplicateOf: entry.status === 'duplicate' ? entry.duplicateOf : null
  };
}

// The stored rows an entry describes. A wiki entry matches by the stable wiki
// page id when both it and the row carry one (a renamed page keeps its id),
// and by the canonical page title the rows store (methods.wiki_page /
// guides.wiki_key) otherwise. The title never papers over a known mismatch: a
// row whose stored id disagrees with the entry's does not match on its title
// alone. A method entry names exactly one occurrence: the row whose stored
// variant_key equals the entry's variantKey, or else its version label -- the
// label's first occurrence on the page owns the bare key, and a repeated
// label's later rows store suffixed keys ('label #2') that no version string
// names, so a label-only match leaves those siblings at their existing
// status. No occurrence named (null version, no variantKey) is the whole page.
// A seed matches its slug.
function matchingRows(db, entry) {
  const { kind, identity } = entry;
  if (isNonEmptyString(identity.seed)) {
    return db
      .prepare("SELECT id, wiki_revision_id FROM methods WHERE source = 'seed' AND slug = ?")
      .all(identity.seed.trim());
  }
  // The same page string identityKey names: a padded title is the same identity.
  const page = isNonEmptyString(identity.page) ? identity.page.trim() : '';
  // Null when the entry names no occurrence: the whole page matches.
  const occurrence = isNonEmptyString(identity.variantKey)
    ? identity.variantKey.trim()
    : identity.version == null
      ? null
      : String(identity.version);
  // Null when the entry carries no page id: the title decides, as it always has.
  const pageId = isPositiveInteger(identity.pageId) ? identity.pageId : null;
  if (kind === 'guide') {
    return db
      .prepare(
        `SELECT id, wiki_revision_id FROM guides
          WHERE origin = 'wiki'
            AND ((wiki_page_id IS NOT NULL AND wiki_page_id = ?)
              OR (wiki_key = ? AND (wiki_page_id IS NULL OR ? IS NULL)))`
      )
      .all(pageId, page, pageId);
  }
  const source = kind === 'recipe' ? 'wiki-recipe' : 'wiki-mmg';
  // The compared fields ride along for review-sweep.js's compare mode (issue
  // #1458), which reads the stored row off this same match; the apply path
  // below uses only id and wiki_revision_id of what comes back.
  return db
    .prepare(
      `SELECT id, wiki_revision_id, name, category, members, requirements, stated_profit,
              wiki_page, wiki_page_id, version, variant_key
         FROM methods
        WHERE source = ?
          AND ((wiki_page_id IS NOT NULL AND wiki_page_id = ?)
            OR (wiki_page = ? AND (wiki_page_id IS NULL OR ? IS NULL)))
          AND ${VERSION_MATCH}`
    )
    .all(source, pageId, page, pageId, occurrence, occurrence);
}

// Apply the ledger to the stored methods and guides. Returns
// { applied, problems, entries, matched, unmatched }: unmatched lists the
// identity key of every entry that matched no stored row (each is logged too,
// so a stale ledger entry is visible instead of silent). With no ledger
// argument the shipped file is loaded; { ledger } applies data directly
// (tests, a preview).
function applyReviewLedger({ db = getDatabase(), ledger } = {}) {
  let data = ledger;
  if (data === undefined) {
    try {
      // Re-read on every apply: an audit batch file can land in the folder
      // between two applies of the same process, and the apply must see the
      // ledger as it is on disk.
      data = loadLedger(undefined, { reload: true });
    } catch (error) {
      const problems = [{ path: '', message: `could not read the ledger: ${error.message}` }];
      console.error(`[review-ledger] not applied: ${problems[0].message}`);
      return { applied: false, problems, entries: 0, matched: 0, unmatched: [] };
    }
  }

  const problems = validateLedger(data);
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`[review-ledger] not applied: ${problem.path || '<ledger>'}: ${problem.message}`);
    }
    return {
      applied: false,
      problems,
      entries: Array.isArray(data.entries) ? data.entries.length : 0,
      matched: 0,
      unmatched: []
    };
  }

  ensureReviewColumns(db);

  const updateMethod = db.prepare(
    `UPDATE methods SET review_status = @status, reviewed_at = @reviewedAt,
       review_reason = @reason, duplicate_of = @duplicateOf WHERE id = @id`
  );
  const updateGuide = db.prepare(
    `UPDATE guides SET review_status = @status, reviewed_at = @reviewedAt,
       review_reason = @reason, duplicate_of = @duplicateOf WHERE id = @id`
  );

  const { matched, unmatched } = db.transaction(() => {
    // Every managed row starts over: a row with no entry stays (or returns
    // to) unreviewed. Custom methods and guide copies are the player's own
    // and are never touched.
    db.prepare(
      `UPDATE methods SET review_status = 'unreviewed', reviewed_at = NULL,
         review_reason = NULL, duplicate_of = NULL
       WHERE source IN ('wiki-recipe', 'wiki-mmg', 'seed')`
    ).run();
    db.prepare(
      `UPDATE guides SET review_status = 'unreviewed', reviewed_at = NULL,
         review_reason = NULL, duplicate_of = NULL
       WHERE origin = 'wiki'`
    ).run();

    let count = 0;
    // Apply page-wide entries (no version, no variantKey) first and entries
    // that name one occurrence after, so an occurrence's own status wins over
    // the page-wide one regardless of the order the entries appear in the file.
    const namesOccurrence = (e) => {
      const id = e && e.identity;
      return !!(id && (id.version != null || isNonEmptyString(id.variantKey)));
    };
    const orderedEntries = [...data.entries].sort(
      (a, b) => (namesOccurrence(a) ? 1 : 0) - (namesOccurrence(b) ? 1 : 0)
    );
    const missing = [];
    for (const entry of orderedEntries) {
      const rows = matchingRows(db, entry);
      if (rows.length === 0) missing.push(identityKey(entry));
      const values = reviewValues(entry);
      const statement = entry.kind === 'guide' ? updateGuide : updateMethod;
      const isSeed = isNonEmptyString(entry.identity && entry.identity.seed);
      const isWiki = !isSeed;
      for (const row of rows) {
        // A verified entry is only applied when the row still carries the source
        // state it was reviewed against. A row with no recorded state has not
        // been checked against anything, and a changed source means the review
        // no longer applies: in both cases the row stays unreviewed.
        if (entry.status === 'verified' && isWiki) {
          if (row.wiki_revision_id == null) {
            // Not silently verified: leave it as the reset left it.
            continue;
          }
          if (String(row.wiki_revision_id) !== String(entry.wikiRevisionId)) {
            // Source changed since the review: leave unreviewed, with a reason,
            // and log the mismatch. Never verified.
            const unreviewed = entry.kind === 'guide' ? updateGuide : updateMethod;
            unreviewed.run({
              id: row.id,
              status: 'unreviewed',
              reviewedAt: null,
              reason: 'source changed since review',
              duplicateOf: null
            });
            console.error(
              `[review-ledger] source changed for ${identityKey(entry)}: ` +
                `recorded ${row.wiki_revision_id}, ledger ${entry.wikiRevisionId}`
            );
            continue;
          }
        }
        statement.run({ id: row.id, ...values });
        count += 1;
      }
    }
    return { matched: count, unmatched: missing };
  })();

  // One summary line per application, in the same channel, instead of one
  // line per entry: on a database with no harvested rows every shipped entry
  // is unmatched, and the per-entry logging alone (4,768 lines per
  // application on the completed audit's ledger) was enough wall time in
  // Jest's reporter to push the backend test suite past CI's 15-minute job
  // timeout (#1449). The full list stays in the returned `unmatched` array.
  if (unmatched.length > 0) {
    const head = unmatched.slice(0, 5);
    const rest = unmatched.length - head.length;
    console.error(
      `[review-ledger] ${unmatched.length} unmatched ledger ${unmatched.length === 1 ? 'entry' : 'entries'} (no stored row): ${head.join(', ')}${rest > 0 ? ` (+${rest} more)` : ''}`
    );
  }

  return { applied: true, problems: [], entries: data.entries.length, matched, unmatched };
}

module.exports = {
  SHIPPED_LEDGER,
  KINDS,
  STATUSES,
  ledgerFile,
  batchDirFor,
  loadLedger,
  validateLedger,
  identityKey,
  matchingRows,
  ensureReviewColumns,
  applyReviewLedger
};
