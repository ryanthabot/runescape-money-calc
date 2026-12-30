const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators read the feed's block averages for each output's volume (#1515).
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// A harvest completion schedules a wiki-titles pass; nothing here harvests,
// but the route module's imports stay the same as the app's.
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn(), buildQuery: jest.fn(), API_URL: 'https://example.invalid' }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePricesMock = require('./livePricesMock');
const { getDatabase } = require('../src/models/database');
const dropHarvest = require('../src/services/dropHarvest');
const farmingSeedHarvest = require('../src/services/farmingSeedHarvest');
const { fetchAllRows } = require('../src/services/wikiBucket');
const farmingFixture = require('./fixtures/farming-seeds.json');
const liquidity = require('../src/services/liquidity');

// Every calculator row that sells an output carries the output's traded
// volume and a liquidity verdict (issue #1515). The pure rule is pinned in
// liquidity.test.js; this suite pins that each route serves the fields over
// its own rows, at its own rate, ranks its thin rows last, and reads the
// feed once per endpoint per request. The feed is the recorded live-price
// mock (livePricesMock.js) shaped per test; no live network.

const NOW = Date.parse('2026-12-18T00:05:00Z');
const CATALOGUE_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');
const FETCHED_AT = '2026-12-17T22:01:00.000Z';

// Shape the mocked feed: `oneHour` and `fiveMinute` map an item id to its
// traded quantity on the instant-buy and instant-sell sides.
function feedWith(oneHour = {}, fiveMinute = {}) {
  const entry = (buyVolume, sellVolume) => ({ buy: 1, sell: 1, buyVolume, sellVolume });
  const items = (map) => Object.fromEntries(Object.entries(map).map(([id, v]) => [id, entry(v[0], v[1])]));
  livePricesMock.getAverages.mockImplementation(async (step) => {
    if (step === '1h') return { fetchedAt: FETCHED_AT, blockTime: null, items: items(oneHour) };
    if (step === '5m') return { fetchedAt: FETCHED_AT, blockTime: null, items: items(fiveMinute) };
    throw new Error(`Unknown averages step: ${step}`);
  });
}

const item = (id, name, price, extra = {}) => ({
  id,
  name,
  examine: '',
  members: false,
  icon: null,
  highalch: 0,
  lowalch: 0,
  limit: 100,
  value: price,
  price,
  volume: null,
  ...extra
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  // Each describe narrows the catalogue to its own items; every test starts
  // from the shared fixture catalogue again.
  weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(CATALOGUE_FETCHED_AT);
  weirdgloop.getLatestPrices.mockResolvedValue({});
  feedWith();
});

afterEach(() => {
  jest.restoreAllMocks();
});

// The seven fields every selling row carries, by name.
const ROW_FIELDS = [
  'volume',
  'volume_reason',
  'volume_item',
  'output_per_hour',
  'sell_through_minutes',
  'liquidity',
  'liquidity_reason'
];

function expectRowFields(row) {
  for (const field of ROW_FIELDS) {
    expect(Object.prototype.hasOwnProperty.call(row, field)).toBe(true);
  }
}

// --- PvM drops: the acceptance figures ---------------------------------------

const DROPS_CATALOGUE = [
  item(526, 'Bones', 15),
  item(2138, 'Raw chicken', 36),
  item(314, 'Feather', 4),
  item(995, 'Coins', 1, { limit: 0 })
];

let lineSeq = 0;

function addDrop(overrides = {}) {
  lineSeq += 1;
  getDatabase()
    .prepare(
      `INSERT INTO monster_drops
         (page_name, dropped_from, line_key, item_name, item_id, quantity_low,
          quantity_high, rolls, rarity_raw, rarity_fraction, rare_drop_table,
          needs_exact_rarity, drop_value)
       VALUES (@page_name, @dropped_from, @line_key, @item_name, @item_id,
               @quantity_low, @quantity_high, @rolls, @rarity_raw,
               @rarity_fraction, @rare_drop_table, @needs_exact_rarity, @drop_value)`
    )
    .run({
      page_name: 'Chicken',
      dropped_from: 'Chicken',
      line_key: `line-${lineSeq}`,
      item_name: 'Bones',
      item_id: 526,
      quantity_low: 100,
      quantity_high: 100,
      rolls: 1,
      rarity_raw: 'Always',
      rarity_fraction: 1,
      rare_drop_table: 0,
      needs_exact_rarity: null,
      drop_value: 15,
      ...overrides
    });
}

