const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePrices = require('../src/services/livePrices');
const { getDatabase } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');

// Issue #341: the summary's four market-overview lists, built only from the
// catalogue, the stored daily history and the live feed's reported averages.
// Each file gets a fresh throwaway database; items are namespaced per test so
// one test's stored history cannot leak into another's lists.

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedHistory(itemId, prices, volume = 10) {
  const db = getDatabase();
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  prices.forEach((price, i) => {
    stmt.run(itemId, dayOffset(prices.length - 1 - i), price, volume);
  });
}

// Flush until every pending stats scan has finished (issue #925 made the
// scan chunked, so a rebuild spans several event-loop turns): a call with no
// chunk of the aggregate scan in it and a flush turn with no chunk in it,
// back to back. One flush turn runs exactly one chunk of a running scan.
async function settleStatsRebuild(db) {
  const isScanSql = (sql) =>
    /^SELECT item_id, day, price, volume FROM price_history WHERE day >= /.test(sql);
  const hadOwn = Object.prototype.hasOwnProperty.call(db, 'prepare');
  const prevPrepare = db.prepare;
  const orig = db.prepare.bind(db);
  let chunks = 0;
  db.prepare = (sql, ...args) => {
    const stmt = orig(sql, ...args);
    if (isScanSql(sql)) {
      const origAll = stmt.all.bind(stmt);
      stmt.all = (...a) => {
        chunks += 1;
        return origAll(...a);
      };
    }
    return stmt;
  };
  try {
    for (let i = 0; i < 500; i += 1) {
      chunks = 0;
      await marketStore.buildStatsMap(db);
      const inCall = chunks;
      chunks = 0;
      await new Promise((resolve) => setImmediate(resolve));
      if (inCall === 0 && chunks === 0) return;
    }
    throw new Error('stats rebuild did not settle within 500 flush turns');
  } finally {
    if (hadOwn) db.prepare = prevPrepare;
    else delete db.prepare;
  }
}

function item(id, name, extra = {}) {
  return {
    id,
    name,
    examine: 'fixture',
    members: false,
    icon: null,
    highalch: 1,
    lowalch: 0,
    limit: 100,
    value: 100,
    price: 100,
    volume: 10,
    ...extra
  };
}

function averages(items, blockTime) {
  return { items, blockTime, fetchedAt: blockTime };
}

function liveEntry(buy, sell, buyVolume = 0, sellVolume = 0) {
  return { buy, sell, buyVolume, sellVolume };
}

async function summary() {
  // A write makes buildStatsMap serve its previous map and rebuild out of
  // band; settle that so the request sees the history this test seeded.
  await marketStore.buildStatsMap(getDatabase());
  await settleStatsRebuild(getDatabase());
  const res = await request(app).get('/api/market/summary');
  expect(res.status).toBe(200);
  return res.body;
}

