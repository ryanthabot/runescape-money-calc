const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const liveArchive = require('../src/services/liveArchive');
const marketHistory = require('../src/services/marketHistory');
const seasonalPatterns = require('../src/services/seasonalPatterns');
const seasonalEvents = require('../src/data/seasonal-events');
const { getDatabase } = require('../src/models/database');

// Seasonal patterns (Vision Goal 9) read side: the calendar ships in the data
// file (works with an empty archive), and api_item_id adds one item's track
// record from the live-price archive. Upstream is mocked; the archive rows are
// seeded by hand so the answer is pinned exactly.

const MAPPING = [
  {
    id: 4151,
    name: 'Abyssal whip',
    examine: 'fixture',
    members: true,
    icon: null,
    highalch: 72000,
    lowalch: 48000,
    limit: 4,
    value: 120001,
    price: 1523456,
    volume: 1234
  }
];

// Halloween 2026 runs, Christmas 2026 is upcoming, everything else is past.
const NOW = Date.parse('2026-10-20T12:00:00Z');

function seedArchive(itemId, rows) {
  const stmt = getDatabase().prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  for (const row of rows) {
    stmt.run(itemId, row.capturedAt, row.buy, row.buyTime, row.sell, row.sellTime);
  }
}

// The 2026 Double XP window, covered on all four measured boundaries.
const DXP_ROWS = [
  { capturedAt: '2026-10-30T00:00:00.000Z', buy: 100, buyTime: null, sell: null, sellTime: null },
  { capturedAt: '2026-11-06T00:00:00.000Z', buy: 110, buyTime: null, sell: null, sellTime: null },
  { capturedAt: '2026-11-16T23:59:59.999Z', buy: 140, buyTime: null, sell: null, sellTime: null },
  { capturedAt: '2026-11-24T00:00:00.000Z', buy: 130, buyTime: null, sell: null, sellTime: null }
];

let nowSpy;

beforeEach(() => {
  getDatabase().prepare('DELETE FROM live_price_archive').run();
  weirdgloop.getItemMapping.mockResolvedValue(MAPPING);
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  nowSpy.mockRestore();
});

describe('GET /api/market/seasonal', () => {
  test('the calendar answers from the data file alone, before any history exists', async () => {
    const res = await request(app).get('/api/market/seasonal');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'accessed',
      'as_of',
      'attribution',
      'current',
      'source_url',
      'upcoming'
    ]);
    expect(res.body.attribution).toBe('Data from the RuneScape Wiki');
    expect(res.body.source_url).toBe('https://runescape.wiki/w/Double%20XP');
    expect(res.body.accessed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(res.body.as_of).toBe('2026-10-20T12:00:00.000Z');

    const current = res.body.current.find((entry) => entry.type_id === 'halloween-event');
    expect(current).toMatchObject({
      start: '2026-10-12',
      end: '2026-11-02',
      status: 'current',
      wiki_url: 'https://runescape.wiki/w/2026%20Halloween%20event'
    });
    expect(current.ends_in_seconds).toBeGreaterThan(0);

    const upcoming = res.body.upcoming.find((entry) => entry.type_id === 'christmas-event');
    expect(upcoming).toMatchObject({ start: '2026-12-08', status: 'upcoming' });
    expect(upcoming.starts_in_seconds).toBeGreaterThan(0);
  });

  test('with api_item_id it adds the track record, and an empty archive observes nothing', async () => {
    const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
    expect(res.status).toBe(200);
    expect(res.body.item).toEqual({ id: 4151, name: 'Abyssal whip' });

    const doubleXp = res.body.event_types.find((type) => type.id === 'double-xp');
    expect(doubleXp.label).toBe('insufficient_history');
    expect(doubleXp.recommended).toBe(false);
    expect(doubleXp.observed_count).toBe(0);
    expect(doubleXp.hold_rate).toBeNull();
    expect(doubleXp.occurrences.every((entry) => entry.observed === false)).toBe(true);
    expect(doubleXp.occurrences[0].figures).toBeNull();
  });

  test('seeded archive rows produce per-occurrence figures with kind and age', async () => {
    seedArchive(4151, DXP_ROWS);
    const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
    expect(res.status).toBe(200);

    const doubleXp = res.body.event_types.find((type) => type.id === 'double-xp');
    expect(doubleXp.observed_count).toBe(1);
    expect(doubleXp.held_count).toBe(1);
    expect(doubleXp.hold_rate).toBe(1);
    // One observation is under the minimum, so it is never labelled holding.
    expect(doubleXp.label).toBe('insufficient_history');

    const observed = doubleXp.occurrences.find((entry) => entry.start === '2026-11-06');
    expect(observed.observed).toBe(true);
    expect(observed.figures.during_window_move.value).toBe(0.272727);
    expect(observed.figures.during_window_move.kind).toEqual(expect.any(String));
    expect(observed.figures.during_window_move.age.at).toBe('2026-11-16T23:59:59.999Z');
  });

  test('a junk or zero api_item_id answers 400', async () => {
    for (const value of ['abc', '0', '-1', '1.5']) {
      const res = await request(app).get(`/api/market/seasonal?api_item_id=${value}`);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('api_item_id');
    }
  });

  test('an unknown item answers 404', async () => {
    const res = await request(app).get('/api/market/seasonal?api_item_id=999999');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Item not found');
  });
});

