const express = require('express');

const router = express.Router();
const wiki = require('../services/wiki');
const wikiTitles = require('../services/wikiTitles');
const {
  startSync,
  getSyncStatus,
  normalizeMembers,
  snapshotOf,
  safeParseRequirements,
  mergeNullFields
} = require('../services/guideSync');
const { getAll, getOne, run, getDatabase } = require('../models/database');
const { validationMessage, parseName, parseOptionalText, NAME_MAX } = require('../middleware/validate');
const { parseIntegerParam, parseIdParam, DEFAULT_LIMIT, MAX_LIMIT } = require('../middleware/queryParams');
const { parseProfileQuery, loadProfile } = require('../services/profileFilter');
const requirementLevels = require('../services/requirementLevels');
const { ensureReviewColumns } = require('../services/reviewLedger');
const { copyName } = require('../services/copyName');
const { ensureMethodColumns } = require('../services/methodsSeed');
const { decorateMethod, loadItemIndex, loadPriceBasis } = require('../services/methodView');

// The background sync machinery (state machine, cursor resume, upserts)
// lives in services/guideSync.js; the router only maps HTTP onto it.

const DESCRIPTION_MAX = 10000;
const REQUIREMENTS_MAX = 100;
const SORTS = {
  name: 'name COLLATE NOCASE ASC',
  profit_hr_stated: '(profit_per_hour_stated IS NULL) ASC, profit_per_hour_stated DESC'
};

const LIST_COLUMNS = `id, wiki_key, origin, parent_id, name, category, members,
  profit_per_hour_stated, requirements, description, wiki_url, wiki_fetched_at,
  is_modified, created_at, updated_at,
  review_status, reviewed_at, review_reason, duplicate_of`;

// ---------------------------------------------------------------------------
// Row shaping: requirements JSON -> parsed array, 0/1 -> booleans. raw_wikitext
// only leaves the API on explicit ?raw=1; original_snapshot never does.
// ---------------------------------------------------------------------------

