const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const livePrices = require('../src/services/livePrices');
const { getDatabase } = require('../src/models/database');
const liveArchive = require('../src/services/liveArchive');

// The suite runs on a fake clock: two captures inside the same real
// millisecond would collide on the (item_id, captured_at, kind) primary key,
// and the retention cutoffs must be exact, so every test drives Date through
// Jest's fake timers and steps the time explicitly.
const BASE_TIME = Date.parse('2026-06-01T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function storedRows(itemId) {
  return getDatabase()
    .prepare(
      'SELECT captured_at, kind, buy, buy_time, sell, sell_time FROM live_price_archive WHERE item_id = ? ORDER BY captured_at ASC'
    )
    .all(itemId);
}

function allRows() {
  return getDatabase()
    .prepare(
      'SELECT item_id, captured_at, kind, buy, buy_time, sell, sell_time FROM live_price_archive ORDER BY item_id, captured_at'
    )
    .all();
}

function insertRow(itemId, capturedAt, buy, buyTime, sell, sellTime) {
  getDatabase()
    .prepare(
      "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
    )
    .run(itemId, capturedAt, buy, buyTime, sell, sellTime);
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(BASE_TIME);
  // Each test starts from an empty archive: the file's throwaway database
  // persists across tests, and earlier captures must not leak rows into
  // later change-only or retention assertions.
  getDatabase().prepare('DELETE FROM live_price_archive').run();
});

afterEach(() => {
  jest.useRealTimers();
  // Restore the fixture default: mockReset clears both implementations and
  // any unconsumed mockResolvedValueOnce queue, so nothing leaks between
  // tests through the shared mock module.
  livePrices.getLatest.mockReset();
  livePrices.getLatest.mockResolvedValue({
    fetchedAt: '2026-12-17T22:00:00.000Z',
    items: livePrices.LATEST_ITEMS
  });
});

