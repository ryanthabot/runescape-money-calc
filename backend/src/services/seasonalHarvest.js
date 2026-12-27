// Harvests the wiki's event listings into seasonal_occurrences (Goal 9), so
// the seasonal calendar keeps rolling forward instead of ending with the last
// curated window. The shipped calendar (backend/src/data/seasonal-events.json)
// stays the curated baseline: a harvest only adds windows, and the read route
// merges the two (services/seasonalPatterns.js).
//
// Every request goes through services/wiki.js, so it takes a slot from the
// shared politeness budget with the identifying User-Agent, one page at a time.
// Every page is fetched and parsed before anything is written: a failure or a
// run where every listing has no dated rows leaves the store and the
// last-harvest stamp exactly as they were, while a run where only some listings
// are empty upserts the rest and answers 'partial'. Rows are upserted by (type,
// start, end) and never swept, and they land in the close's one transaction
// (#970): a crash partway leaves the previous run's rows and record together.
//
// Status and counters live in harvest_meta under seasonal_* keys.

const wiki = require('./wiki');
const seasonalPatterns = require('./seasonalPatterns');
const seasonalEvents = require('../data/seasonal-events');
const { getDatabase } = require('../models/database');

const EMPTY_TYPES_KEY = 'seasonal_empty_types';
const ROWS_BY_TYPE_KEY = 'seasonal_rows_by_type';
// The last success's own status (done or partial) and the latest failure's
// stamp. seasonal_status is the lifecycle of the latest run, so a failure
// overwrites it: the success's status is kept apart for last_success.
const LAST_SUCCESS_STATUS_KEY = 'seasonal_last_success_status';
const FAILED_AT_KEY = 'seasonal_failed_at';

// Halloween's and Easter's own listing pages are indexes of their year pages
// with no dates on them, so those two types take their window from the newest
// year page named for them in the Events page
// (https://runescape.wiki/w/Events): the page's {{Infobox Event}} release and
// end dates. The Events page is read once per refresh and each year page at
// most once.
const EVENTS_INDEX_TITLE = 'Events';
const HOLIDAY_EVENT_COLUMNS = {
  'halloween-event': 'Halloween',
  'easter-event': 'Easter'
};

let currentRun = null;

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function getMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function deleteMeta(db, key) {
  db.prepare('DELETE FROM harvest_meta WHERE key = ?').run(key);
}

