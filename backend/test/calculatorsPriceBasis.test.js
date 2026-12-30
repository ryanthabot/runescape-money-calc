// The calculators on the price basis (issue #1514): every calculator's priced
// row goes through services/priceBasis.js — an input the player buys at its
// instant-buy price, an output sold at its instant-sell price, the guide price
// as the shown fallback with its kind, an unknown price still null with
// prices_known: false — on ONE bulk live read per request. The live-prices
// service is the real one (services/livePrices.js) fed from the recorded feed
// fixture (fixtures/rs-live-latest.json) through a stubbed axios, the clock
// pinned to the fixture's own evening so its trades are fresh, and each
// calculator's items are mapped onto the fixture's item ids: Magic logs
// (1513) buy 736 / sell 721, the whip (4151) buy 69,841 / sell 75,000. No
// live network.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// Keep the suite offline: the bucket client is stubbed to empty result sets.
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn().mockResolvedValue([]),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// The one transport the live-prices client and the wiki client share: the
// feed's bulk /latest endpoint answers the recorded fixture, anything the
// wiki API would answer is the empty page list the title pass expects.
jest.mock('axios', () => {
  const get = jest.fn();
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const LATEST_FIXTURE = require('./fixtures/rs-live-latest.json');
const LATEST_URL = 'https://prices.runescape.wiki/api/v2/rs/latest';

// The fixture's own evening (2026-12-17T22:28Z): Magic logs bought at 22:24:50
// and sold at 22:26:50, the whip bought at 22:15:09 and sold at 22:22:39 —
// every trade inside the 15-minute window.
const FIXTURE_NOW = Date.parse('2026-12-17T22:28:00.000Z');
// The next morning: every trade in the fixture is hours old, none fresh.
const NEXT_MORNING = Date.parse('2026-12-18T10:00:00.000Z');

// The four quotes the recorded feed answers at that instant, as the views
// the calculators carry them.
const LOGS_BUY = { value: 736, kind: 'instant-buy', fetched_at: '2026-12-17T22:24:50.000Z', age_seconds: 190 };
const LOGS_SELL = { value: 721, kind: 'instant-sell', fetched_at: '2026-12-17T22:26:50.000Z', age_seconds: 70 };
const WHIP_BUY = { value: 69841, kind: 'instant-buy', fetched_at: '2026-12-17T22:15:09.000Z', age_seconds: 771 };
const WHIP_SELL = { value: 75000, kind: 'instant-sell', fetched_at: '2026-12-17T22:22:39.000Z', age_seconds: 321 };
// The machines carry a view's amount under `price` (their established field).
const machineView = (view) => ({ price: view.value, kind: view.kind, fetched_at: view.fetched_at, age_seconds: view.age_seconds });
// The guide prices age by the catalogue's fetch (the mock's: midnight after
// the fixture's evening, so the age clamps to 0 there; ten hours at the next
// morning).
const GUIDE_AT = '2026-12-18T00:00:00.000Z';
const guide = (price, ageSeconds = 0) => ({
  value: price,
  kind: 'guide',
  guide_price: price,
  fetched_at: GUIDE_AT,
  age_seconds: ageSeconds
});
const UNKNOWN = { value: null, kind: 'unknown', guide_price: null, fetched_at: null, age_seconds: null };
const BASIS_SENTENCE =
  'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
  'instant-sell price (what a seller received); an item with no trade in the last 15 ' +
  'minutes uses its guide price.';

// A catalogue row for the mock; an item with no price and no value is the
// honest unknown on every path.
const item = (id, name, extra = {}) => ({
  id,
  name,
  examine: '',
  members: false,
  icon: null,
  highalch: 0,
  lowalch: 0,
  limit: null,
  value: 1,
  price: 100,
  volume: null,
  ...extra
});

// Every registry a test opened, so the debounced title pass each one may
// have scheduled is cancelled before Jest tears the environment down.
const registries = [];

// A fresh registry per test: the live-prices service's snapshot slot and the
// axios mock's history start cold, so "one upstream request" counts from
// nothing. The database file is the suite's throwaway one throughout.
function setup({ feed = 'ok' } = {}) {
  const context = {};
  jest.isolateModules(() => {
    context.axiosMock = require('axios').default;
    context.db = require('../src/models/database').getDatabase();
    context.weirdgloop = require('../src/services/weirdgloop');
    context.wikiTitles = require('../src/services/wikiTitles');
    context.app = require('../src/index');
  });
  registries.push(context);
  context.axiosMock.get.mockImplementation(async (url) => {
    if (url === LATEST_URL) {
      if (feed === 'down') {
        throw Object.assign(new Error('upstream down'), { response: { status: 503 } });
      }
      return { data: LATEST_FIXTURE };
    }
    return { data: { query: { pages: [] } } };
  });
  context.latestCalls = () =>
    context.axiosMock.get.mock.calls.filter(([url]) => url === LATEST_URL).length;
  // The catalogue the routes resolve against, through both of the mock's
  // reads (the mapping and the cached index).
  context.useCatalogue = (catalogue) => {
    context.weirdgloop.getItemMapping.mockResolvedValue(catalogue);
    context.weirdgloop.getItemIndexCached.mockImplementation(() => context.weirdgloop.buildIndex(catalogue));
  };
  return context;
}

const clock = (now) => jest.spyOn(Date, 'now').mockReturnValue(now);
const round2 = (value) => Math.round(value * 100) / 100;

// The suite's one throwaway database outlives its registries, so each test
// starts from the seeds alone.
const STORE_TABLES =
  'DELETE FROM monsters; DELETE FROM monster_drops; DELETE FROM farming_seeds;' +
  ' DELETE FROM archaeology_collections; DELETE FROM archaeology_collection_artefacts;' +
  ' DELETE FROM archaeology_artefacts; DELETE FROM archaeology_artefact_materials;' +
  " DELETE FROM disassembly_items; DELETE FROM methods WHERE source = 'custom';";
afterEach(() => {
  for (const { wikiTitles } of registries) wikiTitles.cancelPendingTitlesResolution();
  registries[registries.length - 1].db.exec(STORE_TABLES);
  jest.restoreAllMocks();
});

// --- Invention machines ------------------------------------------------------

describe('the alchemiser on the basis', () => {
  it('buys the item at instant-buy and the runes at the guide price, each figure with its kind and age', async () => {
    clock(FIXTURE_NOW);
    const { app } = setup();
    const res = await request(app).get('/api/calculators/alchemiser').query({ itemId: 4151 }).expect(200);

    // The whip is an input the player buys: its instant-buy price, the guide
    // price beside as the daily reference.
    expect(res.body.ge_price).toEqual({ ...WHIP_BUY, guide_price: 1523456 });
    // The runes did not trade: the guide price, saying so.
    expect(res.body.nature_rune).toMatchObject({ id: 562, ...guide(214) });
    expect(res.body.fire_rune).toMatchObject({ id: 554, ...guide(4) });
    expect(res.body.costs).toEqual({ item: 69841, nature: 214, fire: 20, charges: 162.5, total: 70237.5 });
    expect(res.body.profit_per_item).toBe(72000 - 70237.5);
    expect(res.body.profit_per_hour).toBe((72000 - 70237.5) * 8);
    // The machine's cap is the game's own check on the GE value (the guide
    // price), never on one trade: the whip stays over it.
    expect(res.body.machine_usable).toBe(false);
    expect(res.body.price_basis).toMatchObject({
      basis: 'realtime',
      fetched_at: '2026-12-17T22:28:00.000Z',
      counts: { 'instant-buy': 1, 'instant-sell': 0, guide: 2, 'fixed-cost': 0, unknown: 0 }
    });
    expect(res.body.assumptions.prices).toBe(BASIS_SENTENCE);
  });

  it('an item no source prices is still the honest refusal, never a 0 gp item', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, weirdgloop } = setup();
    const catalogue = [
      ...weirdgloop.FIXTURE_ITEMS,
      item(1, 'Unpriced thing', { highalch: 100, price: null, value: null })
    ];
    useCatalogue(catalogue);
    const res = await request(app).get('/api/calculators/alchemiser').query({ itemId: 1 }).expect(422);
    expect(res.body.error.message).toMatch(/price/i);
  });
});

