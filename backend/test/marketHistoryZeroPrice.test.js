const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const chartStats = require('../src/services/chartStats');
const marketHistory = require('../src/services/marketHistory');
const { getDatabase } = require('../src/models/database');

// Issue #943: a stored 0-price day means "the day's price is unknown" — a row
// is stored when price > 0 OR volume > 0, so a snapshot day the catalogue had
// volume for but no price for (a price-module outage) stores price 0 — never
// "a day at 0". #921 applied that rule to the Screener's stats
// (marketStore.statsFromSeries); the item page's history path must serve it
// too: no stored 0-price day may reach the chart as a quote on either branch,
// and the ma30/ma90/ma200/median90 overlays must compute over priced points
// only, instead of averaging 0s in. Volume and day counts keep every stored
// row.

const MAPPING = [
  { id: 4151, name: 'Abyssal whip', examine: 'fixture', members: true, icon: null, highalch: 72000, lowalch: 48000, limit: 4, value: 120001, price: 1523456, volume: 1234 }
];

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedDaily(itemId, rows) {
  const stmt = getDatabase().prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  for (const row of rows) {
    stmt.run(itemId, row.day, row.price, row.volume === undefined ? 10 : row.volume);
  }
}

beforeEach(() => {
  getDatabase().prepare('DELETE FROM price_history').run();
  getDatabase().prepare('DELETE FROM live_price_archive').run();
  // The backfill's 6h rate-limit marker persists with the database.
  getDatabase().prepare("DELETE FROM market_meta WHERE key LIKE 'backfill:%'").run();
  weirdgloop.getItemMapping.mockResolvedValue(MAPPING);
  weirdgloop.getItemMappingCached.mockReturnValue(MAPPING);
  weirdgloop.getLast90d.mockReset();
  weirdgloop.getLast90d.mockResolvedValue([]);
});

describe('chartStats.buildOverlays with stored 0-price days', () => {
  test('a 0-price day does not drag any moving average down', () => {
    const priced = Array.from({ length: 200 }, (_, i) => ({ day: `d${i}`, price: 1000 }));
    // A snapshot day mid-window the catalogue had volume for but no price for.
    const withZero = priced.map((p, i) => (i === 190 ? { day: p.day, price: 0 } : p));
    const clean = chartStats.buildOverlays(priced);
    const mixed = chartStats.buildOverlays(withZero);
    // The unknown day must not move any overlay figure around it, and the
    // value at its own position is its window's priced mean, not a drag.
    expect(mixed.ma30[199]).toBe(clean.ma30[199]);
    expect(mixed.ma90[199]).toBe(clean.ma90[199]);
    expect(mixed.ma200[199]).toBe(clean.ma200[199]);
    expect(mixed.ma30[190]).toBe(1000);
  });

  test('an unpriced latest day carries its window\'s priced mean, never the 0', () => {
    const priced = Array.from({ length: 200 }, (_, i) => ({ day: `d${i}`, price: 1000 }));
    // Today's snapshot had volume but no price: the last day stores 0.
    const withZero = priced.map((p, i) => (i === 199 ? { day: p.day, price: 0 } : p));
    const mixed = chartStats.buildOverlays(withZero);
    // 29 of the last 30 stored days hold real quotes; the mean stays on them.
    expect(mixed.ma30[199]).toBe(1000);
    expect(mixed.ma90[199]).toBe(1000);
    expect(mixed.ma200[199]).toBe(1000);
    expect(mixed.median90[198]).toBe(1000);
  });

  test('a window with no priced data is null, not 0', () => {
    const zeros = Array.from({ length: 40 }, (_, i) => ({ day: `d${i}`, price: 0 }));
    const overlays = chartStats.buildOverlays(zeros);
    expect(overlays.ma30.every((v) => v === null)).toBe(true);
    expect(overlays.ma90.every((v) => v === null)).toBe(true);
    expect(overlays.ma200.every((v) => v === null)).toBe(true);
    expect(overlays.median90.every((v) => v === null)).toBe(true);
  });

  test('zeros cannot become the 90-day median', () => {
    const series = Array.from({ length: 90 }, (_, i) =>
      i < 46 ? { day: `d${i}`, price: 0 } : { day: `d${i}`, price: 1000 }
    );
    const overlays = chartStats.buildOverlays(series);
    expect(overlays.median90[89]).toBe(1000);
  });

  test('the returned arrays stay index-aligned with the input series', () => {
    const series = [
      { day: 'a', price: 10 },
      { day: 'b', price: 0, volume: 55 }, // the unknown-price day
      { day: 'c', price: 20 }
    ];
    const overlays = chartStats.buildOverlays(series);
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(overlays[key]).toHaveLength(3);
      expect(overlays[key][1]).toBeNull();
    }
    expect(overlays.ma30).toEqual([null, null, null]);

    const longer = Array.from({ length: 35 }, (_, i) => ({ day: `d${i}`, price: i + 1 }));
    longer[20] = { day: 'd20', price: 0, volume: 9 };
    const mixed = chartStats.buildOverlays(longer);
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(mixed[key]).toHaveLength(35);
      expect(mixed[key][20]).toBeNull();
    }
    // The windows still count stored points: ma30 turns on at the 30th stored
    // day, averaging the 29 priced quotes the window holds (the unknown day
    // contributes nothing, so the mean stays on the real quotes).
    expect(mixed.ma30[28]).toBeNull();
    const firstWindow = longer.slice(0, 30).filter((p) => p.price > 0).map((p) => p.price);
    expect(mixed.ma30[29]).toBe(firstWindow.reduce((sum, v) => sum + v, 0) / firstWindow.length);
  });
});

