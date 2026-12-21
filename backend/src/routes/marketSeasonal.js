const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { getDatabase } = require('../models/database');
const liveArchive = require('../services/liveArchive');
const marketHistory = require('../services/marketHistory');
const seasonalPatterns = require('../services/seasonalPatterns');
const seasonalHarvest = require('../services/seasonalHarvest');
const seasonalEvents = require('../data/seasonal-events');
const { badRequest, parseIntParam } = require('../middleware/queryParams');

const DAY_MS = 86400000;

// The archive read behind ?api_item_id= is bounded (issues #608/#621), the way
// the ranged history read is (issue #573): the window spans every shipped
// occurrence, from 2010 to 2027, and the hourly capture can hold a row per item
// per hour, so the whole retained archive would load on every request. The
// recent RANGE_HOURLY_DAYS keep every hourly row, guarded by RANGE_HOURLY_LIMIT
// (the capture's hourly worst case), and anything older answers one point per
// UTC day through liveArchive.getSeriesPerDay, itself capped at
// RETENTION_DAYS + 1. So the read costs at most
// RANGE_HOURLY_LIMIT + RETENTION_DAYS + 1 rows instead of one per hour since
// 2010. trackRecord consumes whatever rows it gets: every covered day stays
// covered, kind and stored ages are unchanged, and an unpriced row stays
// skipped, never 0.
function readArchiveWindow(db, itemId, { from, to }, now = Date.now()) {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  const hourlyFromMs = Math.max(fromMs, now - marketHistory.RANGE_HOURLY_DAYS * DAY_MS);
  // A window that fits the hourly span answers exactly as before, one guarded
  // read: the limit never truncates in practice.
  if (hourlyFromMs <= fromMs) {
    return liveArchive.getSeries(db, itemId, {
      from,
      to,
      limit: marketHistory.RANGE_HOURLY_LIMIT
    });
  }
  const hourlyFrom = new Date(hourlyFromMs).toISOString();
  // End the per-day half 1 ms before the hourly half starts, so a row on the
  // boundary is never served twice. When the whole window is older than the
  // hourly span the split instant is past its end: the per-day half stops at
  // the end (never reading rows beyond the requested window), and the hourly
  // half would be an empty from > to range, so it is skipped.
  const beforeHourly = new Date(Math.min(hourlyFromMs - 1, toMs)).toISOString();
  const perDay = liveArchive.getSeriesPerDay(db, itemId, { from, to: beforeHourly });
  if (hourlyFromMs > toMs) return perDay;
  return [
    ...perDay,
    ...liveArchive.getSeries(db, itemId, {
      from: hourlyFrom,
      to,
      limit: marketHistory.RANGE_HOURLY_LIMIT
    })
  ];
}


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
// GET /api/market/seasonal/harvest-status
//   The latest run's lifecycle: { status, failed_at, last_success }. `idle`
//   before any run, `running` while one runs, `done` when every listing
//   parsed, `partial` when at least one type yielded rows but another came
//   back empty and `error` for one that failed or crashed (a stored `running`
//   with no live run reads `error`). `failed_at` is the failed run's own stamp
//   (null when the process died mid-run and recorded none), and `last_success`
//   carries the last successful run's status, stamp and counters
//   ({ status, harvested_at, occurrences, event_types, empty_types,
//   rows_by_type }) or null - so status, stamp and counters never mix two
//   runs. Read-only over the harvest_meta store: it starts no refresh and no
//   wiki work.
//
// POST /api/market/seasonal/refresh
//   Harvests the event types' wiki listing pages into seasonal_occurrences
//   (schema 025) and answers the run's summary. It is the only write, and the
//   only path that starts wiki work here; an upstream failure answers 502 (504
//   on a timeout) through the shared handler and leaves the stored windows
//   untouched. A run where some types yield rows and others do not answers
//   `partial` with the empty types named, after upserting the rows it has and
//   stamping the harvest.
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

    await weirdgloop.getItemMapping();
    const item = weirdgloop.getItemIndexCached().byId.get(itemId.value);
    if (!item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const range = seasonalPatterns.archiveRange(eventTypes);
    const rows =
      range.from === null
        ? []
        : readArchiveWindow(getDatabase(), item.id, range);

    return res.json({
      ...base,
      item: { id: item.id, name: item.name },
      event_types: seasonalPatterns.trackRecord(eventTypes, rows, now)
    });
  } catch (error) {
    next(error);
  }
});

// Registered before any parameterised route (none yet), so a later
// '/:something' cannot capture it.
router.get('/harvest-status', (req, res) => {
  res.json(seasonalHarvest.getSeasonalRefreshStatus());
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