function seedChicken() {
  const db = getDatabase();
  db.exec('DELETE FROM monsters; DELETE FROM monster_drops;');
  dropHarvest.ensureDropValueColumn(db);
  db.prepare(
    `INSERT INTO monsters
       (page_name, version_anchor, name, combat_level, life_points,
        slayer_category, slayer_level, is_members_only)
     VALUES ('Chicken', '', 'Chicken', 1, 50, '["birds"]', 1, 0)`
  ).run();
  // Three lines of 100 per kill: at 100 kills an hour each drops 10,000.
  addDrop({ item_name: 'Bones', item_id: 526 });
  addDrop({ item_name: 'Raw chicken', item_id: 2138 });
  addDrop({ item_name: 'Feather', item_id: 314 });
}

const dropLine = (body, name) => body.drops.find((line) => line.item_name === name);

describe('GET /api/calculators/drops: volume and liquidity per line', () => {
  beforeEach(() => {
    weirdgloop.getItemMapping.mockResolvedValue(DROPS_CATALOGUE);
    seedChicken();
    // Bones traded 7,000 + 5,000 in the hour; Raw chicken 5; Feather is absent.
    feedWith({ 526: [7000, 5000], 2138: [0, 5] }, { 526: [600, 400] });
  });

  it('answers the acceptance figures: 12,000/h traded and 10,000/h made is liquid in 50 minutes', async () => {
    const res = await request(app)
      .get('/api/calculators/drops')
      .query({ monster: 'Chicken', kills_per_hour: 100 })
      .expect(200);

    const bones = dropLine(res.body, 'Bones');
    expectRowFields(bones);
    expect(bones.volume).toEqual({ one_hour: 12000, five_minute: 1000, fetched_at: FETCHED_AT });
    expect(bones.volume_reason).toBeNull();
    expect(bones.volume_item).toEqual({ id: 526, name: 'Bones' });
    expect(bones.output_per_hour).toBe(10000);
    expect(bones.sell_through_minutes).toBe(50);
    expect(bones.liquidity).toBe('liquid');
    expect(bones.liquidity_reason).toBeNull();
  });

  it('answers thin, with its minutes, for an output traded 5 times in the hour', async () => {
    const res = await request(app)
      .get('/api/calculators/drops')
      .query({ monster: 'Chicken', kills_per_hour: 100 })
      .expect(200);
    const chicken = dropLine(res.body, 'Raw chicken');
    expect(chicken.volume).toEqual({ one_hour: 5, five_minute: null, fetched_at: FETCHED_AT });
    expect(chicken.sell_through_minutes).toBe(120000); // 60 x 10,000 / 5
    expect(chicken.liquidity).toBe('thin');
  });

  it('answers a null volume with the reason and the verdict thin for an item with no feed data', async () => {
    const res = await request(app)
      .get('/api/calculators/drops')
      .query({ monster: 'Chicken', kills_per_hour: 100 })
      .expect(200);
    const feather = dropLine(res.body, 'Feather');
    expect(feather.volume).toBeNull();
    expect(feather.volume_reason).toBe(liquidity.VOLUME_REASONS.notTraded);
    expect(feather.output_per_hour).toBe(10000);
    expect(feather.sell_through_minutes).toBeNull();
    expect(feather.liquidity).toBe('thin');
    // The item the volume describes is still named.
    expect(feather.volume_item).toEqual({ id: 314, name: 'Feather' });
    // Never a 0 in disguise.
    expect(JSON.stringify(res.body)).not.toMatch(/"one_hour":0[,}]/);
  });

  it('states the volume and no verdict when the player gives no kill rate', async () => {
    const res = await request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }).expect(200);
    const bones = dropLine(res.body, 'Bones');
    expect(bones.volume.one_hour).toBe(12000);
    expect(bones.output_per_hour).toBeNull();
    expect(bones.sell_through_minutes).toBeNull();
    expect(bones.liquidity).toBeNull();
    expect(bones.liquidity_reason).toBe(liquidity.LIQUIDITY_REASONS.noRate);
    // An item that did not trade is thin whatever the rate.
    expect(dropLine(res.body, 'Feather').liquidity).toBe('thin');
  });

  it('answers no verdict, with the reason, for a line whose item the catalogue cannot name', async () => {
    addDrop({ item_name: 'Ghost drop', item_id: null, rarity_fraction: null, drop_value: null });
    const res = await request(app)
      .get('/api/calculators/drops')
      .query({ monster: 'Chicken', kills_per_hour: 100 })
      .expect(200);
    const ghost = dropLine(res.body, 'Ghost drop');
    expect(ghost.volume).toBeNull();
    expect(ghost.volume_reason).toBe(liquidity.VOLUME_REASONS.noItem);
    expect(ghost.volume_item).toBeNull();
    expect(ghost.liquidity).toBeNull();
    expect(ghost.liquidity_reason).toBe(liquidity.LIQUIDITY_REASONS.noItem);
  });

  it('reads each block endpoint once per request, whatever the number of lines', async () => {
    for (let i = 0; i < 20; i += 1) addDrop({ item_name: 'Bones', item_id: 526 });
    livePricesMock.getAverages.mockClear();
    await request(app).get('/api/calculators/drops').query({ monster: 'Chicken', kills_per_hour: 100 }).expect(200);
    expect(livePricesMock.getAverages.mock.calls).toEqual([['1h'], ['5m']]);
    expect(livePricesMock.getLatest).not.toHaveBeenCalled();
  });

  it('states the feed as unavailable, and no verdict, when a block endpoint cannot answer', async () => {
    livePricesMock.getAverages.mockRejectedValue(Object.assign(new Error('upstream down'), { status: 502 }));
    const res = await request(app)
      .get('/api/calculators/drops')
      .query({ monster: 'Chicken', kills_per_hour: 100 })
      .expect(200); // the calculator itself still answers
    const bones = dropLine(res.body, 'Bones');
    expect(bones.volume).toBeNull();
    expect(bones.volume_reason).toBe(liquidity.VOLUME_REASONS.unavailable);
    expect(bones.liquidity).toBeNull();
    expect(bones.liquidity_reason).toBe(liquidity.LIQUIDITY_REASONS.unavailable);
  });
});