describe('marketHistory.buildRange with a stored 0-price day', () => {
  test('the unknown-price day joins the labelled gaps, never the points', () => {
    const now = Date.now();
    const day = (n) => new Date(now - n * 86400000).toISOString().slice(0, 10);
    const { points, gaps } = marketHistory.buildRange({
      dailyRows: [
        { day: day(2), price: 100, volume: 10 },
        { day: day(1), price: 0, volume: 55 },
        { day: day(0), price: 200, volume: 10 }
      ],
      archiveRows: [],
      fromDay: day(2),
      toDay: day(0),
      now
    });
    expect(points.map((p) => ({ day: p.day, price: p.price }))).toEqual([
      { day: day(2), price: 100 },
      { day: day(0), price: 200 }
    ]);
    expect(gaps).toEqual([{ from: day(1), to: day(1), days: 1, kind: 'no stored data' }]);
  });
});

describe('marketHistory.archivePrice with a stored 0 side', () => {
  test('a 0 side is an unknown side, never a quote', () => {
    // A Grand Exchange price is never really 0, the same rule the daily path
    // already applies (#921/#943): the coordinate is the priced side alone.
    expect(marketHistory.archivePrice({ buy: 0, sell: 40 })).toBe(40);
    expect(marketHistory.archivePrice({ buy: 500, sell: 0 })).toBe(500);
    // Both sides unknown: no coordinate at all.
    expect(marketHistory.archivePrice({ buy: 0, sell: 0 })).toBeNull();
    expect(marketHistory.archivePrice({ buy: 0, sell: null })).toBeNull();
    // Two priced sides keep the midpoint.
    expect(marketHistory.archivePrice({ buy: 400, sell: 600 })).toBe(500);
  });

  test('an archive row with both sides unknown joins the labelled gap', () => {
    const now = Date.now();
    const day = (n) => new Date(now - n * 86400000).toISOString().slice(0, 10);
    const { points, gaps } = marketHistory.buildRange({
      dailyRows: [],
      archiveRows: [
        { capturedAt: `${day(1)}T05:00:00.000Z`, kind: 'latest', buy: 0, buyTime: null, sell: 0, sellTime: null },
        { capturedAt: `${day(0)}T05:00:00.000Z`, kind: 'latest', buy: 0, buyTime: null, sell: 40, sellTime: null }
      ],
      fromDay: day(1),
      toDay: day(0),
      now
    });
    // The first day stored no priced side: a gap label, not a 0 quote. The
    // second serves its priced side alone, never a midpoint with the 0.
    expect(points.map((p) => p.price)).toEqual([40]);
    expect(gaps).toEqual([{ from: day(1), to: day(1), days: 1, kind: 'no stored data' }]);
  });
});

