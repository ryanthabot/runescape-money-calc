// Query-param helpers for GET list routes. One copy of what market.js and
// shops.js used to carry byte-identical, plus the id path-param parser and
// the shared 400 responder. Like middleware/validate.js's parsers, the parse
// helpers are pure ({ok, value} | {ok: false, message}) and the route picks
// its own status: list screeners answer 400 through badRequest, the
// guides/methods 422 family formats validationMessage itself.

const { isIso8601Timestamp } = require('../services/tradeIngest');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const MEMBERS_FILTERS = ['all', 'f2p', 'members'];

function badRequest(res, message) {
  return res.status(400).json({ error: { message, status: 400 } });
}

// Whole-number query param. Returns {ok, value} where value is undefined
// when the param was absent. Floats and junk strings are rejected.
function parseIntParam(raw, fieldName, { min, max, allowNegative = false } = {}) {
  if (raw === undefined) return { ok: true, value: undefined };
  const str = String(raw).trim();
  const pattern = allowNegative ? /^-?\d+$/ : /^\d+$/;
  if (!pattern.test(str)) {
    return { ok: false, message: `${fieldName} must be a whole number` };
  }
  const value = Number(str);
  if (min !== undefined && value < min) {
    return { ok: false, message: `${fieldName} must be at least ${min}` };
  }
  if (max !== undefined && value > max) {
    return { ok: false, message: `${fieldName} must be at most ${max}` };
  }
  return { ok: true, value };
}

// Optional whole number with a fallback for absent or blank params, answered
// 422 by the guides/methods family. The guides message names the whole
// range at once instead of one bound at a time.
function parseIntegerParam(value, fieldName, { min, max, fallback }) {
  if (value === undefined || value === '') {
    return { ok: true, value: fallback };
  }
  const parsed = parseIntParam(value, fieldName, { min, max });
  if (!parsed.ok) {
    return { ok: false, message: `${fieldName} must be a whole number between ${min} and ${max}` };
  }
  return parsed;
}

// Optional ISO 8601 date or timestamp ("2026-12-20" or
// "2026-12-20T13:00:00Z"), answered by the route that asks for it. Returns
// {ok, value} with the value normalized to UTC ISO for string comparison
// against stored ISO timestamps; undefined when the param was absent or blank.
// A date-only value is midnight UTC, while a zoneless date-time
// ("2026-12-20T10:00:00") is read by Date.parse in the host's local timezone:
// pass a zone unless that is what you mean. endOfDay extends a date-only value
// to the end of that UTC day (23:59:59.999) so a `to` bound includes the whole
// day; a value that names an instant is left alone.
//
// strict replaces Date.parse's lenient reading with the trade grammar
// (services/tradeIngest.js's isIso8601Timestamp): a calendar-invalid day
// ('2026-02-30', '2026-02-29' outside a leap year) or an out-of-range
// component (hour 24) is rejected instead of silently rolling over, and a
// present-but-blank value is rejected rather than treated as absent. Its
// message is the trades route's documented
// "<field> must be an ISO-8601 date or date-time". A strict value is answered
// as written (trimmed) instead of normalized, because its caller compares it
// against stored spellings verbatim; endOfDay still extends a date-only value
// to the end of that UTC day.
function parseTimestampParam(raw, fieldName, { endOfDay = false, strict = false } = {}) {
  const message = strict
    ? `${fieldName} must be an ISO-8601 date or date-time`
    : `${fieldName} must be an ISO 8601 date or timestamp`;
  if (raw === undefined || String(raw).trim() === '') {
    return strict && raw !== undefined ? { ok: false, message } : { ok: true, value: undefined };
  }
  const str = String(raw).trim();
  if (strict) {
    if (!isIso8601Timestamp(str)) return { ok: false, message };
    if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(str)) {
      return { ok: true, value: `${str}T23:59:59.999Z` };
    }
    return { ok: true, value: str };
  }
  if (!/^\d{4}-\d{2}-\d{2}($|T)/.test(str)) {
    return { ok: false, message };
  }
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(str);
  const ms = Date.parse(dateOnly && endOfDay ? `${str}T23:59:59.999Z` : str);
  if (Number.isNaN(ms)) {
    return { ok: false, message };
  }
  return { ok: true, value: new Date(ms).toISOString() };
}

// Optional UTC calendar-day query param ("2026-12-20"), answered by the route
// that asks for it. Strict shape and a real calendar day — Date.parse of the
// midnight spelling must round-trip to the same text, so '2026-02-30' is
// rejected instead of silently rolling over to March. Returns {ok, value}
// with the value undefined when the param was absent or blank.
function parseDayParam(raw, fieldName) {
  if (raw === undefined || String(raw).trim() === '') {
    return { ok: true, value: undefined };
  }
  const str = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return { ok: false, message: `${fieldName} must be a UTC date (YYYY-MM-DD)` };
  }
  const ms = Date.parse(`${str}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== str) {
    return { ok: false, message: `${fieldName} must be a UTC date (YYYY-MM-DD)` };
  }
  return { ok: true, value: str };
}

// limit/offset pair shared by every list endpoint: limit defaults to
// DEFAULT_LIMIT (min 1), offset to 0. Pure: the caller formats the error.
function parsePagination(query) {
  const limit = parseIntParam(query.limit, 'limit', { min: 1, max: MAX_LIMIT });
  if (!limit.ok) return limit;
  const offset = parseIntParam(query.offset, 'offset', { min: 0 });
  if (!offset.ok) return offset;
  return {
    ok: true,
    value: {
      limit: limit.value === undefined ? DEFAULT_LIMIT : limit.value,
      offset: offset.value === undefined ? 0 : offset.value
    }
  };
}

// ?members=(all|f2p|members), 'all' when absent.
function parseMembersFilter(query) {
  const value = query.members === undefined ? 'all' : String(query.members);
  if (!MEMBERS_FILTERS.includes(value)) {
    return { ok: false, message: `members must be one of ${MEMBERS_FILTERS.join('|')}` };
  }
  return { ok: true, value };
}

// Numeric path param (item/method id): digits only, else null.
function parseIdParam(raw) {
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

module.exports = {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  badRequest,
  parseIntParam,
  parseIntegerParam,
  parseTimestampParam,
  parseDayParam,
  parsePagination,
  parseMembersFilter,
  parseIdParam
};
