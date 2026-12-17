const express = require('express');

const router = express.Router();
const wiki = require('../services/wiki');
const { getAll, getOne, run } = require('../models/database');
const { validationMessage, parseName, parseOptionalText, NAME_MAX } = require('../middleware/validate');

// A sync is a FULL pass over the wiki index (~590 pages) in index order.
// The wiki service enforces the politeness limits (3 concurrent requests,
// spaced starts), so a full pass takes a few minutes; runSync persists a
// cursor so an interrupted pass resumes instead of restarting.

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const DESCRIPTION_MAX = 10000;
const REQUIREMENTS_MAX = 100;
const SORTS = {
  name: 'name COLLATE NOCASE ASC',
  profit_hr_stated: '(profit_per_hour_stated IS NULL) ASC, profit_per_hour_stated DESC'
};

const LIST_COLUMNS = `id, wiki_key, origin, parent_id, name, category, members,
  profit_per_hour_stated, requirements, description, wiki_url, wiki_fetched_at,
  is_modified, created_at, updated_at`;

// ---------------------------------------------------------------------------
// Row shaping: requirements JSON -> parsed array, 0/1 -> booleans. raw_wikitext
// only leaves the API on explicit ?raw=1; original_snapshot never does.
// ---------------------------------------------------------------------------

function toPublicGuide(row, { includeRaw = false } = {}) {
  const guide = {
    id: row.id,
    wiki_key: row.wiki_key,
    origin: row.origin,
    parent_id: row.parent_id,
    name: row.name,
    category: row.category,
    members: row.members === null || row.members === undefined ? null : Boolean(row.members),
    profit_per_hour_stated: row.profit_per_hour_stated,
    requirements: safeParseRequirements(row.requirements),
    description: row.description,
    wiki_url: row.wiki_url,
    wiki_fetched_at: row.wiki_fetched_at,
    is_modified: Boolean(row.is_modified),
    created_at: row.created_at,
    updated_at: row.updated_at
  };
  if (includeRaw) guide.raw_wikitext = row.raw_wikitext;
  return guide;
}