describe('liveArchive.capture — change-only storage', () => {
  test('first capture stores one row per item the feed prices, null sides included', async () => {
    const written = await liveArchive.capture(getDatabase());
    // The fixture feed prices the whip, Magic logs, and item 2227 (buy side
    // never seen). All three are stored; the item ids absent from the feed
    // are not.
    expect(written).toBe(3);

    const whip = storedRows(4151);
    expect(whip).toHaveLength(1);
    expect(whip[0]).toEqual({
      captured_at: new Date(BASE_TIME).toISOString(),
      kind: 'latest',
      buy: 69841,
      buy_time: '2026-12-17T22:15:09.000Z',
      sell: 75000,
      sell_time: '2026-12-17T22:22:39.000Z'
    });

    // A side the feed has never seen stores as null — never folded into 0 —
    // with its own reported age.
    const neverBought = storedRows(2227);
    expect(neverBought).toHaveLength(1);
    expect(neverBought[0]).toMatchObject({
      kind: 'latest',
      buy: null,
      buy_time: null,
      sell: 152,
      sell_time: '2026-12-17T08:36:29.000Z'
    });
  });

  test('a capture whose prices are unchanged since the last stored row stores nothing', async () => {
    await liveArchive.capture(getDatabase());
    jest.setSystemTime(BASE_TIME + HOUR);

    const written = await liveArchive.capture(getDatabase());
    expect(written).toBe(0);
    expect(allRows()).toHaveLength(3); // one row per item, nothing duplicated
  });

  test('a changed side stores exactly one new row for that item and leaves the others', async () => {
    const db = getDatabase();
    await liveArchive.capture(db);
    jest.setSystemTime(BASE_TIME + HOUR);

    const moved = {
      ...livePrices.LATEST_ITEMS,
      '4151': { ...livePrices.LATEST_ITEMS['4151'], buy: 70000, buyTime: '2026-12-17T22:30:00.000Z' }
    };
    livePrices.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-17T23:00:00.000Z',
      items: moved
    });

    const written = await liveArchive.capture(db);
    expect(written).toBe(1);
    const whip = storedRows(4151);
    expect(whip).toHaveLength(2);
    expect(whip[1]).toMatchObject({
      captured_at: new Date(BASE_TIME + HOUR).toISOString(),
      buy: 70000,
      sell: 75000
    });
    expect(storedRows(1513)).toHaveLength(1);
    expect(storedRows(2227)).toHaveLength(1);
  });

  test('the change-only comparison reads the table, so it holds across a restart', async () => {
    // The restart shape: no in-process memory of what was stored survives, so
    // a fresh module instance must still compare against the last stored row.
    // This file simulates it the honest way — the first capture runs through
    // one module instance, the second through a freshly required one after
    // dropping the require cache (the database, like the app's, persists).
    const db = getDatabase();
    await liveArchive.capture(db);
    jest.setSystemTime(BASE_TIME + HOUR);
    let fresh;
    jest.isolateModules(() => {
      fresh = require('../src/services/liveArchive');
    });
    const written = await fresh.capture(db);
    expect(written).toBe(0);
    expect(storedRows(4151)).toHaveLength(1);
    expect(allRows()).toHaveLength(3);
  });

  test('a re-trade at the same prices (newer trade times only) is not a change', async () => {
    const db = getDatabase();
    await liveArchive.capture(db);
    jest.setSystemTime(BASE_TIME + HOUR);

    const retraded = {
      ...livePrices.LATEST_ITEMS,
      '4151': {
        ...livePrices.LATEST_ITEMS['4151'],
        buyTime: '2026-12-17T22:40:00.000Z',
        sellTime: '2026-12-17T22:41:00.000Z'
      }
    };
    livePrices.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-17T23:00:00.000Z',
      items: retraded
    });

    const written = await liveArchive.capture(db);
    expect(written).toBe(0);
    expect(storedRows(4151)).toHaveLength(1);
  });

  test('a null side that gains a price is a change, and losing one is too', async () => {
    const db = getDatabase();
    await liveArchive.capture(db);
    jest.setSystemTime(BASE_TIME + HOUR);

    const gained = {
      ...livePrices.LATEST_ITEMS,
      '2227': {
        buy: 200,
        buyTime: '2026-12-17T23:00:00.000Z',
        sell: 152,
        sellTime: '2026-12-17T08:36:29.000Z'
      }
    };
    livePrices.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-17T23:00:00.000Z',
      items: gained
    });

    expect(await liveArchive.capture(db)).toBe(1);
    expect(storedRows(2227)).toHaveLength(2);
    expect(storedRows(2227)[1]).toMatchObject({ buy: 200, sell: 152 });

    // Back to no buy side: another change, stored honestly as null again.
    jest.setSystemTime(BASE_TIME + 2 * HOUR);
    const lost = { ...gained, '2227': livePrices.LATEST_ITEMS['2227'] };
    livePrices.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-18T00:00:00.000Z',
      items: lost
    });
    expect(await liveArchive.capture(db)).toBe(1);
    const rows = storedRows(2227);
    expect(rows).toHaveLength(3);
    expect(rows[2]).toMatchObject({ buy: null, sell: 152 });
  });

  test('an entry with both sides null is never stored', async () => {
    const withDead = {
      ...livePrices.LATEST_ITEMS,
      '9999': { buy: null, buyTime: null, sell: null, sellTime: null }
    };
    livePrices.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-17T22:00:00.000Z',
      items: withDead
    });

    const written = await liveArchive.capture(getDatabase());
    expect(written).toBe(3);
    expect(storedRows(9999)).toHaveLength(0);
  });

  test('a live-feed failure rejects and stores nothing — the caller decides', async () => {
    livePrices.getLatest.mockRejectedValueOnce(new Error('upstream down'));

    await expect(liveArchive.capture(getDatabase())).rejects.toThrow('upstream down');
    expect(allRows()).toHaveLength(0);
  });
});

