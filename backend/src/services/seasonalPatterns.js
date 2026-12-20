const { archivePrice } = require('./marketHistory');

// Seasonal patterns (Vision Goal 9): the Double XP and holiday event calendar as
// static game data, and one item's track record around each event window from
// the app's own live-price archive. Pure by design - no database, no HTTP: the
// route hands in archive rows and the data file, tests hand in fixtures. The
// archive is hourly and change-only (services/liveArchive.js), so an occurrence
// outside its coverage is reported as unobserved, never as a 0 move.
//
// The track record is a measurement, not a tip: every figure names its kind and
// age, too few observations say so, and a pattern whose hold rate falls under
// HOLD_RATE is labelled `broken` and never recommended.

const DAY_MS = 86400000;

// The window measured around each occurrence, in days either side.
const PRE_WINDOW_DAYS = 7;
const POST_WINDOW_DAYS = 7;

// A pattern needs at least this many observed occurrences to be labelled at
// all; below it the answer is `insufficient_history`.
const MIN_OBSERVATIONS = 3;

// The share of observed occurrences whose during-window move was positive that
// a pattern must keep to stay `holding`. At the constant exactly it holds;
// under it the pattern is `broken`.
const HOLD_RATE = 0.6;

const HOLDING = 'holding';
const BROKEN = 'broken';
const INSUFFICIENT_HISTORY = 'insufficient_history';

// Why an occurrence carries no figures: outside the archive's coverage, or a
// window boundary the archive cannot price. Both are labels, never a 0.
const UNOBSERVED_OUTSIDE = 'outside archive coverage';
const UNOBSERVED_NO_PRICE = 'no stored price at a window boundary';

const MEAN_KIND = 'mean over observed occurrences';

const FIGURE_KINDS = {
  pre_window_run_up: `derived: archive midpoint price ${PRE_WINDOW_DAYS} days before start vs at start`,
  during_window_move: 'derived: archive midpoint price at start vs last in the event window',
  post_window_drift: `derived: archive midpoint price last in the event window vs last in the ${POST_WINDOW_DAYS} days after`
};

const FIGURE_KEYS = ['pre_window_run_up', 'during_window_move', 'post_window_drift'];

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isUtcDay(value) {
  if (typeof value !== 'string' || !DAY_PATTERN.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function dayMs(day) {
  return Date.parse(`${day}T00:00:00Z`);
}

// The first instant after the occurrence's last day.
function endExclusiveMs(occurrence) {
  return dayMs(occurrence.end) + DAY_MS;
}

function isHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\/\S+$/.test(value);
}

function round(value, digits = 6) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function ageOf(at, now) {
  const ms = Date.parse(at);
  return {
    at,
    age_seconds: Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null
  };
}

// Shape problems of the shipped data file, as named strings (empty when valid).
// Called by the data test only - never at startup - so a malformed entry fails
// tests instead of the app.
function validateEvents(data) {
  const problems = [];
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return ['seasonal events must be an object'];
  }
  if (typeof data.attribution !== 'string' || data.attribution.trim() === '') {
    problems.push('attribution must be a non-empty string');
  }
  if (!isHttpUrl(data.source_url)) {
    problems.push('source_url must be an http(s) URL');
  }
  if (!isUtcDay(data.accessed)) {
    problems.push('accessed must be a UTC day (YYYY-MM-DD)');
  }
  if (!Array.isArray(data.event_types) || data.event_types.length === 0) {
    problems.push('event_types must be a non-empty array');
    return problems;
  }

  const seenIds = new Set();
  data.event_types.forEach((type, typeIndex) => {
    const where = type && typeof type.id === 'string' ? type.id : `event_types[${typeIndex}]`;
    if (type === null || typeof type !== 'object' || Array.isArray(type)) {
      problems.push(`${where}: must be an object`);
      return;
    }
    if (typeof type.id !== 'string' || !ID_PATTERN.test(type.id)) {
      problems.push(`${where}: id must be a lower-case slug`);
    } else if (seenIds.has(type.id)) {
      problems.push(`${where}: duplicate event type id`);
    } else {
      seenIds.add(type.id);
    }
    if (typeof type.name !== 'string' || type.name.trim() === '') {
      problems.push(`${where}: name must be a non-empty string`);
    }
    if (!isHttpUrl(type.wiki_url)) {
      problems.push(`${where}: wiki_url must be an http(s) URL`);
    }
    if (!Array.isArray(type.occurrences) || type.occurrences.length === 0) {
      problems.push(`${where}: occurrences must be a non-empty array`);
      return;
    }
    const seenWindows = new Set();
    type.occurrences.forEach((occurrence, index) => {
      const at = `${where} occurrence ${index}`;
      if (occurrence === null || typeof occurrence !== 'object' || Array.isArray(occurrence)) {
        problems.push(`${at}: must be an object`);
        return;
      }
      if (occurrence.announcement !== null && !isUtcDay(occurrence.announcement)) {
        problems.push(`${at}: announcement must be null or a UTC day (YYYY-MM-DD)`);
      }
      if (!isUtcDay(occurrence.start)) {
        problems.push(`${at}: start must be a UTC day (YYYY-MM-DD)`);
      }
      if (!isUtcDay(occurrence.end)) {
        problems.push(`${at}: end must be a UTC day (YYYY-MM-DD)`);
      }
      if (isUtcDay(occurrence.start) && isUtcDay(occurrence.end) && occurrence.start > occurrence.end) {
        problems.push(`${at}: start must not be after end`);
      }
      if (typeof occurrence.notes !== 'string') {
        problems.push(`${at}: notes must be a string`);
      }
      if (occurrence.wiki_url !== undefined && !isHttpUrl(occurrence.wiki_url)) {
        problems.push(`${at}: wiki_url must be an http(s) URL when present`);
      }
      const key = `${occurrence.start}|${occurrence.end}`;
      if (seenWindows.has(key)) {
        problems.push(`${at}: duplicate window ${occurrence.start}..${occurrence.end}`);
      } else {
        seenWindows.add(key);
      }
    });
  });

  return problems;
}

