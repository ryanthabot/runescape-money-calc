const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run, getDatabase } = require('../src/models/database');

// Net worth over time (issue #290): GET /api/portfolio/networth replays the
// stored trades day by day through the same shared position logic as
// GET /api/portfolio (services/positions.js) and values each day's holdings
// at the stored daily price_history price.
//
// Tests in this file share one throwaway database, so declaration order
// matters: the empty-portfolio test runs first, and later tests seed either
// their own item ids or fixed 2026-01 windows their predecessors never touch.
// Assertions that would tangle across the accumulated history compare two
// responses (before/after) instead of absolute bookkeeping.

const MS_PER_DAY = 86400000;
const TODAY = new Date().toISOString().slice(0, 10);

function daySub(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) - n * MS_PER_DAY).toISOString().slice(0, 10);
}

async function postTrade(body) {
  return request(app).post('/api/trades').send(body);
}

function seedPrice(itemId, day, price) {
  getDatabase()
    .prepare('INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)')
    .run(Number(itemId), day, price, 1000);
}

// A legacy row with a loose traded_at spelling: the strict grammar (#387)
// rejects it at the write route, so it goes in the way an old row sits there.
function seedLegacyTrade(itemId, tradedAt, { direction = 'buy', quantity = 10, priceEach = 100 } = {}) {
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES ('Coal', ?, ?, ?, ?, ?)`,
    [String(itemId), direction, quantity, priceEach, tradedAt]
  );
}

function getNetworth(query) {
  return request(app).get('/api/portfolio/networth').query(query || {});
}

describe('GET /api/portfolio/networth', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  });

  it('answers an empty series before any trade or price is stored', async () => {
    const res = await getNetworth().expect(200);
    expect(res.body.series).toEqual([]);
    expect(res.body.from).toBeNull();
    expect(res.body.to).toBe(TODAY);
    expect(res.body.non_iso_count).toBe(0);
    expect(res.body.points_cap).toBe(366);
    expect(res.body.price.kind).toBe('guide price (daily)');
  });

  it('computes the daily series to exact numbers', async () => {
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 200, traded_at: '2026-01-02T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-03T00:00:00Z' });
    seedPrice(453, '2026-01-01', 160);
    seedPrice(453, '2026-01-02', 170);
    seedPrice(453, '2026-01-03', 180);

    const res = await getNetworth({ from: '2026-01-01', to: '2026-01-03' }).expect(200);
    expect(res.body.from).toBe('2026-01-01');
    expect(res.body.to).toBe('2026-01-03');
    expect(res.body.non_iso_count).toBe(0);
    expect(res.body.series.map((p) => p.day)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);

    const [d1, d2, d3] = res.body.series;
    // Day 1: 10 held at avg 100, priced 160 the same day.
    expect(d1).toEqual({
      day: '2026-01-01',
      invested: 1000,
      realized: 0,
      unrealized: 10 * (160 - 100),
      net_worth: 10 * (160 - 100),
      prices_known: true,
      price_age_days: 0
    });
    // Day 2: 20 held at avg 150, priced 170.
    expect(d2).toEqual({
      day: '2026-01-02',
      invested: 3000,
      realized: 0,
      unrealized: 20 * (170 - 150),
      net_worth: 20 * (170 - 150),
      prices_known: true,
      price_age_days: 0
    });
    // Day 3: the sell lands that day: proceeds 1500 - tax 30 - basis 750.
    expect(d3).toEqual({
      day: '2026-01-03',
      invested: 15 * 150,
      realized: 1500 - 30 - 750,
      unrealized: 15 * (180 - 150),
      net_worth: (1500 - 30 - 750) + 15 * (180 - 150),
      prices_known: true,
      price_age_days: 0
    });
  });

  it("the last day reconciles with GET /api/portfolio's totals for the same trades", async () => {
    // Same conventions only line up if the replay (average cost and tax) is
    // literally shared: the 2026-01 history above replays too, so the series'
    // final day must carry the full cumulative position, valued at the same
    // price the snapshot reads from the catalogue dump (Coal at 167).
    seedPrice(453, TODAY, 167);
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 100, traded_at: `${daySub(TODAY, 3)}T00:00:00Z` });

    const seriesRes = await getNetworth({ from: daySub(TODAY, 5), to: TODAY }).expect(200);
    const snapshotRes = await request(app).get('/api/portfolio').expect(200);
    const last = seriesRes.body.series[seriesRes.body.series.length - 1];
    expect(last.day).toBe(TODAY);
    expect(last.invested).toBeCloseTo(snapshotRes.body.totals.invested, 6);
    expect(last.realized).toBeCloseTo(snapshotRes.body.totals.realized, 6);
    expect(last.unrealized).toBeCloseTo(snapshotRes.body.totals.unrealized, 6);
    expect(last.net_worth).toBeCloseTo(snapshotRes.body.totals.net_worth, 6);
  });

  it('deducts the tax on a taxable sale and none on an exempt (bond) sale', async () => {
    // Identical trades on two items: Coal (taxable at 300 gp) and a Bond
    // (exempt). The day after the sells, the portfolio-wide realized is
    // 1000 + 970 = 1970, exactly 30 (the Coal tax) under the untaxed 2000.
    // The exemption resolves through the item id (#1001), so the bond is a
    // real catalogue entry, not a stored 'Bond' name on another item.
    weirdgloop.getItemMapping.mockResolvedValue([
      ...weirdgloop.FIXTURE_ITEMS,
      { id: 13131, name: 'Bond', examine: '', members: false, icon: null, highalch: null, lowalch: null, limit: null, value: 1_000_000, price: 1_000_000, volume: null }
    ]);
    await postTrade({ item_name: 'Coal', api_item_id: 1342, direction: 'buy', quantity: 5, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 1342, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-02T00:00:00Z' });
    await postTrade({ item_name: 'Bond', api_item_id: 13131, direction: 'buy', quantity: 5, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Bond', api_item_id: 13131, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-02T00:00:00Z' });
    seedPrice(1342, '2026-01-01', 120);
    seedPrice(13131, '2026-01-01', 120);

    const res = await getNetworth({ from: '2026-01-01', to: '2026-01-02' }).expect(200);
    expect(res.body.series[0].realized).toBe(0);
    // Before any sells the three open buys of the window (Coal's first 10 at
    // 100 from the exact-numbers test, plus these two 5x100 buys) are held.
    expect(res.body.series[0].invested).toBe(2000);
    // After the sells: 1000 (exempt Bond) + 970 (taxed Coal) — exactly the 30
    // gp of Coal tax under the untaxed 2000.
    expect(res.body.series[1].realized).toBe(1970);
  });

  it('carries the last known price forward with its age labelled', async () => {
    await postTrade({ item_name: 'Nature rune', api_item_id: 562, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    seedPrice(562, '2026-01-01', 160);

    const res = await getNetworth({ from: '2026-01-01', to: '2026-01-04' }).expect(200);
    expect(res.body.series.map((p) => p.day)).toEqual([
      '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'
    ]);
    // The oldest price used that day: the rune's own row on 01-01, then the
    // carried 160 ageing 1, 2, 3 days (the other open positions were priced
    // later in the window, so the rune's carried price is always the oldest).
    expect(res.body.series.map((p) => p.price_age_days)).toEqual([0, 1, 2, 3]);
    for (const point of res.body.series) {
      expect(point.prices_known).toBe(true);
      expect(typeof point.unrealized).toBe('number');
    }
  });

  it('nulls the price-dependent figures on a day a holding was never priced', async () => {
    await postTrade({ item_name: 'Unpriced relic', api_item_id: 901, direction: 'buy', quantity: 2, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Unpriced relic', api_item_id: 901, direction: 'sell', quantity: 2, price_each: 100, traded_at: '2026-01-02T00:00:00Z' });

    const res = await getNetworth({ from: '2026-01-01', to: '2026-01-02' }).expect(200);
    const [d1, d2] = res.body.series;
    // Day 1: the relic is held and no price_history row exists for it, so the
    // day cannot be valued — but invested and realized are trade-derived and
    // stay numeric.
    expect(d1.prices_known).toBe(false);
    expect(d1.unrealized).toBeNull();
    expect(d1.net_worth).toBeNull();
    expect(d1.price_age_days).toBeNull();
    expect(typeof d1.invested).toBe('number');
    expect(d1.invested).toBeGreaterThan(0);
    expect(typeof d1.realized).toBe('number');
    // Day 2: the relic is sold, nothing unpriced is held any more.
    expect(d2.prices_known).toBe(true);
    expect(typeof d2.unrealized).toBe('number');
  });

  it('excludes non-ISO traded_at rows from the replay and counts them', async () => {
    // An ISO-Z row and two loose spellings that cannot sit on any day: a
    // space-separated CURRENT_TIMESTAMP-style row inside the window, and a
    // Date.parse-only spelling outside it. The series must be identical with
    // and without them — only non_iso_count may move.
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-01-01T06:00:00Z' });
    seedLegacyTrade(453, '2026-01-02 12:00:00');
    seedLegacyTrade(453, 'December 19, 2026');
    seedPrice(453, '2026-01-01', 160);
    seedPrice(453, '2026-01-02', 170);

    const withLegacy = await getNetworth({ from: '2026-01-01', to: '2026-01-02' }).expect(200);
    expect(withLegacy.body.non_iso_count).toBe(2);

    run('DELETE FROM trades WHERE traded_at IN (?, ?)', ['2026-01-02 12:00:00', 'December 19, 2026']);
    const withoutLegacy = await getNetworth({ from: '2026-01-01', to: '2026-01-02' }).expect(200);
    expect(withoutLegacy.body.non_iso_count).toBe(0);
    expect(withoutLegacy.body.series).toEqual(withLegacy.body.series);
  });

  it('applies same-day trades chronologically, and earlier days still count after the window', async () => {
    // A buy at 10:00 and a sell at 12:00 on one day: the sell realizes
    // proceeds - tax - basis at the cost the morning buy set (970), proving
    // the day's order. Earlier windows must not change the day's own figures,
    // and everything before a window must still be replayed into it.
    await postTrade({ item_name: 'Fire rune', api_item_id: 554, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-02-10T10:00:00Z' });
    await postTrade({ item_name: 'Fire rune', api_item_id: 554, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-02-10T12:00:00Z' });
    seedPrice(554, '2026-02-10', 320);

    const before = await getNetworth({ from: '2026-01-01', to: '2026-02-09' }).expect(200);
    const after = await getNetworth({ from: '2026-01-01', to: '2026-02-10' }).expect(200);
    const beforeLast = before.body.series[before.body.series.length - 1];
    const afterLast = after.body.series[after.body.series.length - 1];
    // The jump between 02-09 and 02-10 is exactly that day's sale: 1500 - 30
    // - 500. A reversed same-day order would realize against a 0 basis.
    expect(afterLast.realized - beforeLast.realized).toBe(970);

    // A window starting on the trade day itself replays nothing earlier in
    // the loop, yet the day still carries the whole cumulative position.
    const singleDay = await getNetworth({ from: '2026-02-10', to: '2026-02-10' }).expect(200);
    expect(singleDay.body.series).toHaveLength(1);
    expect(singleDay.body.series[0].realized).toBe(afterLast.realized);
  });

  it('defaults to the stored window clamped to today and the newest points', async () => {
    await postTrade({ item_name: 'Magic logs', api_item_id: 1513, direction: 'buy', quantity: 5, price_each: 100, traded_at: `${daySub(TODAY, 3)}T00:00:00Z` });
    await postTrade({ item_name: 'Magic logs', api_item_id: 1513, direction: 'sell', quantity: 5, price_each: 300, traded_at: `${daySub(TODAY, 1)}T00:00:00Z` });
    seedPrice(1513, daySub(TODAY, 3), 210);

    const res = await getNetworth().expect(200);
    expect(res.body.to).toBe(TODAY);
    // The stored window starts at the 2026-01 history; an unbounded default
    // serves at most the newest 366 days of it, so from is the later of the
    // two bounds.
    const newestBound = daySub(TODAY, 365);
    const expectedStart = newestBound > '2026-01-01' ? newestBound : '2026-01-01';
    expect(res.body.from).toBe(expectedStart);
    expect(res.body.series[0].day).toBe(expectedStart);
    expect(res.body.series[res.body.series.length - 1].day).toBe(TODAY);
    expect(res.body.series.length).toBeLessThanOrEqual(366);
  });

  it('answers 422 naming the cap when an explicit window exceeds it, and serves exactly the cap', async () => {
    // A trade 400 days back, an explicit from before it and an explicit to
    // after it: the served window is ~391 days, over the 366-point cap.
    await postTrade({ item_name: 'Iron ore', api_item_id: 440, direction: 'buy', quantity: 1, price_each: 100, traded_at: `${daySub(TODAY, 400)}T00:00:00Z` });
    seedPrice(440, daySub(TODAY, 400), 500);

    const tooWide = await getNetworth({ from: daySub(TODAY, 401), to: daySub(TODAY, 10) });
    expect(tooWide.status).toBe(422);
    expect(tooWide.body.error.message).toContain('366');

    // Exactly 366 points is the documented boundary and answers 200.
    const atCap = await getNetworth({ from: daySub(TODAY, 365), to: TODAY }).expect(200);
    expect(atCap.body.series).toHaveLength(366);
  });

  it('makes no upstream or client calls — stored data only', async () => {
    jest.clearAllMocks();
    await getNetworth({ from: '2026-01-01', to: '2026-01-02' }).expect(200);
    expect(weirdgloop.getItemMapping.mock.calls).toHaveLength(0);
    expect(weirdgloop.getLatestPrices.mock.calls).toHaveLength(0);
    expect(weirdgloop.getCatalogueFetchedAt.mock.calls).toHaveLength(0);
    expect(weirdgloop.getLast90d.mock.calls).toHaveLength(0);
  });

  it('validates from and to', async () => {
    const junk = await getNetworth({ from: 'not-a-date' });
    expect(junk.status).toBe(422);
    expect(junk.body.error.message).toContain('from');

    const rolledOver = await getNetworth({ from: '2026-02-30', to: '2026-03-05' });
    expect(rolledOver.status).toBe(422);

    const timestamp = await getNetworth({ from: '2026-01-01T00:00:00Z', to: '2026-01-02' });
    expect(timestamp.status).toBe(422);

    const inverted = await getNetworth({ from: '2026-01-05', to: '2026-01-01' });
    expect(inverted.status).toBe(422);
    expect(inverted.body.error.message).toContain('from must not be after to');

    // Blank values count as absent, like every other list route.
    await getNetworth({ from: '', to: '' }).expect(200);
  });
});