describe('an Invention machine on the basis', () => {
  // The plank maker's logs → planks, mapped onto the fixture: Magic logs buy
  // at 736 and the Magic plank sells at 75,000; Logs and Plank did not trade
  // (guide → guide); the Oak pair is the honest unknown.
  function plankMakerCatalogue() {
    return [
      item(1513, 'Magic logs', { price: 211 }),
      item(4151, 'Magic plank', { price: 999 }),
      item(453, 'Logs', { price: 167 }),
      item(2353, 'Plank', { price: 1324 }),
      item(901, 'Oak logs', { price: null, value: null }),
      item(314, 'Oak plank', { price: 4 })
    ];
  }

  it('buys the input at instant-buy, sells the output at instant-sell, and taxes the sale it fetches', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue } = setup();
    useCatalogue(plankMakerCatalogue());
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    const magic = res.body.conversions.find((c) => c.input && c.input.name === 'Magic logs');

    expect(magic.prices_known).toBe(true);
    expect(magic.input).toMatchObject({ id: 1513, ...machineView(LOGS_BUY), guide_price: 211 });
    expect(magic.output).toMatchObject({ id: 4151, ...machineView(WHIP_SELL), guide_price: 999 });
    // The sale tax is worked on the price the sale actually fetches: 2% of
    // 75,000, rounded down per item.
    expect(magic.costs.tax).toBe(1500);
    expect(magic.profit_per_item).toBe(75000 - (736 + 0 + magic.costs.charges + 1500));
    expect(magic.profit_per_hour).toBe(941432);
  });

  it('a conversion whose items did not trade is priced on the guide price, saying so', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue } = setup();
    useCatalogue(plankMakerCatalogue());
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    const logs = res.body.conversions.find((c) => c.input && c.input.name === 'Logs');

    expect(logs.prices_known).toBe(true);
    expect(logs.input).toMatchObject({ ...machineView(guide(167)) });
    expect(logs.output).toMatchObject({ ...machineView(guide(1324)) });
    expect(logs.costs.tax).toBe(26);
    expect(res.body.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 3, 'fixed-cost': 0 }
    });
  });

  it('an item no source prices leaves the conversion unpriced: nulls, never 0', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue } = setup();
    useCatalogue(plankMakerCatalogue());
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    const oak = res.body.conversions.find((c) => c.input && c.input.name === 'Oak logs');

    expect(oak.prices_known).toBe(false);
    expect(oak.input).toMatchObject({ id: 901, price: null, kind: 'unknown', fetched_at: null, age_seconds: null });
    expect(oak.profit_per_item).toBeNull();
    expect(oak.profit_per_hour).toBeNull();
    expect(res.body.prices_known).toBe(false);
    expect(res.body.assumptions.prices).toBe(BASIS_SENTENCE);
  });
});

