const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// Saving a method triggers a background pending-titles pass through the real
// wiki client - answer it from this stub instead of the network.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');
const { seedMethods } = require('../src/services/methodsSeed');
const wikiTitles = require('../src/services/wikiTitles');

// The custom-method save below schedules the debounced pending-titles pass;
// cancel it so no pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// GET /api/items/:itemId/sources joins the app's own harvested tables for the
// open item: shop_lines (wiki storeline bucket) and methods.outputs (seeds +
// wiki harvest). Only the shared catalogue read touches upstream, and no
// harvest is ever started by the route.

const BASE_SHOP_ROW = {
  item_id: 4151,
  item_name: 'Abyssal whip',
  shop_page: 'Lumber Yard',
  store_sell_price: 100,
  store_buy_price: 50,
  store_stock: 10,
  stock_infinite: 0,
  currency: 'coins'
};

function insertShopRow(overrides = {}) {
  getDatabase()
    .prepare(
      `INSERT INTO shop_lines
         (item_id, item_name, shop_page, store_sell_price, store_buy_price,
          store_stock, stock_infinite, currency)
       VALUES (@item_id, @item_name, @shop_page, @store_sell_price, @store_buy_price,
               @store_stock, @stock_infinite, @currency)`
    )
    .run({ ...BASE_SHOP_ROW, ...overrides });
}

function setShopsHarvestedAt(value) {
  getDatabase()
    .prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('shops_last_harvest', ?)")
    .run(value);
}

function insertMethod(name, outputs, { source = 'seed', visible = 1 } = {}) {
  getDatabase()
    .prepare(
      `INSERT INTO methods (name, inputs, outputs, source, is_seed_visible)
       VALUES (?, '[]', ?, ?, ?)`
    )
    .run(name, JSON.stringify(outputs), source, visible);
}

async function createCustomMethod(body) {
  const res = await request(app).post('/api/methods').send(body);
  expect(res.status).toBe(201);
  return res.body.method;
}

beforeEach(() => {
  const db = getDatabase();
  db.prepare('DELETE FROM shop_lines').run();
  db.prepare('DELETE FROM methods').run();
  db.prepare('DELETE FROM harvest_meta').run();
  // The route's ensureSeeded caches its promise, so after clearing the table
  // the shipped seeds are restored directly (the same upsert production runs).
  seedMethods();
});

describe('GET /api/items/:itemId/sources — shops', () => {
  it('lists the harvested shop rows with page address, price, currency and stock', async () => {
    insertShopRow({ shop_page: 'Nardah Herbologist', store_sell_price: 12, store_stock: 30 });
    setShopsHarvestedAt('2026-12-18T10:00:00.000Z');

    const res = await request(app).get('/api/items/4151/sources');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      item_id: 4151,
      name: 'Abyssal whip',
      shops_harvested_at: '2026-12-18T10:00:00.000Z'
    });
    expect(res.body.shops).toEqual([
      {
        shop_page: 'Nardah Herbologist',
        shop_wiki_url: 'https://runescape.wiki/w/Nardah%20Herbologist',
        price: 12,
        currency: 'coins',
        stock: 30,
        stock_infinite: false
      }
    ]);
  });

  it('sorts cheapest first and answers null stock for infinite rows', async () => {
    insertShopRow({ shop_page: 'Pricey shop', store_sell_price: 9, store_stock: 1 });
    insertShopRow({ shop_page: 'Infinite shop', store_sell_price: 7, store_stock: null, stock_infinite: 1 });
    insertShopRow({ shop_page: 'Cheap shop', store_sell_price: 5, store_stock: 3 });

    const res = await request(app).get('/api/items/4151/sources');
    expect(res.body.shops.map((s) => s.shop_page)).toEqual(['Cheap shop', 'Infinite shop', 'Pricey shop']);
    expect(res.body.shops[1]).toMatchObject({ stock: null, stock_infinite: true });
  });

  it('caps the list at 25 shops', async () => {
    for (let i = 0; i < 30; i++) {
      insertShopRow({ shop_page: `Shop ${i}`, store_sell_price: i + 1 });
    }
    const res = await request(app).get('/api/items/4151/sources');
    expect(res.body.shops).toHaveLength(25);
    // The 25 cheapest survive the cap, still cheapest first.
    expect(res.body.shops[0]).toMatchObject({ shop_page: 'Shop 0' });
    expect(res.body.shops[24]).toMatchObject({ shop_page: 'Shop 24' });
  });

  it('omits rows without a sell price', async () => {
    insertShopRow({ shop_page: 'Priceless shop', store_sell_price: null });
    const res = await request(app).get('/api/items/4151/sources');
    expect(res.body.shops).toEqual([]);
  });
});

