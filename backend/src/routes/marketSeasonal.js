const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { getDatabase } = require('../models/database');
const liveArchive = require('../services/liveArchive');
const seasonalPatterns = require('../services/seasonalPatterns');
const seasonalHarvest = require('../services/seasonalHarvest');
const seasonalEvents = require('../data/seasonal-events');
const { badRequest, parseIntParam } = require('../middleware/queryParams');

// Seasonal patterns (Vision Goal 9): the Double XP and holiday calendar from the
// shipped data file merged with the windows a wiki refresh has harvested, and,
// with api_item_id, one item's track record around each event window from the
// app's own live-price archive (schema 013). The reads are read-only: they serve
// the stored windows and start no upstream work beyond the shared item
// catalogue read the other market routes also make.
//
// GET /api/market/seasonal
//   { attribution, source_url, accessed, as_of, current, upcoming }
//   The calendar works before any history exists: current windows (running
//   now) and upcoming ones, each with its wiki link. accessed is the last
//   harvest's day when one has run, else the data file's access date.
//
// GET /api/market/seasonal?api_item_id=<id>
//   The same plus { item: { id, name }, event_types: [...] } - per event type
//   the observed occurrences' pre-window run-up, during-window move and
//   post-window drift (each with kind and age), unobserved occurrences listed
//   as such, and a holding/broken/insufficient_history label. `broken` is
//   never recommended.
//
// POST /api/market/seasonal/refresh
//   Harvests the event types' wiki listing pages into seasonal_occurrences
//   (schema 025) and answers the run's summary. It is the only write, and the
//   only path that starts wiki work here; an upstream failure answers 502 (504
//   on a timeout) through the shared handler and leaves the stored windows
//   untouched.
router.get('/', async (req, res, next) => {
  try {
    const now = Date.now();
    const eventTypes = seasonalPatterns.mergeEventTypes(
      seasonalEvents.event_types,
      seasonalHarvest.readStoredOccurrences()
    );
    const calendar = seasonalPatterns.listCalendar(eventTypes, now);
    const base = {
      attribution: seasonalEvents.attribution,
      source_url: seasonalEvents.source_url,
      accessed: seasonalHarvest.getLastHarvest() || seasonalEvents.accessed,
      as_of: new Date(now).toISOString(),
      current: calendar.current,
      upcoming: calendar.upcoming
    };

    if (req.query.api_item_id === undefined || req.query.api_item_id === '') {
      return res.json(base);
    }

    const itemId = parseIntParam(req.query.api_item_id, 'api_item_id', { min: 1 });
    if (!itemId.ok) return badRequest(res, itemId.message);

    const mapping = await weirdgloop.getItemMapping();
    const item = mapping.find((entry) => entry.id === itemId.value);
    if (!item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const range = seasonalPatterns.archiveRange(eventTypes);
    const rows =
      range.from === null
        ? []
        : liveArchive.getSeries(getDatabase(), item.id, { from: range.from, to: range.to });

    return res.json({
      ...base,
      item: { id: item.id, name: item.name },
      event_types: seasonalPatterns.trackRecord(eventTypes, rows, now)
    });
  } catch (error) {
    next(error);
  }
});

router.post('/refresh', async (req, res, next) => {
  if (seasonalHarvest.isRunning()) {
    return res
      .status(409)
      .json({ error: { message: 'Seasonal refresh already running', status: 409 } });
  }
  try {
    const result = await seasonalHarvest.runSeasonalRefresh();
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
