const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const shopHarvest = require('../src/services/shopHarvest');
const { getDatabase } = require('../src/models/database');

// Dump fixtures for the name -> id+price join. Only priced items count as
// buyable-and-sellable; "Free trinket" (price 0) must be skipped.
const DUMP_ITEMS = [
  { id: 221, name: 'Eye of newt', examine: 'fixture', members: false, icon: null, highalch: 1, lowalch: 0, limit: 500, value: 3, price: 14, volume: 10 },
  { id: 227, name: 'Vial', examine: 'fixture', members: false, icon: null, highalch: 0, lowalch: 0, limit: 500, value: 2, price: 9, volume: 10 },
  { id: 231, name: 'Snape grass', examine: 'fixture', members: true, icon: null, highalch: 1, lowalch: 0, limit: 500, value: 3, price: 330, volume: 10 },
  { id: 1513, name: 'Magic logs', examine: 'fixture', members: true, icon: null, highalch: 96, lowalch: 64, limit: 12000, value: 160, price: 211, volume: 10 },
  { id: 99901, name: 'Free trinket', examine: 'fixture', members: false, icon: null, highalch: 0, lowalch: 0, limit: 10, value: 1, price: 0, volume: 0 }
];

// Mirrors the live storeline bucket shape: prices as strings, currency as a
// single-element array, booleans serialized as '' when true, 'not' for
// non-numeric prices, and the stock fields mutually exclusive.
const STORE_ROWS = [
  { sold_item: 'Eye of newt', store_sell_price: '3', store_buy_price: '1', store_stock: '30', store_currency: ['coins'], page_name: 'Betty\'s Magic Emporium' },
  // Same item+shop again: upsert must collapse to one row, last write wins.
  { sold_item: 'Eye of newt', store_sell_price: '3', store_buy_price: '1', store_stock: '300', store_currency: ['coins'], page_name: 'Betty\'s Magic Emporium' },
  // Empty currency array = coins; '' = infinite stock boolean.
  { sold_item: 'Vial', store_sell_price: '2', store_buy_price: '0', store_stock_infinite: '', store_currency: [], page_name: 'General store' },
  { sold_item: 'Eye of newt', store_sell_price: '1', store_buy_price: '0', store_stock: '50', store_currency: ['chimes'], page_name: 'Tang Chufang' }, // skipped: chimes
  { sold_item: 'Vial', store_sell_price: '5', store_buy_price: '0', store_stock: '10', store_currency: ['RuneCoins'], page_name: 'Makeover mage' }, // skipped: RuneCoins
  { sold_item: 'Quest artifact', store_sell_price: '10', store_buy_price: '1', store_stock: '4', store_currency: ['coins'], page_name: 'Odd NPC' }, // skipped: not in dump
  { sold_item: 'Free trinket', store_sell_price: '5', store_buy_price: '1', store_stock: '4', store_currency: ['coins'], page_name: 'Odd NPC' }, // skipped: no dump price
  { sold_item: 'Eye of newt', store_sell_price: '0', store_buy_price: '0', store_stock: '5', store_currency: ['coins'], page_name: 'Free shop' }, // skipped: sell 0
  { sold_item: 'Snape grass', store_sell_price: 'not', store_buy_price: '1', store_stock: '5', store_currency: ['coins'], page_name: 'Not a shop' }, // skipped: sell 'not'
  { sold_item: 'Snape grass', store_sell_price: '2', store_buy_price: 'not', store_stock: '1000', store_currency: ['coins'], page_name: 'Nardah Herbologist' }, // buy 'not' -> null
  { sold_item: 'Magic logs', store_sell_price: '400', store_buy_price: '80', store_stock: '10', store_currency: ['coins'], page_name: 'Lumber Yard' }, // loss-maker
  // Normalized-name join: casing/whitespace must not block the dump match.
  { sold_item: 'eye of  newt', store_sell_price: '4', store_buy_price: '1', store_stock: '10', store_currency: ['coins'], page_name: 'Lowercase shop' }
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollStatus(desired, tries = 100) {
  for (let i = 0; i < tries; i++) {
    const res = await request(app).get('/api/shops/harvest-status');
    if (res.body.status === desired) return res.body;
    await sleep(20);
  }
  throw new Error(`harvest-status never reached "${desired}"`);
}

describe('shop harvest lifecycle', () => {
  it('starts idle with no counters', async () => {
    const res = await request(app).get('/api/shops/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'idle', failed_at: null, last_success: null });
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", () => {
    const db = getDatabase();
    db.prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('shops_status', 'running')").run();
    expect(shopHarvest.getShopHarvestStatus().status).toBe('error');
    db.prepare("DELETE FROM harvest_meta WHERE key = 'shops_status'").run();
  });

  it('does not start a harvest when /deals hits an empty DB', async () => {
    fetchAllRows.mockResolvedValueOnce([]);
    const res = await request(app).get('/api/shops/deals');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], total: 0, limit: 50, offset: 0 });
    expect(res.body.harvesting).toBeUndefined();
    // Give any (nonexistent) background work a chance to settle.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const status = await request(app).get('/api/shops/harvest-status');
    expect(status.body.status).toBe('idle');
    expect(fetchAllRows).not.toHaveBeenCalled();
  });
});

