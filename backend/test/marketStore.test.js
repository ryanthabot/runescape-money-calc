const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');
const marketStore = require('../src/services/marketStore');
const marketSignals = require('../src/services/marketSignals');

// UTC YYYY-MM-DD for n days ago (n=0 -> today)
function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function tsDaysAgo(n) {
  return Date.now() - n * 86400000;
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

function storedRows(itemId) {
  return getDatabase()
    .prepare('SELECT day, price, volume FROM price_history WHERE item_id = ? ORDER BY day ASC')
    .all(itemId);
}

const SNAPSHOT_DUMP = [
  { id: 100, name: 'Traded sword', members: false, icon: null, highalch: 10, lowalch: 5, limit: 100, value: 20, price: 150, volume: 40 },
  { id: 200, name: 'Priced only', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 1, price: 5, volume: null },
  { id: 300, name: 'Volume only', members: false, icon: null, highalch: 0, lowalch: 0, limit: null, value: 1, price: null, volume: 70 },
  { id: 400, name: 'Fully empty', members: false, icon: null, highalch: 0, lowalch: 0, limit: null, value: 1, price: 0, volume: 0 },
  { id: 500, name: 'Null price and volume', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 1, price: null, volume: null }
];

// First in the file, so its "before the first snapshot" case really is: every
// test here shares one database.
describe('marketStore.getLastSnapshot', () => {
  it('is null before the first snapshot of a database', () => {
    expect(marketStore.getLastSnapshot(getDatabase())).toBeNull();
  });

  it('is the time of the latest snapshot, and reading it writes nothing', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SNAPSHOT_DUMP);
    await marketStore.snapshotMarket(getDatabase());
    const first = marketStore.getLastSnapshot(getDatabase());
    expect(Number.isNaN(Date.parse(first))).toBe(false);

    // A fresh registry starts from the stored value, not from memory.
    jest.isolateModules(() => {
      const store = require('../src/services/marketStore');
      expect(store.getLastSnapshot(getDatabase())).toBe(first);
    });

    const callsBefore = weirdgloop.getItemMapping.mock.calls.length;
    const rowsBefore = getDatabase().prepare('SELECT COUNT(*) AS n FROM price_history').get().n;
    expect(marketStore.getLastSnapshot(getDatabase())).toBe(first);
    expect(weirdgloop.getItemMapping.mock.calls.length).toBe(callsBefore); // the read fetched nothing
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM price_history').get().n).toBe(rowsBefore);
  });
});

describe('marketStore.snapshotMarket', () => {
  it('writes a row per item with volume > 0 or price > 0 and skips fully-empty items', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SNAPSHOT_DUMP);

    const written = await marketStore.snapshotMarket(getDatabase());
    expect(written).toBe(3);

    const rows = getDatabase().prepare('SELECT item_id, day, price, volume FROM price_history ORDER BY item_id').all();
    expect(rows.map((r) => r.item_id)).toEqual([100, 200, 300]);
    expect(rows.every((r) => r.day === dayOffset(0))).toBe(true);
    expect(rows[0]).toMatchObject({ price: 150, volume: 40 });
    expect(rows[1]).toMatchObject({ price: 5, volume: 0 }); // null volume stored as 0
    expect(rows[2]).toMatchObject({ price: 0, volume: 70 }); // null price stored as 0

    const meta = getDatabase().prepare("SELECT value FROM market_meta WHERE key = 'last_snapshot'").get();
    expect(meta).toBeDefined();
    expect(Date.parse(meta.value)).not.toBeNaN();
  });

  it('replaces rather than duplicates rows when re-snapshotting the same day', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(SNAPSHOT_DUMP);
    await marketStore.snapshotMarket(getDatabase());

    const updated = SNAPSHOT_DUMP.map((item) =>
      item.id === 100 ? { ...item, price: 999, volume: 41 } : item
    );
    weirdgloop.getItemMapping.mockResolvedValueOnce(updated);
    await marketStore.snapshotMarket(getDatabase());

    const rows = storedRows(100);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ day: dayOffset(0), price: 999, volume: 41 });
  });
});

