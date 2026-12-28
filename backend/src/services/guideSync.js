// Guides wiki sync state machine, extracted from routes/guides.js so the
// startup refresh (services/wikiRefresh.js) can kick syncs and read their
// state the same way it drives the methods harvest. The router keeps the
// HTTP surface; everything about how a sync runs lives here.
//
// A sync is a FULL pass over the wiki index (~590 pages) in index order.
// The wiki service enforces the politeness limits (3 concurrent requests,
// spaced starts), so a full pass takes a few minutes; runSync persists a
// cursor so an interrupted pass resumes instead of restarting.
//
// State lives in guides_sync so sync-status survives across requests and
// restarts; `syncRunning` guards a single concurrent run in this process.
// `sync_cursor` counts the index entries already processed this pass, so a
// sync interrupted by an app restart continues where it stopped instead of
// refetching every page. `sync_cursor_anchor` holds the index entry the
// cursor points at, so the position is only trusted when the refetched index
// still has that entry there (the wiki's guide set changes between passes,
// which shifts every later position). A completed pass resets the cursor and
// stamps last_sync.

const wiki = require('./wiki');
const wikiTitles = require('./wikiTitles');
const reviewLedger = require('./reviewLedger');
const { getDatabase, getOne, run } = require('../models/database');

let syncRunning = false;

function setSyncValue(key, value) {
  run(
    'INSERT INTO guides_sync (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value]
  );
}

function getSyncValue(key) {
  const row = getOne('SELECT value FROM guides_sync WHERE key = ?', [key]);
  return row ? row.value : null;
}

function getLastSync() {
  return getSyncValue('last_sync');
}

function getSyncStatus() {
  let progress = { synced: 0, total: 0, errors: [] };
  const stored = getSyncValue('sync_progress');
  if (stored) {
    try {
      progress = { errors: [], ...JSON.parse(stored) };
    } catch {
      // keep defaults on a corrupt row
    }
  }
  const storedStatus = getSyncValue('sync_status') || 'idle';
  // 'syncing' in storage without a live in-process sync means the process
  // died mid-pass — report it as the error it is (mirrors wikiHarvest).
  // The next sync resumes from the stored cursor rather than restarting.
  const status = syncRunning
    ? 'syncing'
    : storedStatus === 'syncing'
      ? 'error'
      : storedStatus;
  return {
    status,
    synced: progress.synced || 0,
    total: progress.total || 0,
    errors: (progress.errors || []).length,
    last_sync: getLastSync()
  };
}

// Kick off a sync if none is running. Returns true when one was started.
function startSync() {
  if (syncRunning) return false;
  syncRunning = true;
  setSyncValue('sync_status', 'syncing');
  runSync(); // never rejects; failures land in sync_status='error'
  return true;
}