// The outcome GET /api/market/status reports: each test loads its own module
// instance so one test's capture never leaks into the next test's reading.
describe('liveArchive.getStatus — the last capture outcome', () => {
  function freshArchive() {
    let archive;
    let prices;
    jest.isolateModules(() => {
      prices = require('../src/services/livePrices');
      archive = require('../src/services/liveArchive');
    });
    return { archive, prices };
  }

  test('a module that never captured reports three nulls', () => {
    const { archive } = freshArchive();
    expect(archive.getStatus()).toEqual({
      lastAttemptAt: null,
      lastSuccessAt: null,
      failedAt: null
    });
  });

  test('a successful capture fills the attempt and success times and leaves no failure', async () => {
    const { archive, prices } = freshArchive();
    prices.getLatest.mockResolvedValue({ items: {} });

    await archive.capture(getDatabase());

    const now = new Date(BASE_TIME).toISOString();
    expect(archive.getStatus()).toEqual({
      lastAttemptAt: now,
      lastSuccessAt: now,
      failedAt: null
    });
  });

  test('a failed capture stamps the failure and keeps the last success', async () => {
    const { archive, prices } = freshArchive();
    prices.getLatest.mockResolvedValue({ items: {} });
    await archive.capture(getDatabase());

    jest.setSystemTime(BASE_TIME + HOUR);
    prices.getLatest.mockRejectedValueOnce(new Error('upstream down'));
    await expect(archive.capture(getDatabase())).rejects.toThrow('upstream down');

    expect(archive.getStatus()).toEqual({
      lastAttemptAt: new Date(BASE_TIME + HOUR).toISOString(),
      lastSuccessAt: new Date(BASE_TIME).toISOString(),
      failedAt: new Date(BASE_TIME + HOUR).toISOString()
    });
  });

  test('a failure before any success leaves the success null, and the next success clears it', async () => {
    const { archive, prices } = freshArchive();
    prices.getLatest.mockRejectedValueOnce(new Error('upstream down'));
    await expect(archive.capture(getDatabase())).rejects.toThrow('upstream down');
    expect(archive.getStatus()).toEqual({
      lastAttemptAt: new Date(BASE_TIME).toISOString(),
      lastSuccessAt: null,
      failedAt: new Date(BASE_TIME).toISOString()
    });

    jest.setSystemTime(BASE_TIME + HOUR);
    prices.getLatest.mockResolvedValue({ items: {} });
    await archive.capture(getDatabase());
    expect(archive.getStatus()).toEqual({
      lastAttemptAt: new Date(BASE_TIME + HOUR).toISOString(),
      lastSuccessAt: new Date(BASE_TIME + HOUR).toISOString(),
      failedAt: null
    });
  });
});

describe('liveArchive.capture — retention', () => {
  test('rows older than 400 days are pruned, newer rows survive', async () => {
    const db = getDatabase();
    // Item 8888 is not in the fixture feed: its two seeded rows are the only
    // thing that could keep it in the archive.
    insertRow(
      8888,
      new Date(BASE_TIME - (liveArchive.RETENTION_DAYS + 1) * 86400000).toISOString(),
      111,
      '2025-05-01T10:00:00.000Z',
      222,
      '2025-05-01T10:00:00.000Z'
    );
    insertRow(
      8888,
      new Date(BASE_TIME - 86400000).toISOString(),
      333,
      '2026-05-31T10:00:00.000Z',
      444,
      '2026-05-31T10:00:00.000Z'
    );

    const written = await liveArchive.capture(db);
    expect(written).toBe(3); // the three fixture items, none of them 8888
    const rows = storedRows(8888);
    expect(rows).toHaveLength(1);
    expect(rows[0].captured_at).toBe(new Date(BASE_TIME - 86400000).toISOString());
  });

  test('an item whose only rows expired is re-stored on the next capture, not left as a hole', async () => {
    const db = getDatabase();
    insertRow(
      4151,
      new Date(BASE_TIME - (liveArchive.RETENTION_DAYS + 1) * 86400000).toISOString(),
      111,
      '2025-05-01T10:00:00.000Z',
      222,
      '2025-05-01T10:00:00.000Z'
    );

    // The feed still prices the whip at its current figures. After pruning
    // the expired row the item reads as having no stored row, so the capture
    // writes the feed's current figures with the feed's own trade times.
    const written = await liveArchive.capture(db);
    const whip = storedRows(4151);
    expect(whip).toHaveLength(1);
    expect(written).toBe(3); // the whip (re-stored) plus the two other items
    expect(Date.parse(whip[0].captured_at)).toBe(BASE_TIME);
    expect(whip[0]).toMatchObject({
      buy: 69841,
      buy_time: '2026-12-17T22:15:09.000Z',
      sell: 75000,
      sell_time: '2026-12-17T22:22:39.000Z'
    });
  });

  test('the retention cutoff is UTC', () => {
    // toISOString is UTC by definition; pin the arithmetic against a fixed
    // instant so a local-time regression cannot slip through.
    const now = Date.parse('2026-06-01T12:00:00.000Z');
    expect(liveArchive.pruneCutoff(now)).toBe('2025-04-27T12:00:00.000Z');
  });
});

