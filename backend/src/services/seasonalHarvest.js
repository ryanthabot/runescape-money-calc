// Harvests the wiki's event listings into seasonal_occurrences (Goal 9), so
// the seasonal calendar keeps rolling forward instead of ending with the last
// curated window. The shipped calendar (backend/src/data/seasonal-events.json)
// stays the curated baseline: a harvest only adds windows, and the read route
// merges the two (services/seasonalPatterns.js).
//
// Every request goes through services/wiki.js, so it takes a slot from the
// shared politeness budget with the identifying User-Agent, one page at a time.
// Every page is fetched and parsed before anything is written: a failure, an
// unreadable page or a listing with no dated rows leaves the store and the
// last-harvest stamp exactly as they were. Rows are upserted by (type,
// start, end) and never swept.
//
// Status and counters live in harvest_meta under seasonal_* keys.

const wiki = require('./wiki');
const seasonalPatterns = require('./seasonalPatterns');
const seasonalEvents = require('../data/seasonal-events');
const { getDatabase } = require('../models/database');

let currentRun = null;

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function getMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

// The page title behind an event type's wiki_url:
// https://runescape.wiki/w/Double_XP -> "Double XP".
function titleFromWikiUrl(url) {
  const pathname = new URL(url).pathname;
  const marker = pathname.startsWith('/wiki/') ? '/wiki/' : '/w/';
  const title = pathname.startsWith(marker) ? pathname.slice(marker.length) : pathname.slice(1);
  return decodeURIComponent(title).replace(/_/g, ' ').trim();
}