describe('runShopHarvest join/filter rules', () => {
  beforeEach(() => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
  });

  it('imports only coin-priced dump-matched lines and skips the rest', async () => {
    fetchAllRows.mockResolvedValueOnce(STORE_ROWS);
    weirdgloop.getItemMapping.mockResolvedValueOnce(DUMP_ITEMS);
    await shopHarvest.runShopHarvest();

    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM shop_lines ORDER BY id').all();
    expect(rows.length).toBe(5); // 12 source rows -> 5 unique kept lines

    const newt = rows.find((r) => r.item_name === 'Eye of newt' && r.shop_page === 'Betty\'s Magic Emporium');
    expect(newt).toMatchObject({
      item_id: 221,
      store_sell_price: 3,
      store_buy_price: 1,
      store_stock: 300, // duplicate row collapsed, last write wins
      stock_infinite: 0,
      currency: 'coins'
    });

    const vial = rows.find((r) => r.item_name === 'Vial');
    expect(vial).toMatchObject({ item_id: 227, store_stock: null, stock_infinite: 1 });

    const snape = rows.find((r) => r.item_name === 'Snape grass');
    expect(snape).toMatchObject({ item_id: 231, store_buy_price: null, store_stock: 1000, stock_infinite: 0 });

    // Normalized-name join landed the lowercase variant on the right id.
    const lower = rows.find((r) => r.shop_page === 'Lowercase shop');
    expect(lower).toMatchObject({ item_id: 221, store_sell_price: 4 });

    const status = shopHarvest.getShopHarvestStatus();
    expect(status.status).toBe('done');
    expect(status.last_success.imported).toBe(5);
    expect(status.last_success.skipped).toBe(6); // chimes, RuneCoins, unknown, price-0, sell-0, sell-'not'
    expect(typeof status.last_success.harvested_at).toBe('string');
  });

  it('re-running upserts instead of duplicating rows', async () => {
    fetchAllRows.mockResolvedValueOnce(STORE_ROWS);
    weirdgloop.getItemMapping.mockResolvedValueOnce(DUMP_ITEMS);
    await shopHarvest.runShopHarvest();

    fetchAllRows.mockResolvedValueOnce(STORE_ROWS.slice(0, 1));
    weirdgloop.getItemMapping.mockResolvedValueOnce(DUMP_ITEMS);
    await shopHarvest.runShopHarvest();

    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM shop_lines').all();
    expect(rows.length).toBe(1);
    expect(shopHarvest.getShopHarvestStatus()).toMatchObject({
      status: 'done',
      last_success: { imported: 1, skipped: 0 }
    });
  });

  it('keeps row ids stable across a re-harvest of identical rows', async () => {
    fetchAllRows.mockResolvedValueOnce(STORE_ROWS);
    weirdgloop.getItemMapping.mockResolvedValueOnce(DUMP_ITEMS);
    await shopHarvest.runShopHarvest();
    const before = getDatabase().prepare('SELECT id, item_name, shop_page FROM shop_lines ORDER BY id').all();
    fetchAllRows.mockResolvedValueOnce(STORE_ROWS);
    weirdgloop.getItemMapping.mockResolvedValueOnce(DUMP_ITEMS);
    await shopHarvest.runShopHarvest();
    const after = getDatabase().prepare('SELECT id, item_name, shop_page FROM shop_lines ORDER BY id').all();
    expect(after).toEqual(before);
  });

  it('records an error status and never throws when the bucket fails', async () => {
    fetchAllRows.mockRejectedValueOnce(new Error('bucket down'));
    await expect(shopHarvest.runShopHarvest()).resolves.toBeUndefined();
    expect(shopHarvest.getShopHarvestStatus().status).toBe('error');
    // Recover: a later run flips the status back to done.
    fetchAllRows.mockResolvedValueOnce([]);
    await shopHarvest.runShopHarvest();
    expect(shopHarvest.getShopHarvestStatus().status).toBe('done');
  });

  // The regression pin for #857: a failed run is its own error, never the
  // previous success's counters and stamp wearing that status.
  it('a failed run answers error with the last success kept apart', async () => {
    fetchAllRows.mockResolvedValueOnce([]);
    await shopHarvest.runShopHarvest();
    const success = shopHarvest.getShopHarvestStatus();
    expect(success.status).toBe('done');
    expect(success.last_success).toMatchObject({ status: 'done', imported: 0, skipped: 0 });

    fetchAllRows.mockRejectedValueOnce(new Error('bucket down'));
    await shopHarvest.runShopHarvest();

    const res = await request(app).get('/api/shops/harvest-status');
    expect(res.body.status).toBe('error');
    expect(res.body.failed_at).toEqual(expect.any(String));
    // Pinned literally, not by comparison to the earlier read: a change that
    // serves the same wrong shape on both reads must fail here.
    expect(res.body.last_success).toEqual({
      status: 'done',
      harvested_at: expect.any(String),
      imported: 0,
      skipped: 0
    });
    expect(res.body).not.toHaveProperty('imported');
    expect(res.body).not.toHaveProperty('last_harvest');
  });
});