describe('liveArchive.getSeries', () => {
  test('returns one item’s series ascending with kind and ages on every figure', async () => {
    const db = getDatabase();
    await liveArchive.capture(db);
    jest.setSystemTime(BASE_TIME + HOUR);
    const moved = {
      ...livePrices.LATEST_ITEMS,
      '4151': { ...livePrices.LATEST_ITEMS['4151'], buy: 70000, buyTime: '2026-12-17T22:30:00.000Z' }
    };
    livePrices.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-17T23:00:00.000Z',
      items: moved
    });
    await liveArchive.capture(db);

    const series = liveArchive.getSeries(db, 4151, { limit: 10 });
    expect(series).toHaveLength(2);
    expect(series[0].buy).toBe(69841);
    expect(series[1].buy).toBe(70000);
    // ISO 8601 strings sort chronologically.
    expect(series[0].capturedAt < series[1].capturedAt).toBe(true);
    for (const point of series) {
      expect(point.kind).toBe('latest');
      expect(point).toHaveProperty('capturedAt');
      expect(point).toHaveProperty('buyTime');
      expect(point).toHaveProperty('sellTime');
    }

    // The limit takes the newest rows and they stay ascending.
    const lastOne = liveArchive.getSeries(db, 4151, { limit: 1 });
    expect(lastOne.map((p) => p.buy)).toEqual([70000]);
  });

  test('from and to bound the window by captured_at, inclusive on both ends', async () => {
    const db = getDatabase();
    await liveArchive.capture(db);
    jest.setSystemTime(BASE_TIME + HOUR);
    livePrices.getLatest.mockResolvedValueOnce({
      fetchedAt: '2026-12-17T23:00:00.000Z',
      items: {
        ...livePrices.LATEST_ITEMS,
        '4151': { ...livePrices.LATEST_ITEMS['4151'], buy: 70000, buyTime: '2026-12-17T22:30:00.000Z' }
      }
    });
    await liveArchive.capture(db);

    const base = new Date(BASE_TIME).toISOString();
    const hourLater = new Date(BASE_TIME + HOUR).toISOString();
    expect(
      liveArchive.getSeries(db, 4151, { from: base, to: base, limit: 10 }).map((p) => p.buy)
    ).toEqual([69841]); // the inclusive boundary point
    expect(
      liveArchive.getSeries(db, 4151, { from: hourLater, limit: 10 }).map((p) => p.buy)
    ).toEqual([70000]);
    expect(liveArchive.getSeries(db, 4151, { to: base, limit: 10 }).map((p) => p.buy)).toEqual([
      69841
    ]);
    // A window before any capture answers an empty series, not an error.
    expect(
      liveArchive.getSeries(db, 4151, {
        from: '2020-01-01T00:00:00.000Z',
        to: '2020-01-02T00:00:00.000Z'
      })
    ).toEqual([]);
  });

  test('an item with no stored rows answers an empty series', () => {
    expect(liveArchive.getSeries(getDatabase(), 1513, { limit: 10 })).toEqual([]);
  });
});

describe('liveArchive.getSeriesPerDay', () => {
  test('answers one point per UTC day — the day’s newest row — ascending, same shape as getSeries', () => {
    // Two days, three rows on the first: the first day answers with its
    // newest row only, the second with its own.
    insertRow(4151, '2026-05-30T02:00:00.000Z', 1000, '2026-05-30T01:59:00.000Z', 1200, '2026-05-30T01:58:00.000Z');
    insertRow(4151, '2026-05-30T05:00:00.000Z', 1100, '2026-05-30T04:59:00.000Z', 1300, '2026-05-30T04:58:00.000Z');
    insertRow(4151, '2026-05-30T09:00:00.000Z', 1200, '2026-05-30T08:59:00.000Z', 1400, '2026-05-30T08:58:00.000Z');
    insertRow(4151, '2026-05-31T03:00:00.000Z', 2100, '2026-05-31T02:59:00.000Z', 2200, '2026-05-31T02:58:00.000Z');

    const series = liveArchive.getSeriesPerDay(getDatabase(), 4151);
    expect(series).toHaveLength(2);
    expect(series[0]).toEqual({
      capturedAt: '2026-05-30T09:00:00.000Z', // the day's newest capture
      kind: 'latest',
      buy: 1200,
      buyTime: '2026-05-30T08:59:00.000Z',
      sell: 1400,
      sellTime: '2026-05-30T08:58:00.000Z'
    });
    expect(series[1].capturedAt).toBe('2026-05-31T03:00:00.000Z');
    expect(series[1].buy).toBe(2100);
    expect(series[0].capturedAt < series[1].capturedAt).toBe(true); // ascending
  });

  test('from and to bound the window by captured_at, inclusive on both ends', () => {
    insertRow(4151, '2026-05-30T02:00:00.000Z', 1000, null, 1200, null);
    insertRow(4151, '2026-05-30T05:00:00.000Z', 1100, null, 1300, null);
    insertRow(4151, '2026-05-31T03:00:00.000Z', 2100, null, 2200, null);
    const db = getDatabase();

    // Inclusive from: a boundary at 03:00 excludes the 02:00 row, and the
    // first day still answers with its newest in-window row (05:00).
    expect(
      liveArchive.getSeriesPerDay(db, 4151, { from: '2026-05-30T03:00:00.000Z' }).map((p) => p.capturedAt)
    ).toEqual(['2026-05-30T05:00:00.000Z', '2026-05-31T03:00:00.000Z']);
    // Inclusive to, and a window before any row answers empty.
    expect(
      liveArchive.getSeriesPerDay(db, 4151, { to: '2026-05-30T05:00:00.000Z' }).map((p) => p.buy)
    ).toEqual([1100]);
    expect(
      liveArchive.getSeriesPerDay(db, 4151, {
        from: '2020-01-01T00:00:00.000Z',
        to: '2020-01-02T00:00:00.000Z'
      })
    ).toEqual([]);
  });

  test('an item with no stored rows answers an empty series', () => {
    expect(liveArchive.getSeriesPerDay(getDatabase(), 1513)).toEqual([]);
  });
});