async function runSync() {
  const progress = { synced: 0, total: 0, errors: [] };
  try {
    const index = await wiki.fetchGuideIndex();

    // Resume an interrupted pass. The cursor is a bare position, and the
    // index is refetched and re-sorted on every pass — a page added or
    // removed between passes shifts every position at and after the cursor,
    // so an unvalidated resume would sync the wrong suffix (silently
    // skipping a page). The anchor stored beside the cursor names the entry
    // the cursor pointed at when it was written; only when that key still
    // sits at the cursor in the freshly fetched index is the position
    // trusted. Anything else — no anchor (a cursor written by older code), a
    // moved or missing entry, a cursor past the end of the current index
    // (finished pass, or the index shrank) — starts a fresh full pass.
    const storedCursor = parseInt(getSyncValue('sync_cursor') || '0', 10);
    const storedAnchor = getSyncValue('sync_cursor_anchor');
    const cursor =
      storedCursor > 0 &&
      storedCursor < index.length &&
      storedAnchor !== null &&
      index[storedCursor].key === storedAnchor
        ? storedCursor
        : 0;

    progress.synced = cursor;
    progress.total = index.length;
    setSyncValue('sync_progress', JSON.stringify(progress));

    // Pages complete out of order (3 concurrent workers), so the cursor is
    // the contiguous run of processed entries from the pass start — a
    // resume never skips an unfinished page.
    let watermark = cursor;
    const processed = new Set();
    const markProcessed = (position) => {
      processed.add(position);
      while (processed.delete(watermark)) watermark += 1;
      progress.synced = watermark;
      setSyncValue('sync_cursor', String(watermark));
      // The anchor travels with the cursor: the key the watermark points at
      // in this pass's index, so the next resume can tell whether the index
      // it fetched is still the index this position was counted against.
      setSyncValue('sync_cursor_anchor', index[watermark] ? index[watermark].key : '');
      setSyncValue('sync_progress', JSON.stringify(progress));
    };

    const queue = index
      .slice(cursor)
      .map((entry, i) => ({ key: entry.key, position: cursor + i }));
    // The wiki service caps concurrent requests; a small worker pool keeps
    // the loop making progress whenever a slot frees up.
    const workers = Array.from(
      { length: Math.min(wiki.MAX_CONCURRENT, queue.length) },
      () => syncWorker(queue, progress, markProcessed)
    );
    await Promise.all(workers);

    setSyncValue('sync_cursor', '0');
    setSyncValue('sync_cursor_anchor', '');
    setSyncValue('sync_status', 'done');
    setSyncValue('last_sync', new Date().toISOString());
    // The pass just upserted wiki guides: re-apply the review ledger so each
    // one carries its status (or unreviewed) again (Goal 2). The ledger logs
    // its own problems; even an unexpected failure here never fails the sync.
    try {
      reviewLedger.applyReviewLedger();
    } catch (ledgerError) {
      console.error('Review ledger could not be applied after the guide sync:', ledgerError.message);
    }
    // The pass just wrote guide requirement rows: resolve any new labels in
    // the background (debounced, fire-and-forget — never waits on the wiki
    // API; failures log and retry on the next trigger).
    wikiTitles.schedulePendingTitlesResolution();
  } catch (err) {
    progress.errors.push({ key: 'index', error: err.message });
    setSyncValue('sync_status', 'error');
  } finally {
    setSyncValue('sync_progress', JSON.stringify(progress));
    syncRunning = false;
  }
}

async function syncWorker(queue, progress, markProcessed) {
  while (queue.length > 0) {
    const entry = queue.shift();
    try {
      const page = await wiki.fetchGuidePage(entry.key);
      upsertWikiGuide(entry.key, page);
    } catch (err) {
      // One bad page never aborts the pass; it counts as processed (the
      // next full pass retries it) and is reported in progress.
      progress.errors.push({ key: entry.key, error: err.message });
    }
    markProcessed(entry.position);
  }
}

