const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePrices = require('../src/services/livePrices');
const { getDatabase } = require('../src/models/database');

// The honest-numbers bar for the calculators on the price basis (issue
// #1514, the seam of services/priceBasis.js): a figure priced from a fresh
// trade ages by the trade's instant, a figure on the guide price by the
// catalogue snapshot's, and an unknown price has no source, so no instant -
// null on both fields. A live-computed total is as fresh as the stalest
// priced input that entered it (unknown when the total has no figure). A
// trade older than the basis's 15-minute window is no quote at all: the item
// falls back to the guide price and wears the catalogue's instant. Values
// never change - only the meta that describes them.
//
// The two instants are deliberately far apart (a day and a half), so a
// traded figure wearing the catalogue's age is unmistakable rather than a
// rounding difference.

const CATALOGUE_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');
const CATALOGUE_INSTANT = new Date(CATALOGUE_FETCHED_AT).toISOString();
const NOW = Date.parse('2026-12-19T14:00:00.000Z');
const CATALOGUE_AGE_SECONDS = (NOW - CATALOGUE_FETCHED_AT) / 1000; // 38 h
// A trade a minute before the request: fresh, inside the window.
const TRADE_INSTANT = '2026-12-19T13:59:00.000Z';
const TRADE_AGE_SECONDS = 60;
// A trade twenty minutes before the request: outside the window, no quote.
const OLD_TRADE_INSTANT = '2026-12-19T13:40:00.000Z';

// One catalogue for every route below: an item that trades, one that does
// not (the guide price prices it), and one catalogued but priced nowhere
// (the honest unknown).
const CATALOGUE = [
  // drops
  { id: 526, name: 'Bones', price: 15, value: 1, members: false },
  { id: 314, name: 'Feather', price: 4, value: 2, members: false },
  { id: 901, name: 'Unpriced relic', price: null, value: null, members: true },
  // farming
  { id: 5309, name: 'Potato seed', price: 200, value: 5, members: true },
  { id: 1942, name: 'Raw potato', price: 1000, value: 1, members: false },
  { id: 6032, name: 'Compost', price: null, value: null, members: true },
  // archaeology
  { id: 49430, name: 'Chronotes', price: 282, value: 1000, members: false },
  { id: 90001, name: 'Ancient vis', price: 2115, value: 2115, members: true },
  { id: 90009, name: 'Ghost ink', price: null, value: null, members: true },
  // disassembly
  { id: 1217, name: 'Black dagger', price: 240, value: 240, members: false, limit: 100 },
  { id: 900, name: 'Unpriced relic II', price: null, value: null, members: true },
  // machines
  { id: 227, name: 'Vial of water', price: 20, value: 10, members: false },
  { id: 249, name: 'Clean guam', price: 474, value: 3, members: false },
  { id: 91, name: 'Guam potion (unfinished)', price: 882, value: 40, members: false },
  // smithing (bronze)
  { id: 5001, name: 'Bronze bar', price: 100, value: 50, members: false },
  { id: 5002, name: 'Bronze dagger', price: 300, value: 150, members: false }
];

// The live feed's answer for the next request: each entry is
// [id, price, at?], the item trading at `price` on both sides at `at` (the
// recorded fixture's entry shape). An item the feed does not answer falls
// back to the guide price.
function feed(entries) {
  const items = {};
  for (const [id, price, at = TRADE_INSTANT] of entries) {
    items[String(id)] = { buy: price, buyTime: at, sell: price, sellTime: at };
  }
  livePrices.getLatest.mockResolvedValueOnce({ fetchedAt: new Date(NOW).toISOString(), items });
}

let nowSpy;

beforeEach(() => {
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  jest.clearAllMocks();
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(CATALOGUE));
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(CATALOGUE_FETCHED_AT);
  // Nothing trades unless a test feeds it: every figure starts on the guide
  // price, as the recorded fixture's day-old trades leave it.
  livePrices.getLatest.mockResolvedValue({ fetchedAt: new Date(NOW).toISOString(), items: {} });
});