// --- Invention machines ---------------------------------------------------------

const MACHINES_CATALOGUE = [
  item(1521, 'Oak logs', 100),
  item(8778, 'Oak plank', 400),
  item(1513, 'Magic logs', 211),
  item(8782, 'Magic plank', 1000),
  item(29557, 'Elder logs', 5000),
  item(32623, 'Elder plank', 7000),
  item(249, 'Clean guam', 474),
  item(91, 'Guam potion (unfinished)', 882),
  item(227, 'Vial of water', 20)
];

describe('GET /api/calculators/machines/:machine: volume and liquidity per conversion', () => {
  beforeEach(() => {
    weirdgloop.getItemMapping.mockResolvedValue(MACHINES_CATALOGUE);
    // Only the Oak plank traded in the hour.
    feedWith({ 8778: [7000, 5000] });
  });

  it('carries the fields on every conversion at the machine\u2019s own rate', async () => {
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    expect(res.body.conversions.length).toBe(11);
    for (const conversion of res.body.conversions) {
      expectRowFields(conversion);
      expect(conversion.output_per_hour).toBe(13);
    }
    const oak = res.body.conversions.find((c) => c.output && c.output.name === 'Oak plank');
    expect(oak.volume).toEqual({ one_hour: 12000, five_minute: null, fetched_at: FETCHED_AT });
    expect(oak.volume_item).toEqual({ id: 8778, name: 'Oak plank' });
    expect(oak.output_per_hour).toBe(13);
    expect(oak.sell_through_minutes).toBe(0.07); // 60 x 13 / 12,000
    expect(oak.liquidity).toBe('liquid');
  });

  it('ranks the thin conversions after the liquid ones and the unpriced last', async () => {
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    const names = res.body.conversions.map((c) => (c.output ? c.output.name : null));
    const oak = res.body.conversions.find((c) => c.output && c.output.name === 'Oak plank');
    const magic = res.body.conversions.find((c) => c.output && c.output.name === 'Magic plank');
    const elder = res.body.conversions.find((c) => c.output && c.output.name === 'Elder plank');
    // Oak plank (liquid) has the worst profit per hour of the three priced
    // outputs; it still leads, because the other two markets did not trade.
    expect(oak.liquidity).toBe('liquid');
    expect(oak.profit_per_hour).toBeLessThan(0);
    expect(magic.profit_per_hour).toBeGreaterThan(oak.profit_per_hour);
    expect(elder.profit_per_hour).toBeGreaterThan(magic.profit_per_hour);
    expect(magic.liquidity).toBe('thin');
    expect(elder.liquidity).toBe('thin');
    expect(names.indexOf('Oak plank')).toBeLessThan(names.indexOf('Magic plank'));
    expect(names.indexOf('Oak plank')).toBeLessThan(names.indexOf('Elder plank'));
    // The thin group keeps its profit order: the Elder plank earns more.
    expect(names.indexOf('Elder plank')).toBeLessThan(names.indexOf('Magic plank'));
    expect(names.indexOf('Magic plank')).toBeLessThan(names.indexOf(null));
    // Every unpriced conversion is last, and says why it has no volume.
    const unpriced = res.body.conversions.filter((c) => c.output === null);
    expect(unpriced.length).toBe(8);
    for (const conversion of unpriced) {
      expect(conversion.profit_per_hour).toBeNull();
      expect(conversion.volume).toBeNull();
      expect(conversion.volume_reason).toBe(liquidity.VOLUME_REASONS.noItem);
      expect(conversion.volume_item).toBeNull();
    }
  });

  it('reads each block endpoint once per request', async () => {
    livePricesMock.getAverages.mockClear();
    await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    expect(livePricesMock.getAverages.mock.calls).toEqual([['1h'], ['5m']]);
  });

  it('carries the fields on the potion producer\u2019s conversions too', async () => {
    feedWith({ 91: [120000, 38000] });
    const res = await request(app).get('/api/calculators/machines/partial-potion-producer').expect(200);
    const guam = res.body.conversions.find((c) => c.output && c.output.name === 'Guam potion (unfinished)');
    expect(guam.volume.one_hour).toBe(158000);
    expect(guam.liquidity).toBe('liquid');
    expect(guam.volume_item).toEqual({ id: 91, name: 'Guam potion (unfinished)' });
  });
});