// The bounded archive read (issue #608, re-entered as #621, the shape #592 gave
// GET /api/market/history): the seasonal window spans every shipped occurrence
// (2001 to 2027), so an unbounded read loads the whole retained hourly archive
// on every request. The read is capped at the recent hourly window plus one
// per-day point for the older part.
const ARCHIVE_READ_BOUND = marketHistory.RANGE_HOURLY_LIMIT + liveArchive.RETENTION_DAYS + 1;

function seedArchiveBulk(itemId, rows) {
  const db = getDatabase();
  const stmt = db.prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  db.transaction(() => {
    for (const row of rows) {
      stmt.run(itemId, row.capturedAt, row.buy, row.buyTime, row.sell, row.sellTime);
    }
  })();
}

// Counts the rows the request actually reads out of the archive by wrapping
// db.prepare: every statement over live_price_archive has its .all() result
// counted. Restored with restore().
function countArchiveRowsRead() {
  const db = getDatabase();
  const original = db.prepare.bind(db);
  let rows = 0;
  db.prepare = (sql) => {
    const stmt = original(sql);
    if (!/FROM live_price_archive/.test(sql)) return stmt;
    return new Proxy(stmt, {
      get(target, prop) {
        if (prop === 'all') {
          return (...args) => {
            const result = target.all(...args);
            rows += result.length;
            return result;
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
  };
  return {
    rowsRead: () => rows,
    restore: () => {
      db.prepare = original;
    }
  };
}

describe('GET /api/market/seasonal archive read is bounded', () => {
  test('a dense multi-year window reads at most the documented bound', async () => {
    // The capture's worst case over four months: one row per hour. That is
    // more rows than the bound, so the unbounded read this pins against is
    // visible in the count.
    const rows = [];
    for (let k = 0; k < 120 * 24; k += 1) {
      const capturedAt = new Date(NOW - k * 3600000).toISOString();
      rows.push({ capturedAt, buy: 1000 + (k % 7), buyTime: capturedAt, sell: 1100 + (k % 7), sellTime: capturedAt });
    }
    expect(rows.length).toBeGreaterThan(ARCHIVE_READ_BOUND);
    seedArchiveBulk(4151, rows);

    const counter = countArchiveRowsRead();
    let res;
    try {
      res = await request(app).get('/api/market/seasonal?api_item_id=4151');
    } finally {
      counter.restore();
    }

    expect(res.status).toBe(200);
    expect(res.body.event_types).toEqual(expect.any(Array));
    expect(counter.rowsRead()).toBeLessThanOrEqual(ARCHIVE_READ_BOUND);
    // Still a real answer, not an empty shortcut.
    expect(counter.rowsRead()).toBeGreaterThan(0);
  });

  test('the read keeps hourly rows in the recent window and a per-day point before it', async () => {
    seedArchive(4151, DXP_ROWS);
    const seriesSpy = jest.spyOn(liveArchive, 'getSeries');
    const perDaySpy = jest.spyOn(liveArchive, 'getSeriesPerDay');
    try {
      const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
      expect(res.status).toBe(200);
      const range = seasonalPatterns.archiveRange(seasonalEvents.event_types);
      expect(perDaySpy).toHaveBeenCalledTimes(1);
      expect(perDaySpy).toHaveBeenCalledWith(
        expect.anything(),
        4151,
        expect.objectContaining({ from: range.from })
      );
      expect(seriesSpy).toHaveBeenCalledWith(
        expect.anything(),
        4151,
        expect.objectContaining({ limit: marketHistory.RANGE_HOURLY_LIMIT })
      );
    } finally {
      seriesSpy.mockRestore();
      perDaySpy.mockRestore();
    }
  });

  test('a short window answers exactly as the unbounded read does', async () => {
    const from = '2026-10-30T00:00:00.000Z';
    const to = '2026-11-24T00:00:00.000Z';
    seedArchive(4151, DXP_ROWS);
    const rangeSpy = jest
      .spyOn(seasonalPatterns, 'archiveRange')
      .mockReturnValue({ from, to });
    try {
      const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
      expect(res.status).toBe(200);
      const everyRow = liveArchive.getSeries(getDatabase(), 4151, { from, to });
      expect(res.body.event_types).toEqual(
        seasonalPatterns.trackRecord(seasonalEvents.event_types, everyRow, NOW)
      );
    } finally {
      rangeSpy.mockRestore();
    }
  });

  test('a window entirely older than the hourly span reads no further than its end', async () => {
    // now is more than RANGE_HOURLY_DAYS past the whole window, so the split
    // instant falls after the window's end: the per-day half must stop at the
    // window's end, and the hourly half has an empty range and is skipped.
    nowSpy.mockReturnValue(Date.parse('2027-06-01T00:00:00Z'));
    const from = '2026-01-01T00:00:00.000Z';
    const to = '2026-02-01T00:00:00.000Z';
    // One row inside the window and one after its end but before the split:
    // the second must never reach the track record.
    seedArchive(4151, [
      { capturedAt: '2026-01-15T00:00:00.000Z', buy: 100, buyTime: null, sell: null, sellTime: null },
      { capturedAt: '2026-02-15T00:00:00.000Z', buy: 200, buyTime: null, sell: null, sellTime: null }
    ]);
    const rangeSpy = jest.spyOn(seasonalPatterns, 'archiveRange').mockReturnValue({ from, to });
    const trackSpy = jest.spyOn(seasonalPatterns, 'trackRecord');
    const seriesSpy = jest.spyOn(liveArchive, 'getSeries');
    const perDaySpy = jest.spyOn(liveArchive, 'getSeriesPerDay');
    try {
      const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
      expect(res.status).toBe(200);
      expect(perDaySpy).toHaveBeenCalledTimes(1);
      const perDayArgs = perDaySpy.mock.calls[0][2];
      expect(perDayArgs.from).toBe(from);
      expect(Date.parse(perDayArgs.to)).toBeLessThanOrEqual(Date.parse(to));
      expect(seriesSpy).not.toHaveBeenCalled();
      const rows = trackSpy.mock.calls[0][1];
      expect(rows.map((row) => row.capturedAt)).toEqual(['2026-01-15T00:00:00.000Z']);
    } finally {
      rangeSpy.mockRestore();
      trackSpy.mockRestore();
      seriesSpy.mockRestore();
      perDaySpy.mockRestore();
    }
  });

  test('a row exactly at the split is served once, never twice', async () => {
    const split = new Date(NOW - marketHistory.RANGE_HOURLY_DAYS * 86400000).toISOString();
    seedArchive(4151, [
      { capturedAt: split, buy: 100, buyTime: null, sell: null, sellTime: null }
    ]);
    const trackSpy = jest.spyOn(seasonalPatterns, 'trackRecord');
    try {
      const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
      expect(res.status).toBe(200);
      const rows = trackSpy.mock.calls[0][1];
      expect(rows.filter((row) => row.capturedAt === split)).toHaveLength(1);
    } finally {
      trackSpy.mockRestore();
    }
  });

  test('the downsampled read loses no figure a one-row-per-day archive would give', async () => {
    // One row a day across 200 days, spanning both the per-day and the hourly
    // halves: downsample takes each day once, so the track record must equal
    // the one computed over every stored row.
    const rows = [];
    for (let d = 1; d <= 200; d += 1) {
      const capturedAt = new Date(NOW - d * 86400000).toISOString();
      rows.push({ capturedAt, buy: 1000 + d, buyTime: capturedAt, sell: 1000 + d, sellTime: capturedAt });
    }
    seedArchiveBulk(4151, rows);

    const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
    expect(res.status).toBe(200);
    const range = seasonalPatterns.archiveRange(seasonalEvents.event_types);
    const everyRow = liveArchive.getSeries(getDatabase(), 4151, { from: range.from, to: range.to });
    expect(res.body.event_types).toEqual(
      seasonalPatterns.trackRecord(seasonalEvents.event_types, everyRow, NOW)
    );
  });
});
