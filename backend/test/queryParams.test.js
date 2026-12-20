const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  badRequest,
  parseIntParam,
  parseIntegerParam,
  parseTimestampParam,
  parsePagination,
  parseMembersFilter,
  parseIdParam
} = require('../src/middleware/queryParams');

describe('parseTimestampParam', () => {
  it('accepts date-only and full ISO timestamps, normalized to UTC ISO', () => {
    expect(parseTimestampParam('2026-12-20', 'from')).toEqual({
      ok: true,
      value: '2026-12-20T00:00:00.000Z'
    });
    expect(parseTimestampParam('2026-12-20T13:00:00.000Z', 'from')).toEqual({
      ok: true,
      value: '2026-12-20T13:00:00.000Z'
    });
    // An offset input normalizes to UTC so string comparison stays chronological.
    expect(parseTimestampParam('2026-12-20T15:30:00+02:00', 'to')).toEqual({
      ok: true,
      value: '2026-12-20T13:30:00.000Z'
    });
  });

  it('with endOfDay, a date-only value reaches the end of that UTC day', () => {
    expect(parseTimestampParam('2026-12-20', 'to', { endOfDay: true })).toEqual({
      ok: true,
      value: '2026-12-20T23:59:59.999Z'
    });
    // A full timestamp already names an instant: the option leaves it alone.
    expect(parseTimestampParam('2026-12-20T13:00:00Z', 'to', { endOfDay: true })).toEqual({
      ok: true,
      value: '2026-12-20T13:00:00.000Z'
    });
  });

  it('treats absent and blank params as absent', () => {
    expect(parseTimestampParam(undefined, 'from')).toEqual({ ok: true, value: undefined });
    expect(parseTimestampParam('', 'from')).toEqual({ ok: true, value: undefined });
    expect(parseTimestampParam('  ', 'to')).toEqual({ ok: true, value: undefined });
  });

  it('rejects junk and non-ISO date shapes', () => {
    expect(parseTimestampParam('yesterday', 'from')).toEqual({
      ok: false,
      message: 'from must be an ISO 8601 date or timestamp'
    });
    expect(parseTimestampParam('20/12/2026', 'from').ok).toBe(false);
    expect(parseTimestampParam('2026-13-45', 'to').ok).toBe(false); // ISO-shaped but not a date
  });
});

describe('parseIntParam', () => {
  it('accepts whole numbers and trims whitespace', () => {
    expect(parseIntParam('5', 'limit')).toEqual({ ok: true, value: 5 });
    expect(parseIntParam(' 5 ', 'limit')).toEqual({ ok: true, value: 5 });
    expect(parseIntParam('0', 'offset', { min: 0 })).toEqual({ ok: true, value: 0 });
  });

  it('returns value undefined when the param is absent', () => {
    expect(parseIntParam(undefined, 'limit')).toEqual({ ok: true, value: undefined });
  });

  it('rejects floats and junk strings', () => {
    expect(parseIntParam('1.5', 'limit').ok).toBe(false);
    expect(parseIntParam('50abc', 'limit')).toEqual({
      ok: false,
      message: 'limit must be a whole number'
    });
    expect(parseIntParam('', 'limit').ok).toBe(false);
  });

  it('rejects negatives unless allowNegative', () => {
    expect(parseIntParam('-5', 'profit').ok).toBe(false);
    expect(parseIntParam('-5', 'profit', { allowNegative: true, min: -10 })).toEqual({
      ok: true,
      value: -5
    });
  });

  it('enforces min and max with named messages', () => {
    expect(parseIntParam('0', 'limit', { min: 1 })).toEqual({
      ok: false,
      message: 'limit must be at least 1'
    });
    expect(parseIntParam('201', 'limit', { min: 1, max: 200 })).toEqual({
      ok: false,
      message: 'limit must be at most 200'
    });
  });
});

describe('parseIntegerParam', () => {
  it('falls back on absent and blank params', () => {
    expect(parseIntegerParam(undefined, 'limit', { min: 1, max: 200, fallback: 50 })).toEqual({
      ok: true,
      value: 50
    });
    expect(parseIntegerParam('', 'limit', { min: 1, max: 200, fallback: 50 })).toEqual({
      ok: true,
      value: 50
    });
  });

  it('accepts whole numbers inside the range', () => {
    expect(parseIntegerParam('7', 'limit', { min: 1, max: 200 })).toEqual({ ok: true, value: 7 });
  });

  it('answers the between message for every invalid shape', () => {
    for (const bad of ['abc', '50abc', '1.5', '0', '9999']) {
      expect(parseIntegerParam(bad, 'limit', { min: 1, max: 200 })).toEqual({
        ok: false,
        message: 'limit must be a whole number between 1 and 200'
      });
    }
  });
});

describe('parsePagination', () => {
  it('defaults to limit 50 / offset 0', () => {
    expect(parsePagination({})).toEqual({ ok: true, value: { limit: DEFAULT_LIMIT, offset: 0 } });
    expect(DEFAULT_LIMIT).toBe(50);
    expect(MAX_LIMIT).toBe(200);
  });

  it('parses a valid pair', () => {
    expect(parsePagination({ limit: '3', offset: '4' })).toEqual({
      ok: true,
      value: { limit: 3, offset: 4 }
    });
  });

  it('reports the failing param', () => {
    expect(parsePagination({ limit: '0' })).toEqual({
      ok: false,
      message: 'limit must be at least 1'
    });
    expect(parsePagination({ limit: '201' })).toEqual({
      ok: false,
      message: 'limit must be at most 200'
    });
    expect(parsePagination({ offset: '-1' })).toEqual({
      ok: false,
      message: 'offset must be a whole number'
    });
  });
});

describe('parseMembersFilter', () => {
  it("defaults to 'all' when absent", () => {
    expect(parseMembersFilter({})).toEqual({ ok: true, value: 'all' });
  });

  it('accepts the filter values', () => {
    expect(parseMembersFilter({ members: 'f2p' })).toEqual({ ok: true, value: 'f2p' });
    expect(parseMembersFilter({ members: 'members' })).toEqual({ ok: true, value: 'members' });
    expect(parseMembersFilter({ members: 'all' })).toEqual({ ok: true, value: 'all' });
  });

  it('rejects anything else', () => {
    expect(parseMembersFilter({ members: 'pwotp' })).toEqual({
      ok: false,
      message: 'members must be one of all|f2p|members'
    });
  });
});

describe('parseIdParam', () => {
  it('parses digit strings into numbers', () => {
    expect(parseIdParam('123')).toBe(123);
    expect(parseIdParam('0')).toBe(0);
  });

  it('returns null for junk', () => {
    expect(parseIdParam('abc')).toBeNull();
    expect(parseIdParam('12x')).toBeNull();
    expect(parseIdParam('-5')).toBeNull();
    expect(parseIdParam('1.5')).toBeNull();
    expect(parseIdParam(undefined)).toBeNull();
  });
});

describe('badRequest', () => {
  it('answers 400 with the shared error shape', () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    badRequest(res, 'nope');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'nope', status: 400 } });
  });
});