// --- The alchemiser sells nothing on the exchange ------------------------------

describe('GET /api/calculators/alchemiser: no volume, its output is coins', () => {
  it('carries none of the fields and reads no block endpoint', async () => {
    livePricesMock.getAverages.mockClear();
    const res = await request(app).get('/api/calculators/alchemiser').query({ itemId: 1342 }).expect(200);
    for (const field of ROW_FIELDS) {
      expect(Object.prototype.hasOwnProperty.call(res.body, field)).toBe(false);
    }
    expect(livePricesMock.getAverages).not.toHaveBeenCalled();
  });
});

// --- Smithing: a per-item table with no rate ------------------------------------

const SMITHING_CATALOGUE = [
  item(5001, 'Bronze bar', 100),
  item(5002, 'Bronze sword', 800),
  item(5003, 'Bronze med helm', 5000)
];

describe('GET /api/calculators/smithing: volume without a verdict', () => {
  beforeEach(() => {
    weirdgloop.getItemMapping.mockResolvedValue(SMITHING_CATALOGUE);
    // The sword traded; the med helm did not.
    feedWith({ 5002: [7000, 5000] });
  });

  it('carries the fields on every row, stating the volume and no verdict: no rate', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    expect(res.body.rows.length).toBe(42);
    for (const row of res.body.rows) expectRowFields(row);
    const sword = res.body.rows.find((row) => row.name === 'Bronze sword');
    expect(sword.volume).toEqual({ one_hour: 12000, five_minute: null, fetched_at: FETCHED_AT });
    expect(sword.volume_item).toEqual({ id: 5002, name: 'Bronze sword' });
    expect(sword.output_per_hour).toBeNull();
    expect(sword.sell_through_minutes).toBeNull();
    expect(sword.liquidity).toBeNull();
    expect(sword.liquidity_reason).toBe(liquidity.LIQUIDITY_REASONS.noRate);
  });

  it('ranks the output that did not trade after the traded one, and the unpriced last', async () => {
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }).expect(200);
    const { rows } = res.body;
    const swordIdx = rows.findIndex((row) => row.name === 'Bronze sword');
    const helmIdx = rows.findIndex((row) => row.name === 'Bronze med helm');
    const firstUnpriced = rows.findIndex((row) => !row.prices_known);
    // The med helm's profit per XP (4,800 / 30) beats the sword's (400 / 30);
    // it did not trade, so it ranks after the sword.
    expect(rows[helmIdx].profit_per_xp).toBeGreaterThan(rows[swordIdx].profit_per_xp);
    expect(rows[helmIdx].liquidity).toBe('thin');
    expect(rows[helmIdx].volume_reason).toBe(liquidity.VOLUME_REASONS.notTraded);
    expect(swordIdx).toBeLessThan(helmIdx);
    expect(helmIdx).toBeLessThan(firstUnpriced);
    expect(firstUnpriced).toBe(2);
    // The from-scratch view's rows carry the fields over the bar.
    for (const row of res.body.from_scratch.rows) {
      expectRowFields(row);
      expect(row.volume_item).toEqual({ id: 5001, name: 'Bronze bar' });
    }
  });
});

