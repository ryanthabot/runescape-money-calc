const express = require('express');

const router = express.Router();
const newsHarvest = require('../services/newsHarvest');
const { getAll, getOne } = require('../models/database');
const { parsePagination, parseTimestampParam, badRequest } = require('../middleware/queryParams');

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

// POST /api/news/harvest — kick a background re-harvest of the RSS feed.
router.post('/harvest', (req, res) => {
  if (newsHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'News harvest already running', status: 409 } });
  }
  newsHarvest.runNewsHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/news/harvest-status — lifecycle + counters of the last run.
router.get('/harvest-status', (req, res) => {
  res.json(newsHarvest.getNewsHarvestStatus());
});

module.exports = router;