afterEach(() => {
  nowSpy.mockRestore();
});

const priceMeta = (figure) => ({
  fetched_at: figure.fetched_at,
  age_seconds: figure.age_seconds
});

// The meta answers the suites below assert: the trade's instant, the
// catalogue's, and the honest unknowns (null on both fields).
const TRADE_META = { fetched_at: TRADE_INSTANT, age_seconds: TRADE_AGE_SECONDS };
const CATALOGUE_META = { fetched_at: CATALOGUE_INSTANT, age_seconds: CATALOGUE_AGE_SECONDS };
const NO_INSTANT = { fetched_at: null, age_seconds: null };

// The three routes with a per-item priced figure: each answer yields a
// traded figure, a guide-priced one and an unknown one. The seed feeds the
// trade at `at` (the fresh instant by default).
const LATEST_ROUTES = [
  {
    name: 'drops',
    tradedValue: 20,
    tradedKind: 'instant-sell',
    seed(at = TRADE_INSTANT) {
      const db = getDatabase();
      db.exec('DELETE FROM monsters; DELETE FROM monster_drops;');
      db.prepare(
        `INSERT INTO monsters (page_name, version_anchor, name, combat_level, life_points, is_members_only)
         VALUES ('Chicken', 'Brown', 'Chicken', 1, 250, 0)`
      ).run();
      const insert = db.prepare(
        `INSERT INTO monster_drops
           (page_name, dropped_from, line_key, item_name, item_id, quantity_low,
            quantity_high, rolls, rarity_raw, rarity_fraction, rare_drop_table,
            needs_exact_rarity)
         VALUES (?, 'Chicken', ?, ?, ?, 1, 1, 1, 'Always', 1, 0, NULL)`
      );
      insert.run('Chicken', 'bones', 'Bones', 526);
      insert.run('Chicken', 'feather', 'Feather', 314);
      insert.run('Chicken', 'relic', 'Unpriced relic', 901);
      feed([[526, 20, at]]);
    },
    request: () => request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }),
    figures(body) {
      const byName = Object.fromEntries(body.drops.map((drop) => [drop.item_name, drop.price]));
      return {
        traded: byName.Bones,
        guide: byName.Feather,
        unknown: byName['Unpriced relic']
      };
    }
  },
  {
    name: 'farming',
    tradedValue: 300,
    tradedKind: 'instant-buy',
    seed(at = TRADE_INSTANT) {
      const db = getDatabase();
      db.exec('DELETE FROM farming_seeds;');
      db.prepare(
        `INSERT INTO farming_seeds
           (page_name, seed_name, level, patches_json, seed_amount, growth_cycles,
            cycle_minutes, crop_names_json, crop_item_ids_json, protections_json)
         VALUES ('Potato seed', 'Potato seed', 1, '["Allotment patch"]', 1, 4, 10,
                 '["Raw potato"]', '[1942]', '[{"type":"payment","name":"Compost","amount":1}]')`
      ).run();
      feed([[5309, 300, at]]);
    },
    request: () => request(app).get('/api/calculators/farming').query({ seed: 'Potato seed' }),
    figures(body) {
      const protection = body.prices.protections[0];
      const seed = body.prices.seed;
      return {
        // A farming figure names its amount `price`; the suite reads `value`.
        traded: { ...seed, value: seed.price },
        guide: body.prices.crop,
        unknown: { ...protection, value: protection.price }
      };
    }
  },
  {
    name: 'archaeology',
    tradedValue: 500,
    tradedKind: 'instant-sell',
    seed(at = TRADE_INSTANT) {
      seedArchaeologyWithUnpricedMaterial(at);
    },
    request: () => request(app).get('/api/calculators/archaeology').query({ collection: 'Test Collection' }),
    figures(body) {
      const row = body.collections[0];
      const material = (name) => row.materials.find((entry) => entry.name === name).price;
      return {
        traded: row.chronotes_price,
        guide: material('Ancient vis'),
        unknown: material('Ghost ink')
      };
    }
  }
];