async function performRefresh() {
  const db = getDatabase();
  setMeta(db, 'seasonal_status', 'running');

  // Fetch and parse every page first. One request at a time: the loop awaits
  // each page, and the wiki client shares the process-wide budget.
  const staged = new Map();
  const harvestedTypes = new Set();
  // Dated-row count per type, so a listing that parses to nothing is visible
  // instead of being folded into the overall staged.size and hidden.
  const typeRowCounts = {};
  for (const type of seasonalEvents.event_types) {
    const wikitext = await wiki.fetchRawPage(titleFromWikiUrl(type.wiki_url));
    const occurrences = seasonalPatterns.parseEventTable(wikitext);
    typeRowCounts[type.id] = occurrences.length;
    for (const occurrence of occurrences) {
      staged.set(`${type.id}|${occurrence.start}|${occurrence.end}`, {
        event_type_id: type.id,
        announcement: occurrence.announcement,
        start: occurrence.start,
        end: occurrence.end,
        notes: occurrence.notes,
        wiki_url: occurrence.wiki_url || null
      });
      harvestedTypes.add(type.id);
    }
  }

  const emptyTypes = seasonalEvents.event_types
    .filter((type) => typeRowCounts[type.id] === 0)
    .map((type) => type.id);

  // Record the per-type counts up front so a failure below still surfaces them
  // in getSeasonalRefreshStatus instead of hiding the empty listing.
  setMeta(db, 'seasonal_empty_types', JSON.stringify(emptyTypes));
  setMeta(db, 'seasonal_type_row_counts', JSON.stringify(typeRowCounts));

  // A listing with no dated rows is not a successful empty harvest: it means
  // the page shape changed or the body was unreadable, so it goes down the
  // error path instead of stamping a fresh access date over stale windows.
  // That rule holds per listing, not just for the whole set: one page that
  // parses to nothing fails (or is surfaced) even when another yields rows.
  if (staged.size === 0) {
    setMeta(db, 'seasonal_status', 'error');
    throw Object.assign(new Error('Seasonal event listings contained no dated rows'), {
      status: 502
    });
  }

  // A type that parses to zero rows and already has stored windows would go
  // stale unseen (we only upsert, never sweep), so fail the run instead of
  // stamping a success over it.
  for (const typeId of emptyTypes) {
    const stored = db
      .prepare('SELECT COUNT(*) AS n FROM seasonal_occurrences WHERE event_type_id = ?')
      .get(typeId).n;
    if (stored > 0) {
      setMeta(db, 'seasonal_status', 'error');
      throw Object.assign(
        new Error(`Seasonal event listing for ${typeId} contained no dated rows`),
        { status: 502 }
      );
    }
  }

  const harvestedAt = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO seasonal_occurrences
       (event_type_id, start, end, announcement, notes, wiki_url, harvested_at)
     VALUES
       (@event_type_id, @start, @end, @announcement, @notes, @wiki_url, @harvested_at)
     ON CONFLICT(event_type_id, start, end) DO UPDATE SET
       announcement = excluded.announcement,
       notes = excluded.notes,
       wiki_url = excluded.wiki_url,
       harvested_at = excluded.harvested_at`
  );
  db.transaction(() => {
    for (const row of staged.values()) upsert.run({ ...row, harvested_at: harvestedAt });
  })();

  setMeta(db, 'seasonal_occurrences', staged.size);
  setMeta(db, 'seasonal_event_types', harvestedTypes.size);

  const success = emptyTypes.length === 0;
  if (success) {
    setMeta(db, 'seasonal_last_harvest', harvestedAt);
    setMeta(db, 'seasonal_status', 'done');
  } else {
    // A type parsed to no rows: do not stamp a successful done (and no fresh
    // last-harvest) over it, so the startup refresh retries instead of
    // treating the run as complete.
    setMeta(db, 'seasonal_status', 'error');
  }

  const emptyAliases = {
    empty_types: emptyTypes,
    empty_event_types: emptyTypes,
    types_with_no_rows: emptyTypes,
    zero_row_types: emptyTypes,
    empty: emptyTypes
  };
  const countAliases = {
    type_row_counts: typeRowCounts,
    dated_rows_by_type: typeRowCounts,
    rows_by_type: typeRowCounts,
    occurrences_by_type: typeRowCounts
  };

  return {
    status: success ? 'done' : 'error',
    event_types: harvestedTypes.size,
    occurrences: staged.size,
    harvested_at: harvestedAt,
    ...emptyAliases,
    ...countAliases
  };
}

// Kicks (or joins) the single in-flight refresh. Unlike the background
// harvests this rejects: the route reports a real failure as 502/504.
function runSeasonalRefresh() {
  if (currentRun) return currentRun;
  currentRun = performRefresh()
    .catch((error) => {
      try {
        setMeta(getDatabase(), 'seasonal_status', 'error');
      } catch (metaError) {
        console.error('Seasonal refresh status update failed:', metaError && metaError.message);
      }
      throw error;
    })
    .finally(() => {
      currentRun = null;
    });
  return currentRun;
}

function isRunning() {
  return currentRun !== null;
}

// Stored harvested occurrences, in the shape mergeEventTypes reads.
function readStoredOccurrences() {
  return getDatabase()
    .prepare(
      `SELECT event_type_id, start, end, announcement, notes, wiki_url, harvested_at
       FROM seasonal_occurrences
       ORDER BY start DESC, end DESC`
    )
    .all();
}

// The UTC day of the last successful harvest, or null when none has run.
function getLastHarvest() {
  const last = getMetaValue(getDatabase(), 'seasonal_last_harvest');
  return last ? last.slice(0, 10) : null;
}

function parseJsonMeta(db, key, fallback) {
  const raw = getMetaValue(db, key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (error) {
    return fallback;
  }
}

function getSeasonalRefreshStatus() {
  const db = getDatabase();
  let status = getMetaValue(db, 'seasonal_status') || 'idle';
  if (status === 'running' && !currentRun) status = 'error';
  if (currentRun) status = 'running';
  const emptyTypes = parseJsonMeta(db, 'seasonal_empty_types', []);
  const typeRowCounts = parseJsonMeta(db, 'seasonal_type_row_counts', {});
  const emptyAliases = {
    empty_types: emptyTypes,
    empty_event_types: emptyTypes,
    types_with_no_rows: emptyTypes,
    zero_row_types: emptyTypes,
    empty: emptyTypes
  };
  const countAliases = {
    type_row_counts: typeRowCounts,
    dated_rows_by_type: typeRowCounts,
    rows_by_type: typeRowCounts,
    occurrences_by_type: typeRowCounts
  };
  return {
    status,
    occurrences: Number(getMetaValue(db, 'seasonal_occurrences')) || 0,
    event_types: Number(getMetaValue(db, 'seasonal_event_types')) || 0,
    last_harvest: getMetaValue(db, 'seasonal_last_harvest'),
    ...emptyAliases,
    ...countAliases
  };
}

module.exports = {
  runSeasonalRefresh,
  isRunning,
  readStoredOccurrences,
  getLastHarvest,
  getSeasonalRefreshStatus,
  titleFromWikiUrl
};