// --- Smithing ----------------------------------------------------------------

describe('Smithing on the basis: buy-bars and from scratch', () => {
  // Steel: the bar bought (guide), the "+ 1" upgrade's helm sold at the whip's
  // sell quote and its base bought at the logs' buy quote, a plain row on
  // the guide price, and a row whose item no source prices.
  function steelCatalogue() {
    return [
      item(2353, 'Steel bar', { price: 1324 }),
      item(4151, 'Steel full helm + 1', { price: 999, highalch: 72000 }),
      item(1513, 'Steel full helm', { price: 211 }),
      item(453, 'Steel dagger', { price: 500, highalch: 300 }),
      item(901, 'Steel 2h sword', { price: null, value: null })
    ];
  }

  it('sells the smithed item at instant-sell and buys the base item and the bars at instant-buy', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue } = setup();
    useCatalogue(steelCatalogue());
    const res = await request(app).get('/api/calculators/smithing').query({ metal: 'steel' }).expect(200);

    const upgrade = res.body.rows.find((row) => row.name === 'Steel full helm + 1');
    expect(upgrade.prices_known).toBe(true);
    expect(upgrade.prices).toEqual({
      item: { ...WHIP_SELL, guide_price: 999 },
      item_buy: { ...WHIP_BUY, guide_price: 999 },
      before: { ...LOGS_BUY, guide_price: 211 },
      bar: guide(1324)
    });
    // 75,000 - 736 - 2 x 1,324.
    expect(upgrade.profit_per_item).toBe(75000 - 736 - 1324 * 2);
    expect(upgrade.profit_per_xp).toBe((75000 - 736 - 1324 * 2) / 150);
    // The High Alch profit buys the item to alchemise it: at instant-buy.
    expect(upgrade.high_alch_profit).toBe(72000 - 69841);

    // A row whose items did not trade: the guide price on both sides, and
    // the High Alch profit a loss at the guide price.
    const dagger = res.body.rows.find((row) => row.name === 'Steel dagger');
    expect(dagger.prices_known).toBe(true);
    expect(dagger.item_price).toBe(500);
    expect(dagger.prices.item.kind).toBe('guide');
    expect(dagger.high_alch_profit).toBe(300 - 500);

    // A row whose item no source prices: nulls, never 0, ranked last.
    const sword = res.body.rows.find((row) => row.name === 'Steel 2h sword');
    expect(sword.prices_known).toBe(false);
    expect(sword.unpriced_reason).toBe('item price unknown');
    expect(sword.profit_per_item).toBeNull();
    expect(sword.profit_per_xp).toBeNull();

    expect(res.body.bar_price).toBe(1324);
    expect(res.body.bar_price_view).toEqual(guide(1324));
    expect(res.body.kind).toBe('real-time prices');
    expect(res.body.price_basis).toMatchObject({ basis: 'realtime', fetched_at: '2026-12-17T22:28:00.000Z' });
    expect(res.body.assumptions).toEqual([BASIS_SENTENCE, expect.stringMatching(/stalest priced input/)]);
    expect(res.body.from_scratch.assumptions).toEqual(
      expect.arrayContaining([BASIS_SENTENCE, expect.stringMatching(/bought and the bar sold/)])
    );
  });
});

// --- Farming -----------------------------------------------------------------

function seedPotato(db) {
  db.exec('DELETE FROM farming_seeds;');
  db.prepare(
    `INSERT INTO farming_seeds
       (page_name, seed_name, level, patches_json, seed_amount, growth_cycles,
        cycle_minutes, crop_names_json, crop_item_ids_json, protections_json)
     VALUES ('Potato seed', 'Potato seed', 1, '["Allotment patch"]', 1, 4, 10,
             '["Raw potato"]', '[1942]', '[{"type":"payment","name":"Compost","amount":2}]')`
  ).run();
}