describe('GET /api/shops/deals', () => {
  beforeAll(async () => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
    fetchAllRows.mockResolvedValueOnce(STORE_ROWS);
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(DUMP_ITEMS);
    // The deals route joins through the shared catalogue index; keep the
    // index stub in step with the catalogue this suite answers.
    weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(DUMP_ITEMS));
    await shopHarvest.runShopHarvest();
  });

  afterAll(() => {
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemIndexCached.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(require('./weirdgloopMock').FIXTURE_ITEMS);
    weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(require('./weirdgloopMock').FIXTURE_ITEMS));
  });

  it('defaults to min_profit=1 (losers filtered) sorted by profit desc, full row shape', async () => {
    const res = await request(app).get('/api/shops/deals');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4); // magic logs (-189) filtered out
    expect(res.body.limit).toBe(50);
    expect(res.body.offset).toBe(0);
    expect(res.body.harvesting).toBeUndefined(); // DB is populated

    expect(res.body.items[0]).toEqual({
      item_id: 231,
      name: 'Snape grass',
      icon: 'https://runescape.wiki/w/Special:FilePath/Snape_grass.png',
      ge_price: 330,
      shop_price: 2,
      currency: 'coins',
      stock: 1000,
      stock_infinite: false,
      profit_per_unit: 322,
      tax_per_unit: 6,
      margin_pct: 97.6,
      profit_per_stock: 322000,
      shop_page: 'Nardah Herbologist',
      wiki_url: 'https://runescape.wiki/w/Snape%20grass',
      shop_wiki_url: 'https://runescape.wiki/w/Nardah%20Herbologist'
    });

    const vial = res.body.items.find((i) => i.name === 'Vial');
    expect(vial).toMatchObject({
      stock: null,
      stock_infinite: true,
      profit_per_stock: null,
      margin_pct: 77.8 // 1dp rounding
    });

    // profit desc: snape 322, newt@Betty 11, newt@Lowercase 10, vial 7
    expect(res.body.items.map((i) => i.profit_per_unit)).toEqual([322, 11, 10, 7]);
  });

  it('min_profit below zero surfaces loss-makers', async () => {
    const res = await request(app).get('/api/shops/deals').query({ min_profit: -1000000 });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(5);
    expect(res.body.items.at(-1)).toMatchObject({ name: 'Magic logs', profit_per_unit: -193, margin_pct: -91.5 });
  });

  it('min_price floors the GE price', async () => {
    const res = await request(app).get('/api/shops/deals').query({ min_price: 100 });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.name)).toEqual(['Snape grass']); // magic logs still profit-filtered
  });

  it('filters members all/f2p/members via the dump flag', async () => {
    const f2p = await request(app).get('/api/shops/deals').query({ members: 'f2p' });
    expect(f2p.body.items.map((i) => i.item_id).sort((a, b) => a - b)).toEqual([221, 221, 227]);
    const members = await request(app).get('/api/shops/deals').query({ members: 'members' });
    expect(members.body.items.map((i) => i.item_id)).toEqual([231]);
  });

  it('searches item names and shop pages (case-insensitive)', async () => {
    const byItem = await request(app).get('/api/shops/deals').query({ search: 'NEWT' });
    expect(byItem.body.total).toBe(2);
    const byShop = await request(app).get('/api/shops/deals').query({ search: 'nardah' });
    expect(byShop.body.items.map((i) => i.name)).toEqual(['Snape grass']);
  });

  it('sorts by every supported key with nulls last and both directions', async () => {
    const ppsDesc = await request(app).get('/api/shops/deals').query({ sort: 'profit_per_stock' });
    expect(ppsDesc.body.items.map((i) => i.profit_per_stock)).toEqual([322000, 3300, 100, null]); // vial's null sinks

    const priceAsc = await request(app).get('/api/shops/deals').query({ sort: 'shop_price', direction: 'asc' });
    // 2gp tie between vial (id 227) and snape (id 231) breaks by item_id
    expect(priceAsc.body.items.map((i) => i.shop_price)).toEqual([2, 2, 3, 4]);

    const geAsc = await request(app).get('/api/shops/deals').query({ sort: 'ge_price', direction: 'asc' });
    expect(geAsc.body.items.map((i) => i.ge_price)).toEqual([9, 14, 14, 330]);

    const marginAsc = await request(app).get('/api/shops/deals').query({ sort: 'margin_pct', direction: 'asc' });
    expect(marginAsc.body.items.map((i) => i.margin_pct)).toEqual([71.4, 77.8, 78.6, 97.6]);
  });

  it('paginates with limit/offset against the unpaginated total', async () => {
    const res = await request(app).get('/api/shops/deals').query({ limit: 2, offset: 1 });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    expect(res.body.limit).toBe(2);
    expect(res.body.offset).toBe(1);
    expect(res.body.items.map((i) => i.profit_per_unit)).toEqual([11, 10]);
  });

  it('rejects invalid params with 400', async () => {
    const cases = [
      { sort: 'bogus' },
      { direction: 'up' },
      { members: 'both' },
      { limit: 0 },
      { limit: 201 },
      { limit: 'abc' },
      { offset: -1 },
      { min_profit: 'lots' },
      { min_price: 'cheap' }
    ];
    for (const query of cases) {
      const res = await request(app).get('/api/shops/deals').query(query);
      expect(res.status).toBe(400);
      expect(res.body.error.status).toBe(400);
    }
  });
});