// A JSON value in harvest_meta, or the fallback when it is missing or was
// written by something older or broken.
function getJsonMeta(db, key, fallback, isValid) {
  const raw = getMetaValue(db, key);
  if (!raw) return fallback;
  try {
    const value = JSON.parse(raw);
    return isValid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

// The lifecycle steps each write their keys in one transaction, the way the
// shared module closes its finish (#902): a crash partway through a step
// leaves the whole previous state, never half of the new one (#936).

// A new run owns the lifecycle from here: the previous failure's stamp is not
// this run's. The last success's figures stay untouched - the status read
// serves them only under last_success.
function beginSeasonalRun(db) {
  db.transaction(() => {
    setMeta(db, 'seasonal_status', 'running');
    deleteMeta(db, FAILED_AT_KEY);
  })();
}

// The run failed: record the error and its own stamp. The last success's
// figures stay under last_success.
function failSeasonalRun(db) {
  db.transaction(() => {
    setMeta(db, 'seasonal_status', 'error');
    setMeta(db, FAILED_AT_KEY, new Date().toISOString());
  })();
}

// The successful close: the run's rows (writeRows, when the caller stages
// some), its counters, its stamp, the per-type figures, the success's own
// status and the closing lifecycle commit together in one transaction. The
// meta statements were seven separate writes before #936, and until #970 the
// row upserts committed in their own transaction just before it: a crash
// partway left a stitched record - the stamp or fresh rows moved forward
// while the rest of the record still described the previous run, possibly
// 'done' for a run that was 'partial' or rows the recorded success never
// counted.
function closeSeasonalSuccess(
  db,
  { status, harvestedAt, occurrences, eventTypes, emptyTypes, rowsByType },
  writeRows
) {
  db.transaction(() => {
    if (writeRows) writeRows();
    setMeta(db, 'seasonal_occurrences', occurrences);
    setMeta(db, 'seasonal_event_types', eventTypes);
    setMeta(db, 'seasonal_last_harvest', harvestedAt);
    setMeta(db, EMPTY_TYPES_KEY, JSON.stringify(emptyTypes));
    setMeta(db, ROWS_BY_TYPE_KEY, JSON.stringify(rowsByType));
    setMeta(db, LAST_SUCCESS_STATUS_KEY, status);
    setMeta(db, 'seasonal_status', status);
  })();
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
  beginSeasonalRun(db);

  // Fetch and parse every page first. One request at a time: the loop awaits
  // each page, and the wiki client shares the process-wide budget.
  const staged = new Map();

  // The holiday types have no dated rows on their own listing pages: the
  // Events index names their newest year page, and that page's Infobox Event
  // gives the window. An unreadable index leaves them without rows for this
  // run, exactly as an undated listing did before.
  const holidayTypes = seasonalEvents.event_types.filter((type) => HOLIDAY_EVENT_COLUMNS[type.id]);
  const yearPages = new Map();
  if (holidayTypes.length > 0) {
    let index = null;
    try {
      index = await wiki.fetchRawPage(EVENTS_INDEX_TITLE);
    } catch {
      index = null;
    }
    if (index) {
      for (const type of holidayTypes) {
        const title = seasonalPatterns.newestYearPage(index, HOLIDAY_EVENT_COLUMNS[type.id]);
        if (title) yearPages.set(type.id, title);
      }
    }
  }

  for (const type of seasonalEvents.event_types) {
    let occurrences;
    if (HOLIDAY_EVENT_COLUMNS[type.id]) {
      const title = yearPages.get(type.id);
      if (!title) continue;
      const wikitext = await wiki.fetchRawPage(title);
      const window = seasonalPatterns.parseInfoboxEvent(wikitext);
      occurrences = window
        ? [
            {
              announcement: null,
              start: window.start,
              end: window.end,
              notes: '',
              wiki_url: seasonalPatterns.wikiPageUrl(title)
            }
          ]
        : [];
    } else {
      const wikitext = await wiki.fetchRawPage(titleFromWikiUrl(type.wiki_url));
      occurrences = seasonalPatterns.parseEventTable(wikitext);
    }
    for (const occurrence of occurrences) {
      staged.set(`${type.id}|${occurrence.start}|${occurrence.end}`, {
        event_type_id: type.id,
        announcement: occurrence.announcement,
        start: occurrence.start,
        end: occurrence.end,
        notes: occurrence.notes,
        wiki_url: occurrence.wiki_url || null
      });
    }
  }

  // Every page has been fetched and parsed. A listing with no dated rows is
  // not a successful empty harvest: the page shape changed or the body was
  // unreadable. The rule holds per listing, so a type that came back empty is
  // named in empty_types and keeps its stored windows; only a run where every
  // type is empty goes down the error path instead of stamping a fresh access
  // date over stale windows.
  if (staged.size === 0) {
    throw Object.assign(new Error('Seasonal event listings contained no dated rows'), {
      status: 502
    });
  }

  const rowsByType = {};
  for (const type of seasonalEvents.event_types) rowsByType[type.id] = 0;
  for (const row of staged.values()) rowsByType[row.event_type_id] += 1;
  const emptyTypes = seasonalEvents.event_types
    .filter((type) => rowsByType[type.id] === 0)
    .map((type) => type.id);
  const harvestedTypeCount = seasonalEvents.event_types.length - emptyTypes.length;
  const status = emptyTypes.length === 0 ? 'done' : 'partial';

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
  // One commit for the rows and the record (#970): a crash partway rolls both
  // back, never the new run's rows beside the previous run's stamp, counters
  // and status.
  closeSeasonalSuccess(
    db,
    {
      status,
      harvestedAt,
      occurrences: staged.size,
      eventTypes: harvestedTypeCount,
      emptyTypes,
      rowsByType
    },
    () => {
      for (const row of staged.values()) upsert.run({ ...row, harvested_at: harvestedAt });
    }
  );

  return {
    status,
    event_types: harvestedTypeCount,
    occurrences: staged.size,
    empty_types: emptyTypes,
    rows_by_type: rowsByType,
    harvested_at: harvestedAt
  };
}

// Kicks (or joins) the single in-flight refresh. Unlike the background
// harvests this rejects: the route reports a real failure as 502/504.
function runSeasonalRefresh() {
  if (currentRun) return currentRun;
  currentRun = performRefresh()
    .catch((error) => {
      try {
        failSeasonalRun(getDatabase());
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

// The last successful run's figures, in one explicitly named record: its
// stamp and counters describe that run, never a later failed one. A database
// from before the success status was stored apart infers it from the counters
// (a partial run is exactly one with an empty type).
function readLastSuccess(db) {
  const harvestedAt = getMetaValue(db, 'seasonal_last_harvest');
  if (!harvestedAt) return null;
  const emptyTypes = getJsonMeta(db, EMPTY_TYPES_KEY, [], Array.isArray);
  const storedStatus = getMetaValue(db, LAST_SUCCESS_STATUS_KEY);
  return {
    status:
      storedStatus === 'done' || storedStatus === 'partial'
        ? storedStatus
        : emptyTypes.length > 0
          ? 'partial'
          : 'done',
    harvested_at: harvestedAt,
    occurrences: Number(getMetaValue(db, 'seasonal_occurrences')) || 0,
    event_types: Number(getMetaValue(db, 'seasonal_event_types')) || 0,
    empty_types: emptyTypes,
    rows_by_type: getJsonMeta(
      db,
      ROWS_BY_TYPE_KEY,
      {},
      (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
    )
  };
}

// The latest run's lifecycle only: status and, for a failure, its own stamp.
// The last success is served beside it, so no figure is ever read as the
// failed or running run's own.
function getSeasonalRefreshStatus() {
  const db = getDatabase();
  let status = getMetaValue(db, 'seasonal_status') || 'idle';
  // A stored 'running' with no live in-process run means the process died
  // mid-harvest: report the error it is. Nothing recorded a failure time then,
  // so failed_at stays null.
  if (status === 'running' && !currentRun) status = 'error';
  if (currentRun) status = 'running';
  return {
    status,
    failed_at: status === 'error' ? getMetaValue(db, FAILED_AT_KEY) || null : null,
    last_success: readLastSuccess(db)
  };
}

module.exports = {
  runSeasonalRefresh,
  isRunning,
  beginSeasonalRun,
  failSeasonalRun,
  closeSeasonalSuccess,
  readStoredOccurrences,
  getLastHarvest,
  getSeasonalRefreshStatus,
  titleFromWikiUrl
};