describe('marketStore.getHistory', () => {
  it('returns points ascending, limited to the most recent days', () => {
    seedHistory(850, [10, 20, 30]);

    const all = marketStore.getHistory(getDatabase(), 850, 90);
    expect(all.map((p) => p.price)).toEqual([10, 20, 30]);
    expect(all[2].day).toBe(dayOffset(0));

    const lastTwo = marketStore.getHistory(getDatabase(), 850, 2);
    expect(lastTwo.map((p) => p.price)).toEqual([20, 30]);
  });
});

describe('marketStore.computeStats', () => {
  it('computes averages, min/max and deviations from stored history', () => {
    // 8 days: seven at 100, latest at 300
    seedHistory(800, [100, 100, 100, 100, 100, 100, 100, 300]);

    const stats = marketStore.computeStats(getDatabase(), 800);
    expect(stats.daysStored).toBe(8);
    expect(stats.avg7d).toBeCloseTo(900 / 7, 4); // (6x100 + 300) / 7
    expect(stats.avg30d).toBe(125); // (7x100 + 300) / 8
    expect(stats.min30d).toBe(100);
    expect(stats.max30d).toBe(300);
    expect(stats.deviation7dPct).toBeCloseTo((300 - 900 / 7) / (900 / 7) * 100, 4);
    expect(stats.deviation30dPct).toBe(140); // (300 - 125) / 125 * 100
  });

  it('uses the available window when fewer than 7/30 days are stored', () => {
    seedHistory(801, [10, 20, 30]);

    const stats = marketStore.computeStats(getDatabase(), 801);
    expect(stats.daysStored).toBe(3);
    expect(stats.avg7d).toBe(20);
    expect(stats.avg30d).toBe(20);
    expect(stats.deviation7dPct).toBeCloseTo(50, 4); // (30 - 20) / 20
  });

  it('reports daysStored as the true stored count beyond the 90-day stats window', () => {
    // The stats math reads a 90-day series; daysStored must count every
    // stored row, not the window it happened to read.
    seedHistory(810, Array.from({ length: 120 }, (_, i) => (i % 5) + 1));

    const stats = marketStore.computeStats(getDatabase(), 810);
    expect(stats.daysStored).toBe(120); // true stored count, not the 90 cap
    // The averages keep their 30-day window even though more is stored.
    expect(stats.avg30d).toBe(3); // six cycles of [1..5]
  });

  it('returns nulls for every statistic with fewer than 2 days stored', () => {
    seedHistory(802, [500]);

    const stats = marketStore.computeStats(getDatabase(), 802);
    expect(stats).toEqual({
      avg7d: null,
      avg30d: null,
      min30d: null,
      max30d: null,
      deviation7dPct: null,
      deviation30dPct: null,
      median90: null,
      avgVolume: null,
      priorAvgVolume: null,
      latestVolume: null,
      latestDay: null,
      days: 1,
      totalVolume: null,
      firstDay: null,
      firstPrice: null,
      firstPriceDay: null,
      lastPrice: null,
      lastPriceDay: null,
      daysStored: 1
    });
  });

  it('adds the market-signal inputs: window median, volume means and the latest day', () => {
    const db = getDatabase();
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
    );
    // Three days: prices 10, 30, 20 -> median 20; volumes 100, 300, 200.
    [[10, 100], [30, 300], [20, 200]].forEach(([price, volume], i) => {
      stmt.run(803, dayOffset(2 - i), price, volume);
    });

    const stats = marketStore.computeStats(db, 803);
    expect(stats.median90).toBe(20);
    expect(stats.avgVolume).toBe(200); // (100 + 300 + 200) / 3
    expect(stats.priorAvgVolume).toBe(200); // (100 + 300) / 2
    expect(stats.latestVolume).toBe(200);
    expect(stats.latestDay).toBe(dayOffset(0));
  });
});

