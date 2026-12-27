const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// The honest-numbers bar for the watchlist: a tracked item priced from the
// live /latest feed carries the feed's own instant as its fetched_at and age,
// not the guide-price catalogue's. Values never change - only the meta that
// describes them, the wiki attribution line beside each figure.

const FEED_AGE_SECONDS = 2 * 60 * 60;
const CATALOG_AGE_SECONDS = 38 * 60 * 60;
// Two hours after the feed's instant, so every age is positive and exact.
const NOW = weirdgloop.LATEST_FETCHED_AT + FEED_AGE_SECONDS * 1000;
const FEED_INSTANT = weirdgloop.LATEST_TIMESTAMPS['4151'];
const CATALOG_INSTANT = new Date(weirdgloop.CATALOG_FETCHED_AT).toISOString();

let nowSpy;

beforeEach(() => {
  jest.clearAllMocks();
  getDatabase().prepare('DELETE FROM watchlist').run();
  weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  nowSpy.mockRestore();
});

async function watch(apiItemId) {
  const res = await request(app).post('/api/watchlist').send({ api_item_id: apiItemId }).expect(201);
  return res.body.item;
}

describe('GET /api/watchlist price age', () => {
  it('ages a latest-priced row by the feed’s own instant, not the catalogue’s', async () => {
    await watch(4151);

    const res = await request(app).get('/api/watchlist').expect(200);
    const price = res.body.items[0].price;

    // The value is the /latest one, unchanged.
    expect(price.value).toBe(1600000);
    expect(price.kind).toBe('latest');
    // Its meta is the feed's, not the catalogue's.
    expect(price.fetched_at).toBe(FEED_INSTANT);
    expect(price.age_seconds).toBe(FEED_AGE_SECONDS);
    expect(price.fetched_at).not.toBe(CATALOG_INSTANT);
    expect(price.age_seconds).not.toBe(CATALOG_AGE_SECONDS);
  });

  it('keeps the catalogue meta for a guide-priced row', async () => {
    await watch(995);

    const res = await request(app).get('/api/watchlist').expect(200);
    expect(res.body.items[0].price).toEqual({
      value: 1,
      kind: 'dump',
      fetched_at: CATALOG_INSTANT,
      age_seconds: CATALOG_AGE_SECONDS
    });
  });

  it('keeps an unknown row null with its reason and the catalogue meta', async () => {
    await watch(901);

    const res = await request(app).get('/api/watchlist').expect(200);
    expect(res.body.items[0].price).toEqual({
      value: null,
      kind: 'unknown',
      fetched_at: CATALOG_INSTANT,
      age_seconds: CATALOG_AGE_SECONDS
    });
  });

  // A /latest entry the feed did not timestamp prices the figure but describes
  // no instant for it. The catalogue's instant describes the guide prices -
  // never this figure (#1192's calculators rule, as GET /api/prices, the
  // calculators and the portfolio serve it) - so the meta is the honest
  // unknowns, the unknown price's own shape, with the value and kind kept.
  it('keeps the feed price and kind, answering no instant - never the catalogue\'s age', async () => {
    await watch(4151);
    weirdgloop.getLatestTimestamps.mockReturnValueOnce({});

    const res = await request(app).get('/api/watchlist').expect(200);
    // The catalogue fetch and a timestamped entry are 36 h apart in the
    // fixture, so a catalogue-aged answer is unmistakable here.
    expect(res.body.items[0].price).toEqual({
      value: 1600000,
      kind: 'latest',
      fetched_at: null,
      age_seconds: null
    });
  });

  it('answers an unparseable feed instant the honest unknowns too', async () => {
    await watch(4151);
    weirdgloop.getLatestTimestamps.mockReturnValueOnce({ '4151': 'not-a-timestamp' });

    const res = await request(app).get('/api/watchlist').expect(200);
    expect(res.body.items[0].price).toEqual({
      value: 1600000,
      kind: 'latest',
      fetched_at: null,
      age_seconds: null
    });
  });

  it('keeps the response field for field unchanged apart from the corrected ages', async () => {
    const whip = await watch(4151);
    const coins = await watch(995);

    const res = await request(app).get('/api/watchlist').expect(200);
    expect(res.body).toEqual({
      count: 2,
      items: [
        {
          id: whip.id,
          item_name: 'Abyssal whip',
          api_item_id: '4151',
          note: null,
          position: 1,
          created_at: whip.created_at,
          wiki_url: 'https://runescape.wiki/w/Abyssal%20whip',
          price: {
            value: 1600000,
            kind: 'latest',
            fetched_at: FEED_INSTANT,
            age_seconds: FEED_AGE_SECONDS
          }
        },
        {
          id: coins.id,
          item_name: 'Coins',
          api_item_id: '995',
          note: null,
          position: 2,
          created_at: coins.created_at,
          wiki_url: 'https://runescape.wiki/w/Coins',
          price: {
            value: 1,
            kind: 'dump',
            fetched_at: CATALOG_INSTANT,
            age_seconds: CATALOG_AGE_SECONDS
          }
        }
      ]
    });
  });
});
