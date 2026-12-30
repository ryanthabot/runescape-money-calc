const { archivePrice } = require('./marketHistory');
// The template stripper is a standalone pure module (services/stripTemplates.js):
// it must not come from wiki.js, which is the upstream client this pure service
// may not import.
const { stripTemplates } = require('./stripTemplates');
// The comment/ref stripper, the link-to-text pass and the linear markup passes
// live beside it in services/stripMarkup.js, shared with wiki.js's
// stripWikitext; the regex chains these replace rescanned the whole remainder
// per unclosed `<!--`, `<ref`, `[[`, `[http://` or `<tag` start (#967,
// #1015).
const {
  stripCommentsAndRefs,
  linksToText,
  firstLinkTarget,
  stripExternalLinks,
  stripHtmlTags
} = require('./stripMarkup');
// The one string ordering for machine-read sorts (#1002): code-unit order,
// never localeCompare, whose answer moves with the machine's locale and ICU
// build.
const { compareCodeUnits } = require('./compareCodeUnits');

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

// Why an occurrence carries no figures: outside the archive's coverage. A
// label, never a 0.
const UNOBSERVED_OUTSIDE = 'outside archive coverage';

const MEAN_KIND = 'mean over observed occurrences';

const FIGURE_KINDS = {
  pre_window_run_up: `derived: archive midpoint price ${PRE_WINDOW_DAYS} days before start vs at start`,
  during_window_move: 'derived: archive midpoint price at start vs last in the event window',
  post_window_drift: `derived: archive midpoint price last in the event window vs last in the ${POST_WINDOW_DAYS} days after`
};

const FIGURE_KEYS = ['pre_window_run_up', 'during_window_move', 'post_window_drift'];

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// The longest notes text kept from a harvested row: the wiki's notes cells can
// hold a whole paragraph, and the calendar only needs the short reason.
const MAX_HARVESTED_NOTES = 500;

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december'
];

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
  const byStart = (a, b) => compareCodeUnits(a.start, b.start) || compareCodeUnits(a.type_id, b.type_id);
  current.sort(byStart);
  upcoming.sort(byStart);
  return { current, upcoming };
}

// --- Harvesting the wiki's event listings -----------------------------------
//
// The shipped file is the curated calendar; the harvest keeps it rolling by
// reading the dated tables on each event type's own wiki page (the Double XP
// Events table, the Christmas event table), and for Halloween and Easter -
// whose listing pages carry no dates - the newest year page named in the
// Events index, reading its Infobox Event dates. Everything below is pure text
// handling: the harvest service does the fetching and the database.

function monthNumber(name) {
  if (!name) return null;
  const lowered = String(name).toLowerCase().replace(/\.$/, '');
  if (lowered.length < 3) return null;
  const key = lowered.slice(0, 3);
  const index = MONTH_NAMES.findIndex((month) => month.startsWith(key));
  return index < 0 ? null : index + 1;
}