describe('Farming on the basis', () => {
  const potatoCatalogue = (compost = item(6032, 'Compost', { price: 50 })) => [
    item(1513, 'Potato seed', { price: 200 }),
    item(4151, 'Raw potato', { price: 1000 }),
    compost
  ];

  it('buys the seed and the payment, sells the crop, each with its kind and age', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, db } = setup();
    useCatalogue(potatoCatalogue());
    seedPotato(db);
    const res = await request(app).get('/api/calculators/farming').query({ seed: 'Potato seed' }).expect(200);

    expect(res.body.prices.seed).toMatchObject({
      id: 1513,
      price: 736,
      kind: 'instant-buy',
      fetched_at: LOGS_BUY.fetched_at,
      age_seconds: 190,
      guide_price: 200
    });
    expect(res.body.prices.crop).toMatchObject({
      id: 4151,
      price: 75000,
      kind: 'instant-sell',
      fetched_at: WHIP_SELL.fetched_at,
      age_seconds: 321,
      guide_price: 1000
    });
    expect(res.body.prices.protections[0]).toMatchObject({
      price: 50,
      kind: 'guide',
      guide_price: 50,
      fetched_at: GUIDE_AT,
      age_seconds: 0,
      amount: 2,
      cost: 100
    });
    // Profit = yield x 75,000 - 1 x 736 - 2 x 50, off the response's own yield.
    const profit = res.body.yield.expected * 75000 - 736 - 100;
    expect(res.body.profit_per_run.value).toBe(round2(profit));
    expect(res.body.profit_per_run.kind).toBe('live-computed');
    // As old as the stalest priced input: the crop's sale (the guide price's
    // fetch, midnight, is fresher than every trade in the fixture).
    expect(res.body.profit_per_run).toMatchObject({ fetched_at: WHIP_SELL.fetched_at, age_seconds: 321 });
    expect(res.body.prices_known).toBe(true);
    expect(res.body.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 1, 'fixed-cost': 0, unknown: 0 }
    });
    expect(res.body.assumptions).toEqual(expect.arrayContaining([BASIS_SENTENCE]));
  });

  it('a payment no source prices answers prices_known: false and null profits', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, db } = setup();
    useCatalogue(potatoCatalogue(item(6032, 'Compost', { price: null, value: null })));
    seedPotato(db);
    const res = await request(app).get('/api/calculators/farming').query({ seed: 'Potato seed' }).expect(200);

    expect(res.body.prices.protections[0]).toMatchObject({ price: null, kind: 'unknown', cost: null });
    expect(res.body.prices.unknown).toEqual(['protection "Compost"']);
    expect(res.body.prices_known).toBe(false);
    expect(res.body.profit_per_run.value).toBeNull();
    expect(res.body.profit_per_hour.value).toBeNull();
  });
});

// --- PvM drops ---------------------------------------------------------------

function seedChicken(db, lines) {
  db.exec('DELETE FROM monsters; DELETE FROM monster_drops;');
  db.prepare(
    `INSERT INTO monsters (page_name, version_anchor, name, combat_level, life_points, is_members_only)
     VALUES ('Chicken', 'Brown', 'Chicken', 1, 250, 0)`
  ).run();
  const insert = db.prepare(
    `INSERT INTO monster_drops
       (page_name, dropped_from, line_key, item_name, item_id, quantity_low,
        quantity_high, rolls, rarity_raw, rarity_fraction, rare_drop_table, needs_exact_rarity)
     VALUES (?, 'Chicken', ?, ?, ?, 1, 1, 1, 'Always', 1, 0, NULL)`
  );
  lines.forEach(([key, name, id], index) => insert.run('Chicken', `${key}-${index}`, name, id));
}

describe('PvM drops on the basis', () => {
  it('sells each drop at instant-sell where it traded, else at the guide price; an unpriced line is excluded', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, db } = setup();
    useCatalogue([
      item(1513, 'Bones', { price: 15 }),
      item(314, 'Feather', { price: 4 }),
      item(901, 'Unpriced relic', { price: null, value: null })
    ]);
    seedChicken(db, [['bones', 'Bones', 1513], ['feather', 'Feather', 314], ['relic', 'Unpriced relic', 901]]);
    const res = await request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }).expect(200);

    const byName = Object.fromEntries(res.body.drops.map((drop) => [drop.item_name, drop]));
    expect(byName.Bones.price).toEqual({ ...LOGS_SELL, guide_price: 15 });
    expect(byName.Feather.price).toEqual(guide(4));
    expect(byName['Unpriced relic'].price).toEqual(UNKNOWN);
    expect(byName['Unpriced relic']).toMatchObject({ included: false, excluded_reason: 'no price' });
    expect(res.body.value_per_kill.value).toBe(721 + 4);
    // As old as the stalest priced line: the Bones' sale, older than the
    // guide price's fetch.
    expect(res.body.value_per_kill).toMatchObject({ fetched_at: LOGS_SELL.fetched_at, age_seconds: 70 });
    expect(res.body.prices_known).toBe(false);
    expect(res.body.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 0, 'instant-sell': 1, guide: 1, 'fixed-cost': 0, unknown: 1 }
    });
    // The wiki's own figure stays beside as the cross-check.
    expect(res.body.assumptions).toEqual(expect.arrayContaining([BASIS_SENTENCE]));
  });

  it('a monster whose only line no source prices answers a null value, never 0', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, db } = setup();
    useCatalogue([item(901, 'Unpriced relic', { price: null, value: null })]);
    seedChicken(db, [['relic', 'Unpriced relic', 901]]);
    const res = await request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }).expect(200);

    expect(res.body.value_per_kill.value).toBeNull();
    expect(res.body.prices_known).toBe(false);
    expect(res.body.price_basis.counts).toEqual({ 'instant-buy': 0, 'instant-sell': 0, guide: 0, 'fixed-cost': 0, unknown: 1 });
  });
});