// --- Skill XP: a method is judged on its lead output ----------------------------

describe('GET /api/calculators/xp: the lead output at the method\u2019s rate', () => {
  beforeEach(() => {
    const db = getDatabase();
    db.exec("DELETE FROM methods WHERE source = 'custom'");
    // Magic logs, 4 per iteration at 100 iterations an hour: 400 an hour.
    db.prepare(
      `INSERT INTO methods (
         slug, name, skill, category, members, description, requirements,
         inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom')`
    ).run(
      'cutting-magic-logs',
      'Cutting magic logs',
      'Woodcutting',
      'gathering',
      0,
      null,
      '[]',
      '[]',
      JSON.stringify([{ id: 1513, name: 'Magic logs', quantity: 4 }]),
      100,
      100,
      'https://runescape.wiki/w/Magic_logs',
      'Low'
    );
    // A two-output method: Steel bar x1 (lead by value) and Magic logs x1.
    db.prepare(
      `INSERT INTO methods (
         slug, name, skill, category, members, description, requirements,
         inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom')`
    ).run(
      'smelting-steel-and-logs',
      'Smelting steel bars and logs',
      'Smithing',
      'processing',
      0,
      null,
      '[]',
      JSON.stringify([{ id: 440, name: 'Iron ore', quantity: 1 }, { id: 453, name: 'Coal', quantity: 2 }]),
      JSON.stringify([{ id: 2353, name: 'Steel bar', quantity: 1 }, { id: 1513, name: 'Magic logs', quantity: 1 }]),
      17.5,
      100,
      'https://runescape.wiki/w/Steel_bar',
      'Low'
    );
    feedWith({ 1513: [127138, 88515] });
  });

  afterEach(() => {
    getDatabase().exec("DELETE FROM methods WHERE source = 'custom'");
  });

  it('carries the fields on every method, over the output carrying the most value', async () => {
    const res = await request(app).get('/api/calculators/xp').query({ skill: 'Woodcutting', from: 1, to: 99 }).expect(200);
    for (const row of res.body.methods) expectRowFields(row);
    const method = res.body.methods.find((row) => row.name === 'Cutting magic logs');
    expect(method.volume_item).toEqual({ id: 1513, name: 'Magic logs' });
    expect(method.volume.one_hour).toBe(215653);
    expect(method.output_per_hour).toBe(400);
    expect(method.sell_through_minutes).toBe(0.11); // 60 x 400 / 215,653
    expect(method.liquidity).toBe('liquid');
  });

  it('judges a method on its lead output, not on a smaller one that traded', async () => {
    const res = await request(app).get('/api/calculators/xp').query({ skill: 'Smithing', from: 1, to: 99 }).expect(200);
    const method = res.body.methods.find((row) => row.name === 'Smelting steel bars and logs');
    // The Steel bar (1,324) carries more value per iteration than a Magic
    // log (211): it leads, and it did not trade in the hour.
    expect(method.volume_item).toEqual({ id: 2353, name: 'Steel bar' });
    expect(method.volume).toBeNull();
    expect(method.volume_reason).toBe(liquidity.VOLUME_REASONS.notTraded);
    expect(method.output_per_hour).toBe(100);
    expect(method.liquidity).toBe('thin');
  });

  it('ranks the thin methods after the others, each group in cost-per-XP order', async () => {
    const res = await request(app).get('/api/calculators/xp').query({ skill: 'Smithing', from: 1, to: 99 }).expect(200);
    const { methods } = res.body;
    const seed = methods.find((row) => row.name === 'Smelting steel bars');
    // Both Smithing methods make a Steel bar, thin here; a cheaper method
    // still ranks first among them.
    expect(seed.liquidity).toBe('thin');
    expect(seed.output_per_hour).toBe(2500);
    const thinFrom = methods.findIndex((row) => row.liquidity === 'thin');
    expect(methods.slice(0, thinFrom).every((row) => row.liquidity !== 'thin')).toBe(true);
    expect(methods.slice(thinFrom).every((row) => row.liquidity === 'thin')).toBe(true);
    const costs = methods.map((row) => row.cost_per_xp);
    expect(costs).toEqual([...costs].sort((a, b) => a - b));
  });
});

