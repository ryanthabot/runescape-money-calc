const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { getDatabase } = require('../models/database');
const liveArchive = require('../services/liveArchive');
const {
  badRequest,
  parseIntParam,
  parseTimestampParam
} = require('../middleware/queryParams');

// Read routes over the live-price archive (schema 013): one item's captured
// series from the hourly change-only capture of the wiki's reported-trade feed
// (services/liveArchive.js) — the intraday half of the market history the
// daily price_history rows do not keep. This is its own router so the
// market.js router stays exactly the daily-history surface it is on master.
// Read-only: it serves stored rows and starts no upstream work.

// GET /api/market/archive/:itemId — one item's stored live-price series,
// ascending. Every point carries its kind (the feed endpoint the figures came
// from) and the per-side ages the feed itself reported (buyTime/sellTime),
// plus capturedAt — when this app stored the row (the #257 kind-and-age
// policy). Query params, all optional:
// - from / to: ISO 8601 date or timestamp bounding the window by captured_at
//   (inclusive on both ends; an empty value counts as absent, so ?from=&to=
//   answers the unbounded default window).
// - limit: how many points at most, taken from the newest of the window and
//   served ascending. Defaults to 720 (~30 days of worst-case hourly changes),
//   caps at 2000.
// A known item with no archived rows answers an empty series, not 404.
const ARCHIVE_DEFAULT_LIMIT = 720;
const ARCHIVE_MAX_LIMIT = 2000;

router.get('/:itemId', async (req, res, next) => {
  try {
    const itemId = parseInt(req.params.itemId, 10);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }
    const from = parseTimestampParam(req.query.from, 'from');
    if (!from.ok) return badRequest(res, from.message);
    const to = parseTimestampParam(req.query.to, 'to');
    if (!to.ok) return badRequest(res, to.message);
    if (from.value !== undefined && to.value !== undefined && from.value > to.value) {
      return badRequest(res, 'from must not be after to');
    }
    const limit = parseIntParam(req.query.limit, 'limit', {
      min: 1,
      max: ARCHIVE_MAX_LIMIT
    });
    if (!limit.ok) return badRequest(res, limit.message);

    const mapping = await weirdgloop.getItemMapping();
    const item = mapping.find((i) => i.id === itemId);
    if (!item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const points = liveArchive.getSeries(getDatabase(), itemId, {
      from: from.value,
      to: to.value,
      limit: limit.value === undefined ? ARCHIVE_DEFAULT_LIMIT : limit.value
    });
    res.json({
      itemId: item.id,
      name: item.name,
      source: 'RuneScape Wiki reported-trade feed (/latest), captured locally',
      count: points.length,
      points
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