// The suite's regular archaeology store: one artefact with a guide-priced
// material ('Ancient vis') and one priced nowhere ('Ghost ink'), Chronotes
// fed from the live feed.
function seedArchaeologyWithUnpricedMaterial(at = TRADE_INSTANT) {
  const db = getDatabase();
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
    `INSERT INTO archaeology_collection_artefacts
       (collection_page_name, artefact_page_name, position, item_id)
     VALUES ('Test Collection', 'Test artefact', 1, 91001)`
  ).run();
  const material = db.prepare(
    `INSERT INTO archaeology_artefact_materials
       (artefact_page_name, material_name, item_id, quantity)
     VALUES ('Test artefact', ?, ?, ?)`
  );
  material.run('Ancient vis', 90001, 10);
  material.run('Ghost ink', 90009, 5);
  feed([[49430, 500, at]]);
}

describe.each(LATEST_ROUTES)(
  'GET /api/calculators/$name price ages on the basis',
  ({ seed, request: get, figures, tradedValue, tradedKind }) => {
    it('ages a traded figure by its trade, a guide-priced one by the catalogue and an unknown price null', async () => {
      seed();
      const res = await get().expect(200);
      const views = figures(res.body);

      // The reproduction: the trade's instant and the catalogue fetch are 38 h
      // apart, and the traded figure reports the trade's, not the
      // catalogue's — bought or sold, by its role in the calculator.
      expect(views.traded.kind).toBe(tradedKind);
      expect(views.traded.value).toBe(tradedValue);
      expect(priceMeta(views.traded)).toEqual(TRADE_META);
      expect(views.traded.fetched_at).not.toBe(CATALOGUE_INSTANT);
      expect(views.traded.age_seconds).not.toBe(CATALOGUE_AGE_SECONDS);

      expect(views.guide.kind).toBe('guide');
      expect(priceMeta(views.guide)).toEqual(CATALOGUE_META);

      // No source answered, so no instant describes the figure.
      expect(views.unknown.value).toBeNull();
      expect(views.unknown.kind).toBe('unknown');
      expect(priceMeta(views.unknown)).toEqual(NO_INSTANT);
    });

    it('a trade older than the window is no quote: the guide price answers, aged by the catalogue', async () => {
      seed(OLD_TRADE_INSTANT);
      const res = await get().expect(200);
      const view = figures(res.body).traded;

      // Never the stale trade's price, never its instant.
      expect(view.kind).toBe('guide');
      expect(view.value).not.toBe(tradedValue);
      expect(priceMeta(view)).toEqual(CATALOGUE_META);
    });
  }
);

// The archaeology route's live-computed totals: each ages by the stalest
// instant among the priced inputs that entered it, not by the catalogue's
// unconditionally. The store below prices every material from the catalogue
// (guide) and Chronotes from a trade, so the two instants can be told apart
// per total.
function seedTotalsCollection(at = TRADE_INSTANT) {
  const db = getDatabase();
  db.exec(
    'DELETE FROM archaeology_collections; DELETE FROM archaeology_collection_artefacts;' +
      ' DELETE FROM archaeology_artefacts; DELETE FROM archaeology_artefact_materials;'
  );
  db.prepare(
    `INSERT INTO archaeology_collections (page_name, name, level, chronotes)
     VALUES ('Totals Collection', 'Totals Collection', 1, 100)`
  ).run();
  db.prepare(
    `INSERT INTO archaeology_artefacts (page_name, item_id, chronotes, level, experience)
     VALUES ('Totals artefact', 91011, 100, 1, 1000)`
  ).run();
  db.prepare(
    `INSERT INTO archaeology_collection_artefacts
       (collection_page_name, artefact_page_name, position, item_id)
     VALUES ('Totals Collection', 'Totals artefact', 1, 91011)`
  ).run();
  db.prepare(
    `INSERT INTO archaeology_artefact_materials
       (artefact_page_name, material_name, item_id, quantity)
     VALUES ('Totals artefact', 'Ancient vis', 90001, 10)`
  ).run();
  feed([[49430, 500, at]]);
}