// --- Archaeology collection costs --------------------------------------------

function seedCollection(db, materials) {
  db.exec(
    'DELETE FROM archaeology_collections; DELETE FROM archaeology_collection_artefacts;' +
      ' DELETE FROM archaeology_artefacts; DELETE FROM archaeology_artefact_materials;'
  );
  db.prepare(
    `INSERT INTO archaeology_collections (page_name, name, level, chronotes)
     VALUES ('Test Collection', 'Test Collection', 1, 100)`
  ).run();
  db.prepare(
    `INSERT INTO archaeology_artefacts (page_name, item_id, chronotes, level, experience)
     VALUES ('Test artefact', 91001, 100, 1, 1000)`
  ).run();
  db.prepare(
    `INSERT INTO archaeology_collection_artefacts (collection_page_name, artefact_page_name, position, item_id)
     VALUES ('Test Collection', 'Test artefact', 1, 91001)`
  ).run();
  const material = db.prepare(
    `INSERT INTO archaeology_artefact_materials (artefact_page_name, material_name, item_id, quantity)
     VALUES ('Test artefact', ?, ?, ?)`
  );
  for (const [name, id, quantity] of materials) material.run(name, id, quantity);
}

describe('Archaeology collection costs on the basis', () => {
  it('buys the materials at instant-buy and sells the chronotes at instant-sell', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, db } = setup();
    useCatalogue([
      item(1513, 'Ancient vis', { price: 2115 }),
      item(4151, 'Chronotes', { price: 282 }),
      item(90009, 'Ghost ink', { price: null, value: null })
    ]);
    seedCollection(db, [['Ancient vis', 1513, 10]]);
    const res = await request(app)
      .get('/api/calculators/archaeology')
      .query({ collection: 'Test Collection' })
      .expect(200);
    const row = res.body.collections[0];

    expect(row.materials[0].price).toEqual({ ...LOGS_BUY, guide_price: 2115 });
    expect(row.chronotes_price).toMatchObject({ ...WHIP_SELL, guide_price: 282 });
    expect(row.materials_cost.value).toBe(10 * 736);
    expect(row.chronotes_value.value).toBe(200 * 75000);
    expect(row.profit.value).toBe(200 * 75000 - 10 * 736);
    // Each total as old as the stalest priced input that entered it.
    expect(row.materials_cost).toMatchObject({ fetched_at: '2026-12-17T22:24:50.000Z', age_seconds: 190 });
    expect(row.chronotes_value).toMatchObject({ fetched_at: '2026-12-17T22:22:39.000Z', age_seconds: 321 });
    expect(row.profit).toMatchObject({ fetched_at: '2026-12-17T22:22:39.000Z', age_seconds: 321 });
    expect(row.prices_known).toBe(true);
    expect(res.body.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 0, 'fixed-cost': 0, unknown: 0 }
    });
    expect(res.body.assumptions).toEqual(expect.arrayContaining([BASIS_SENTENCE]));
  });

  it('a material no source prices answers null totals with prices_known: false', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, db } = setup();
    useCatalogue([
      item(1513, 'Ancient vis', { price: 2115 }),
      item(4151, 'Chronotes', { price: 282 }),
      item(90009, 'Ghost ink', { price: null, value: null })
    ]);
    seedCollection(db, [
      ['Ancient vis', 1513, 10],
      ['Ghost ink', 90009, 5]
    ]);
    const res = await request(app)
      .get('/api/calculators/archaeology')
      .query({ collection: 'Test Collection' })
      .expect(200);
    const row = res.body.collections[0];

    expect(row.materials.find((m) => m.name === 'Ghost ink').price).toEqual(UNKNOWN);
    expect(row.unpriced).toEqual([{ name: 'Ghost ink', reason: 'no price' }]);
    expect(row.materials_cost.value).toBeNull();
    expect(row.profit.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    expect(row.prices_known).toBe(false);
    expect(res.body.prices_known).toBe(false);
  });
});

// --- Archaeology disassembly ---------------------------------------------------

