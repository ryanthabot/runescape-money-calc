const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { getDatabase } = require('../models/database');
const liveArchive = require('../services/liveArchive');
const seasonalPatterns = require('../services/seasonalPatterns');
const seasonalEvents = require('../data/seasonal-events');
const { badRequest, parseIntParam } = require('../middleware/queryParams');

// Seasonal patterns (Vision Goal 9): the Double XP and holiday calendar from the
// shipped data file, and, with api_item_id, one item's track record around each
// event window from the app's own live-price archive (schema 013). Read-only: it
// serves the data file and stored rows and starts no upstream work beyond the
// shared item catalogue read the other market routes also make.
//
// GET /api/market/seasonal
//   { attribution, source_url, accessed, as_of, current, upcoming }
//   The calendar works before any history exists: current windows (running
//   now) and upcoming ones, each with its wiki link.
//
// GET /api/market/seasonal?api_item_id=<id>
//   The same plus { item: { id, name }, event_types: [...] } - per event type
//   the observed occurrences' pre-window run-up, during-window move and
//   post-window drift (each with kind and age), unobserved occurrences listed
//   as such, and a holding/broken/insufficient_history label. `broken` is
//   never recommended.
router.get('/', async (req, res, next) => {
  try {
    const now = Date.now();
    const calendar = seasonalPatterns.listCalendar(seasonalEvents.event_types, now);
    const base = {
      attribution: seasonalEvents.attribution,
      source_url: seasonalEvents.source_url,
      accessed: seasonalEvents.accessed,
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

    const range = seasonalPatterns.archiveRange(seasonalEvents.event_types);
    const rows =
      range.from === null
        ? []
        : liveArchive.getSeries(getDatabase(), item.id, { from: range.from, to: range.to });

    return res.json({
      ...base,
      item: { id: item.id, name: item.name },
      event_types: seasonalPatterns.trackRecord(seasonalEvents.event_types, rows, now)
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