// A real UTC calendar day as YYYY-MM-DD, or null (2026-02-30 is not a day).
function utcDay(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

// Wiki links and comments/refs are stripped by services/stripMarkup.js
// (imported above): linksToText turns "[[8 December]]" into its display text
// so "[[8 December]] [[2026]]" reads as one date and "[[8 December|8 Dec]]"
// still names a month, and stripCommentsAndRefs drops HTML comments and ref
// citations with their contents — an unclosed ref runs to the end of the
// text, and what follows a stray closer is the cell's own text again.

// Every valid date in a cell, in the order it appears. Both the day-first
// ("8 December 2026") and month-first ("December 8, 2026") spellings are read;
// a time of day is ignored because seasonal windows are analysed by day.
function datesInText(text) {
  const plain = linksToText(stripCommentsAndRefs(text));
  const found = [];
  const patterns = [
    { re: /(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})/g, parts: (m) => [m[3], m[2], m[1]] },
    { re: /([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/g, parts: (m) => [m[3], m[1], m[2]] }
  ];
  for (const { re, parts } of patterns) {
    let match;
    while ((match = re.exec(plain)) !== null) {
      const [year, month, day] = parts(match);
      const monthIndex = monthNumber(month);
      const value = monthIndex === null ? null : utcDay(Number(year), monthIndex, Number(day));
      if (value) found.push({ index: match.index, value });
    }
  }
  found.sort((a, b) => a.index - b.index);
  const seen = new Set();
  return found
    .filter((entry) => {
      if (seen.has(entry.value)) return false;
      seen.add(entry.value);
      return true;
    })
    .map((entry) => entry.value);
}

// The first wiki link in a row that is not a date part or a media/category
// link: the event page the occurrence belongs to ("2026 Christmas event").
// Comments and refs are stripped first, so a link cited as a source inside
// <ref>[[Some source]]</ref> never stands in for the event page. The link
// walk is linear (firstLinkTarget): the regex it replaces admitted '[' in its
// target class, so an unclosed `[[` run made every start consume the whole
// remainder before failing (#1015).
function eventLinkIn(text) {
  const stripped = stripCommentsAndRefs(text);
  return firstLinkTarget(stripped, (target) => {
    if (/^\d{1,2}\s+[A-Za-z]+$/.test(target)) return false; // [[8 December]]
    if (/^\d{4}$/.test(target)) return false; // [[2026]]
    if (/^(file|image|category|template|special|media):/i.test(target)) return false;
    return true;
  });
}

function wikiPageUrl(title) {
  // The app's one canonical pageUrl form (services/wiki.js pageUrl): each
  // path segment encodeURIComponent-encoded - spaces as %20, never the wiki's
  // underscore spelling - so a stored link renders the same way the shipped
  // calendar's links do, and the offline link check accepts both.
  const path = String(title)
    .trim()
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
    .replace(/%3A/g, ':');
  return `https://runescape.wiki/w/${path}`;
}

// Short plain text for a notes cell (references, templates and markup
// dropped), capped so a whole paragraph never lands in the store. Templates
// go in one pass over a stack (stripTemplates.js): the one-level-per-pass
// do/while this replaces was quadratic in nesting depth x length, so one
// deeply nested cell could stall the harvest (#930).
function plainText(text) {
  if (!text) return '';
  let value = stripCommentsAndRefs(text);
  value = stripTemplates(value);
  value = linksToText(value);
  value = stripExternalLinks(value);
  value = value.replace(/<br\s*\/?>/gi, ' ');
  value = value.replace(/''+/g, '');
  value = stripHtmlTags(value);
  value = value.replace(/\s+/g, ' ').trim();
  if (value.length <= MAX_HARVESTED_NOTES) return value;
  return `${value.slice(0, MAX_HARVESTED_NOTES - 1)}…`;
}

// Split a wikitable into data rows of cells. Nested tables stay inside the
// outer row's last cell and are not read as rows of their own; header lines
// ("! ...") are skipped.
function tableRows(wikitext) {
  const rows = [];
  let depth = 0;
  let row = null;
  const flush = () => {
    if (row && row.some((cell) => cell.trim() !== '')) rows.push(row);
    row = null;
  };
  for (const line of String(wikitext).split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('{|')) {
      depth += 1;
      continue;
    }
    if (trimmed.startsWith('|}')) {
      if (depth === 1) flush();
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 1) continue;
    if (trimmed.startsWith('|-')) {
      flush();
      continue;
    }
    if (trimmed.startsWith('!')) continue;
    if (trimmed.startsWith('|')) {
      if (!row) row = [];
      for (const cell of trimmed.slice(1).split('||')) row.push(cell.trim());
      continue;
    }
    // A continuation line (the rest of a multi-line cell).
    if (row && row.length) row[row.length - 1] += `\n${trimmed}`;
  }
  flush();
  return rows;
}

// Occurrences from one event listing page, in the shipped file's shape:
// { announcement, start, end, notes, wiki_url? }. A row needs a start and an
// end date in its window cells. The window is the leading run of dated cells -
// from the row's first dated cell, stopping at the first cell without a date -
// cut to the listing's shape (a Double XP row's announcement, start and end; a
// holiday row's start and end), so a later dated cell (a note) is never read
// as the end. Rows without a real end date ("Unknown") and impossible windows
// are skipped, never guessed.
function parseEventTable(wikitext) {
  const occurrences = [];
  const seen = new Set();
  for (const row of tableRows(wikitext)) {
    // The notes cell is the row's last cell (when there are four or more); it
    // may mention dates, so it never takes part in start/end detection.
    const cells = row.length > 3 ? row.slice(0, -1) : row;
    const leading = [];
    for (const [index, cell] of cells.entries()) {
      const dates = datesInText(cell);
      if (dates.length === 0) {
        if (leading.length) break;
        continue;
      }
      leading.push({ index, dates });
    }
    if (leading.length === 0) continue;
    // The first dated cell decides the listing's shape. A dated first cell is
    // Double XP's announcement column, where two dates mean the end is missing
    // ("Unknown"), not a one-day event. An undated first cell is a holiday
    // listing (event | start | end | notes), where a notes column is fine.
    const firstCellDated = leading[0].index === 0;
    if (firstCellDated && cells.length >= 3 && leading.length < 3) continue;
    const windowCells = leading.slice(0, firstCellDated && cells.length >= 3 ? 3 : 2);
    const all = windowCells.flatMap((entry) =>
      entry.dates.map((value) => ({ index: entry.index, value }))
    );
    if (all.length < 2) continue;

    const end = all[all.length - 1];
    const start = all[all.length - 2];
    const announcement = all.length >= 3 ? all[all.length - 3] : null;
    if (start.value > end.value) continue;
    const key = `${start.value}|${end.value}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const linkCells = row.slice(0, end.index + 1).join(' ');
    const occurrence = {
      announcement: announcement ? announcement.value : null,
      start: start.value,
      end: end.value,
      notes: plainText(row[end.index + 1] || '')
    };
    const link = eventLinkIn(linkCells);
    if (link) occurrence.wiki_url = wikiPageUrl(link);
    occurrences.push(occurrence);
  }
  return occurrences;
}

// --- The Events index and the holiday year pages ---------------------------
//
// Halloween's and Easter's own listing pages are indexes of their year pages
// with no dates on them. The Events page (https://runescape.wiki/w/Events)
// lists each year's page per holiday column, and a year page carries
// {{Infobox Event}} with release and end dates, so those two types take one
// window from the newest year page named for them.

// Split a template body on a separator at top level, so pipes inside nested
// templates and links never split a parameter.
function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < text.length; i += 1) {
    const pair = text.slice(i, i + 2);
    if (pair === '{{' || pair === '[[') {
      depth += 1;
      current += pair;
      i += 1;
    } else if (pair === '}}' || pair === ']]') {
      depth -= 1;
      current += pair;
      i += 1;
    } else if (text[i] === separator && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += text[i];
    }
  }
  parts.push(current);
  return parts;
}

// The Events page's wikitable, row by row. Its year is a header cell
// ("! '''[[2026]]'''") that tableRows drops, so this walk keeps it: a year
// cell opens a row, the "|" lines are its data cells in column order.
function parseEventsIndex(wikitext) {
  const header = [];
  const rows = [];
  let row = null;
  let inHeader = true;
  let depth = 0;
  const commit = () => {
    if (row) rows.push(row);
    row = null;
  };
  for (const line of String(wikitext || '').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('{|')) {
      depth += 1;
      continue;
    }
    if (trimmed.startsWith('|}')) {
      if (depth === 1) commit();
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 1) continue;
    if (trimmed.startsWith('|-')) {
      commit();
      inHeader = false;
      continue;
    }
    if (trimmed.startsWith('!')) {
      const year = /\[\[\s*(\d{4})\s*\]\]/.exec(trimmed);
      if (year) {
        commit();
        row = { year: Number(year[1]), cells: [] };
        continue;
      }
      if (inHeader) {
        const name = trimmed.slice(1).split('|').pop().trim();
        if (name) header.push(name);
      }
      continue;
    }
    if (trimmed.startsWith('|') && row) {
      for (const cell of trimmed.slice(1).split('||')) row.cells.push(cell.trim());
    }
  }
  commit();
  return { header, rows };
}

// The page named in one holiday column's newest year row: "2026 Halloween
// event" from the Events page. Null when the column is absent or every row of
// it is empty ({{NA}}).
function newestYearPage(wikitext, column) {
  const { header, rows } = parseEventsIndex(wikitext);
  const index = header.findIndex((name) => name.toLowerCase() === String(column).toLowerCase());
  if (index < 0) return null;
  let newest = null;
  for (const row of rows) {
    const title = eventLinkIn(row.cells[index] || '');
    if (!title) continue;
    if (!newest || row.year > newest.year) newest = { year: row.year, title };
  }
  return newest ? newest.title : null;
}

// The top-level parameters of the first {{Infobox Event}} on a page, nested
// templates and links kept intact.
function infoboxEventParams(wikitext) {
  const text = String(wikitext || '');
  const marker = /\{\{\s*Infobox Event/i.exec(text);
  if (!marker) return {};
  let depth = 0;
  let end = -1;
  for (let i = marker.index; i < text.length - 1; i += 1) {
    const pair = text.slice(i, i + 2);
    if (pair === '{{') {
      depth += 1;
      i += 1;
    } else if (pair === '}}') {
      depth -= 1;
      i += 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) return {};
  const body = text.slice(marker.index + 2, end - 2);
  const params = {};
  for (const part of splitTopLevel(body, '|')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key && params[key] === undefined) params[key] = part.slice(eq + 1).trim();
  }
  return params;
}

// One window from a year page's Infobox Event: its release day to its end day.
// Null when either date is missing or unreadable, or the window is reversed.
function parseInfoboxEvent(wikitext) {
  const params = infoboxEventParams(wikitext);
  const release = datesInText(params.release || '');
  const end = datesInText(params.end || '');
  if (release.length === 0 || end.length === 0) return null;
  const start = release[0];
  const finish = end[end.length - 1];
  if (start > finish) return null;
  return { start, end: finish };
}

// The shipped calendar with harvested occurrences merged in. The file wins on a
// shared window, stored rows only add windows the file lacks, and nothing is
// ever dropped: an unrefreshed or failed refresh leaves the curated calendar
// exactly as it was.
function mergeEventTypes(eventTypes, storedOccurrences) {
  const storedByType = new Map();
  for (const row of storedOccurrences || []) {
    if (!row || typeof row.event_type_id !== 'string') continue;
    if (!storedByType.has(row.event_type_id)) storedByType.set(row.event_type_id, []);
    storedByType.get(row.event_type_id).push(row);
  }

  return eventTypes.map((type) => {
    const occurrences = [...type.occurrences];
    const seen = new Set(occurrences.map((occurrence) => `${occurrence.start}|${occurrence.end}`));
    for (const row of storedByType.get(type.id) || []) {
      if (!isUtcDay(row.start) || !isUtcDay(row.end) || row.start > row.end) continue;
      const key = `${row.start}|${row.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const occurrence = {
        announcement: row.announcement === undefined ? null : row.announcement,
        start: row.start,
        end: row.end,
        notes: typeof row.notes === 'string' ? row.notes : ''
      };
      if (isHttpUrl(row.wiki_url)) occurrence.wiki_url = row.wiki_url;
      occurrences.push(occurrence);
    }
    // The file lists newest first; keep that order with harvested windows in it.
    occurrences.sort((a, b) => compareCodeUnits(b.start, a.start) || compareCodeUnits(b.end, a.end));
    return { ...type, occurrences };
  });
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

  // The coverage guard above spans the whole window (rows[0] at or before
  // preStart, the last row at or after postEnd), so every boundary has a row at
  // or before it, and trackRecord keeps only finite timestamps and positive
  // prices - none of these can come back null or unpriced. A caller handing in
  // unfiltered rows must filter them itself rather than re-add a check here.
  const pre = rowAtOrBefore(rows, preStart);
  const atStart = rowAtOrBefore(rows, start);
  const atEnd = rowAtOrBefore(rows, end);
  const post = rowAtOrBefore(rows, postEnd);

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
  MEAN_KIND,
  FIGURE_KINDS,
  MAX_HARVESTED_NOTES,
  validateEvents,
  listCalendar,
  parseEventTable,
  parseEventsIndex,
  newestYearPage,
  parseInfoboxEvent,
  wikiPageUrl,
  mergeEventTypes,
  archiveRange,
  trackRecord
};