// One artefact whose profile yields Historic components (through the small
// crate, sold) made from Padded parts (bought) and Base parts (a normal
// component, sold), restored with Death runes (bought). The small crate
// sells at the whip's quote, the parts and the large crate are on the guide
// price (the large crate's base of 6 loses to the small's 255), the Base
// parts sell at the logs' quote, the Death runes are on the guide price.
const ARTEFACT_RAW = {
  totalweight: 100,
  junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  mat_quantity: 2,
  special: { 'Historic components': { chance: 80, quantity: 20 } },
  xp: '2.0',
  calcvalue: 2140,
  materials: { 'Base parts': 100 },
  category: 'default',
  mastermod: 1,
  level: 10,
  item_quantity: 1,
  name: 'Basis artefact'
};

function seedDisassembly(db, deathRune) {
  db.exec(
    'DELETE FROM archaeology_collections; DELETE FROM archaeology_collection_artefacts;' +
      ' DELETE FROM archaeology_artefacts; DELETE FROM archaeology_artefact_materials;' +
      ' DELETE FROM disassembly_items;'
  );
  db.prepare(
    `INSERT INTO archaeology_collections (page_name, name, level, chronotes)
     VALUES ('Basis Collection', 'Basis Collection', 10, 100)`
  ).run();
  db.prepare(
    `INSERT INTO archaeology_artefacts (page_name, item_id, chronotes, level, experience)
     VALUES ('Basis artefact', 91021, 100, 10, 1000)`
  ).run();
  db.prepare(
    `INSERT INTO archaeology_collection_artefacts (collection_page_name, artefact_page_name, position, item_id)
     VALUES ('Basis Collection', 'Basis artefact', 1, 91021)`
  ).run();
  db.prepare(
    `INSERT INTO archaeology_artefact_materials (artefact_page_name, material_name, item_id, quantity)
     VALUES ('Basis artefact', 'Death rune', ?, 10)`
  ).run(deathRune.id);
  db.prepare(
    `INSERT INTO disassembly_items
       (name, level, category, normal_materials, special_materials, augmented,
        required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
     VALUES (@name, @level, @category, @normal_materials, @special_materials, @augmented,
             @required_quantity, @normal_material_quantity, @item_id, @raw_json, @profile_key)`
  ).run({
    name: 'Basis artefact',
    level: 10,
    category: 'default',
    normal_materials: JSON.stringify(['Base parts']),
    special_materials: JSON.stringify(['Historic components']),
    augmented: 0,
    required_quantity: 1,
    normal_material_quantity: 2,
    item_id: 91021,
    raw_json: JSON.stringify(ARTEFACT_RAW),
    profile_key: 'basis-artefact'
  });
}

describe('Archaeology disassembly on the basis', () => {
  const catalogue = (deathRune) => [
    item(4151, 'Small crate (historic components)', { price: 500000 }),
    item(50163, 'Large crate (historic components)', { price: 200000 }),
    item(50041, 'Padded parts', { price: 1900 }),
    item(50042, 'Protective components', { price: 2000 }),
    item(1513, 'Base parts', { price: 800 }),
    deathRune
  ];

  it('sells the crate and the components, buys the parts and the materials', async () => {
    clock(FIXTURE_NOW);
    const deathRune = item(562, 'Death rune', { price: 214 });
    const { app, useCatalogue, db } = setup();
    useCatalogue(catalogue(deathRune));
    seedDisassembly(db, deathRune);
    const res = await request(app)
      .get('/api/calculators/archaeology/disassembly')
      .query({ collection: 'Basis Collection' })
      .expect(200);
    const artefact = res.body.collections[0].artefacts[0];

    // The crate is sold at the whip's instant-sell quote, its parts bought on
    // the guide price: (75,000 - 25 x 1,900 - 1 x 2,000) / 100 = 255 a
    // component, the small crate the better basis.
    expect(artefact.special_components[0].price).toMatchObject({ basis: 'small crate', value: 255 });
    expect(artefact.crate_pricing.padded_parts).toEqual(guide(1900));
    expect(artefact.crate_pricing.protective_components).toEqual(guide(2000));
    expect(artefact.ancient_components_value.best).toMatchObject({ value: 16 * 255, kind: 'live-computed (wiki basis)' });
    // The normal component is an output: sold at the logs' instant-sell quote.
    expect(artefact.normal_components[0].price).toMatchObject({ ...LOGS_SELL, guide_price: 800 });
    expect(artefact.normal_components[0].value.value).toBe(
      artefact.normal_components[0].expected_per_artefact * 721
    );
    // The restoration material is bought: the guide price here.
    expect(artefact.materials_cost.value).toBe(10 * 214);
    expect(artefact.prices_known).toBe(true);
    expect(artefact.profit_per_artefact.value).toBe(
      round2(artefact.components_value.value - 2140)
    );
    // The wiki's own stated materials cost stays beside as the cross-check.
    expect(artefact.wiki_stated_materials_cost).toEqual({ value: 2140, kind: 'wiki-stated' });
    expect(res.body.price_basis).toMatchObject({ basis: 'realtime' });
  });

  it('a material no source prices answers null figures with prices_known: false', async () => {
    clock(FIXTURE_NOW);
    const deathRune = item(562, 'Death rune', { price: null, value: null });
    const { app, useCatalogue, db } = setup();
    useCatalogue(catalogue(deathRune));
    seedDisassembly(db, deathRune);
    const res = await request(app)
      .get('/api/calculators/archaeology/disassembly')
      .query({ collection: 'Basis Collection' })
      .expect(200);
    const artefact = res.body.collections[0].artefacts[0];

    expect(artefact.materials_cost.value).toBeNull();
    expect(artefact.profit_per_artefact.value).toBeNull();
    expect(artefact.prices_known).toBe(false);
    expect(artefact.unpriced).toEqual(['Death rune']);
    expect(res.body.collections[0].profit_per_artefact.value).toBeNull();
    expect(res.body.prices_known).toBe(false);
  });
});