// A shop deal sells on the Grand Exchange, so its profit is the GE price
// after the sale tax minus the shop price. This suite answers its own
// catalogue so each tax rule (the 2% rate, the 50 gp floor, the Bond
// exemption) is pinned on its own figures.
describe('GET /api/shops/deals after the Grand Exchange sale tax', () => {
  const TAX_ITEMS = [
    { id: 90001, name: 'Taxed item', examine: 'fixture', members: false, icon: null, highalch: 0, lowalch: 0, limit: 10, value: 1, price: 1000, volume: 10 },
    { id: 90002, name: 'Thin margin', examine: 'fixture', members: false, icon: null, highalch: 0, lowalch: 0, limit: 10, value: 1, price: 1000, volume: 10 },
    { id: 90003, name: 'Cheap item', examine: 'fixture', members: false, icon: null, highalch: 0, lowalch: 0, limit: 10, value: 1, price: 40, volume: 10 },
    { id: 90004, name: 'Bond', examine: 'fixture', members: false, icon: null, highalch: 0, lowalch: 0, limit: 10, value: 1, price: 1000, volume: 10 }
  ];
  const TAX_ROWS = [
    { sold_item: 'Taxed item', store_sell_price: '900', store_stock: '5', store_currency: ['coins'], page_name: 'Taxed shop' },
    // GE 1,000, shop 990: the untaxed spread is +10, the after-tax one is -10.
    { sold_item: 'Thin margin', store_sell_price: '990', store_stock: '1', store_currency: ['coins'], page_name: 'Taxed shop' },
    { sold_item: 'Cheap item', store_sell_price: '1', store_stock: '1', store_currency: ['coins'], page_name: 'Taxed shop' },
    { sold_item: 'Bond', store_sell_price: '900', store_stock: '1', store_currency: ['coins'], page_name: 'Taxed shop' }
  ];

  beforeAll(async () => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
    fetchAllRows.mockResolvedValueOnce(TAX_ROWS);
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(TAX_ITEMS);
    weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(TAX_ITEMS));
    await shopHarvest.runShopHarvest();
  });

  afterAll(() => {
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemIndexCached.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(require('./weirdgloopMock').FIXTURE_ITEMS);
    weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(require('./weirdgloopMock').FIXTURE_ITEMS));
  });

  it('drops the line whose untaxed spread turns into a loss after tax', async () => {
    const res = await request(app).get('/api/shops/deals');
    expect(res.status).toBe(200);
    // 1,000 GE / 990 shop is not a +10 deal by default: it is -10 after tax.
    expect(res.body.items.map((i) => i.name)).toEqual(['Bond', 'Taxed item', 'Cheap item']);
    expect(res.body.items.find((i) => i.name === 'Thin margin')).toBeUndefined();
  });

  it('pins the profit, margin and stock figures on the after-tax sale', async () => {
    const res = await request(app).get('/api/shops/deals');
    const taxed = res.body.items.find((i) => i.name === 'Taxed item');
    expect(taxed).toMatchObject({
      ge_price: 1000,
      shop_price: 900,
      tax_per_unit: 20,
      profit_per_unit: 80, // not the untaxed 100
      margin_pct: 8.0,
      profit_per_stock: 400
    });
  });

  it('exempts a GE price under 50 gp and a Bond from the tax', async () => {
    const res = await request(app).get('/api/shops/deals');
    expect(res.body.items.find((i) => i.name === 'Cheap item')).toMatchObject({
      ge_price: 40,
      tax_per_unit: 0,
      profit_per_unit: 39
    });
    expect(res.body.items.find((i) => i.name === 'Bond')).toMatchObject({
      ge_price: 1000,
      tax_per_unit: 0,
      profit_per_unit: 100
    });
  });

  it('carries the per-unit tax on every row, including a loss-maker', async () => {
    const res = await request(app).get('/api/shops/deals').query({ min_profit: -100 });
    expect(res.body.items.every((i) => typeof i.tax_per_unit === 'number')).toBe(true);
    expect(res.body.items.find((i) => i.name === 'Thin margin')).toMatchObject({
      tax_per_unit: 20,
      profit_per_unit: -10,
      margin_pct: -1.0
    });
  });
});

