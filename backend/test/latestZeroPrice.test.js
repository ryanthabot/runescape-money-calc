// Issue #1129: the exchange answers a /latest entry priced 0 for an item it
// has no usable quote for. Through the REAL weirdgloop service (only axios and
// the wiki page read are stubbed), this file stubs /latest with 0 for an item
// that has a bulk guide price and asserts every surface falls back to that
// guide price instead of serving 0 as a live quote.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('axios', () => {
  const get = jest.fn();
  // wikiBucket.js builds its own instance at require time; nothing in this
  // file calls it, so the instance only has to exist.
  const create = jest.fn(() => ({ get: jest.fn(), post: jest.fn() }));
  return { __esModule: true, default: { get, create }, get, create };
});
jest.mock('../src/services/wiki', () => {
  const actual = jest.requireActual('../src/services/wiki');
  return { ...actual, fetchRawPage: jest.fn() };
});

const request = require('supertest');
const axios = require('axios').default;
const wiki = require('../src/services/wiki');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');
const MAPPING = require('./fixtures/rs-mapping.json');
const PRICES = require('./fixtures/ge-prices-by-ids.json');
const VOLUMES = require('./fixtures/ge-volumes.json');

const MAPPING_URL = 'https://prices.runescape.wiki/api/v2/rs/mapping';
const WHIP = 4151;
// Module:GEPricesByIDs prices the whip at this; the 0 /latest entry must
// never replace it.
const WHIP_GUIDE_PRICE = 1523456;

beforeEach(() => {
  axios.get.mockImplementation(async (url) => {
    if (url === MAPPING_URL) return { data: MAPPING };
    if (String(url).endsWith('/latest')) {
      return {
        data: {
          [WHIP]: { price: 0, volume: 42, timestamp: '2026-12-19T12:00:00.000Z' }
        }
      };
    }
    throw new Error(`unexpected URL ${url}`);
  });
  wiki.fetchRawPage.mockImplementation(async (title) => {
    if (title === 'Module:GEPricesByIDs/data.json') return JSON.stringify(PRICES);
    if (title === 'Module:GEVolumes/data.json') return JSON.stringify(VOLUMES);
    throw new Error(`unexpected page ${title}`);
  });

  const db = getDatabase();
  db.prepare('DELETE FROM watchlist').run();
  db.prepare('DELETE FROM trades').run();
});

// Warm the /latest cache exactly as a first price read would, so the
// catalogue merge below reads a deterministic cache instead of racing the
// route's parallel mapping fetch.
async function warmLatest() {
  await weirdgloop.getLatestPrices([WHIP]);
}

describe('a 0 /latest price is absent on every surface (issue #1129)', () => {
  it('keeps the bulk module guide price in the catalogue', async () => {
    await warmLatest();
    const items = await weirdgloop.getItemMapping();
    const whip = items.find((item) => item.id === WHIP);
    expect(whip.price).toBe(WHIP_GUIDE_PRICE);
    expect(whip.volume).toBe(42); // the entry's real volume is kept
  });

  it('GET /api/prices answers the guide price with source dump', async () => {
    await warmLatest();
    const res = await request(app).get('/api/prices').query({ ids: String(WHIP) });
    expect(res.status).toBe(200);
    expect(res.body.prices[String(WHIP)].price).toBe(WHIP_GUIDE_PRICE);
    expect(res.body.prices[String(WHIP)].source).toBe('dump');
  });

  it('the watchlist answers the guide price with kind dump', async () => {
    await warmLatest();
    await request(app).post('/api/watchlist').send({ api_item_id: WHIP }).expect(201);
    const res = await request(app).get('/api/watchlist').expect(200);
    expect(res.body.items[0].price).toMatchObject({
      value: WHIP_GUIDE_PRICE,
      kind: 'dump'
    });
  });

  it('the portfolio snapshot answers the guide price with kind dump', async () => {
    await warmLatest();
    await request(app)
      .post('/api/trades')
      .send({
        item_name: 'Abyssal whip',
        api_item_id: WHIP,
        direction: 'buy',
        quantity: 1,
        price_each: 1000000,
        traded_at: '2026-01-01T00:00:00Z'
      })
      .expect(201);

    const res = await request(app).get('/api/portfolio').expect(200);
    const position = res.body.positions.find((p) => p.api_item_id === String(WHIP));
    expect(position.price).toBe(WHIP_GUIDE_PRICE);
    expect(position.current_price.kind).toBe('dump');
  });
});