function calendarEntry(type, occurrence, now) {
  const startMs = dayMs(occurrence.start);
  const endMs = endExclusiveMs(occurrence);
  const current = startMs <= now && now < endMs;
  const entry = {
    type_id: type.id,
    type_name: type.name,
    type_wiki_url: type.wiki_url,
    wiki_url: occurrence.wiki_url || type.wiki_url,
    announcement: occurrence.announcement === undefined ? null : occurrence.announcement,
    start: occurrence.start,
    end: occurrence.end,
    notes: occurrence.notes,
    status: current ? 'current' : 'upcoming'
  };
  entry[current ? 'ends_in_seconds' : 'starts_in_seconds'] = current
    ? Math.max(0, Math.round((endMs - now) / 1000))
    : Math.max(0, Math.round((startMs - now) / 1000));
  return entry;
}

// The calendar view from the data file alone: what is running now and what
// starts next, each with its wiki link. Works before any history exists.
function listCalendar(eventTypes, now = Date.now()) {
  const current = [];
  const upcoming = [];
  for (const type of eventTypes) {
    for (const occurrence of type.occurrences) {
      const startMs = dayMs(occurrence.start);
      const endMs = endExclusiveMs(occurrence);
      if (startMs <= now && now < endMs) {
        current.push(calendarEntry(type, occurrence, now));
      } else if (startMs > now) {
        upcoming.push(calendarEntry(type, occurrence, now));
      }
    }
  }
  const byStart = (a, b) => a.start.localeCompare(b.start) || a.type_id.localeCompare(b.type_id);
  current.sort(byStart);
  upcoming.sort(byStart);
  return { current, upcoming };
}

// The archive window the track record reads: the oldest occurrence's window
// start to the newest occurrence's post-window end. Both are UTC ISO instants,
// or null when the calendar is empty.
function archiveRange(eventTypes) {
  let first = null;
  let last = null;
  for (const type of eventTypes) {
    for (const occurrence of type.occurrences) {
      const start = dayMs(occurrence.start) - PRE_WINDOW_DAYS * DAY_MS;
      const end = endExclusiveMs(occurrence) + POST_WINDOW_DAYS * DAY_MS;
      if (first === null || start < first) first = start;
      if (last === null || end > last) last = end;
    }
  }
  if (first === null) return { from: null, to: null };
  return { from: new Date(first).toISOString(), to: new Date(last).toISOString() };
}

// The last priced row at or before an instant (rows ascending). Null when the
// archive has nothing that early.
function rowAtOrBefore(rows, ms) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].ms <= ms) return rows[i];
  }
  return null;
}

function figure(value, kind, at, now) {
  return { value: round(value), kind, age: ageOf(at, now) };
}

function unobservedOccurrence(type, occurrence, reason) {
  return {
    start: occurrence.start,
    end: occurrence.end,
    announcement: occurrence.announcement === undefined ? null : occurrence.announcement,
    notes: occurrence.notes,
    wiki_url: occurrence.wiki_url || type.wiki_url,
    observed: false,
    reason,
    held: null,
    figures: null
  };
}