// --- Invention disassembly ------------------------------------------------------

function seedDisassemblyItems(db, { clear = true } = {}) {
  if (clear) db.exec('DELETE FROM disassembly_items;');
  const insert = db.prepare(
    `INSERT INTO disassembly_items
       (name, level, category, normal_materials, special_materials, augmented,
        required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
     VALUES (@name, @level, @category, @normal_materials, @special_materials, @augmented,
             @required_quantity, @normal_material_quantity, @item_id, @raw_json, @profile_key)`
  );
  for (const row of [
    {
      name: 'Black dagger', level: 25, category: 'dagger', item_id: 1513, profile_key: 'basis-dagger',
      raw: {
        mat_quantity: 8, junk: [72.5, 71.775, 70.325, 68.875, 67.425, 65.975, 63.8, 62.35, 60.175, 58],
        materials: { 'Base parts': 35 }, category: 'dagger', mastermod: 0.9894736842105263, level: 25, item_quantity: 1
      }
    },
    {
      name: 'Unpriced relic II', level: 1, category: 'default', item_id: 900, profile_key: 'basis-relic',
      raw: {
        mat_quantity: 2, junk: [98.9, 97.911, 95.933, 93.955, 91.977, 89.999, 87.032, 85.054, 82.087, 79.12],
        materials: { 'Base parts': 35 }, category: 'default', mastermod: 0.997979797979798, level: 1, item_quantity: 1
      }
    }
  ]) {
    insert.run({
      ...row,
      normal_materials: JSON.stringify(['Base parts']),
      special_materials: null,
      augmented: 0,
      required_quantity: 1,
      normal_material_quantity: row.raw.mat_quantity,
      raw_json: JSON.stringify(row.raw)
    });
  }
}

describe('Invention disassembly on the basis', () => {
  it('buys the item at instant-buy for its cost per material; an unpriced item answers nulls', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, db } = setup();
    useCatalogue([item(1513, 'Black dagger', { price: 240, limit: 100 }), item(900, 'Unpriced relic II', { price: null, value: null })]);
    seedDisassemblyItems(db);
    const res = await request(app).get('/api/calculators/disassembly').query({ component: 'Base parts' }).expect(200);

    const dagger = res.body.results.find((row) => row.item.name === 'Black dagger');
    expect(dagger.prices_known).toBe(true);
    expect(dagger.price).toEqual({ ...LOGS_BUY, guide_price: 240 });
    // The cost per material is worked on the price the player pays.
    expect(dagger.cost_per_material).toBeCloseTo(736 / dagger.expected_materials_per_disassembly, 8);

    const relic = res.body.results.find((row) => row.item.name === 'Unpriced relic II');
    expect(relic.prices_known).toBe(false);
    expect(relic.price).toEqual(UNKNOWN);
    expect(relic.cost_per_material).toBeNull();
    expect(relic.materials_per_hour).toBeNull();
    expect(res.body.prices_known).toBe(false);
    expect(res.body.assumptions).toEqual([BASIS_SENTENCE, expect.stringMatching(/stalest priced input/)]);
    expect(res.body.price_basis).toMatchObject({ basis: 'realtime' });
  });
});

// --- Skill XP -------------------------------------------------------------------