function safeParseRequirements(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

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

// ---------------------------------------------------------------------------
// Background sync. State lives in guides_sync so sync-status survives across
// requests and restarts; `syncRunning` guards a single concurrent run in this
// process. `sync_cursor` counts the index entries already processed this
// pass, so a sync interrupted by an app restart continues where it stopped
// instead of refetching every page. A completed pass resets the cursor and
// stamps last_sync.
// ---------------------------------------------------------------------------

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

function getSyncStatus() {
  let progress = { synced: 0, total: 0, errors: [] };
  const stored = getSyncValue('sync_progress');
  if (stored) {
    try {
      progress = { errors: [], ...JSON.parse(stored) };
    } catch (err) {
      // keep defaults on a corrupt row
    }
  }
  const status = syncRunning ? 'syncing' : getSyncValue('sync_status') || 'idle';
  return {
    status,
    synced: progress.synced || 0,
    total: progress.total || 0,
    errors: (progress.errors || []).length,
    last_sync: getSyncValue('last_sync')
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

    // Resume an interrupted pass. A cursor that is unset, zero, or past the
    // end of the current index (finished pass, or the index shrank) starts
    // a fresh full pass.
    const storedCursor = parseInt(getSyncValue('sync_cursor') || '0', 10);
    const cursor = storedCursor > 0 && storedCursor < index.length ? storedCursor : 0;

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
    setSyncValue('sync_status', 'done');
    setSyncValue('last_sync', new Date().toISOString());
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

function upsertWikiGuide(key, page) {
  const existing = getOne('SELECT id, is_modified FROM guides WHERE wiki_key = ?', [key]);
  const fetchedAt = new Date().toISOString();
  const requirementsJson = JSON.stringify(page.requirements || []);

  if (!existing) {
    run(
      `INSERT INTO guides (wiki_key, origin, name, category, members, profit_per_hour_stated,
        requirements, description, wiki_url, raw_wikitext, wiki_fetched_at)
       VALUES (?, 'wiki', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        fetchedAt
      ]
    );
  } else if (existing.is_modified) {
    // User edits win; refresh the stored original and the wikitext anchor.
    run(
      `UPDATE guides SET original_snapshot = ?, raw_wikitext = ?, wiki_fetched_at = ?,
        updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [snapshotOf(page), page.rawWikitext, fetchedAt, existing.id]
    );
  } else {
    run(
      `UPDATE guides SET name = ?, category = ?, members = ?, profit_per_hour_stated = ?,
        requirements = ?, description = ?, wiki_url = ?, raw_wikitext = ?, wiki_fetched_at = ?,
        updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [
        page.name,
        page.category,
        normalizeMembers(page.members),
        page.profitPerHourStated,
        requirementsJson,
        page.description,
        page.wikiUrl,
        page.rawWikitext,
        fetchedAt,
        existing.id
      ]
    );
  }
}

// ---------------------------------------------------------------------------
// Input validation for PUT
// ---------------------------------------------------------------------------

// requirements must be null (clear) or an array of {type, label} with
// non-empty string fields.
function parseRequirementsInput(value) {
  if (value === null) return { ok: true, value: [] };
  if (!Array.isArray(value)) {
    return { ok: false, message: 'requirements must be an array of {type, label} objects' };
  }
  if (value.length > REQUIREMENTS_MAX) {
    return { ok: false, message: `requirements must have at most ${REQUIREMENTS_MAX} entries` };
  }
  const parsed = [];
  for (let i = 0; i < value.length; i++) {
    const entry = value[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, message: `requirements[${i}] must be an object with type and label` };
    }
    if (
      typeof entry.type !== 'string' ||
      entry.type.trim().length === 0 ||
      entry.type.trim().length > 50
    ) {
      return { ok: false, message: `requirements[${i}].type must be a non-empty string (max 50 characters)` };
    }
    if (
      typeof entry.label !== 'string' ||
      entry.label.trim().length === 0 ||
      entry.label.trim().length > NAME_MAX
    ) {
      return { ok: false, message: `requirements[${i}].label must be a non-empty string (max ${NAME_MAX} characters)` };
    }
    parsed.push({ type: entry.type.trim(), label: entry.label.trim() });
  }
  return { ok: true, value: parsed };
}

function parseMembersInput(value) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'boolean') {
    return { ok: false, message: 'members must be a boolean or null' };
  }
  return { ok: true, value: value ? 1 : 0 };
}

function parseProfitInput(value) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, message: 'profit_per_hour_stated must be a number or null' };
  }
  return { ok: true, value };
}

function parseIntegerParam(value, fieldName, { min, max, fallback }) {
  if (value === undefined || value === '') {
    return { ok: true, value: fallback };
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    return { ok: false, message: `${fieldName} must be a whole number between ${min} and ${max}` };
  }
  return { ok: true, value: num };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

router.get('/', (req, res, next) => {
  try {
    const { search, category, sort, limit, offset } = req.query;

    const sortKey = sort === undefined ? 'name' : sort;
    if (!Object.prototype.hasOwnProperty.call(SORTS, sortKey)) {
      return res.status(422).json(validationMessage('sort must be one of: name, profit_hr_stated'));
    }
    const parsedLimit = parseIntegerParam(limit, 'limit', { min: 1, max: MAX_LIMIT, fallback: DEFAULT_LIMIT });
    if (!parsedLimit.ok) return res.status(422).json(validationMessage(parsedLimit.message));
    const parsedOffset = parseIntegerParam(offset, 'offset', { min: 0, max: 1000000, fallback: 0 });
    if (!parsedOffset.ok) return res.status(422).json(validationMessage(parsedOffset.message));

    const where = [];
    const params = [];
    if (search && String(search).trim()) {
      where.push('instr(lower(name), lower(?)) > 0');
      params.push(String(search).trim());
    }
    if (category && String(category).trim()) {
      where.push('category = ?');
      params.push(String(category).trim());
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const { total } = getOne(`SELECT COUNT(*) as total FROM guides ${whereSql}`, params);
    const guides = selectGuides(whereSql, params, SORTS[sortKey], parsedLimit.value, parsedOffset.value);

    const body = { guides, total, limit: parsedLimit.value, offset: parsedOffset.value };
    // Empty DB on first use: kick off a background sync so the UI can show a
    // "syncing" state instead of a permanent empty list.
    if (total === 0 && startSync()) {
      body.syncing = true;
    }
    res.json(body);
  } catch (error) {
    next(error);
  }
});

function selectGuides(whereSql, params, orderSql, limit, offset) {
  return getAll(
    `SELECT ${LIST_COLUMNS} FROM guides ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  ).map((row) => toPublicGuide(row));
}

router.get('/sync-status', (req, res) => {
  res.json(getSyncStatus());
});

router.post('/sync', (req, res) => {
  if (syncRunning) {
    return res.status(409).json({
      error: { message: 'Guide sync already in progress', status: 409 }
    });
  }
  startSync();
  res.status(202).json({ status: 'syncing' });
});

function getGuideOr404(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    res.status(404).json({ error: { message: 'Guide not found', status: 404 } });
    return null;
  }
  const row = getOne(`SELECT * FROM guides WHERE id = ?`, [id]);
  if (!row) {
    res.status(404).json({ error: { message: 'Guide not found', status: 404 } });
    return null;
  }
  return row;
}

router.get('/:id', (req, res, next) => {
  try {
    const row = getGuideOr404(req, res);
    if (!row) return;
    res.json(toPublicGuide(row, { includeRaw: req.query.raw === '1' }));
  } catch (error) {
    next(error);
  }
});

router.put('/:id', (req, res, next) => {
  try {
    const row = getGuideOr404(req, res);
    if (!row) return;

    const {
      name,
      category,
      members,
      description,
      requirements,
      profit_per_hour_stated: profit
    } = req.body;

    // Validate everything before any write.
    const updates = [];
    const params = [];

    if (name !== undefined) {
      const parsed = parseName(name, 'name');
      if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));
      updates.push('name = ?');
      params.push(parsed.value);
    }
    if (category !== undefined) {
      const parsed = parseOptionalText(category, 'category', NAME_MAX);
      if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));
      updates.push('category = ?');
      params.push(parsed.value);
    }
    if (members !== undefined) {
      const parsed = parseMembersInput(members);
      if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));
      updates.push('members = ?');
      params.push(parsed.value);
    }
    if (description !== undefined) {
      const parsed = parseOptionalText(description, 'description', DESCRIPTION_MAX);
      if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));
      updates.push('description = ?');
      params.push(parsed.value);
    }
    if (requirements !== undefined) {
      const parsed = parseRequirementsInput(requirements);
      if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));
      updates.push('requirements = ?');
      params.push(JSON.stringify(parsed.value));
    }
    if (profit !== undefined) {
      const parsed = parseProfitInput(profit);
      if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));
      updates.push('profit_per_hour_stated = ?');
      params.push(parsed.value);
    }

    if (updates.length === 0) {
      return res.status(400).json({
        error: { message: 'No fields to update', status: 400 }
      });
    }

    // First edit of a wiki row: snapshot the untouched wiki values so reset
    // can restore them and refresh knows what the user changed.
    if (row.origin === 'wiki' && !row.is_modified) {
      updates.push('original_snapshot = ?');
      params.push(
        snapshotOf({
          name: row.name,
          category: row.category,
          members: row.members,
          profit_per_hour_stated: row.profit_per_hour_stated,
          requirements: safeParseRequirements(row.requirements),
          description: row.description
        })
      );
      updates.push('is_modified = 1');
    }

    updates.push('updated_at = CURRENT_TIMESTAMP');
    params.push(row.id);
    run(`UPDATE guides SET ${updates.join(', ')} WHERE id = ?`, params);

    const updated = getOne('SELECT * FROM guides WHERE id = ?', [row.id]);
    res.json({ message: 'Guide updated successfully', guide: toPublicGuide(updated) });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/refresh', async (req, res, next) => {
  try {
    const row = getGuideOr404(req, res);
    if (!row) return;

    if (row.origin === 'copy') {
      return res.status(403).json({
        error: {
          message: 'Copies are independent — refresh the wiki guide it came from',
          status: 403
        }
      });
    }
    if (!row.wiki_key) {
      return res.status(409).json({
        error: { message: 'Guide has no wiki source to refresh from', status: 409 }
      });
    }

    const page = await wiki.fetchGuidePage(row.wiki_key);
    const fetchedAt = new Date().toISOString();
    const requirementsJson = JSON.stringify(page.requirements || []);
    const membersValue = normalizeMembers(page.members);

    if (row.is_modified) {
      // Keep the user's edits; update the stored original so a future reset
      // restores the latest wiki values, plus the wikitext anchor.
      run(
        `UPDATE guides SET original_snapshot = ?, raw_wikitext = ?, wiki_fetched_at = ?,
          updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [snapshotOf(page), page.rawWikitext, fetchedAt, row.id]
      );
    } else {
      run(
        `UPDATE guides SET name = ?, category = ?, members = ?, profit_per_hour_stated = ?,
          requirements = ?, description = ?, wiki_url = ?, raw_wikitext = ?, wiki_fetched_at = ?,
          updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [
          page.name,
          page.category,
          membersValue,
          page.profitPerHourStated,
          requirementsJson,
          page.description,
          page.wikiUrl,
          page.rawWikitext,
          fetchedAt,
          row.id
        ]
      );
    }

    const updated = getOne('SELECT * FROM guides WHERE id = ?', [row.id]);
    res.json({
      message: row.is_modified
        ? 'Guide re-fetched from the wiki; your modifications were kept'
        : 'Guide refreshed from the wiki',
      guide: toPublicGuide(updated)
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/duplicate', (req, res, next) => {
  try {
    const row = getGuideOr404(req, res);
    if (!row) return;

    const result = run(
      `INSERT INTO guides (wiki_key, origin, parent_id, name, category, members,
        profit_per_hour_stated, requirements, description, wiki_url, raw_wikitext)
       VALUES (NULL, 'copy', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        `${row.name} (copy)`.slice(0, NAME_MAX),
        row.category,
        row.members,
        row.profit_per_hour_stated,
        row.requirements,
        row.description,
        row.wiki_url,
        row.raw_wikitext
      ]
    );

    const copy = getOne('SELECT * FROM guides WHERE id = ?', [Number(result.lastInsertRowid)]);
    res.status(201).json({ message: 'Guide duplicated', guide: toPublicGuide(copy) });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', (req, res, next) => {
  try {
    const row = getGuideOr404(req, res);
    if (!row) return;

    if (row.origin === 'wiki') {
      return res.status(403).json({
        error: {
          message: 'Wiki guides cannot be deleted; they refresh in place. Delete a copy instead.',
          status: 403
        }
      });
    }

    run('DELETE FROM guides WHERE id = ?', [row.id]);
    res.json({ message: 'Guide deleted successfully', id: row.id });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/reset', (req, res, next) => {
  try {
    const row = getGuideOr404(req, res);
    if (!row) return;

    if (row.origin !== 'wiki' || !row.is_modified || !row.original_snapshot) {
      return res.status(409).json({
        error: { message: 'Guide has no modifications to reset', status: 409 }
      });
    }

    const original = safeParseGuide(row.original_snapshot);
    run(
      `UPDATE guides SET name = ?, category = ?, members = ?, profit_per_hour_stated = ?,
        requirements = ?, description = ?, is_modified = 0, original_snapshot = NULL,
        updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [
        original.name,
        original.category,
        normalizeMembers(original.members),
        original.profit_per_hour_stated,
        JSON.stringify(original.requirements || []),
        original.description,
        row.id
      ]
    );

    const restored = getOne('SELECT * FROM guides WHERE id = ?', [row.id]);
    res.json({ message: 'Guide reset to its original wiki values', guide: toPublicGuide(restored) });
  } catch (error) {
    next(error);
  }
});

function safeParseGuide(json) {
  try {
    return JSON.parse(json) || {};
  } catch (err) {
    return {};
  }
}

module.exports = router;