// One occurrence against one item's archive rows: observed only when the
// archive spans the whole [start - PRE, end + POST] window, so a partial
// window never reports a figure from half the data.
function evaluateOccurrence(type, occurrence, rows, now) {
  const preStart = dayMs(occurrence.start) - PRE_WINDOW_DAYS * DAY_MS;
  const start = dayMs(occurrence.start);
  const end = endExclusiveMs(occurrence) - 1;
  const postEnd = endExclusiveMs(occurrence) + POST_WINDOW_DAYS * DAY_MS;

  if (rows.length === 0 || rows[0].ms > preStart || rows[rows.length - 1].ms < postEnd) {
    return unobservedOccurrence(type, occurrence, UNOBSERVED_OUTSIDE);
  }

  const pre = rowAtOrBefore(rows, preStart);
  const atStart = rowAtOrBefore(rows, start);
  const atEnd = rowAtOrBefore(rows, end);
  const post = rowAtOrBefore(rows, postEnd);
  if (!pre || !atStart || !atEnd || !post || !(pre.price > 0) || !(atStart.price > 0) || !(atEnd.price > 0)) {
    return unobservedOccurrence(type, occurrence, UNOBSERVED_NO_PRICE);
  }

  const during = (atEnd.price - atStart.price) / atStart.price;
  return {
    start: occurrence.start,
    end: occurrence.end,
    announcement: occurrence.announcement === undefined ? null : occurrence.announcement,
    notes: occurrence.notes,
    wiki_url: occurrence.wiki_url || type.wiki_url,
    observed: true,
    reason: null,
    held: during > 0,
    figures: {
      pre_window_run_up: figure(
        (atStart.price - pre.price) / pre.price,
        FIGURE_KINDS.pre_window_run_up,
        atStart.at,
        now
      ),
      during_window_move: figure(
        during,
        FIGURE_KINDS.during_window_move,
        atEnd.at,
        now
      ),
      post_window_drift: figure(
        (post.price - atEnd.price) / atEnd.price,
        FIGURE_KINDS.post_window_drift,
        post.at,
        now
      )
    }
  };
}

function meanFigures(observed) {
  const means = {};
  for (const key of FIGURE_KEYS) {
    if (observed.length === 0) {
      means[key] = { value: null, kind: MEAN_KIND, observations: 0 };
      continue;
    }
    const sum = observed.reduce((total, occurrence) => total + occurrence.figures[key].value, 0);
    means[key] = {
      value: round(sum / observed.length),
      kind: MEAN_KIND,
      observations: observed.length
    };
  }
  return means;
}

// The per-event-type track record for one item. A type is labelled only once it
// has MIN_OBSERVATIONS observed occurrences: `holding` at or above HOLD_RATE,
// `broken` below it, and `broken` is never recommended.
function trackRecord(eventTypes, archiveRows, now = Date.now()) {
  const rows = [];
  for (const row of archiveRows || []) {
    const ms = Date.parse(row.capturedAt);
    const price = archivePrice(row);
    if (!Number.isFinite(ms) || price === null || !(price > 0)) continue;
    rows.push({ ms, at: row.capturedAt, price });
  }
  rows.sort((a, b) => a.ms - b.ms);

  return eventTypes.map((type) => {
    const occurrences = type.occurrences.map((occurrence) =>
      evaluateOccurrence(type, occurrence, rows, now)
    );
    const observed = occurrences.filter((occurrence) => occurrence.observed);
    const held = observed.filter((occurrence) => occurrence.held).length;
    const holdRate = observed.length === 0 ? null : held / observed.length;
    let label = INSUFFICIENT_HISTORY;
    if (observed.length >= MIN_OBSERVATIONS) {
      label = holdRate >= HOLD_RATE ? HOLDING : BROKEN;
    }
    return {
      id: type.id,
      name: type.name,
      wiki_url: type.wiki_url,
      label,
      recommended: label === HOLDING,
      hold_rate: round(holdRate, 4),
      hold_rate_threshold: HOLD_RATE,
      min_observations: MIN_OBSERVATIONS,
      observed_count: observed.length,
      held_count: held,
      means: meanFigures(observed),
      occurrences
    };
  });
}

module.exports = {
  PRE_WINDOW_DAYS,
  POST_WINDOW_DAYS,
  MIN_OBSERVATIONS,
  HOLD_RATE,
  HOLDING,
  BROKEN,
  INSUFFICIENT_HISTORY,
  UNOBSERVED_OUTSIDE,
  UNOBSERVED_NO_PRICE,
  MEAN_KIND,
  FIGURE_KINDS,
  validateEvents,
  listCalendar,
  archiveRange,
  trackRecord
};