describe('GET /api/market/history/:itemId (legacy last-90) with a stored 0-price day', () => {
  test('the view reaches past unpriced rows so ma200 covers its whole window', async () => {
    // 400 stored days, 50 of them unknown-price days inside the newest 289
    // raw rows: 289 is only enough for a full ma200 window when every one of
    // those rows is priced. 350 priced rows are stored, so the 200-day average
    // is defined at the first served point (which has 260 priced
    // predecessors) if the read reaches the whole store.
    const rows = [];
    for (let i = 0; i < 400; i += 1) {
      const day = dayOffset(399 - i);
      rows.push(i >= 150 && i < 200 ? { day, price: 0, volume: 55 } : { day, price: 1000 + i });
    }
    seedDaily(4151, rows);

    const res = await request(app).get('/api/market/history/4151');
    expect(res.status).toBe(200);
    expect(res.body.points).toHaveLength(90);
    expect(res.body.overlays.ma200[0]).not.toBeNull();
  });

  test('the unknown-price day is not served as a quote; overlays stay priced and aligned', async () => {
    const rows = [];
    for (let i = 0; i < 100; i += 1) {
      const day = dayOffset(99 - i);
      rows.push(i === 89 ? { day, price: 0, volume: 55 } : { day, price: 1000 });
    }
    seedDaily(4151, rows);

    const res = await request(app).get('/api/market/history/4151');
    expect(res.status).toBe(200);
    // The view still serves a full window of 90 quotes — reaching one stored
    // day deeper to fill it — and the unknown-price day is not one of them.
    expect(res.body.points).toHaveLength(90);
    expect(res.body.points[0].day).toBe(dayOffset(90));
    for (const point of res.body.points) {
      expect(point.price).toBeGreaterThan(0);
    }
    expect(res.body.points.some((p) => p.day === dayOffset(10))).toBe(false);
    // Day counts keep every stored row.
    expect(res.body.days_stored).toBe(100);

    // The overlays are computed over priced points only: the unknown-price
    // day must not drag the 30-day average off the served quotes.
    const last30 = res.body.points.slice(-30).map((p) => p.price);
    expect(res.body.overlays.ma30[res.body.overlays.ma30.length - 1]).toBe(
      last30.reduce((sum, v) => sum + v, 0) / last30.length
    );
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(res.body.overlays[key]).toHaveLength(res.body.points.length);
    }
  });
});

describe('GET /api/market/history/:itemId?days= with a stored 0-price day', () => {
  test('the unknown-price day becomes a labelled gap, not a quote', async () => {
    seedDaily(4151, [
      { day: dayOffset(2), price: 100 },
      { day: dayOffset(1), price: 0, volume: 55 },
      { day: dayOffset(0), price: 200 }
    ]);

    const res = await request(app).get('/api/market/history/4151?days=3');
    expect(res.status).toBe(200);
    expect(res.body.points.map((p) => ({ day: p.day, price: p.price }))).toEqual([
      { day: dayOffset(2), price: 100 },
      { day: dayOffset(0), price: 200 }
    ]);
    expect(res.body.gaps).toEqual([
      { from: dayOffset(1), to: dayOffset(1), days: 1, kind: 'no stored data' }
    ]);
    // Day counts keep every stored row.
    expect(res.body.days_stored).toBe(3);
    // The overlays run over the served (all-priced) series.
    expect(res.body.overlays).toEqual(chartStats.buildOverlays(res.body.points));
    for (const key of ['ma30', 'ma90', 'ma200', 'median90']) {
      expect(res.body.overlays[key]).toHaveLength(res.body.points.length);
    }
  });
});