function toPublicGuide(row, { includeRaw = false, itemsById = null } = {}) {
  const guide = {
    id: row.id,
    wiki_key: row.wiki_key,
    origin: row.origin,
    parent_id: row.parent_id,
    name: row.name,
    category: row.category,
    members: row.members === null || row.members === undefined ? null : Boolean(row.members),
    profit_per_hour_stated: row.profit_per_hour_stated,
    requirements: wikiTitles.attachWiki(safeParseRequirements(row.requirements), itemsById),
    description: row.description,
    wiki_url: row.wiki_url,
    wiki_fetched_at: row.wiki_fetched_at,
    is_modified: Boolean(row.is_modified),
    // The review ledger's status (Goal 2). A copy is the player's own guide,
    // so it carries no review: all four are null.
    review_status: row.origin === 'copy' ? null : row.review_status || 'unreviewed',
    reviewed_at: row.origin === 'copy' ? null : row.reviewed_at || null,
    review_reason: row.origin === 'copy' ? null : row.review_reason || null,
    duplicate_of: row.origin === 'copy' ? null : row.duplicate_of || null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
  if (includeRaw) guide.raw_wikitext = row.raw_wikitext;
  return guide;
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

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

router.get('/', async (req, res, next) => {
  try {
    const { search, category, sort, limit, offset } = req.query;
    // The list names the review columns: make sure a database opened before
    // the ledger step existed has them (idempotent, once per handle).
    ensureReviewColumns(getDatabase());
    const itemsById = wikiTitles.loadItemsByIdCached();

    const sortKey = sort === undefined ? 'name' : sort;
    if (!Object.prototype.hasOwnProperty.call(SORTS, sortKey)) {
      return res.status(422).json(validationMessage('sort must be one of: name, profit_hr_stated'));
    }
    const parsedLimit = parseIntegerParam(limit, 'limit', { min: 1, max: MAX_LIMIT, fallback: DEFAULT_LIMIT });
    if (!parsedLimit.ok) return res.status(422).json(validationMessage(parsedLimit.message));
    const parsedOffset = parseIntegerParam(offset, 'offset', { min: 0, max: 1000000, fallback: 0 });
    if (!parsedOffset.ok) return res.status(422).json(validationMessage(parsedOffset.message));

    // The player-profile filter the methods list shares
    // (services/profileFilter.js): malformed params answer 422, an unknown
    // profile 404 before any row work. A read never starts wiki work: syncing
    // happens on POST /sync and in the startup refresh.
    const profileQuery = parseProfileQuery(req.query);
    if (!profileQuery.ok) {
      return res.status(422).json(validationMessage(profileQuery.message));
    }
    let profile = null;
    if (profileQuery.value) {
      profile = loadProfile(profileQuery.value.name);
      if (!profile) {
        return res.status(404).json({ error: { message: 'Profile not found', status: 404 } });
      }
    }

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

    // The quest index is built once for the request, never per guide.
    const questIndex = profile ? requirementLevels.buildQuestIndex(profile.quests) : null;

    let guides;
    let total;
    if (profileQuery.value && profileQuery.value.canDo) {
      // Filtering changes which rows a page holds: read the whole where-set in
      // its SQL order, keep the can-do guides, then slice the page, so total
      // and offset describe the filtered set like the methods list's do.
      const canDo = getAll(
        `SELECT ${LIST_COLUMNS} FROM guides ${whereSql} ORDER BY ${SORTS[sortKey]}`,
        params
      )
        .map((row) => toPublicGuide(row, { itemsById }))
        .map((guide) => ({
          ...guide,
          ...requirementLevels.matchRequirements(guide.requirements, profile.skills, questIndex)
        }))
        .filter((guide) => guide.can_do);
      total = canDo.length;
      guides = canDo.slice(parsedOffset.value, parsedOffset.value + parsedLimit.value);
    } else {
      const counted = getOne(`SELECT COUNT(*) as total FROM guides ${whereSql}`, params);
      total = counted.total;
      guides = selectGuides(whereSql, params, SORTS[sortKey], parsedLimit.value, parsedOffset.value, itemsById);
      if (profile) {
        // Annotation only: each page row names what the character lacks;
        // nothing is filtered, so total and the page itself are unchanged.
        guides = guides.map((guide) => ({
          ...guide,
          ...requirementLevels.matchRequirements(guide.requirements, profile.skills, questIndex)
        }));
      }
    }

    // The stated profit beside one computed from the live market: the page's
    // wiki-mmg setups on the request's one price basis (issue #1513).
    const checked = await attachCrossCheck(guides);
    const body = {
      guides: checked.guides,
      total,
      limit: parsedLimit.value,
      offset: parsedOffset.value,
      price_basis: checked.price_basis
    };
    if (profile) body.profile = { name: profile.name };
    res.json(body);
  } catch (error) {
    next(error);
  }
});

function selectGuides(whereSql, params, orderSql, limit, offset, itemsById = null) {
  return getAll(
    `SELECT ${LIST_COLUMNS} FROM guides ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  ).map((row) => toPublicGuide(row, { itemsById }));
}

// ---------------------------------------------------------------------------
// The live cross-check of a guide's stated profit (issue #1513). A guide is
// one wiki page, and the methods harvest stores that page's money-making
// setups as `wiki-mmg` methods (one per variant: a level tier, a version),
// each with inputs and outputs. The cross-check decorates those methods on
// the request's one price basis — real-time prices, inputs at instant-buy
// and outputs at instant-sell, the guide price as the shown fallback
// (services/priceBasis.js) — so the figure the wiki states stands beside one
// computed from what the market pays now. The live quote is read once per
// request, never per guide. A page whose setups were never harvested, or
// have nothing to price, answers `cross_check: null`: the stated figure is
// then the only one, as before.
// ---------------------------------------------------------------------------

// A guide and a method are the same page when their wiki page ids agree, or
// — while either has no page id yet — when their titles do (the review
// ledger's own rule, services/reviewLedger.js).
function methodIsPage(method, guide) {
  if (guide.wiki_page_id != null && method.wiki_page_id === guide.wiki_page_id) return true;
  return method.wiki_page === guide.wiki_key && (method.wiki_page_id == null || guide.wiki_page_id == null);
}

// `guides` are public guides (toPublicGuide). Answers the same guides with
// `cross_check` on each ({ variants: [...] } or null) and the request's
// price basis over every variant it priced (null when it priced none).
async function attachCrossCheck(guides) {
  const withNone = () => guides.map((guide) => ({ ...guide, cross_check: null }));
  const pageGuides = guides.filter((guide) => guide.origin !== 'copy' && guide.wiki_key);
  if (pageGuides.length === 0) return { guides: withNone(), price_basis: null };

  const ids = pageGuides.map((guide) => guide.id);
  const pageIdById = new Map(
    getAll(`SELECT id, wiki_page_id FROM guides WHERE id IN (${ids.map(() => '?').join(', ')})`, ids).map(
      (row) => [row.id, row.wiki_page_id]
    )
  );
  const keys = [...new Set(pageGuides.map((guide) => guide.wiki_key))];
  const pageIds = [...new Set([...pageIdById.values()].filter((id) => id != null))];
  const where = [`wiki_page IN (${keys.map(() => '?').join(', ')})`];
  const params = [...keys];
  if (pageIds.length > 0) {
    where.push(`wiki_page_id IN (${pageIds.map(() => '?').join(', ')})`);
    params.push(...pageIds);
  }
  // The identity columns the harvest adds at runtime (a database that has
  // never run the methods seed has no wiki_page yet); idempotent.
  ensureMethodColumns(getDatabase());
  const rows = getAll(
    `SELECT * FROM methods WHERE source = 'wiki-mmg' AND is_seed_visible = 1 AND (${where.join(' OR ')}) ORDER BY id`,
    params
  );
  if (rows.length === 0) return { guides: withNone(), price_basis: null };

  const itemsById = await loadItemIndex();
  const titlesByInput = wikiTitles.getCachedAll();
  const basis = await loadPriceBasis();
  const decorated = rows.map((row) => {
    const method = decorateMethod(row, itemsById, titlesByInput, basis);
    return {
      row,
      variant: {
        method_id: method.id,
        name: method.name,
        version: method.version,
        stated_profit: method.stated_profit,
        profit_per_hour: method.profitPerHour,
        profit_per_hour_after_tax: method.profitPerHourAfterTax,
        prices_known: method.prices_known,
        price_basis: method.price_basis
      }
    };
  });

  return {
    guides: guides.map((guide) => {
      const page = { wiki_key: guide.wiki_key, wiki_page_id: pageIdById.get(guide.id) ?? null };
      const variants = decorated.filter((entry) => methodIsPage(entry.row, page)).map((entry) => entry.variant);
      return variants.length === 0 ? { ...guide, cross_check: null } : { ...guide, cross_check: { variants } };
    }),
    price_basis: basis.summary()
  };
}

router.get('/sync-status', (req, res) => {
  res.json(getSyncStatus());
});

router.post('/sync', (req, res) => {
  // startSync() returns false only when a sync is already running here.
  if (!startSync()) {
    return res.status(409).json({
      error: { message: 'Guide sync already in progress', status: 409 }
    });
  }
  res.status(202).json({ status: 'syncing' });
});

function getGuideOr404(req, res) {
  // Digits only: parseInt let '1abc' act on guide 1.
  const id = parseIdParam(req.params.id);
  if (id === null) {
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

router.get('/:id', async (req, res, next) => {
  try {
    const row = getGuideOr404(req, res);
    if (!row) return;
    const itemsById = wikiTitles.loadItemsByIdCached();
    const [guide] = (
      await attachCrossCheck([toPublicGuide(row, { includeRaw: req.query.raw === '1', itemsById })])
    ).guides;
    res.json(guide);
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
    res.json({
      message: 'Guide updated successfully',
      guide: toPublicGuide(updated, { itemsById: wikiTitles.loadItemsByIdCached() })
    });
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
    ensureReviewColumns(getDatabase());
    const merged = mergeNullFields(page, row);
    const fetchedAt = new Date().toISOString();
    const requirementsJson = JSON.stringify(merged.requirements || []);
    const membersValue = normalizeMembers(merged.members);

    if (row.is_modified) {
      // Keep the user's edits; update the stored original so a future reset
      // restores the latest wiki values, plus the wikitext anchor. The page id
      // is identity, not content, so a known one always updates.
      run(
        `UPDATE guides SET original_snapshot = ?, raw_wikitext = ?, wiki_fetched_at = ?,
          wiki_page_id = COALESCE(?, wiki_page_id),
          updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [
          snapshotOf(merged),
          page.rawWikitext || row.raw_wikitext,
          fetchedAt,
          page.pageId ?? null,
          row.id
        ]
      );
    } else {
      run(
        `UPDATE guides SET name = ?, category = ?, members = ?, profit_per_hour_stated = ?,
          requirements = ?, description = ?, wiki_url = ?, raw_wikitext = ?, wiki_fetched_at = ?,
          wiki_page_id = COALESCE(?, wiki_page_id),
          updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [
          merged.name,
          merged.category,
          membersValue,
          merged.profitPerHourStated,
          requirementsJson,
          merged.description,
          merged.wikiUrl,
          page.rawWikitext || row.raw_wikitext,
          fetchedAt,
          page.pageId ?? null,
          row.id
        ]
      );
    }

    const updated = getOne('SELECT * FROM guides WHERE id = ?', [row.id]);
    res.json({
      message: row.is_modified
        ? 'Guide re-fetched from the wiki; your modifications were kept'
        : 'Guide refreshed from the wiki',
      guide: toPublicGuide(updated, { itemsById: wikiTitles.loadItemsByIdCached() })
    });
  } catch (error) {
    next(error);
  }
});

// '<name> (copy)' comes from services/copyName.js — the one shared builder
// (issue #1185); this route and methods' duplicate route must not diverge.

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
        copyName(row.name),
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
    res.status(201).json({
      message: 'Guide duplicated',
      guide: toPublicGuide(copy, { itemsById: wikiTitles.loadItemsByIdCached() })
    });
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
    res.json({
      message: 'Guide reset to its original wiki values',
      guide: toPublicGuide(restored, { itemsById: wikiTitles.loadItemsByIdCached() })
    });
  } catch (error) {
    next(error);
  }
});

function safeParseGuide(json) {
  try {
    return JSON.parse(json) || {};
  } catch {
    return {};
  }
}

module.exports = router;
