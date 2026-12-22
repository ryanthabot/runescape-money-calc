const express = require('express');

const router = express.Router();
const newsHarvest = require('../services/newsHarvest');
const updateImpact = require('../services/updateImpact');
const updateHarvest = require('../services/updateHarvest');
const portfolioSnapshot = require('../services/portfolioSnapshot');
const updateMatcher = require('../services/updateMatcher');
const { compareCodeUnits } = require('../services/compareCodeUnits');
const { canonicalItemId } = require('../services/itemIds');
const { pageUrl } = require('../services/wiki');
const { getAll, getOne, getDatabase } = require('../models/database');
const {
  parsePagination,
  parseTimestampParam,
  parseIntParam,
  parseIdParam,
  badRequest
} = require('../middleware/queryParams');

// How far back the warnings look. Announcements the store accumulated beyond
// this window are yesterday's news: the store only grows, and an unbounded
// read would grow with it.
const WARNINGS_MAX_AGE_DAYS = 90;

function ageSeconds(iso, now) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((now - ms) / 1000));
}

// GET /api/news — newest first, with optional category and date filters and pagination.
router.get('/', (req, res, next) => {
  try {
    const parsed = parsePagination(req.query);
    if (!parsed.ok) return badRequest(res, parsed.message);

    const from = parseTimestampParam(req.query.from, 'from');
    if (!from.ok) return badRequest(res, from.message);
    // A date-only `to` covers that whole UTC day, like the trades range.
    const to = parseTimestampParam(req.query.to, 'to', { endOfDay: true });
    if (!to.ok) return badRequest(res, to.message);
    if (from.value !== undefined && to.value !== undefined && from.value > to.value) {
      return badRequest(res, 'from must not be after to');
    }

    const where = [];
    const params = [];
    if (req.query.category && String(req.query.category).trim()) {
      const category = String(req.query.category).trim();
      // The feed supplies the category names, so the store is the only list of
      // what is known: an unknown one is a bad request, not an empty page.
      const known = getOne('SELECT 1 AS found FROM news_items WHERE category = ? LIMIT 1', [category]);
      if (!known) return badRequest(res, `category must be one of the stored categories`);
      where.push('category = ?');
      params.push(category);
    }
    if (from.value !== undefined) {
      where.push('pub_date >= ?');
      params.push(from.value);
    }
    if (to.value !== undefined) {
      where.push('pub_date <= ?');
      params.push(to.value);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const { total } = getOne(`SELECT COUNT(*) as total FROM news_items ${whereSql}`, params);
    const rows = getAll(
      `SELECT id, guid, title, description, category, link, pub_date, enclosure_url, created_at
       FROM news_items ${whereSql} ORDER BY pub_date DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, parsed.value.limit, parsed.value.offset]
    );

    res.json({ news: rows, total, limit: parsed.value.limit, offset: parsed.value.offset });
  } catch (error) {
    next(error);
  }
});

// GET /api/news/:id/impact - how one stored announcement moved prices.
// Windows: 7 days before publication (the run-up) and 7 days after (the
// actual move), over the app's own live-price archive and daily store. The
// answer is one of three states: `ok` with the abnormally moved items ranked
// (absolute post-window move, then item id), `impact_unavailable` when the
// post window has not elapsed (a Future Update), or `insufficient_coverage`
// with the stored range named when the announcement falls outside it.
// Read-only: it serves stored rows and starts no upstream work (`limit` caps
// the returned movers, default 20, max 100).
router.get('/:id/impact', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({ error: { message: 'Announcement not found', status: 404 } });
    }
    const announcement = getOne(
      `SELECT id, guid, title, description, category, link, pub_date, enclosure_url, created_at
       FROM news_items WHERE id = ?`,
      [id]
    );
    if (!announcement) {
      return res.status(404).json({ error: { message: 'Announcement not found', status: 404 } });
    }
    const limit = parseIntParam(req.query.limit, 'limit', { min: 1, max: updateImpact.MAX_LIMIT });
    if (!limit.ok) return badRequest(res, limit.message);

    res.json(
      updateImpact.computeImpact(getDatabase(), announcement, {
        limit: limit.value === undefined ? updateImpact.DEFAULT_LIMIT : limit.value
      })
    );
  } catch (error) {
    next(error);
  }
});

// POST /api/news/harvest — kick a background re-harvest of the RSS feed.
router.post('/harvest', (req, res) => {
  if (newsHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'News harvest already running', status: 409 } });
  }
  newsHarvest.runNewsHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/news/harvest-status — the latest run's lifecycle ({ status,
// failed_at, progress while running) and the last success under last_success,
// plus the feed's ttl.
router.get('/harvest-status', (req, res) => {
  res.json(newsHarvest.getNewsHarvestStatus());
});

// POST /api/news/updates/harvest — kick a background re-harvest of the wiki's
// Update index (the `update` bucket) and the announcement join behind it.
router.post('/updates/harvest', (req, res) => {
  if (updateHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Update index harvest already running', status: 409 } });
  }
  updateHarvest.runUpdateHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/news/updates/harvest-status — the latest run's lifecycle ({ status,
// failed_at, progress while running), the last success under last_success, the
// stored index's row count and the announcement join.
router.get('/updates/harvest-status', (req, res) => {
  res.json(updateHarvest.getUpdateHarvestStatus());
});

// GET /api/news/warnings — the watched and held items a joined announcement's
// wiki Update page mentions. Read-only over the stores: the wiki work (the
// index sweep and the page fetches) happened at harvest time, so this never
// starts an upstream call. The player's items come from the watchlist and the
// held set replayed from the trade log (quantity_held > 0) - no catalogue or
// price read, which this route never shows.
router.get('/warnings', (req, res, next) => {
  try {
    const now = Date.now();
    const windowMs = WARNINGS_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
    const windowStartIso = new Date(now - windowMs).toISOString();

    // The player's items, deduped by canonical item id. A name seen first
    // (watchlist order, then positions) is the one shown; kinds accumulate.
    const targets = new Map();
    const addTarget = (rawId, name, kind) => {
      const id = canonicalItemId(rawId);
      if (!id) return;
      let entry = targets.get(id);
      if (!entry) {
        entry = { api_item_id: id, item_name: name || null, wiki_url: name ? pageUrl(name) : null, kinds: new Set() };
        targets.set(id, entry);
      } else if (!entry.item_name && name) {
        entry.item_name = name;
        entry.wiki_url = pageUrl(name);
      }
      entry.kinds.add(kind);
    };
    for (const row of getAll('SELECT item_name, api_item_id FROM watchlist ORDER BY position ASC, id ASC', [])) {
      addTarget(row.api_item_id, row.item_name, 'watched');
    }
    for (const position of portfolioSnapshot.listHeldItems()) {
      addTarget(position.api_item_id, position.item_name, 'held');
    }

    // Joined announcements inside the window, newest first (the guid breaks
    // ties deterministically). Unjoined ones are surfaced honestly: no joined
    // Update page was ever found for them, and nothing is guessed.
    const announcements = getAll(
      `SELECT n.guid, n.title, n.category, n.link, n.pub_date,
              a.page_name, a.matched_url,
              w.title AS page_title, w.wiki_url AS page_wiki_url, w.page_text, w.text_fetched_at
       FROM news_items n
       JOIN announcement_updates a ON a.guid = n.guid
       JOIN wiki_updates w ON w.page_name = a.page_name
       WHERE n.pub_date IS NOT NULL AND n.pub_date >= ?
       ORDER BY n.pub_date DESC, n.guid ASC`,
      [windowStartIso]
    );
    const unjoined = getAll(
      `SELECT n.guid, n.title, n.link, n.pub_date AS published_at
       FROM news_items n
       LEFT JOIN announcement_updates a ON a.guid = n.guid
       WHERE a.guid IS NULL AND n.pub_date IS NOT NULL AND n.pub_date >= ?
       ORDER BY n.pub_date DESC, n.guid ASC`,
      [windowStartIso]
    );

    // Normalise each target's name once for the whole request, so the matcher
    // and the label do not re-normalise it per announcement.
    for (const item of targets.values()) {
      item.normalized_name = item.item_name ? updateMatcher.normalizePhrase(item.item_name) : '';
      item.label = updateMatcher.labelForNormalizedPhrase(item.normalized_name);
    }

    const warnings = [];
    for (const announcement of announcements) {
      const text = typeof announcement.page_text === 'string' ? announcement.page_text : '';
      if (!text) continue;
      const hay = updateMatcher.normalizePhrase(text);
      if (!hay) continue;
      for (const item of targets.values()) {
        if (!item.item_name || !item.normalized_name) continue;
        if (!updateMatcher.mentionedInNormalizedText(item.normalized_name, hay)) continue;
        warnings.push({
          api_item_id: item.api_item_id,
          item_name: item.item_name,
          wiki_url: item.wiki_url,
          kinds: [...item.kinds].sort(),
          match: item.label,
          announcement: {
            guid: announcement.guid,
            title: announcement.title,
            category: announcement.category,
            link: announcement.link,
            published_at: announcement.pub_date,
            age_seconds: ageSeconds(announcement.pub_date, now)
          },
          update_page: {
            title: announcement.page_title,
            url: announcement.page_wiki_url,
            matched_url: announcement.matched_url,
            fetched_at: announcement.text_fetched_at,
            age_seconds: ageSeconds(announcement.text_fetched_at, now)
          }
        });
      }
    }
    // Newest first, then the item name and the id in code-unit order
    // (services/compareCodeUnits.js): the same rows answer in the same
    // order whatever the machine's locale is.
    warnings.sort(
      (a, b) =>
        compareCodeUnits(b.announcement.published_at, a.announcement.published_at) ||
        compareCodeUnits(a.item_name, b.item_name) ||
        (a.api_item_id < b.api_item_id ? -1 : a.api_item_id > b.api_item_id ? 1 : 0)
    );

    res.json({
      warnings,
      unjoined,
      announcements_checked: announcements.length,
      checked_at: new Date(now).toISOString(),
      window_days: WARNINGS_MAX_AGE_DAYS
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;