function mergeNullFields(page, stored) {
  const merged = { ...page };
  if (merged.name == null && stored.name != null) merged.name = stored.name;
  if (merged.category == null && stored.category != null) merged.category = stored.category;
  if (merged.members == null) {
    if (stored.members === 1) merged.members = true;
    else if (stored.members === 0) merged.members = false;
  }
  // The stated figure is the page's own answer, number or null (#1443): a
  // page whose Mmgtable states only a per-instance figure parses null and
  // must replace the stored figure — every install synced before the fix
  // holds per-instance numbers there, and keeping them would keep ranking
  // the Guides list by them. Only a page that carries no Mmgtable at all
  // (a legacy page that lost its table) leaves a stored figure standing,
  // as this merge always did. The same pattern extractTemplateParams
  // matches decides "carries an Mmgtable".
  if (
    merged.profitPerHourStated == null &&
    stored.profit_per_hour_stated != null &&
    !/\{\{\s*Mmgtable(\s+recurring)?\s*[\n|]/i.test(page.rawWikitext || '')
  ) {
    merged.profitPerHourStated = stored.profit_per_hour_stated;
  }
  if (merged.description == null && stored.description != null) merged.description = stored.description;
  if (merged.wikiUrl == null && stored.wiki_url != null) merged.wikiUrl = stored.wiki_url;
  return merged;
}

// The recorded source state for a guide row (issue #1308): a content
// fingerprint over the guide's reviewed content — name, category, members,
// requirements, description — the fields an audit checks against the page.
// The wiki's stated profit per hour and the page's raw wikitext are
// deliberately excluded (their price bot rewrites them as Grand Exchange
// prices move), and so is the page's revision id: it moves on every edit,
// price-only ones included, so a review recorded against it could never
// survive a refresh. Written on every sync, new and existing rows alike
// (issue #1334), so one page records one value everywhere.
function guideContentFingerprint(guide) {
  const crypto = require('crypto');
  const payload = JSON.stringify({
    name: guide && guide.name,
    category: guide && guide.category,
    members: normalizeMembers(guide && guide.members),
    requirements: JSON.stringify((guide && guide.requirements) || []),
    description: guide && guide.description
  });
  const hash = crypto.createHash('sha256').update(payload).digest('hex');
  const n = parseInt(hash.slice(0, 8), 16);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function upsertWikiGuide(key, page) {
  reviewLedger.ensureReviewColumns(getDatabase());
  // A readable page always carries wikitext; an empty parse is an unreadable
  // shape that slipped through (or a transient null result) and must never
  // overwrite a stored guide with null fields.
  if (!page || !page.rawWikitext) return;
  const existing = getOne('SELECT * FROM guides WHERE wiki_key = ?', [key]);
  const fetchedAt = new Date().toISOString();

  if (!existing) {
    const requirementsJson = JSON.stringify(page.requirements || []);
    const revisionId = guideContentFingerprint(page);
    run(
      `INSERT INTO guides (wiki_key, origin, name, category, members, profit_per_hour_stated,
        requirements, description, wiki_url, raw_wikitext, wiki_fetched_at, wiki_revision_id,
        wiki_page_id)
       VALUES (?, 'wiki', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        key,
        page.name,
        page.category,
        normalizeMembers(page.members),
        page.profitPerHourStated,
        requirementsJson,
        page.description,
        page.wikiUrl,
        page.rawWikitext,
        fetchedAt,
        revisionId,
        page.pageId ?? null
      ]
    );
    return;
  }

  const merged = mergeNullFields(page, existing);
  const requirementsJson = JSON.stringify(merged.requirements || []);
  // The recorded source state is always the live page's fingerprint (issue
  // #1308, re-keyed by #1334): computed from the page on every sync, for an
  // existing row exactly as for a new one — never the row's previous value,
  // whatever convention wrote it, and never the backfilled merged row. One
  // page records one value on every install, so a ledger entry verifies on a
  // fresh install and on one that synced under the earlier revid rule alike;
  // an entry recorded under the older convention no longer matches anything
  // and its batch is re-recorded against the live value.
  const revisionId = guideContentFingerprint(page);

  if (existing.is_modified) {
    // User edits win; refresh the stored original and the wikitext anchor.
    // The page id is identity, not content, so a known one always updates.
    run(
      `UPDATE guides SET original_snapshot = ?, raw_wikitext = ?, wiki_fetched_at = ?,
        wiki_revision_id = ?, wiki_page_id = COALESCE(?, wiki_page_id),
        updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [
        snapshotOf(merged),
        page.rawWikitext,
        fetchedAt,
        revisionId,
        page.pageId ?? null,
        existing.id
      ]
    );
  } else {
    run(
      `UPDATE guides SET name = ?, category = ?, members = ?, profit_per_hour_stated = ?,
        requirements = ?, description = ?, wiki_url = ?, raw_wikitext = ?, wiki_fetched_at = ?,
        wiki_revision_id = ?, wiki_page_id = COALESCE(?, wiki_page_id),
        updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [
        merged.name,
        merged.category,
        normalizeMembers(merged.members),
        merged.profitPerHourStated,
        requirementsJson,
        merged.description,
        merged.wikiUrl,
        page.rawWikitext,
        fetchedAt,
        revisionId,
        page.pageId ?? null,
        existing.id
      ]
    );
  }
}

// --- Row shaping shared with the router -------------------------------------

// Members arrives as boolean (wiki service), 0/1 (DB rows), or null (wiki
// page doesn't say) — always bind as 1/0/null; SQLite rejects booleans.
function normalizeMembers(value) {
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  return null;
}

// The wiki values snapshotted before a user's first edit — exactly the fields
// a PUT can change, so a reset can restore them. Accepts both DB rows
// (profit_per_hour_stated) and wiki-service pages (profitPerHourStated).
function snapshotOf(guide) {
  return JSON.stringify({
    name: guide.name,
    category: guide.category,
    members: normalizeMembers(guide.members),
    profit_per_hour_stated:
      guide.profit_per_hour_stated !== undefined
        ? guide.profit_per_hour_stated
        : guide.profitPerHourStated !== undefined
          ? guide.profitPerHourStated
          : null,
    requirements: guide.requirements,
    description: guide.description
  });
}

function safeParseRequirements(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

module.exports = {
  startSync,
  getSyncStatus,
  getLastSync,
  normalizeMembers,
  snapshotOf,
  safeParseRequirements,
  mergeNullFields
};