describe('GET /api/calculators/archaeology total ages', () => {
  const getRow = async () => {
    const res = await request(app)
      .get('/api/calculators/archaeology')
      .query({ collection: 'Totals Collection' })
      .expect(200);
    return res.body.collections[0];
  };

  it('ages each total by the stalest instant among the priced inputs that entered it', async () => {
    seedTotalsCollection(); // Chronotes traded a minute ago; the material is on the guide price
    const row = await getRow();

    // chronotes_value's only input is the traded Chronotes: the trade's own
    // instant, not the catalogue's (the reproduction).
    expect(row.chronotes_value).toMatchObject({ value: 200 * 500 });
    expect(priceMeta(row.chronotes_value)).toEqual(TRADE_META);

    // materials_cost and cost_per_xp are computed from the guide-priced
    // material alone: the catalogue's instant, their only input's.
    expect(row.materials_cost).toMatchObject({ value: 10 * 2115 });
    expect(priceMeta(row.materials_cost)).toEqual(CATALOGUE_META);
    expect(priceMeta(row.cost_per_xp)).toEqual(CATALOGUE_META);

    // profit and profit_per_xp take both inputs: the stalest one (here the
    // catalogue, 38 h against the trade's minute) describes them.
    expect(priceMeta(row.profit)).toEqual(CATALOGUE_META);
    expect(priceMeta(row.profit_per_xp)).toEqual(CATALOGUE_META);
  });

  it('ages a total by a trade older than the catalogue fetch, not by the catalogue', async () => {
    // The catalogue was refetched half a minute ago - after the trade - so
    // the traded Chronotes are now the stalest input.
    const freshCatalogueAt = NOW - 30 * 1000;
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(freshCatalogueAt);
    const FRESH_CATALOGUE_META = {
      fetched_at: new Date(freshCatalogueAt).toISOString(),
      age_seconds: 30
    };
    seedTotalsCollection();
    const row = await getRow();

    expect(priceMeta(row.chronotes_value)).toEqual(TRADE_META);
    expect(priceMeta(row.materials_cost)).toEqual(FRESH_CATALOGUE_META);
    expect(priceMeta(row.cost_per_xp)).toEqual(FRESH_CATALOGUE_META);
    // The trade is the older instant: it describes the totals it entered.
    expect(priceMeta(row.profit)).toEqual(TRADE_META);
    expect(priceMeta(row.profit_per_xp)).toEqual(TRADE_META);
  });

  it('answers no instant on a total that has no figure (an input priced nowhere)', async () => {
    // The suite's regular archaeology seed: 'Ghost ink' is priced nowhere, so
    // the materials-entering totals are null while chronotes_value stands.
    seedArchaeologyWithUnpricedMaterial();
    const res = await request(app)
      .get('/api/calculators/archaeology')
      .query({ collection: 'Test Collection' })
      .expect(200);
    const row = res.body.collections[0];

    expect(row.materials_cost.value).toBeNull();
    expect(row.profit.value).toBeNull();
    expect(row.cost_per_xp.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    // No figure, no instant describing it - not the catalogue's.
    expect(priceMeta(row.materials_cost)).toEqual(NO_INSTANT);
    expect(priceMeta(row.profit)).toEqual(NO_INSTANT);
    expect(priceMeta(row.cost_per_xp)).toEqual(NO_INSTANT);
    expect(priceMeta(row.profit_per_xp)).toEqual(NO_INSTANT);
    // The total that does have a figure keeps its input's instant.
    expect(priceMeta(row.chronotes_value)).toEqual(TRADE_META);
  });
});

// --- Drops and farming totals ----------------------------------------------
//
// The route's other two live-computed totals obey the same stalest-instant
// rule the archaeology totals pin above: a drops value per kill (and its
// per-hour figure) sums the included drop lines' priced views, a farming
// profit nets the run's priced inputs (seed, crop, protections), and each
// total is as fresh as the stalest instant among the priced inputs that
// entered it - honest unknowns when the total has no figure.

function seedDropsTotals(lines = [['bones', 'Bones', 526], ['feather', 'Feather', 314]]) {
  const db = getDatabase();
  db.exec('DELETE FROM monsters; DELETE FROM monster_drops;');
  db.prepare(
    `INSERT INTO monsters (page_name, version_anchor, name, combat_level, life_points, is_members_only)
     VALUES ('Chicken', 'Brown', 'Chicken', 1, 250, 0)`
  ).run();
  const insert = db.prepare(
    `INSERT INTO monster_drops
       (page_name, dropped_from, line_key, item_name, item_id, quantity_low,
        quantity_high, rolls, rarity_raw, rarity_fraction, rare_drop_table,
        needs_exact_rarity)
     VALUES (?, 'Chicken', ?, ?, ?, 1, 1, 1, 'Always', 1, 0, NULL)`
  );
  for (const [lineKey, name, id] of lines) insert.run('Chicken', lineKey, name, id);
}

describe('GET /api/calculators/drops total ages', () => {
  const getBody = async (query) => {
    const res = await request(app).get('/api/calculators/drops').query(query).expect(200);
    return res.body;
  };

  it('ages value_per_kill and value_per_hour by the stalest instant among the included lines', async () => {
    seedDropsTotals();
    feed([[526, 20]]); // Bones traded a minute ago; Feather stays on the guide price
    const body = await getBody({ monster: 'Chicken', kills_per_hour: 120 });

    expect(body.value_per_kill).toMatchObject({ value: 20 + 4, kind: 'live-computed' });
    // The stalest included input is the guide-priced Feather: the
    // catalogue's instant describes the total, never the trade's.
    expect(priceMeta(body.value_per_kill)).toEqual(CATALOGUE_META);
    expect(body.value_per_hour).toMatchObject({ value: (20 + 4) * 120 });
    expect(priceMeta(body.value_per_hour)).toEqual(CATALOGUE_META);
  });

  it('ages the totals by a trade older than the catalogue fetch, not by the catalogue', async () => {
    const freshCatalogueAt = NOW - 30 * 1000;
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(freshCatalogueAt);
    seedDropsTotals();
    feed([[526, 20]]);
    const body = await getBody({ monster: 'Chicken', kills_per_hour: 120 });

    // The stalest included input is now the traded Bones (a minute old
    // against the catalogue's half a minute): its instant describes both.
    expect(priceMeta(body.value_per_kill)).toEqual(TRADE_META);
    expect(priceMeta(body.value_per_hour)).toEqual(TRADE_META);
  });

  it('answers no instant on a total that has no figure', async () => {
    // Nothing prices (the relic is unknown), so no line enters the sum; the
    // per-hour figure is absent with it.
    seedDropsTotals([['relic', 'Unpriced relic', 901]]);
    const body = await getBody({ monster: 'Chicken', kills_per_hour: 120 });

    expect(body.value_per_kill.value).toBeNull();
    expect(body.value_per_hour.value).toBeNull();
    expect(body.prices_known).toBe(false);
    expect(priceMeta(body.value_per_kill)).toEqual(NO_INSTANT);
    expect(priceMeta(body.value_per_hour)).toEqual(NO_INSTANT);
  });
});

// One potato run whose inputs are fed per test: the seed and its payment
// trade (the test's instants), the crop stays on the guide price, and the
// cycle length gives six runs an hour.
function seedFarmingTotals(protectionsJson = '[{"type":"payment","name":"Compost","amount":2}]', cycleMinutes = 10) {
  const db = getDatabase();
  db.exec('DELETE FROM farming_seeds;');
  db.prepare(
    `INSERT INTO farming_seeds
       (page_name, seed_name, level, patches_json, seed_amount, growth_cycles,
        cycle_minutes, crop_names_json, crop_item_ids_json, protections_json)
     VALUES ('Potato seed', 'Potato seed', 1, '["Allotment patch"]', 1, 4, ?,
             '["Raw potato"]', '[1942]', ?)`
  ).run(cycleMinutes, protectionsJson);
}

describe('GET /api/calculators/farming total ages', () => {
  const getBody = async () => {
    const res = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed' })
      .expect(200);
    return res.body;
  };
  const round = (value) => Math.round(value * 100) / 100;

  it('ages profit_per_run and profit_per_hour by the stalest instant among the run\'s priced inputs', async () => {
    seedFarmingTotals();
    // Seed and payment bought a minute ago; the crop stays on the guide price.
    // The payment item is Compost (6032), priced nowhere in the catalogue, so
    // the trade is its only price.
    feed([
      [5309, 300],
      [6032, 25]
    ]);
    const body = await getBody();

    // Profit = crop value - seed cost - payment cost, off the response's own
    // yield figure; the hour is six runs of it (a 10-minute cycle).
    const profit = body.yield.expected * 1000 - 1 * 300 - 2 * 25;
    expect(body.profit_per_run).toMatchObject({ value: round(profit), kind: 'live-computed' });
    // The stalest input is the guide-priced crop: the catalogue's instant,
    // never the trade's.
    expect(priceMeta(body.profit_per_run)).toEqual(CATALOGUE_META);
    expect(body.profit_per_hour).toMatchObject({ value: round(profit * 6), runs_per_hour: 6 });
    expect(priceMeta(body.profit_per_hour)).toEqual(CATALOGUE_META);
  });

  it('ages the profits by a trade older than the catalogue fetch, not by the catalogue', async () => {
    const freshCatalogueAt = NOW - 30 * 1000;
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(freshCatalogueAt);
    seedFarmingTotals();
    feed([
      [5309, 300],
      [6032, 25]
    ]);
    const body = await getBody();

    // The traded seed and payment are now the stalest inputs: their instant
    // describes both profits - never the catalogue's.
    expect(priceMeta(body.profit_per_run)).toEqual(TRADE_META);
    expect(priceMeta(body.profit_per_hour)).toEqual(TRADE_META);
  });

  it('answers no instant on a profit that has no figure (an input priced nowhere)', async () => {
    // 'Ghost ink' is priced nowhere and trades nowhere: the payment's cost is
    // unknown, so no profit figure stands for the run or the hour.
    seedFarmingTotals('[{"type":"payment","name":"Ghost ink","amount":1}]');
    feed([[5309, 300]]);
    const body = await getBody();

    expect(body.prices_known).toBe(false);
    expect(body.profit_per_run.value).toBeNull();
    expect(body.profit_per_hour.value).toBeNull();
    expect(priceMeta(body.profit_per_run)).toEqual(NO_INSTANT);
    expect(priceMeta(body.profit_per_hour)).toEqual(NO_INSTANT);
  });

  it('answers no instant on profit_per_hour when no cycle length gives it a figure', async () => {
    seedFarmingTotals(undefined, null);
    feed([
      [5309, 300],
      [6032, 25]
    ]);
    const body = await getBody();

    expect(body.profit_per_run.value).not.toBeNull();
    expect(body.profit_per_hour.value).toBeNull();
    expect(priceMeta(body.profit_per_run)).toEqual(CATALOGUE_META);
    expect(priceMeta(body.profit_per_hour)).toEqual(NO_INSTANT);
  });
});

// The routes whose items nothing trades in these stores: with no fresh
// trade, every figure they emit is the guide price's, aged by the catalogue
// snapshot - and the two-sided rule shows on nothing (no side has a quote).
const NO_TRADE_ROUTES = [
  {
    name: 'smithing',
    request: () => request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }),
    figures: (body) => [body.bar_price_view, ...body.rows.flatMap((row) => Object.values(row.prices))]
  },
  {
    name: 'disassembly',
    seed() {
      const db = getDatabase();
      db.exec('DELETE FROM disassembly_items;');
      const insert = db.prepare(
        `INSERT INTO disassembly_items
           (name, level, category, normal_materials, special_materials, augmented,
            required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
         VALUES (@name, @level, @category, @normal_materials, @special_materials, @augmented,
                 @required_quantity, @normal_material_quantity, @item_id, @raw_json, @profile_key)`
      );
      for (const row of [
        {
          name: 'Black dagger', level: 25, category: 'dagger',
          normal_materials: ['Base parts'], special_materials: null, augmented: 0,
          required_quantity: 1, normal_material_quantity: 8, item_id: 1217,
          profile_key: 'price-age-dagger',
          raw: {
            mat_quantity: 8, junk: [72.5, 71.775, 70.325, 68.875, 67.425, 65.975, 63.8, 62.35, 60.175, 58],
            materials: { 'Base parts': 35 }, category: 'dagger', mastermod: 0.9894736842105263,
            level: 25, item_quantity: 1
          }
        },
        {
          name: 'Unpriced relic II', level: 1, category: 'default',
          normal_materials: ['Base parts'], special_materials: null, augmented: 0,
          required_quantity: 1, normal_material_quantity: 2, item_id: 900,
          profile_key: 'price-age-relic',
          raw: {
            mat_quantity: 2, junk: [98.9, 97.911, 95.933, 93.955, 91.977, 89.999, 87.032, 85.054, 82.087, 79.12],
            materials: { 'Base parts': 35 }, category: 'default', mastermod: 0.997979797979798,
            level: 1, item_quantity: 1
          }
        }
      ]) {
        insert.run({
          ...row,
          normal_materials: JSON.stringify(row.normal_materials),
          special_materials: row.special_materials ? JSON.stringify(row.special_materials) : null,
          raw_json: JSON.stringify(row.raw)
        });
      }
    },
    request: () => request(app).get('/api/calculators/disassembly').query({ component: 'Base parts' }),
    figures: (body) => body.results.map((result) => result.price)
  },
  {
    name: 'machines',
    request: () => request(app).get('/api/calculators/machines/partial-potion-producer'),
    figures(body) {
      const guam = body.conversions.find((entry) => entry.input && entry.input.name === 'Clean guam');
      return [guam.input, guam.output, guam.secondary_input];
    }
  }
];

describe.each(NO_TRADE_ROUTES)('GET /api/calculators/$name with nothing trading', ({ seed, request: get, figures }) => {
  it('keeps the guide price, the catalogue\'s instant and age on every priced figure', async () => {
    if (seed) seed();
    const res = await get().expect(200);
    // A priced figure carries its amount as `value` (the calculators' view)
    // or, on the machines, as `price`.
    const priced = figures(res.body).filter(
      (figure) => figure && (typeof figure.value === 'number' || typeof figure.price === 'number')
    );
    expect(priced.length).toBeGreaterThan(0);
    for (const figure of priced) {
      expect(figure.kind).toBe('guide');
      expect(priceMeta(figure)).toEqual(CATALOGUE_META);
    }
    // The Smithing answer's own table-level age is that same catalogue instant.
    if (res.body.fetched_at !== undefined) expect(priceMeta(res.body)).toEqual(CATALOGUE_META);
    expect(res.body.price_basis).toMatchObject({
      basis: 'guide',
      counts: { 'instant-buy': 0, 'instant-sell': 0, 'fixed-cost': 0 }
    });
  });
});
