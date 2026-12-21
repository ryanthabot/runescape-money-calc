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
// start, end) and never swept.
//
// Status and counters live in harvest_meta under seasonal_* keys.

const wiki = require('./wiki');
const seasonalPatterns = require('./seasonalPatterns');
const seasonalEvents = require('../data/seasonal-events');
const { getDatabase } = require('../models/database');

const EMPTY_TYPES_KEY = 'seasonal_empty_types';
const ROWS_BY_TYPE_KEY = 'seasonal_rows_by_type';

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
  // The per-type figures describe one run: clear the last run's so a running
  // or failed run never shows them as its own.
  setMeta(db, EMPTY_TYPES_KEY, '[]');
  setMeta(db, ROWS_BY_TYPE_KEY, '{}');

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
  db.transaction(() => {
    for (const row of staged.values()) upsert.run({ ...row, harvested_at: harvestedAt });
  })();

  setMeta(db, 'seasonal_occurrences', staged.size);
  setMeta(db, 'seasonal_event_types', harvestedTypeCount);
  setMeta(db, 'seasonal_last_harvest', harvestedAt);
  setMeta(db, EMPTY_TYPES_KEY, JSON.stringify(emptyTypes));
  setMeta(db, ROWS_BY_TYPE_KEY, JSON.stringify(rowsByType));
  setMeta(db, 'seasonal_status', status);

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

function getSeasonalRefreshStatus() {
  const db = getDatabase();
  let status = getMetaValue(db, 'seasonal_status') || 'idle';
  if (status === 'running' && !currentRun) status = 'error';
  if (currentRun) status = 'running';
  return {
    status,
    occurrences: Number(getMetaValue(db, 'seasonal_occurrences')) || 0,
    event_types: Number(getMetaValue(db, 'seasonal_event_types')) || 0,
    last_harvest: getMetaValue(db, 'seasonal_last_harvest'),
    empty_types: getJsonMeta(db, EMPTY_TYPES_KEY, [], Array.isArray),
    rows_by_type: getJsonMeta(
      db,
      ROWS_BY_TYPE_KEY,
      {},
      (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
    )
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
