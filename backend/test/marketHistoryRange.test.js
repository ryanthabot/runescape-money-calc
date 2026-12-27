const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const chartStats = require('../src/services/chartStats');
const marketHistory = require('../src/services/marketHistory');
const { getDatabase } = require('../src/models/database');

// The ranged history read (Vision Goal 9, part 2): ?days=N serves the app's
// own history over the last N UTC days from the live-price archive (hourly
// captured rows) and the daily price_history rows, with explicit gap labels.
// The archive's capture is tested in liveArchive.test.js and its own reader
// route in marketLiveArchive.test.js; here both stores are seeded by hand so
// the merged answer is pinned exactly. Upstream stays mocked.

const MAPPING = [
  { id: 4151, name: 'Abyssal whip', examine: 'fixture', members: true, icon: null, highalch: 72000, lowalch: 48000, limit: 4, value: 120001, price: 1523456, volume: 1234 },
  { id: 1513, name: 'Magic logs', examine: 'fixture', members: true, icon: null, highalch: 96, lowalch: 64, limit: 12000, value: 160, price: 211, volume: 45000 }
];

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedDaily(itemId, rows) {
  const stmt = getDatabase().prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  for (const row of rows) stmt.run(itemId, row.day, row.price, row.volume === undefined ? 10 : row.volume);
}

// `count` consecutive daily rows ending `toOffset` days ago (one per day).
function seedDailyRun(itemId, count, toOffset, priceOf = (i) => i + 1) {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    rows.push({ day: dayOffset(toOffset + i), price: priceOf(i) });
  }
  seedDaily(itemId, rows);
}

function seedArchive(itemId, rows) {
  const stmt = getDatabase().prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  for (const row of rows) {
    stmt.run(itemId, row.capturedAt, row.buy, row.buyTime, row.sell, row.sellTime);
  }
}

beforeAll(() => {
  weirdgloop.getItemMapping.mockResolvedValue(MAPPING);
  // The route reads the display name from the warm catalogue
  // (getItemMappingCached), which in the real service holds the same array
  // getItemMapping serves when healthy.
  weirdgloop.getItemMappingCached.mockReturnValue(MAPPING);
});

beforeEach(() => {
  // Each test starts from empty stores: the file's throwaway database
  // persists across tests.
  getDatabase().prepare('DELETE FROM price_history').run();
  getDatabase().prepare('DELETE FROM live_price_archive').run();
  // The backfill's 6h rate-limit marker persists with the database, so clear
  // it too: each test's backfill must start fresh.
  getDatabase().prepare("DELETE FROM market_meta WHERE key LIKE 'backfill:%'").run();
  weirdgloop.getItemMapping.mockResolvedValue(MAPPING);
  weirdgloop.getItemMappingCached.mockReturnValue(MAPPING);
  weirdgloop.getLast90d.mockReset();
  weirdgloop.getLast90d.mockResolvedValue([]);
});