// The harvest prices a line at harvest time (shopHarvest skips an item with
// no positive dump price), but the deals route joins the LIVE catalogue per
// request. When a later dump stops carrying a price for a stored line's item
// — the item delisted upstream, or a dump glitch the zero guard answers as
// null — the line is unpriceable: it must be skipped like the line whose item
// vanished from the catalogue, never come back priced at a fabricated 0 gp
// with an invented loss. The line returns on its own when the catalogue
// prices the item again.
describe('GET /api/shops/deals when the live catalogue stops pricing a stored line', () => {
  // Same dump items, but the catalogue no longer carries a price for Magic
  // logs (id 1513) — what the catalogue answers after a delisting or a dump
  // glitch (services/weirdgloop.js answers a non-positive price as null).
  const UNPRICED_ITEMS = DUMP_ITEMS.map((item) => (
    item.id === 1513 ? { ...item, price: null, volume: null } : item
  ));
  // The item gone from the catalogue entirely: the neighbour behaviour the
  // fix's guard already served, pinned beside the edit.
  const VANISHED_ITEMS = DUMP_ITEMS.filter((item) => item.id !== 1513);

  const setCatalogue = (items) => {
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(items);
    weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(items));
  };

  beforeAll(async () => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
    fetchAllRows.mockResolvedValueOnce(STORE_ROWS);
    setCatalogue(DUMP_ITEMS); // priced at harvest time: the line is stored
    await shopHarvest.runShopHarvest();
    setCatalogue(UNPRICED_ITEMS); // the next dump stops carrying its price
  });

  afterAll(() => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(require('./weirdgloopMock').FIXTURE_ITEMS);
    weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(require('./weirdgloopMock').FIXTURE_ITEMS));
  });

  it('hides the unpriceable line from the loss-makers view (no fabricated ge_price 0, tax or loss)', async () => {
    const res = await request(app).get('/api/shops/deals').query({ min_profit: -1000000 });
    expect(res.status).toBe(200);
    // The four priced lines, not the unpriceable one.
    expect(res.body.items.map((i) => i.name)).toEqual(['Snape grass', 'Eye of newt', 'Eye of newt', 'Vial']);
    expect(res.body.total).toBe(4);
    // No row carries the sale of a fabricated 0 gp price: every ge_price is
    // a real positive quote.
    expect(res.body.items.every((i) => i.ge_price > 0)).toBe(true);
  });

  it('never seats the unpriceable line first as ge_price 0 in a ge_price sort', async () => {
    const res = await request(app).get('/api/shops/deals')
      .query({ sort: 'ge_price', direction: 'asc', min_profit: -1000000 });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.ge_price)).toEqual([9, 14, 14, 330]);
  });

  it('keeps hiding the line whose item left the catalogue entirely', async () => {
    setCatalogue(VANISHED_ITEMS);
    const res = await request(app).get('/api/shops/deals').query({ min_profit: -1000000 });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.name)).toEqual(['Snape grass', 'Eye of newt', 'Eye of newt', 'Vial']);
  });

  // Declared last: it flips the catalogue back to the priced dump.
  it('the line returns on its own when the catalogue prices the item again', async () => {
    setCatalogue(DUMP_ITEMS);
    const res = await request(app).get('/api/shops/deals').query({ min_profit: -1000000 });
    expect(res.status).toBe(200);
    expect(res.body.items.find((i) => i.name === 'Magic logs')).toMatchObject({
      item_id: 1513,
      ge_price: 211,
      shop_price: 400,
      tax_per_unit: 4,
      profit_per_unit: -193,
      margin_pct: -91.5
    });
  });
});

describe('POST /api/shops/harvest', () => {
  beforeEach(() => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(DUMP_ITEMS);
  });

  it('accepts a start, returns 409 while one is running, then completes', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    fetchAllRows.mockImplementationOnce(() => gate);

    const first = await request(app).post('/api/shops/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/shops/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    // Status reads running while gated.
    const mid = await request(app).get('/api/shops/harvest-status');
    expect(mid.body.status).toBe('running');

    release([]);
    const done = await pollStatus('done');
    expect(done.last_success.imported).toBe(0);
  });
});