describe('marketStore.backfillItem', () => {
  it('inserts missing days from upstream history without overwriting stored days', async () => {
    seedHistory(600, [999, 100]); // days -1 (999) and 0 (100); price 999 must survive
    weirdgloop.getLast90d.mockResolvedValueOnce([
      [tsDaysAgo(5), 50, 10],                              // tuple form [ts, price, volume]
      { timestamp: tsDaysAgo(1), price: 60, volume: 11 },  // collides with a stored day -> ignored
      [tsDaysAgo(3), 70, 12]                               // tuple, fresh day
    ]);

    await marketStore.backfillItem(getDatabase(), 600);

    expect(storedRows(600).map((r) => r.price)).toEqual([50, 70, 999, 100]);
    expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(1);
  });

  it('accepts second-granularity timestamps', async () => {
    seedHistory(610, [100]);
    weirdgloop.getLast90d.mockResolvedValueOnce([
      [Math.floor(tsDaysAgo(2) / 1000), 80, 13]
    ]);

    await marketStore.backfillItem(getDatabase(), 610);

    expect(storedRows(610).map((r) => r.price)).toEqual([80, 100]);
  });

  it('is rate-limited to once per 6 hours per item', async () => {
    // Item 600 has 4 stored rows (< 5) but was backfilled moments ago
    const callsBefore = weirdgloop.getLast90d.mock.calls.length;
    await marketStore.backfillItem(getDatabase(), 600);
    expect(weirdgloop.getLast90d.mock.calls.length).toBe(callsBefore); // no new fetch

    // Expire the marker: the next call fetches again
    getDatabase()
      .prepare("UPDATE market_meta SET value = ? WHERE key = ?")
      .run(new Date(Date.now() - 7 * 3600 * 1000).toISOString(), 'backfill:600');
    weirdgloop.getLast90d.mockResolvedValueOnce([]);
    await marketStore.backfillItem(getDatabase(), 600);
    expect(weirdgloop.getLast90d.mock.calls.length).toBe(callsBefore + 1);
  });

  it('skips the upstream fetch when the item already has 5+ stored days', async () => {
    seedHistory(700, [1, 2, 3, 4, 5]);
    const callsBefore = weirdgloop.getLast90d.mock.calls.length;

    await marketStore.backfillItem(getDatabase(), 700);

    expect(weirdgloop.getLast90d.mock.calls.length).toBe(callsBefore);
    expect(storedRows(700)).toHaveLength(5);
  });

  it('does not spend the 6-hour window on a failed fetch', async () => {
    seedHistory(620, [100]);
    const callsBefore = weirdgloop.getLast90d.mock.calls.length;
    weirdgloop.getLast90d.mockRejectedValueOnce(new Error('upstream down'));

    await expect(marketStore.backfillItem(getDatabase(), 620)).rejects.toThrow('upstream down');
    const marker = getDatabase()
      .prepare("SELECT value FROM market_meta WHERE key = 'backfill:620'")
      .get();
    expect(marker).toBeUndefined(); // nothing stored, so nothing may count as backfilled

    // The very next call retries instead of being rate-limited for 6 hours.
    weirdgloop.getLast90d.mockResolvedValueOnce([[tsDaysAgo(2), 42, 3]]);
    await marketStore.backfillItem(getDatabase(), 620);

    expect(weirdgloop.getLast90d.mock.calls.length).toBe(callsBefore + 2);
    expect(storedRows(620).map((r) => r.price)).toContain(42);
  });

  it('does not mark a non-array upstream answer as backfilled', async () => {
    seedHistory(621, [100]);
    const callsBefore = weirdgloop.getLast90d.mock.calls.length;
    weirdgloop.getLast90d.mockResolvedValueOnce({ error: 'not a series' });

    expect(await marketStore.backfillItem(getDatabase(), 621)).toBe(false);
    const marker = getDatabase()
      .prepare("SELECT value FROM market_meta WHERE key = 'backfill:621'")
      .get();
    expect(marker).toBeUndefined();

    weirdgloop.getLast90d.mockResolvedValueOnce([[tsDaysAgo(2), 43, 3]]);
    expect(await marketStore.backfillItem(getDatabase(), 621)).toBe(true);
    expect(weirdgloop.getLast90d.mock.calls.length).toBe(callsBefore + 2);
  });

  it('fetches an item once when two calls race before any marker is written', async () => {
    seedHistory(622, [100]);
    const callsBefore = weirdgloop.getLast90d.mock.calls.length;
    let resolveFetch;
    weirdgloop.getLast90d.mockImplementationOnce(
      () => new Promise((resolve) => { resolveFetch = resolve; })
    );

    const first = marketStore.backfillItem(getDatabase(), 622);
    const second = marketStore.backfillItem(getDatabase(), 622);
    expect(await second).toBe(false); // in flight: skipped, not a second request
    resolveFetch([[tsDaysAgo(2), 44, 3]]);
    expect(await first).toBe(true);

    expect(weirdgloop.getLast90d.mock.calls.length).toBe(callsBefore + 1);
  });
});

