const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// Shop rows go straight into the harvested table (the harvest itself has its
// own suite); this route only reads them.
function insertShopLine({ itemId, page, price, stock = 10, infinite = 0, currency = 'coins' }) {
  const itemName = itemId === 4151 ? 'Abyssal whip' : 'Rune sword';
  getDatabase()
    .prepare(
      `INSERT INTO shop_lines (item_id, item_name, shop_page, store_sell_price, store_stock, stock_infinite, currency)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(itemId, itemName, page, price, infinite ? null : stock, infinite, currency);
}

// A hidden method row: same shape the wiki harvest writes, never visible.
function insertHiddenMethod({ name, outputs }) {
  getDatabase()
    .prepare(
      `INSERT INTO methods (name, outputs, source, is_seed_visible) VALUES (?, ?, 'seed', 0)`
    )
    .run(name, JSON.stringify(outputs));
}

async function createCustomMethod(name, outputs) {
  const res = await request(app).post('/api/methods').send({ name, outputs });
  expect(res.status).toBe(201);
  return res.body.method;
}

describe('GET /api/items/:itemId/sources', () => {
  beforeEach(() => {
    getDatabase().prepare('DELETE FROM shop_lines').run();
    getDatabase().prepare("DELETE FROM harvest_meta WHERE key = 'shops_last_harvest'").run();
  });

  it('lists the harvested shop rows of the item with page address, price and stock', async () => {
    insertShopLine({ itemId: 4151, page: 'Battle Rod Store', price: 120000, stock: 7 });
    const harvestAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    getDatabase()
      .prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)')
      .run('shops_last_harvest', harvestAt);

    const res = await request(app).get('/api/items/4151/sources');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ item_id: 4151, name: 'Abyssal whip', shops_harvested_at: harvestAt });

    const shop = res.body.shops.find((s) => s.shop_page === 'Battle Rod Store');
    expect(shop).toEqual({
      shop_page: 'Battle Rod Store',
      shop_wiki_url: 'https://runescape.wiki/w/Battle%20Rod%20Store',
      price: 120000,
      currency: 'coins',
      stock: 7,
      stock_infinite: false
    });
  });

  it('answers null stock with stock_infinite for infinite-stock lines', async () => {
    insertShopLine({ itemId: 4151, page: 'Bottomless pit', price: 10, infinite: 1 });
    const res = await request(app).get('/api/items/4151/sources');
    expect(res.body.shops[0]).toMatchObject({ shop_page: 'Bottomless pit', stock: null, stock_infinite: true });
  });

  it('orders shops cheapest first and caps the list at 25', async () => {
    insertShopLine({ itemId: 4151, page: 'Pricy shop', price: 500 });
    insertShopLine({ itemId: 4151, page: 'Cheap shop', price: 100 });
    insertShopLine({ itemId: 4151, page: 'Mid shop', price: 300 });
    for (let i = 0; i < 30; i++) {
      insertShopLine({ itemId: 1342, page: `Rune sword shop ${i}`, price: i + 1 }); // other item: ignored
      insertShopLine({ itemId: 4151, page: `Bulk shop ${i}`, price: 1000 + i });
    }

    const res = await request(app).get('/api/items/4151/sources');
    expect(res.status).toBe(200);
    expect(res.body.shops).toHaveLength(25);
    const prices = res.body.shops.map((s) => s.price);
    expect(prices[0]).toBe(100);
    expect(prices[1]).toBe(300);
    expect(prices[2]).toBe(500);
    expect([...prices.slice(3)].sort((a, b) => a - b)).toEqual(prices.slice(3)); // still sorted
    expect(res.body.shops.map((s) => s.shop_page)).not.toContain('Rune sword shop 0');
  });

  it('lists a custom method created through POST /api/methods exactly once with is_yours', async () => {
    await createCustomMethod('Whip duplication rig', [{ id: 4151, quantity: 2 }]);

    const res = await request(app).get('/api/items/4151/sources');
    expect(res.status).toBe(200);
    const mine = res.body.recipes.filter((r) => r.name === 'Whip duplication rig');
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ quantity: 2, source: 'custom', is_yours: true });
  });

  it('never lists a hidden method', async () => {
    insertHiddenMethod({ name: 'Hidden whip forge', outputs: [{ id: 4151, name: 'Abyssal whip', quantity: 1 }] });

    const res = await request(app).get('/api/items/4151/sources');
    expect(res.body.recipes.map((r) => r.name)).not.toContain('Hidden whip forge');
  });

  it('lists the visible seed method that makes the item', async () => {
    const res = await request(app).get('/api/items/53/sources');
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Headless shaft');
    const seedRecipe = res.body.recipes.find((r) => r.name === 'Headless shafts');
    expect(seedRecipe).toMatchObject({ quantity: 1, source: 'seed', is_yours: false });
    expect(seedRecipe.wiki_url).toContain('runescape.wiki');
  });

  it('answers empty arrays for an item neither table mentions', async () => {
    const res = await request(app).get('/api/items/995/sources'); // Coins: no shops, no method
    expect(res.status).toBe(200);
    expect(res.body.shops).toEqual([]);
    expect(res.body.recipes).toEqual([]);
  });

  it('404s an item the catalogue does not hold (and a non-numeric id)', async () => {
    const unknown = await request(app).get('/api/items/999999/sources');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.status).toBe(404);

    const junk = await request(app).get('/api/items/abc/sources');
    expect(junk.status).toBe(404);
  });

  it('surfaces a failing catalogue as 502 or 504', async () => {
    weirdgloop.getItemMapping.mockRejectedValueOnce(
      Object.assign(new Error('catalogue down'), { request: {} })
    );
    const res = await request(app).get('/api/items/4151/sources');
    expect([502, 504]).toContain(res.status);
    expect(res.body.error.status).toBe(res.status);
  });

  it('never touches a price upstream', async () => {
    await request(app).get('/api/items/4151/sources');
    await request(app).get('/api/items/53/sources');
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
    expect(weirdgloop.getLast90d).not.toHaveBeenCalled();
  });
});