// --- Disassembly: the component every row makes ---------------------------------

describe('GET /api/calculators/disassembly: the component\u2019s volume', () => {
  const BLACK_DAGGER_CATALOGUE = [item(1217, 'Black dagger', 240), item(43492, 'Base parts', 1300)];

  beforeEach(() => {
    weirdgloop.getItemMapping.mockResolvedValue(BLACK_DAGGER_CATALOGUE);
    const db = getDatabase();
    db.exec('DELETE FROM disassembly_items');
    db.prepare(
      `INSERT INTO disassembly_items
         (name, level, category, normal_materials, special_materials, augmented,
          required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
       VALUES (@name, @level, @category, @normal_materials, @special_materials, @augmented,
               @required_quantity, @normal_material_quantity, @item_id, @raw_json, @profile_key)`
    ).run({
      name: 'Black dagger',
      level: 25,
      category: 'dagger',
      normal_materials: JSON.stringify(['Base parts', 'Blade parts']),
      special_materials: null,
      augmented: 0,
      required_quantity: 1,
      normal_material_quantity: 8,
      item_id: 1217,
      profile_key: 'black-dagger',
      raw_json: JSON.stringify({
        mat_quantity: 8,
        junk: [72.5, 71.775, 70.325, 68.875, 67.425, 65.975, 63.8, 62.35, 60.175, 58],
        materials: { 'Base parts': 35, 'Blade parts': 65 },
        category: 'dagger',
        mastermod: 0.9894736842105263,
        level: 25,
        item_quantity: 1
      })
    });
    feedWith({ 43492: [127138, 88515] });
  });

  it('carries the fields on every row, at the row\u2019s own materials per hour', async () => {
    // The route joins prices through the shared catalogue index: answer it
    // from this suite's catalogue for exactly this request.
    weirdgloop.getItemIndexCached.mockImplementationOnce(() => weirdgloop.buildIndex(BLACK_DAGGER_CATALOGUE));
    const res = await request(app).get('/api/calculators/disassembly').query({ component: 'Base parts' }).expect(200);
    expect(res.body.results).toHaveLength(1);
    const [row] = res.body.results;
    expectRowFields(row);
    expect(row.volume_item).toEqual({ id: 43492, name: 'Base parts' });
    expect(row.volume.one_hour).toBe(215653);
    // Expected materials per disassembly x the wiki module's 3,000 an hour.
    expect(row.output_per_hour).toBe(row.materials_per_hour);
    expect(row.liquidity).toBe('liquid');
  });

  it('answers no volume, with the reason, for a component the catalogue does not name', async () => {
    const daggerOnly = [item(1217, 'Black dagger', 240)];
    weirdgloop.getItemMapping.mockResolvedValue(daggerOnly);
    weirdgloop.getItemIndexCached.mockImplementationOnce(() => weirdgloop.buildIndex(daggerOnly));
    const res = await request(app).get('/api/calculators/disassembly').query({ component: 'Blade parts' }).expect(200);
    expect(res.body.results).toHaveLength(1);
    const [row] = res.body.results;
    expect(row.volume).toBeNull();
    expect(row.volume_reason).toBe(liquidity.VOLUME_REASONS.noItem);
    expect(row.liquidity).toBeNull();
  });
});