// The coverage readout GET /api/market/status answers (issue #1475): how far
// back the archive reaches and how much it holds.
describe('liveArchive.getCoverage — the archive’s coverage', () => {
  test('an empty archive answers rows 0, items 0, null dates and a span of 0', () => {
    expect(liveArchive.getCoverage(getDatabase())).toEqual({
      rows: 0,
      items: 0,
      first_captured_at: null,
      last_captured_at: null,
      span_days: 0
    });
  });

  test('a seeded 30-day archive answers a 30-day span with the right counts', () => {
    // Three items, one row each on day 0 and day 30, plus two more rows on
    // day 15 for one of them: the span is first to last capture, not the row
    // count, and the item count is distinct ids.
    const base = Date.parse('2026-05-01T10:00:00.000Z');
    const at = (days) => new Date(base + days * 86400000).toISOString();
    insertRow(4151, at(0), 1, null, 2, null);
    insertRow(4151, at(15), 3, null, 4, null);
    insertRow(4151, at(30), 5, null, 6, null);
    insertRow(1513, at(0), 7, null, 8, null);
    insertRow(1513, at(30), 9, null, 10, null);
    insertRow(2227, at(0), 11, null, 12, null);
    insertRow(2227, at(30), 13, null, 14, null);

    expect(liveArchive.getCoverage(getDatabase())).toEqual({
      rows: 7,
      items: 3,
      first_captured_at: at(0),
      last_captured_at: at(30),
      span_days: 30
    });
  });

  test('a span that is not whole days floors, and a single moment spans 0', () => {
    const base = Date.parse('2026-05-01T00:00:00.000Z');
    insertRow(4151, new Date(base).toISOString(), 1, null, 2, null);
    // Thirty and a half days of reach answers 30: the app never rounds a
    // coverage up to a day it has not held.
    insertRow(4151, new Date(base + (30.5 * 86400000)).toISOString(), 3, null, 4, null);
    expect(liveArchive.getCoverage(getDatabase())).toMatchObject({ span_days: 30 });

    // One capture only: first and last are the same row, the span is 0, and
    // the counts still say what is held.
    getDatabase().prepare('DELETE FROM live_price_archive').run();
    insertRow(7936, new Date(base).toISOString(), 5, null, 6, null);
    expect(liveArchive.getCoverage(getDatabase())).toEqual({
      rows: 1,
      items: 1,
      first_captured_at: new Date(base).toISOString(),
      last_captured_at: new Date(base).toISOString(),
      span_days: 0
    });
  });

  test('every coverage read is answered from an index, never the table', () => {
    // The status route answers this per read (issue #1475: no scan on the
    // request path). Pin the plans: the two counts must walk covering indexes
    // and MIN/MAX must each be a single index search — the reason they are
    // separate statements (one SELECT of both would scan the whole index for
    // the pair). The plan rows name the table with the index used, so "USING
    // COVERING INDEX" on every row is the whole pin: a table scan writes a
    // bare `SCAN live_price_archive` with no USING clause.
    const statements = [
      'SELECT COUNT(*) AS n FROM live_price_archive',
      'SELECT COUNT(DISTINCT item_id) AS n FROM live_price_archive',
      'SELECT MIN(captured_at) AS t FROM live_price_archive',
      'SELECT MAX(captured_at) AS t FROM live_price_archive'
    ];
    const db = getDatabase();
    insertRow(4151, '2026-05-01T10:00:00.000Z', 1, null, 2, null);
    for (const sql of statements) {
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
      expect(plan).toHaveLength(1);
      expect(plan[0].detail).toMatch(/USING COVERING INDEX/);
    }
  });
});
