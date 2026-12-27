const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run } = require('../src/models/database');
const { currentPriceView } = require('../src/services/portfolioSnapshot');

// The honest-numbers bar for the portfolio: a position priced from the live
// /latest feed carries the feed's own instant as its fetched_at and age, not
// the guide-price catalogue's, and the snapshot's top-level price meta names
// the kinds the held positions actually used instead of a fixed
// 'guide price (daily)' claim. Values never change - only the meta that
// describes them.

// Two hours after the feed's instant, so every age below is positive and
// exact: the whip (latest) ages 2 h, the catalogue-priced items age 38 h.
const NOW = weirdgloop.LATEST_FETCHED_AT + 2 * 60 * 60 * 1000;
const FEED_AGE_SECONDS = 2 * 60 * 60;
const CATALOG_AGE_SECONDS = 38 * 60 * 60;
const FEED_INSTANT = weirdgloop.LATEST_TIMESTAMPS['4151'];
const CATALOG_INSTANT = new Date(weirdgloop.CATALOG_FETCHED_AT).toISOString();

let nowSpy;

beforeEach(() => {
  jest.clearAllMocks();
  run('DELETE FROM trades', []);
  weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  nowSpy.mockRestore();
});

async function postTrade(body) {
  return request(app).post('/api/trades').send(body);
}

describe('currentPriceView carries the feed instant', () => {
  it('labels a latest-priced view with the feed’s own instant and age, not the catalogue’s', () => {
    const view = currentPriceView(
      { id: 4151, name: 'Abyssal whip', price: 100 },
      1600000,
      weirdgloop.CATALOG_FETCHED_AT,
      FEED_INSTANT
    );
    expect(view.kind).toBe('latest');
    expect(view.fetched_at).toBe(FEED_INSTANT);
    expect(view.age_seconds).toBe(FEED_AGE_SECONDS);
    expect(view.fetched_at).not.toBe(CATALOG_INSTANT);
    expect(view.age_seconds).not.toBe(CATALOG_AGE_SECONDS);
  });

  it('answers null/null when the feed entry carries no readable instant — never the catalogue’s meta (#1197)', () => {
    const view = currentPriceView({ id: 4151, name: 'Abyssal whip', price: 100 }, 1600000, weirdgloop.CATALOG_FETCHED_AT, null);
    // The catalogue's instant describes its guide price, never this feed
    // quote: with no readable instant there is no age to show (GET
    // /api/prices' rule, #1192's class), not the catalogue's.
    expect(view.kind).toBe('latest');
    expect(view.value).toBe(1600000);
    expect(view.fetched_at).toBeNull();
    expect(view.age_seconds).toBeNull();
  });
});

describe('GET /api/portfolio latest-priced meta', () => {
  it('prices a live holding with the feed’s instant and a catalogue holding with the catalogue’s, and the two ages differ', async () => {
    await postTrade({ item_name: 'Abyssal whip', api_item_id: 4151, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const whip = res.body.positions.find((p) => p.api_item_id === '4151');
    const coal = res.body.positions.find((p) => p.api_item_id === '453');

    // The whip has a /latest entry priced 1600000 (the value never changes);
    // Coal falls back to the catalogue dump price.
    expect(whip.current_price.kind).toBe('latest');
    expect(whip.current_price.fetched_at).toBe(FEED_INSTANT);
    expect(whip.current_price.age_seconds).toBe(FEED_AGE_SECONDS);
    expect(coal.current_price.kind).toBe('dump');
    expect(coal.current_price.fetched_at).toBe(CATALOG_INSTANT);
    expect(coal.current_price.age_seconds).toBe(CATALOG_AGE_SECONDS);
    expect(whip.current_price.age_seconds).not.toBe(coal.current_price.age_seconds);
  });

  it('never claims guide price (daily) at the top level when a holding priced latest: a mixed book names both kinds', async () => {
    await postTrade({ item_name: 'Abyssal whip', api_item_id: 4151, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    expect(res.body.price.kind).not.toBe('guide price (daily)');
    expect(res.body.price.kind).toBe('mixed (latest + guide price (daily))');
    // The summary's age is the stalest instant used: the catalogue's.
    expect(res.body.price.fetched_at).toBe(CATALOG_INSTANT);
    expect(res.body.price.age_seconds).toBe(CATALOG_AGE_SECONDS);
  });

  it('answers kind latest with the feed instant at the top level when every held position priced latest', async () => {
    await postTrade({ item_name: 'Abyssal whip', api_item_id: 4151, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    expect(res.body.price.kind).toBe('latest');
    expect(res.body.price.fetched_at).toBe(FEED_INSTANT);
    expect(res.body.price.age_seconds).toBe(FEED_AGE_SECONDS);
  });

  it('keeps today’s guide-price summary when no holding priced latest', async () => {
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    expect(res.body.price).toEqual({
      kind: 'guide price (daily)',
      fetched_at: CATALOG_INSTANT,
      age_seconds: CATALOG_AGE_SECONDS
    });
  });

  it('serves a timestamp-less feed quote as latest with no age, and a priced-but-instant-less book reads unknown at the top level (#1197)', async () => {
    await postTrade({ item_name: 'Abyssal whip', api_item_id: 4151, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    // The feed priced the whip but carries no instant for it.
    weirdgloop.getLatestTimestamps.mockReturnValueOnce({});

    const res = await request(app).get('/api/portfolio').expect(200);
    const whip = res.body.positions.find((p) => p.api_item_id === '4151');
    // Value and kind are untouched; only the age stops borrowing the
    // catalogue's instant.
    expect(whip.current_price).toEqual({ value: 1600000, kind: 'latest', fetched_at: null, age_seconds: null });
    // The summary of priced-but-instant-less inputs names the used kind but
    // reads unknown age (null/null), not the catalogue's instant.
    expect(res.body.price).toEqual({ kind: 'latest', fetched_at: null, age_seconds: null });
  });

  it('keeps the CSV export consistent with the JSON meta field for field', async () => {
    await postTrade({ item_name: 'Abyssal whip', api_item_id: 4151, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-02T00:00:00Z' });

    const json = (await request(app).get('/api/portfolio').expect(200)).body;
    const csv = (await request(app).get('/api/portfolio/export').expect(200)).text;
    const rows = csv.trimEnd().split('\r\n').slice(1).map((line) => line.split(','));

    for (const position of json.positions) {
      const row = rows.find((r) => r[1] === position.api_item_id && r[0] === 'position');
      // price_kind and price_age_seconds: the corrected meta, both paths.
      expect(row[10]).toBe(position.current_price.kind);
      expect(row[11]).toBe(String(position.current_price.age_seconds));
    }
    const whipRow = rows.find((r) => r[1] === '4151');
    expect(whipRow[10]).toBe('latest');
    expect(whipRow[11]).toBe(String(FEED_AGE_SECONDS));
  });
});