describe('marketStore.buildStatsMap window', () => {
  it('reads 90 stored days so the signal median sees history beyond 30 days', async () => {
    const db = getDatabase();
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
    );
    stmt.run(900, dayOffset(60), 100, 40); // older than the former 30-day window
    stmt.run(900, dayOffset(0), 300, 80);

    const stats = (await marketStore.buildStatsMap(db)).get(900);
    expect(stats.median90).toBe(200); // both rows count; the 60-day-old one too
    expect(stats.avgVolume).toBe(60); // (40 + 80) / 2
    expect(stats.priorAvgVolume).toBe(40);
    expect(stats.latestVolume).toBe(80);
    expect(stats.latestDay).toBe(dayOffset(0));
  });
});

// A Grand Exchange price is never really 0: snapshotMarket stores price 0 for
// a day the catalogue had volume but no price (a price-module outage), and
// backfill's INSERT OR IGNORE never overwrites that day. The stats must treat
// a non-positive stored price as unknown: the price figures read only priced
// rows, while volume and day counts keep every stored row — otherwise a 0
// drags the averages and the median down, makes min30d 0, and turns the
// deviations into fake surge/dump signals.
describe('marketStore stats with stored 0-price days', () => {
  // Ascending [price, volume] rows ending today, as snapshotMarket would have
  // stored them.
  function seedDays(itemId, rows) {
    const db = getDatabase();
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
    );
    rows.forEach(([price, volume], i) => {
      stmt.run(itemId, dayOffset(rows.length - 1 - i), price, volume);
    });
  }

  it('leaves a 0-price day out of the price figures but keeps it for volume and day counts', () => {
    seedDays(860, [
      [100, 10],
      [100, 10],
      [0, 70],
      [0, 70],
      [0, 70],
      [0, 70],
      [0, 70], // the price-module outage days
      [300, 10]
    ]);

    const stats = marketStore.computeStats(getDatabase(), 860);
    // Price figures read the priced rows only ...
    expect(stats.avg7d).toBe(200); // (100 + 300) / 2, not (100 + 5x0 + 300) / 7
    expect(stats.avg30d).toBeCloseTo(500 / 3, 4);
    expect(stats.min30d).toBe(100); // never the stored 0
    expect(stats.max30d).toBe(300);
    expect(stats.median90).toBe(100); // sorted priced rows [100, 100, 300]
    expect(stats.deviation7dPct).toBeCloseTo(50, 4); // (300 - 200) / 200
    expect(stats.deviation30dPct).toBeCloseTo(80, 4);
    expect(stats.firstPrice).toBe(100);
    expect(stats.firstPriceDay).toBe(dayOffset(7)); // the priced day itself
    expect(stats.lastPrice).toBe(300);
    expect(stats.lastPriceDay).toBe(dayOffset(0));
    // ... while every stored row keeps counting for volume and days.
    expect(stats.days).toBe(8);
    expect(stats.avgVolume).toBe(47.5); // (3x10 + 5x70) / 8
    expect(stats.totalVolume).toBe(380);
    expect(stats.latestVolume).toBe(10);
    expect(stats.latestDay).toBe(dayOffset(0));
    expect(stats.firstDay).toBe(dayOffset(7));
  });

  it('does not read a 0-price latest day as a dump', () => {
    seedDays(861, [[100, 10], [100, 10], [100, 10], [0, 500]]);

    const stats = marketStore.computeStats(getDatabase(), 861);
    expect(stats.lastPrice).toBe(100); // the last priced day's quote, not the stored 0
    expect(stats.lastPriceDay).toBe(dayOffset(1)); // that quote's own day
    expect(stats.deviation7dPct).toBeNull(); // no fake -100% off the unpriced day
    expect(stats.deviation30dPct).toBeNull();
    expect(stats.avg7d).toBe(100); // the three priced days
    expect(stats.min30d).toBe(100); // not the stored 0
    // The unpriced day still counts for volume and days.
    expect(stats.days).toBe(4);
    expect(stats.latestVolume).toBe(500);
    expect(stats.avgVolume).toBe(132.5); // (3x10 + 500) / 4
    expect(stats.latestDay).toBe(dayOffset(0));
  });

  it('reads the window-end prices as the nearest real quotes past stored 0s', () => {
    seedDays(862, [[0, 20], [100, 10], [100, 10]]);

    const stats = marketStore.computeStats(getDatabase(), 862);
    expect(stats.firstPrice).toBe(100); // the first priced day's quote, not the stored 0
    expect(stats.firstPriceDay).toBe(dayOffset(1)); // that quote's own day
    expect(stats.firstDay).toBe(dayOffset(2)); // the day itself is kept
    expect(stats.avg30d).toBe(100); // priced rows only, not (0 + 100 + 100) / 3
    expect(stats.lastPrice).toBe(100);
  });

  it('nulls every price figure for an entirely unpriced series, keeping volumes', () => {
    seedDays(863, [[0, 40], [0, 60]]);

    const stats = marketStore.computeStats(getDatabase(), 863);
    for (const key of [
      'avg7d',
      'avg30d',
      'min30d',
      'max30d',
      'deviation7dPct',
      'deviation30dPct',
      'median90',
      'firstPrice',
      'lastPrice'
    ]) {
      expect(stats[key]).toBeNull();
    }
    expect(stats.days).toBe(2);
    expect(stats.avgVolume).toBe(50);
    expect(stats.priorAvgVolume).toBe(40);
    expect(stats.latestVolume).toBe(60);
    expect(stats.totalVolume).toBe(100);
    expect(stats.latestDay).toBe(dayOffset(0));
    expect(stats.firstDay).toBe(dayOffset(1));
  });

  it('emits no surge or overpriced signal from baselines a stored 0 used to drag', () => {
    // True figures: avg7d 110 ((100 + 120) / 2), median90 110 -> a price of
    // 120 deviates 9.09%, under both the surge and the overpriced threshold.
    // The stored 0s used to drag avg7d to 55 (+118%) and the median to 100
    // (+20%), inventing both labels.
    seedDays(864, [
      [100, 60],
      [120, 10],
      [0, 10],
      [0, 10]
    ]);
    const stats = marketStore.computeStats(getDatabase(), 864);
    expect(stats.avg7d).toBe(110);
    expect(stats.median90).toBe(110);

    const signals = marketSignals.computeSignals({
      price: 120,
      stats,
      live: null,
      highalch: 0,
      natureRunePrice: 214
    });
    // Only the honest volume label fires: mean daily volume 22.5 is thin.
    expect(signals.map((s) => s.label)).toEqual(['thin']);
  });
});