// --- Farming: the crop at the run rate -----------------------------------------

const FARMING_CATALOGUE = [
  item(5309, 'Potato seed', 200),
  item(1942, 'Raw potato', 1000),
  item(6032, 'Compost', 50)
];
const POTATO_ROW = farmingFixture.rows.find((row) => row.page_name === 'Potato seed');

describe('GET /api/calculators/farming: the crop\u2019s volume', () => {
  beforeEach(async () => {
    getDatabase().exec('DELETE FROM farming_seeds; DELETE FROM harvest_meta;');
    fetchAllRows.mockReset();
    fetchAllRows.mockImplementation(async (table, select, options, onProgress) => {
      if (table !== 'infobox_seed') return [];
      if (onProgress) onProgress(1);
      return [POTATO_ROW];
    });
    weirdgloop.getItemMapping.mockResolvedValue(FARMING_CATALOGUE);
    await farmingSeedHarvest.runFarmingSeedHarvest();
    feedWith({ 1942: [7000, 5000] });
  });

  it('carries the fields at the top level, over the crop at the run rate', async () => {
    const res = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed', level: 50, compost: 'supercompost' })
      .expect(200);
    for (const field of ROW_FIELDS) {
      expect(Object.prototype.hasOwnProperty.call(res.body, field)).toBe(true);
    }
    expect(res.body.volume_item).toEqual({ id: 1942, name: 'Raw potato' });
    expect(res.body.volume).toEqual({ one_hour: 12000, five_minute: null, fetched_at: FETCHED_AT });
    // The expected yield of a run times the runs an hour (6 at a 10-minute
    // cycle): the hour's crop.
    expect(res.body.output_per_hour).toBeCloseTo(res.body.yield.expected * res.body.profit_per_hour.runs_per_hour, 1);
    expect(res.body.liquidity).toBe('liquid');
    expect(res.body.sell_through_minutes).toBeCloseTo((60 * res.body.output_per_hour) / 12000, 2);
  });

  it('answers thin for a crop with no feed data, and the seed and protections are not its output', async () => {
    feedWith({ 5309: [7000, 5000], 6032: [7000, 5000] });
    const res = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed', level: 50 })
      .expect(200);
    expect(res.body.volume).toBeNull();
    expect(res.body.volume_reason).toBe(liquidity.VOLUME_REASONS.notTraded);
    expect(res.body.liquidity).toBe('thin');
    expect(res.body.volume_item).toEqual({ id: 1942, name: 'Raw potato' });
  });
});

// --- Archaeology: the hand-in's return -----------------------------------------

describe('GET /api/calculators/archaeology: the chronotes\u2019 volume', () => {
  it('carries the fields on every collection row, naming the chronotes', async () => {
    const db = getDatabase();
    db.exec('DELETE FROM archaeology_collections;');
    db.prepare(
      `INSERT INTO archaeology_collections
         (page_name, name, level, chronotes, artefacts_count, collector,
          achievement, release_date, first, first_quantity, recurring, recurring_quantity)
       VALUES ('Fixture Chronotes', 'Fixture Chronotes', 5, 100, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`
    ).run();
    weirdgloop.getItemMapping.mockResolvedValue([item(48763, 'Chronotes', 50)]);
    // Chronotes are not traded on the exchange: the feed has no entry.
    feedWith();
    const res = await request(app).get('/api/calculators/archaeology').expect(200);
    expect(res.body.collections).toHaveLength(1);
    const [row] = res.body.collections;
    expectRowFields(row);
    expect(row.volume_item).toEqual({ id: 48763, name: 'Chronotes' });
    expect(row.volume).toBeNull();
    expect(row.volume_reason).toBe(liquidity.VOLUME_REASONS.notTraded);
    expect(row.output_per_hour).toBeNull();
    expect(row.liquidity).toBe('thin');
    db.exec('DELETE FROM archaeology_collections;');
  });
});