describe('GET /api/items/:itemId/sources — recipes', () => {
  it('lists a custom method created through POST /api/methods once, marked yours', async () => {
    const method = await createCustomMethod({
      name: 'Whip crafting',
      inputs: [{ id: 1342, name: 'Rune sword', quantity: 1 }],
      outputs: [{ id: 4151, name: 'Abyssal whip', quantity: 2 }]
    });

    const res = await request(app).get('/api/items/4151/sources');
    expect(res.body.recipes).toHaveLength(1);
    expect(res.body.recipes[0]).toEqual({
      id: method.id,
      name: 'Whip crafting',
      quantity: 2,
      wiki_url: null,
      source: 'custom',
      is_yours: true
    });
  });

  it('does not list a hidden method', async () => {
    insertMethod('Hidden whip forge', [{ id: 4151, name: 'Abyssal whip', quantity: 1 }], {
      source: 'seed',
      visible: 0
    });

    const res = await request(app).get('/api/items/4151/sources');
    expect(res.body.recipes).toEqual([]);
  });

  it('lists the shipped seeds (Headless shafts makes item 53), not marked yours', async () => {
    const res = await request(app).get('/api/items/53/sources');
    const seed = res.body.recipes.find((r) => r.name === 'Headless shafts');
    expect(seed).toMatchObject({
      source: 'seed',
      is_yours: false,
      quantity: 1,
      wiki_url: 'https://runescape.wiki/w/Money%20making%20guide/Fletching%20headless%20arrows'
    });
  });
});

describe('GET /api/items/:itemId/sources — edges', () => {
  it('answers empty arrays for an item the data does not mention', async () => {
    const res = await request(app).get('/api/items/1342/sources'); // Rune sword
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      item_id: 1342,
      name: 'Rune sword',
      shops_harvested_at: null,
      shops: [],
      recipes: []
    });
  });

  it('answers 404 for an item the catalogue does not hold', async () => {
    const res = await request(app).get('/api/items/999999/sources');
    expect(res.status).toBe(404);
    expect(res.body.error.status).toBe(404);
  });

  it('answers 404 for a non-numeric id', async () => {
    const res = await request(app).get('/api/items/whip/sources');
    expect(res.status).toBe(404);
  });

  it('lets a failing catalogue reach the shared error handler (502/504)', async () => {
    weirdgloop.getItemMapping.mockRejectedValueOnce(
      Object.assign(new Error('mapping down'), { request: {} })
    );
    const unavailable = await request(app).get('/api/items/4151/sources');
    expect(unavailable.status).toBe(502);

    weirdgloop.getItemMapping.mockRejectedValueOnce(
      Object.assign(new Error('timed out'), { code: 'ECONNABORTED' })
    );
    const timeout = await request(app).get('/api/items/4151/sources');
    expect(timeout.status).toBe(504);
  });

  it('calls no upstream beyond the shared catalogue lookup', async () => {
    insertShopRow({});
    await request(app).get('/api/items/4151/sources');
    await request(app).get('/api/items/999999/sources');

    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
    expect(weirdgloop.getLast90d).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestEntries).not.toHaveBeenCalled();
    // The shops harvest is never started by a read.
    expect(
      getDatabase().prepare("SELECT value FROM harvest_meta WHERE key = 'shops_status'").get()
    ).toBeUndefined();
  });
});