describe('GET /api/market/history/:itemId?days=', () => {
  test('a 180-day range answers days older than the upstream window from the daily store', async () => {
    seedDailyRun(4151, 180, 0);

    const res = await request(app).get('/api/market/history/4151?days=180');
    expect(res.status).toBe(200);
    expect(res.body.itemId).toBe(4151);
    expect(res.body.name).toBe('Abyssal whip');
    expect(res.body.range.days).toBe(180);
    expect(res.body.points).toHaveLength(180);
    expect(res.body.gaps).toEqual([]);

    // Every point is a stored daily row, kind and age included, oldest first.
    expect(res.body.points[0]).toMatchObject({
      at: `${dayOffset(179)}T00:00:00.000Z`,
      kind: 'daily',
      day: dayOffset(179),
      price: 180,
      age: { at: `${dayOffset(179)}T00:00:00.000Z` }
    });
    expect(res.body.points[179]).toMatchObject({ day: dayOffset(0), price: 1, kind: 'daily' });
    for (const point of res.body.points) {
      expect(Number.isInteger(point.age.age_seconds)).toBe(true);
      expect(point.age.age_seconds).toBeGreaterThanOrEqual(0);
    }
    // Rows older than 90 days are served, not trimmed.
    expect(res.body.points.some((p) => p.day < dayOffset(90))).toBe(true);

    expect(res.body.sources.daily.points).toBe(180);
    expect(res.body.sources.archive.points).toBe(0);
    expect(res.body.sources.upstream.window_days).toBe(90);
  });

  test('hourly archive rows older than 90 days are served, and win their day over the daily row', async () => {
    const oldDay = dayOffset(120);
    seedArchive(4151, [
      {
        capturedAt: `${oldDay}T02:00:00.000Z`,
        buy: 1000,
        buyTime: `${oldDay}T01:59:00.000Z`,
        sell: 1200,
        sellTime: `${oldDay}T01:58:00.000Z`
      },
      {
        capturedAt: `${oldDay}T05:00:00.000Z`,
        buy: 1100,
        buyTime: `${oldDay}T04:59:00.000Z`,
        sell: 1300,
        sellTime: `${oldDay}T04:58:00.000Z`
      }
    ]);
    // The same day also has a daily row, and the day before only a daily row.
    seedDaily(4151, [
      { day: oldDay, price: 999 },
      { day: dayOffset(121), price: 111 }
    ]);

    const res = await request(app).get('/api/market/history/4151?days=180');
    expect(res.status).toBe(200);

    // A 180-day range answers one point per day (issue #573): the day's
    // newest archived row, kind and stored ages intact.
    const archived = res.body.points.filter((p) => p.at.startsWith(oldDay));
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({
      price: 1200, // mid of the newest row's 1100 and 1300
      buy: 1100,
      buyTime: `${oldDay}T04:59:00.000Z`,
      sell: 1300,
      sellTime: `${oldDay}T04:58:00.000Z`,
      capturedAt: `${oldDay}T05:00:00.000Z`,
      age: { at: `${oldDay}T05:00:00.000Z` }
    });
    // The archive answers that day: its daily row is not repeated.
    expect(res.body.points.filter((p) => p.kind === 'daily' && p.day === oldDay)).toHaveLength(0);

    // The neighbouring day has no archive rows, so its daily row answers.
    expect(res.body.points).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'daily', day: dayOffset(121), price: 111 })])
    );

    // Ascending by observation time across both sources.
    const times = res.body.points.map((p) => Date.parse(p.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  test('within 90 days a day without archive rows answers from the daily rows, and the backfill still runs', async () => {
    seedDaily(4151, [
      { day: dayOffset(1), price: 100 },
      { day: dayOffset(0), price: 200 }
    ]);
    weirdgloop.getLast90d.mockResolvedValueOnce([[Date.now() - 2 * 86400000, 555, 77]]);

    const res = await request(app).get('/api/market/history/4151?days=180');
    expect(res.status).toBe(200);
    // The response is not blocked on the backfill: the stored rows answer.
    expect(res.body.points).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'daily', day: dayOffset(1), price: 100 }),
        expect.objectContaining({ kind: 'daily', day: dayOffset(0), price: 200 })
      ])
    );
    // The opportunistic 90-day backfill is still triggered for a sparse item.
    expect(weirdgloop.getLast90d).toHaveBeenCalledWith(4151);
  });

  test('uncovered days are labelled gaps, never interpolated or 0-filled points', async () => {
    seedDaily(4151, [
      { day: dayOffset(179), price: 10 },
      { day: dayOffset(100), price: 20 },
      { day: dayOffset(0), price: 30 }
    ]);

    const res = await request(app).get('/api/market/history/4151?days=180');
    expect(res.status).toBe(200);
    expect(res.body.points.map((p) => p.price)).toEqual([10, 20, 30]);
    // No gap day is a point: no null price, no fabricated 0.
    for (const point of res.body.points) {
      expect(Number.isFinite(point.price)).toBe(true);
      expect(point.price).toBeGreaterThan(0);
    }
    expect(res.body.gaps).toEqual([
      { from: dayOffset(178), to: dayOffset(101), days: 78, kind: 'no stored data' },
      { from: dayOffset(99), to: dayOffset(1), days: 99, kind: 'no stored data' }
    ]);
  });

  test('overlays keep the existing definitions over the served days', async () => {
    // 120 daily rows plus one hourly archive row on the oldest day: a merged
    // series of 120 points, older than the upstream window included (the
    // oldest day's second archive row downsamples away — a long range answers
    // one point per day, issue #573 — and the archive still wins the day).
    seedDailyRun(4151, 120, 0, (i) => (i % 9) + 1);
    seedArchive(4151, [
      {
        capturedAt: `${dayOffset(119)}T02:00:00.000Z`,
        buy: 500,
        buyTime: `${dayOffset(119)}T01:59:00.000Z`,
        sell: 700,
        sellTime: `${dayOffset(119)}T01:58:00.000Z`
      },
      {
        capturedAt: `${dayOffset(119)}T06:00:00.000Z`,
        buy: 600,
        buyTime: `${dayOffset(119)}T05:59:00.000Z`,
        sell: 800,
        sellTime: `${dayOffset(119)}T05:58:00.000Z`
      }
    ]);

    const res = await request(app).get('/api/market/history/4151?days=180');
    expect(res.status).toBe(200);
    const points = res.body.points;
    expect(points).toHaveLength(120);

    // The route's overlays are chartStats.buildOverlays over one point per
    // stored UTC day (issue #1237), mapped back onto the served points by
    // day. This item stores nothing before the window, so the per-day series
    // is exactly the served days and the arrays equal the overlays over the
    // served points: a 30-day moving average and the 90-day median, windows
    // counted in stored days.
    const prices = points.map((p) => p.price);
    expect(res.body.overlays).toEqual(chartStats.buildOverlays(points));
    expect(res.body.overlays.ma30).toEqual(chartStats.movingAverage(prices, 30));
    expect(res.body.overlays.ma90).toEqual(chartStats.movingAverage(prices, 90));
    expect(res.body.overlays.ma200).toEqual(chartStats.movingAverage(prices, 200));
    const expectedMedian90 = prices.map((_, i) =>
      i + 1 < 90 ? null : chartStats.median(prices.slice(i - 89, i + 1))
    );
    expect(res.body.overlays.median90).toEqual(expectedMedian90);
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(res.body.overlays[key]).toHaveLength(points.length);
    }
  });

  test('overlays stay aligned with the points across a gap', async () => {
    seedDaily(4151, [
      { day: dayOffset(179), price: 10 },
      { day: dayOffset(100), price: 20 },
      { day: dayOffset(0), price: 30 }
    ]);

    const res = await request(app).get('/api/market/history/4151?days=180');
    expect(res.status).toBe(200);
    expect(res.body.gaps.length).toBe(2);
    expect(res.body.overlays).toEqual(chartStats.buildOverlays(res.body.points));
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(res.body.overlays[key]).toHaveLength(3);
    }
  });

  test('on an hourly range the overlay windows are counted in days, not captures', async () => {
    // The drawn window: seven days answered hourly, every capture of a day
    // carrying that day's one price (mid = 1500 - 10 * days ago; the stored
    // sides sit 1 either side of it). The warm-up: a daily row for every day
    // back to a year, so the overlay series — one point per stored UTC day —
    // holds over 200 stored days behind the window and even the 200-day
    // average can fill at the window's first point. Under the old
    // point-count windows the first point's ma30 was null and the newest
    // point's was the mean of the last 30 captures (about a day of prices).
    const priceOfDay = (daysAgo) => 100000 - 10 * daysAgo;
    const dayIndexOf = (day) =>
      Math.round((Date.parse(`${dayOffset(0)}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000);
    for (let daysAgo = 0; daysAgo < 7; daysAgo += 1) {
      const day = dayOffset(daysAgo);
      const rows = [];
      for (let h = 0; h < 24; h += 1) {
        const hh = String(h).padStart(2, '0');
        rows.push({
          capturedAt: `${day}T${hh}:00:00.000Z`,
          buy: priceOfDay(daysAgo) - 1,
          buyTime: `${day}T${hh}:00:00.000Z`,
          sell: priceOfDay(daysAgo) + 1,
          sellTime: `${day}T${hh}:00:00.000Z`
        });
      }
      seedArchive(4151, rows);
    }
    const dailyRows = [];
    for (let daysAgo = 7; daysAgo <= 364; daysAgo += 1) {
      dailyRows.push({ day: dayOffset(daysAgo), price: priceOfDay(daysAgo) });
    }
    seedDaily(4151, dailyRows);

    const res = await request(app).get('/api/market/history/4151?days=7');
    expect(res.status).toBe(200);
    const { points, overlays } = res.body;

    // The drawn series keeps its hourly density: the overlays changed, not
    // the points. (Which of today's captured hours are in the window depends
    // on the time of day the suite runs at; every drawn point of a day
    // carries that day's one price, so the assertions below are not.)
    expect(points.length).toBeGreaterThanOrEqual(145);
    expect(points.length).toBeLessThanOrEqual(7 * 24);
    for (const point of points) {
      expect(point.kind).toBe('latest');
      expect(point.price).toBe(priceOfDay(dayIndexOf(point.at.slice(0, 10))));
    }

    // Every window is a mean of per-day prices (the days' prices run in
    // steps of 10, so a window's mean is the mean of its first and last
    // day's price). The first drawn point sits on dayOffset(6): its 30-day
    // window is the days dayOffset(35)..dayOffset(6).
    expect(points[0].at).toBe(`${dayOffset(6)}T00:00:00.000Z`);
    expect(overlays.ma30[0]).toBe((priceOfDay(35) + priceOfDay(6)) / 2);
    expect(overlays.ma90[0]).toBe((priceOfDay(95) + priceOfDay(6)) / 2);
    // Its 200-day window is fully stored too: the warm-up reaches it.
    expect(overlays.ma200[0]).toBe((priceOfDay(205) + priceOfDay(6)) / 2);

    // Two captures of the same day share that day's one overlay value, and
    // the arrays stay index-aligned with the points.
    const byDay = new Map();
    points.forEach((point, i) => {
      const day = point.at.slice(0, 10);
      if (!byDay.has(day)) byDay.set(day, new Set());
      byDay.get(day).add(overlays.ma30[i]);
    });
    expect(byDay.size).toBe(7);
    for (const [day, values] of byDay) {
      expect(values.size).toBe(1);
      const daysAgo = dayIndexOf(day);
      expect(values.has((priceOfDay(daysAgo + 29) + priceOfDay(daysAgo)) / 2)).toBe(true);
    }
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(overlays[key]).toHaveLength(points.length);
    }

    // The newest point's 90-day median is the median of the 90 stored days
    // behind it (90 even values around priceOfDay(44)/priceOfDay(45)).
    expect(overlays.median90[overlays.median90.length - 1]).toBe((priceOfDay(44) + priceOfDay(45)) / 2);
    expect(overlays.ma30[overlays.ma30.length - 1]).toBe((priceOfDay(29) + priceOfDay(0)) / 2);
  });

  test('a short range with no history behind it keeps null overlays: no window is fabricated', async () => {
    // Two window days answered hourly, nothing stored before the window: the
    // per-day overlay series holds two days, so every window answers null.
    // The chips dim; no average is drawn over captures. Under the old
    // point-count windows ma30 lit after 29 captures (little over a day).
    const rows = [];
    for (const daysAgo of [2, 1]) {
      const day = dayOffset(daysAgo);
      for (let h = 0; h < 24; h += 1) {
        const hh = String(h).padStart(2, '0');
        rows.push({
          capturedAt: `${day}T${hh}:00:00.000Z`,
          buy: 999,
          buyTime: `${day}T${hh}:00:00.000Z`,
          sell: 1001,
          sellTime: `${day}T${hh}:00:00.000Z`
        });
      }
    }
    seedArchive(4151, rows);

    const res = await request(app).get('/api/market/history/4151?days=3');
    expect(res.status).toBe(200);
    expect(res.body.points).toHaveLength(48);
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(res.body.overlays[key]).toHaveLength(48);
      for (const value of res.body.overlays[key]) expect(value).toBeNull();
    }
  });

  test('a daily range gains the warm-up: the averages fill from the days before the window', async () => {
    // 300 stored days; the asked 180-day window leaves 120 of them behind it.
    // ma30 fills at the window's first point from those days (price(i days
    // ago) = 1000 + i); ma200 cannot — 200 stored days do not trail the
    // window's first day — and fills by the window's end. Before the warm-up
    // the first 29 points' ma30 was null whatever history was stored.
    seedDailyRun(4151, 300, 0, (i) => 1000 + i);

    const res = await request(app).get('/api/market/history/4151?days=180');
    expect(res.status).toBe(200);
    expect(res.body.points).toHaveLength(180);
    const { overlays } = res.body;
    // The first drawn point is dayOffset(179): its 30-day window is the
    // stored days dayOffset(208)..dayOffset(179) — prices 1208..1179.
    expect(overlays.ma30[0]).toBe((1208 + 1179) / 2);
    // Its 200-day window would need dayOffset(378)..dayOffset(179): only 121
    // stored days exist there, so the average stays null rather than
    // pretending to a window it cannot fill.
    expect(overlays.ma200[0]).toBeNull();
    // By today the 200-day window is fully stored: prices 1000..1199.
    expect(overlays.ma200[179]).toBe(1099.5);
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(overlays[key]).toHaveLength(180);
    }
  });

  test('days is validated: junk, 0 and past the retention cap answer 400', async () => {
    const junk = await request(app).get('/api/market/history/4151?days=six-months');
    expect(junk.status).toBe(400);
    expect(junk.body.error.message).toBe('days must be a whole number');

    const zero = await request(app).get('/api/market/history/4151?days=0');
    expect(zero.status).toBe(400);
    expect(zero.body.error.message).toBe('days must be at least 1');

    const tooLong = await request(app).get('/api/market/history/4151?days=401');
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.message).toBe('days must be at most 400');

    const capped = await request(app).get('/api/market/history/4151?days=400');
    expect(capped.status).toBe(200);
    expect(capped.body.range.days).toBe(400);
  });

  test('an unknown or non-numeric item still answers 404', async () => {
    const unknown = await request(app).get('/api/market/history/999999?days=180');
    expect(unknown.status).toBe(404);
    const nonNumeric = await request(app).get('/api/market/history/abc?days=180');
    expect(nonNumeric.status).toBe(404);
  });

  test('a dense archive answers a long range with a bounded point count, not every hourly row', async () => {
    // The hourly capture's worst case: one change-only row per hourly tick
    // for the whole 400-day retention window. The ranged read must serve a
    // bounded series (a documented constant), not all ~9,600 rows.
    const now = Date.now();
    const rows = [];
    for (let k = 0; k < 400 * 24; k += 1) {
      const capturedAt = new Date(now - k * 3600000).toISOString();
      rows.push({
        capturedAt,
        buy: 1000 + (k % 7),
        buyTime: capturedAt,
        sell: 1100 + (k % 7),
        sellTime: capturedAt
      });
    }
    seedArchive(4151, rows);

    const res = await request(app).get('/api/market/history/4151?days=400');
    expect(res.status).toBe(200);
    // The documented bound: one point per UTC day, and the window cannot hold
    // more days than the retention cap (fromDay..today). The window holds
    // 9,600 rows; serving all of them is the unbounded read this test pins
    // against.
    expect(res.body.points.length).toBeLessThanOrEqual(marketHistory.RANGE_MAX_DAYS + 1);
    // The bounded series stays truthful: every point keeps its kind and ages,
    // and no covered day is relabelled a gap.
    expect(res.body.points.length).toBeGreaterThan(0);
    for (const point of res.body.points) {
      expect(point.kind).toBe('latest');
      expect(Number.isFinite(point.price)).toBe(true);
      expect(point.age).toMatchObject({ at: point.capturedAt });
    }
    expect(res.body.gaps).toEqual([]);
    const times = res.body.points.map((p) => Date.parse(p.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    // Seeding 9,600 hourly rows is this case's setup cost, not the thing
    // under test, and a busy CI runner can push it past jest's 5 s default;
    // like every long-running test in this repo it carries its own bound.
  }, 30000);

  test('beyond the 90-day default a long range answers one point per day: that day\'s newest archive row', async () => {
    // One day of the 180-day window holds three hourly archive rows; the
    // downsampled long range serves the day once — its newest row — while the
    // kind and ages stay the stored ones.
    const day = dayOffset(100);
    seedArchive(4151, [
      {
        capturedAt: `${day}T02:00:00.000Z`,
        buy: 1000,
        buyTime: `${day}T01:59:00.000Z`,
        sell: 1200,
        sellTime: `${day}T01:58:00.000Z`
      },
      {
        capturedAt: `${day}T05:00:00.000Z`,
        buy: 1100,
        buyTime: `${day}T04:59:00.000Z`,
        sell: 1300,
        sellTime: `${day}T04:58:00.000Z`
      },
      {
        capturedAt: `${day}T09:00:00.000Z`,
        buy: 1200,
        buyTime: `${day}T08:59:00.000Z`,
        sell: 1400,
        sellTime: `${day}T08:58:00.000Z`
      }
    ]);

    const res = await request(app).get('/api/market/history/4151?days=180');
    expect(res.status).toBe(200);
    const archived = res.body.points.filter((p) => p.at.startsWith(day));
    expect(archived).toHaveLength(1); // the day answers once, not three times
    expect(archived[0]).toMatchObject({
      kind: 'latest',
      capturedAt: `${day}T09:00:00.000Z`, // the day's newest row
      buy: 1200,
      buyTime: `${day}T08:59:00.000Z`,
      sell: 1400,
      sellTime: `${day}T08:58:00.000Z`,
      price: 1300 // mid of the stored sides
    });
  });

  test('ranges within the 90-day default keep every hourly row', async () => {
    // Two of the three window days, densely captured at fixed UTC hours: the
    // short range still serves all 48 hourly rows — only long ranges
    // downsample. The times are chosen inside the window whichever time of
    // day the suite runs at (from = dayOffset(2)T00:00Z, now >= dayOffset(1)T23:00Z).
    const rows = [];
    for (const d of [2, 1]) {
      const day = dayOffset(d);
      for (let h = 0; h < 24; h += 1) {
        const hh = String(h).padStart(2, '0');
        rows.push({
          capturedAt: `${day}T${hh}:00:00.000Z`,
          buy: 2000 + d * 24 + h,
          buyTime: `${day}T${hh}:00:00.000Z`,
          sell: 2100 + d * 24 + h,
          sellTime: `${day}T${hh}:00:00.000Z`
        });
      }
    }
    seedArchive(4151, rows);

    const res = await request(app).get('/api/market/history/4151?days=3');
    expect(res.status).toBe(200);
    expect(res.body.points).toHaveLength(48);
    for (const point of res.body.points) {
      expect(point.kind).toBe('latest');
      expect(point.buy).toBeGreaterThanOrEqual(2000);
    }

    // The boundary from below: a range of exactly the default window keeps
    // the hourly rows too — downsampling starts beyond it.
    const atDefault = await request(app).get('/api/market/history/4151?days=90');
    expect(atDefault.status).toBe(200);
    expect(atDefault.body.points).toHaveLength(48);
  });

  test('without days the response keeps the legacy last-90 shape', async () => {
    seedDailyRun(4151, 100, 0);

    const res = await request(app).get('/api/market/history/4151');
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(90);
    expect(res.body.points).toHaveLength(90);
    expect(res.body.days_stored).toBe(100);
    expect(Object.keys(res.body.points[0]).sort()).toEqual(['day', 'price', 'volume']);
    expect(res.body.range).toBeUndefined();
    expect(res.body.gaps).toBeUndefined();
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(res.body.overlays[key]).toHaveLength(90);
    }
  });
});