describe('the skill XP calculator on the basis', () => {
  function insertMethod(db, { slug, name, inputs, outputs }) {
    const info = db
      .prepare(
        `INSERT INTO methods (slug, name, skill, requirements, inputs, outputs, base_xp, iterations_per_hour, source)
         VALUES (?, ?, 'Attack', '[]', ?, ?, 20, 10, 'custom')`
      )
      .run(slug, name, JSON.stringify(inputs), JSON.stringify(outputs));
    return Number(info.lastInsertRowid);
  }

  it('prices each method as Methods does, each entry carrying its own basis and age', async () => {
    clock(FIXTURE_NOW);
    const { app, db } = setup();
    insertMethod(db, {
      slug: 'basis-whip-from-logs',
      name: 'Basis whip from logs',
      inputs: [{ id: 1513, name: 'Magic logs', quantity: 2 }],
      outputs: [{ id: 4151, name: 'Abyssal whip', quantity: 1 }]
    });
    const res = await request(app).get('/api/calculators/xp').query({ skill: 'Attack' }).expect(200);

    const entry = res.body.methods.find((method) => method.name === 'Basis whip from logs');
    expect(entry).toBeDefined();
    // (75,000 - 2 x 736) ten times an hour, 200 XP an hour.
    expect(entry.profit_per_hour).toBe((75000 - 2 * 736) * 10);
    expect(entry.cost_per_xp).toBe(((75000 - 2 * 736) * 10) / -200);
    expect(entry.price_kind).toBe('real-time prices');
    expect(entry.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 0, 'fixed-cost': 0, unknown: 0 }
    });
    // The entry ages by the stalest of its own prices: the whip's sale.
    expect(entry.price_fetched_at).toBe('2026-12-17T22:22:39.000Z');
    expect(entry.price_age_seconds).toBe(321);
    expect(res.body.price_basis).toMatchObject({ basis: 'realtime' });
    expect(res.body.price_kind).toBe('real-time prices');
    expect(res.body.price_fetched_at).toBe('2026-12-17T22:22:39.000Z');
  });

  it('a method with an unknown price is excluded with its reason, never ranked at 0', async () => {
    clock(FIXTURE_NOW);
    const { app, db } = setup();
    insertMethod(db, {
      slug: 'basis-ghost',
      name: 'Basis ghost',
      inputs: [{ id: 31337, name: 'Vanished item', quantity: 1 }],
      outputs: [{ id: 4151, name: 'Abyssal whip', quantity: 1 }]
    });
    const res = await request(app).get('/api/calculators/xp').query({ skill: 'Attack' }).expect(200);

    expect(res.body.methods).toEqual([]);
    expect(res.body.excluded).toEqual([
      expect.objectContaining({ name: 'Basis ghost', reason: 'prices_unknown' })
    ]);
  });
});

// --- The feed itself ------------------------------------------------------------

describe('one bulk live read per request, whatever the feed says', () => {
  it('makes ONE upstream request to the feed across every calculator request', async () => {
    clock(FIXTURE_NOW);
    const { app, useCatalogue, weirdgloop, db, latestCalls } = setup();
    useCatalogue([...weirdgloop.FIXTURE_ITEMS, item(50041, 'Padded parts', { price: 1900 })]);
    seedChicken(db, [['bones', 'Bones', 1513]]);
    seedPotato(db);
    const deathRune = item(562, 'Death rune', { price: 214 });
    seedDisassembly(db, deathRune);
    seedDisassemblyItems(db, { clear: false });
    expect(latestCalls()).toBe(0);

    await request(app).get('/api/calculators/alchemiser').query({ itemId: 4151 }).expect(200);
    await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    await request(app).get('/api/calculators/smithing').query({ metal: 'steel' }).expect(200);
    await request(app).get('/api/calculators/farming').query({ seed: 'Potato seed' }).expect(200);
    await request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }).expect(200);
    await request(app).get('/api/calculators/archaeology').expect(200);
    await request(app).get('/api/calculators/archaeology/disassembly').expect(200);
    await request(app).get('/api/calculators/disassembly').query({ component: 'Base parts' }).expect(200);
    await request(app).get('/api/calculators/xp').query({ skill: 'Attack' }).expect(200);

    // Nine calculator requests, one bulk read of /latest: the service's
    // snapshot is shared, never per item.
    expect(latestCalls()).toBe(1);
  });

  it('a feed whose trades are all older than the window prices everything on the guide price and says so', async () => {
    clock(NEXT_MORNING);
    const { app, db, latestCalls } = setup();
    seedChicken(db, [['bones', 'Bones', 1513]]);
    const res = await request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }).expect(200);

    expect(res.body.drops[0].price).toEqual(guide(211, 10 * 3600));
    expect(res.body.value_per_kill.value).toBe(211);
    expect(res.body.price_basis).toMatchObject({
      basis: 'guide',
      // The feed answered: its instant is stated, and the figure is still the
      // guide price's.
      fetched_at: '2026-12-18T10:00:00.000Z',
      counts: { 'instant-buy': 0, 'instant-sell': 0, guide: 1, 'fixed-cost': 0, unknown: 0 }
    });
    expect(latestCalls()).toBe(1);
  });

  it('an unavailable feed answers the guide basis, never an error, and holds off retrying', async () => {
    clock(FIXTURE_NOW);
    const { app, latestCalls } = setup({ feed: 'down' });
    const alchemiser = await request(app).get('/api/calculators/alchemiser').query({ itemId: 4151 }).expect(200);
    expect(alchemiser.body.ge_price).toEqual(guide(1523456));
    expect(alchemiser.body.price_basis).toMatchObject({ basis: 'guide', fetched_at: null });

    const smithing = await request(app).get('/api/calculators/smithing').query({ metal: 'steel' }).expect(200);
    expect(smithing.body.price_basis).toMatchObject({ basis: 'guide', fetched_at: null });
    expect(smithing.body.kind).toBe('guide price (daily)');

    // One attempt for the feed, then the service's failure hold-off: the
    // second request makes none.
    expect(latestCalls()).toBe(1);
  });
});