describe('GET /api/market/summary market-overview lists', () => {
  it('most_traded is capped at 100 and ties resolve by id, ranked from the own store', async () => {
    const items = Array.from({ length: 101 }, (_, i) => item(1000 + i, `Traded ${i}`));
    for (const entry of items) seedHistory(entry.id, [10, 10, 10], 50);

    weirdgloop.getItemMapping.mockResolvedValueOnce(items);
    const body = await summary();

    expect(body.most_traded).toHaveLength(100);
    expect(body.most_traded.map((row) => row.id)).toEqual(
      Array.from({ length: 100 }, (_, i) => 1000 + i)
    );
    expect(body.most_traded.some((row) => row.id === 1100)).toBe(false); // the 101st
    expect(body.most_traded[0].trailing_volume).toMatchObject({
      value: 50,
      kind: 'stored daily volume (mean over window)'
    });
    expect(body.most_traded[0].trailing_volume.age.at).toBe(dayOffset(0));
    expect(body.most_traded[0].window).toEqual({
      days: 3,
      from_day: dayOffset(2),
      to_day: dayOffset(0)
    });
  });

  it('movers_guide keeps the signed direction and breaks magnitude ties by id', async () => {
    seedHistory(2010, [100, 100, 150], 10); // +50%
    seedHistory(2009, [100, 100, 50], 10); // -50%, same magnitude, lower id
    seedHistory(2011, [100, 100, 120], 10); // +20%

    weirdgloop.getItemMapping.mockResolvedValueOnce([
      item(2010, 'Riser'),
      item(2009, 'Faller'),
      item(2011, 'Small riser')
    ]);
    const body = await summary();

    expect(body.movers_guide.map((row) => row.id)).toEqual([2009, 2010, 2011]);
    const faller = body.movers_guide[0];
    expect(faller.direction).toBe('down');
    expect(faller.change_pct.value).toBe(-50);
    expect(faller.first).toMatchObject({ value: 100, kind: 'guide price (daily, stored)' });
    expect(faller.last).toMatchObject({ value: 50, kind: 'guide price (daily, stored)' });
    expect(faller.first.age.at).toBe(dayOffset(2));
    expect(faller.last.age.at).toBe(dayOffset(0));
    expect(faller.window).toEqual({ days: 3, from_day: dayOffset(2), to_day: dayOffset(0) });
    expect(body.movers_guide[1].direction).toBe('up');
    expect(body.movers_guide[1].change_pct.value).toBe(50);
  });

  it('movers_guide dates each end with its own priced day past stored 0-price days', async () => {
    // Issue #890's outage day: a stored row with volume but no price is
    // unknown, so the mover's end quotes keep the days they were stored on
    // while the window stays the stored window.
    seedHistory(2070, [100, 100, 150, 0]); // trailing 0-price day
    seedHistory(2071, [0, 100, 100, 150]); // leading 0-price day

    weirdgloop.getItemMapping.mockResolvedValueOnce([
      item(2070, 'Trailing zero'),
      item(2071, 'Leading zero')
    ]);
    const body = await summary();

    const trailing = body.movers_guide.find((row) => row.id === 2070);
    expect(trailing.change_pct.value).toBe(50); // 150 against 100
    expect(trailing.first).toMatchObject({ value: 100, kind: 'guide price (daily, stored)' });
    expect(trailing.first.age.at).toBe(dayOffset(3));
    expect(trailing.last.value).toBe(150);
    expect(trailing.last.age.at).toBe(dayOffset(1)); // the priced day, not the stored 0
    expect(trailing.change_pct.age.at).toBe(dayOffset(1)); // the move completed there
    expect(trailing.window).toEqual({
      days: 4,
      from_day: dayOffset(3),
      to_day: dayOffset(0) // the stored window, whose day has no price
    });

    const leading = body.movers_guide.find((row) => row.id === 2071);
    expect(leading.first.value).toBe(100);
    expect(leading.first.age.at).toBe(dayOffset(2)); // the priced day, not the stored 0
    expect(leading.last.age.at).toBe(dayOffset(0));
  });

  it('movers_live ranks the 5m-vs-1h average move, ties by id, and ages from the feed', async () => {
    const fiveAt = '2026-12-17T22:20:00.000Z';
    const hourAt = '2026-12-17T20:00:00.000Z';
    livePrices.getAverages
      .mockResolvedValueOnce(
        averages(
          {
            2040: liveEntry(110, 110),
            2041: liveEntry(90, 90),
            2042: liveEntry(100, 100), // no move
            2043: liveEntry(500, null) // one side missing: no mid
          },
          fiveAt
        )
      )
      .mockResolvedValueOnce(
        averages(
          {
            2040: liveEntry(100, 100),
            2041: liveEntry(100, 100),
            2042: liveEntry(100, 100),
            2043: liveEntry(100, 100)
          },
          hourAt
        )
      );

    weirdgloop.getItemMapping.mockResolvedValueOnce([
      item(2040, 'Live up'),
      item(2041, 'Live down'),
      item(2042, 'Live flat'),
      item(2043, 'Live half')
    ]);
    const body = await summary();

    expect(body.movers_live.map((row) => row.id)).toEqual([2040, 2041]);
    expect(body.movers_live[0].direction).toBe('up');
    expect(body.movers_live[0].change_pct.value).toBe(10);
    expect(body.movers_live[0].change_pct.age).toEqual({ at: fiveAt, age_seconds: expect.any(Number) });
    expect(body.movers_live[0].avg_5m).toMatchObject({
      value: 110,
      kind: 'live reported average (5m, buy/sell mid)'
    });
    expect(body.movers_live[0].avg_1h).toMatchObject({
      value: 100,
      kind: 'live reported average (1h, buy/sell mid)'
    });
    expect(body.movers_live[0].avg_1h.age.at).toBe(hourAt);
    expect(body.movers_live[1].direction).toBe('down');
    expect(body.movers_live[1].change_pct.value).toBe(-10);
  });

  it('volume_anomalies includes the ratio boundary and ranks by ratio', async () => {
    seedHistory(2030, [100, 100, 100], 2400); // hourly equivalent 100
    seedHistory(2031, [100, 100, 100], 2400);
    seedHistory(2032, [100, 100, 100], 2400);
    const liveAt = '2026-12-17T20:00:00.000Z';
    livePrices.getAverages
      .mockResolvedValueOnce(averages({}, '2026-12-17T22:20:00.000Z'))
      .mockResolvedValueOnce(
        averages(
          {
            2030: liveEntry(100, 100, 200, 0), // exactly 2x
            2031: liveEntry(100, 100, 199, 0), // just below
            2032: liveEntry(100, 100, 300, 100) // 4x
          },
          liveAt
        )
      );

    weirdgloop.getItemMapping.mockResolvedValueOnce([
      item(2030, 'At boundary'),
      item(2031, 'Below boundary'),
      item(2032, 'Well above')
    ]);
    const body = await summary();

    expect(body.volume_anomalies.map((row) => row.id)).toEqual([2032, 2030]);
    const boundary = body.volume_anomalies[1];
    expect(boundary.threshold).toBe(2);
    expect(boundary.ratio.value).toBe(2);
    expect(boundary.live_volume_1h).toMatchObject({
      value: 200,
      kind: 'live reported volume (1h, buy+sell)'
    });
    expect(boundary.stored_avg_daily_volume).toMatchObject({
      value: 2400,
      kind: 'stored daily volume average'
    });
    expect(boundary.stored_avg_hourly_volume.value).toBe(100);
    expect(boundary.live_volume_1h.age.at).toBe(liveAt);
    expect(body.volume_anomalies[0].ratio.value).toBe(4);
  });

  it('movers_live is empty and volume_anomalies still come from 1h when getAverages(5m) rejects', async () => {
    seedHistory(2050, [100, 100, 100], 2400);
    const liveAt = '2026-12-17T20:00:00.000Z';
    livePrices.getAverages
      .mockRejectedValueOnce(new Error('5m feed down'))
      .mockResolvedValueOnce(averages({ 2050: liveEntry(100, 100, 200, 0) }, liveAt));

    weirdgloop.getItemMapping.mockResolvedValueOnce([item(2050, 'Five down')]);
    const body = await summary();

    expect(body.movers_live).toEqual([]);
    expect(body.volume_anomalies.map((row) => row.id)).toEqual([2050]);
  });

  it('movers_live and volume_anomalies are both empty when getAverages(1h) rejects', async () => {
    livePrices.getAverages
      .mockResolvedValueOnce(averages({ 2051: liveEntry(110, 110) }, '2026-12-17T22:20:00.000Z'))
      .mockRejectedValueOnce(new Error('1h feed down'));

    weirdgloop.getItemMapping.mockResolvedValueOnce([item(2051, 'Hour down')]);
    const body = await summary();

    expect(body.movers_live).toEqual([]);
    expect(body.volume_anomalies).toEqual([]);
  });

  it('guide-backed lists stay populated when both averages feeds reject', async () => {
    seedHistory(2060, [100, 100, 150], 10);
    livePrices.getAverages
      .mockRejectedValueOnce(new Error('5m feed down'))
      .mockRejectedValueOnce(new Error('1h feed down'));

    weirdgloop.getItemMapping.mockResolvedValueOnce([item(2060, 'Guide mover')]);
    const body = await summary();

    expect(body.movers_live).toEqual([]);
    expect(body.volume_anomalies).toEqual([]);
    expect(body.movers_guide.map((row) => row.id)).toEqual([2060]);
  });

  it('never flags an item without enough stored history: absence is not zero', async () => {
    seedHistory(2020, [100], 1); // one stored day
    livePrices.getAverages
      .mockResolvedValueOnce(averages({}, '2026-12-17T22:20:00.000Z'))
      .mockResolvedValueOnce(
        averages(
          {
            2020: liveEntry(100, 100, 1000000, 0),
            2021: liveEntry(100, 100, 1000000, 0) // no stored history at all
          },
          '2026-12-17T20:00:00.000Z'
        )
      );

    weirdgloop.getItemMapping.mockResolvedValueOnce([
      item(2020, 'One day'),
      item(2021, 'No history')
    ]);
    const body = await summary();

    expect(body.volume_anomalies).toEqual([]);
    expect(body.movers_guide).toEqual([]); // one day has no percentage to state
  });
});
