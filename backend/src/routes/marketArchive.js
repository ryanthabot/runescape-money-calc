const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { getDatabase } = require('../models/database');
const liveArchive = require('../services/liveArchive');
const {
  badRequest,
  parseIntParam,
  parseTimestampParam,
  parseIdParam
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
//   (inclusive on both ends; a date-only `to` covers that whole UTC day, and
//   an empty value counts as absent, so ?from=&to= answers the unbounded
//   default window).
// - limit: how many points at most, taken from the newest of the window and
//   served ascending. Defaults to 720 (~30 days of worst-case hourly changes),
//   caps at 2000.
// Local-first (issue #562): the stored series answers whether or not the
// catalogue is reachable — a fresh boot with upstream trouble included. The
// display name comes from the warm catalogue when it happens to be available
// (never from a fetch) and is null otherwise. The 404 keeps only today's
// healthy-catalogue shape: an id the app holds nothing for and the warm
// catalogue does not know. A known item with no archived rows answers an
// empty series, not 404.
const ARCHIVE_DEFAULT_LIMIT = 720;
const ARCHIVE_MAX_LIMIT = 2000;

router.get('/:itemId', async (req, res, next) => {
  try {
    // Digits only: parseInt let '4151abc' serve item 4151's archived series.
    const itemId = parseIdParam(req.params.itemId);
    if (itemId === null || itemId <= 0) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }
    const from = parseTimestampParam(req.query.from, 'from');
    if (!from.ok) return badRequest(res, from.message);
    const to = parseTimestampParam(req.query.to, 'to', { endOfDay: true });
    if (!to.ok) return badRequest(res, to.message);
    if (from.value !== undefined && to.value !== undefined && from.value > to.value) {
      return badRequest(res, 'from must not be after to');
    }
    const limit = parseIntParam(req.query.limit, 'limit', {
      min: 1,
      max: ARCHIVE_MAX_LIMIT
    });
    if (!limit.ok) return badRequest(res, limit.message);

    // Stored first (issue #562): the archive is the app's own, so its rows
    // answer before anything upstream is consulted. The catalogue is only a
    // naming aid here, read from the warm cache without ever starting a
    // fetch — null when it has not been fetched yet.
    const db = getDatabase();
    const points = liveArchive.getSeries(db, itemId, {
      from: from.value,
      to: to.value,
      limit: limit.value === undefined ? ARCHIVE_DEFAULT_LIMIT : limit.value
    });

    const catalogue = weirdgloop.getItemMappingCached();
    const item = Array.isArray(catalogue)
      ? catalogue.find((entry) => entry.id === itemId)
      : null;
    // The archive's unwindowed presence decides answerability (issue #648):
    // a from/to window that excludes every stored row is an empty series, not
    // a 404, whenever the id has rows outside it. The catalogue stays the
    // naming condition, so an id nobody holds and it does not know is 404.
    if (!liveArchive.hasRows(db, itemId) && !item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    res.json({
      itemId,
      name: item ? item.name : null,
      source: 'RuneScape Wiki reported-trade feed (/latest), captured locally',
      count: points.length,
      points
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
