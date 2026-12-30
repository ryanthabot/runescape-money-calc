const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators read the feed's block averages for each output's volume (#1515).
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// The honest-numbers bar for the calculators: a figure priced from the live
// /latest feed carries the feed's own instant as its fetched_at and age, not
// the guide-price catalogue's; a catalogue ('dump') price keeps the
// catalogue's; an unknown price has no source, so no instant (null) - and so
// does a latest price whose feed entry carries no timestamp, because the
// catalogue's instant describes the guide prices, never that figure. The
// archaeology route's live-computed totals are as fresh as the stalest
// priced input that entered them (unknown when the total has no figure or
// one of its inputs has no instant). Values never change - only the meta
// that describes them.
//
// The two instants are deliberately far apart (a day and a half), so a latest
// figure wearing the catalogue's age is unmistakable rather than a rounding
// difference.

const CATALOGUE_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');
const FEED_INSTANT = '2026-12-19T12:00:00.000Z';
const FEED_FETCHED_AT = Date.parse(FEED_INSTANT);
// An instant older than the catalogue fetch itself, to tell the stalest
// input's rule apart from "always the catalogue's".
const OLD_FEED_INSTANT = '2026-12-16T12:00:00.000Z';
// Two hours after the feed's instant: every age below is positive and exact.
const NOW = FEED_FETCHED_AT + 2 * 60 * 60 * 1000;
const FEED_AGE_SECONDS = 2 * 60 * 60;
const CATALOGUE_AGE_SECONDS = (NOW - CATALOGUE_FETCHED_AT) / 1000; // 38 h
const CATALOGUE_INSTANT = new Date(CATALOGUE_FETCHED_AT).toISOString();
const OLD_FEED_AGE_SECONDS = (NOW - Date.parse(OLD_FEED_INSTANT)) / 1000;

// One catalogue for every route below: a latest-eligible item, a dump-only
// one, and one catalogued but priced nowhere (the honest unknown).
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
  { id: 91, name: 'Guam potion (unfinished)', price: 882, value: 40, members: false }
];

// The /latest answers per route: the item id, its feed price and its feed
// instant. getLatestTimestamps answers the same ids the route just priced -
// with null where the feed entry carried no timestamp, the production
// service's own answer for one.
function stubLatest(prices, timestamps) {
  weirdgloop.getLatestPrices.mockResolvedValueOnce(prices);
  weirdgloop.getLatestTimestamps.mockReturnValueOnce(
    timestamps === undefined
      ? Object.fromEntries(Object.keys(prices).map((id) => [id, FEED_INSTANT]))
      : timestamps
  );
}

let nowSpy;

beforeEach(() => {
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(CATALOGUE));
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(CATALOGUE_FETCHED_AT);
});

afterEach(() => {
  nowSpy.mockRestore();
});

const priceMeta = (figure) => ({
  fetched_at: figure.fetched_at,
  age_seconds: figure.age_seconds
});

// The meta answers the suites below assert: the catalogue's instant, the
// feed's, a feed instant older than the catalogue, and the honest unknowns
// (null on both fields).
const CATALOGUE_META = { fetched_at: CATALOGUE_INSTANT, age_seconds: CATALOGUE_AGE_SECONDS };
const FEED_META = { fetched_at: FEED_INSTANT, age_seconds: FEED_AGE_SECONDS };
const OLD_FEED_META = { fetched_at: OLD_FEED_INSTANT, age_seconds: OLD_FEED_AGE_SECONDS };
const NO_INSTANT = { fetched_at: null, age_seconds: null };

// The three routes that read /latest: each answer yields a latest-priced
// figure, a catalogue ('dump') one and an unknown one.
const LATEST_ROUTES = [
  {
    name: 'drops',
    latestValue: 20,
    seed(noFeedInstant) {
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
      stubLatest({ 526: 20 }, noFeedInstant ? { 526: null } : undefined);
    },
    request: () => request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }),
    figures(body) {
      const byName = Object.fromEntries(body.drops.map((drop) => [drop.item_name, drop.price]));
      return {
        latest: byName.Bones,
        dump: byName.Feather,
        unknown: byName['Unpriced relic']
      };
    }
  },
  {
    name: 'farming',
    latestValue: 300,
    seed(noFeedInstant) {
      const db = getDatabase();
      db.exec('DELETE FROM farming_seeds;');
      db.prepare(
        `INSERT INTO farming_seeds
           (page_name, seed_name, level, patches_json, seed_amount, growth_cycles,
            cycle_minutes, crop_names_json, crop_item_ids_json, protections_json)
         VALUES ('Potato seed', 'Potato seed', 1, '["Allotment patch"]', 1, 4, 10,
                 '["Raw potato"]', '[1942]', '[{"type":"payment","name":"Compost","amount":1}]')`
      ).run();
      stubLatest({ 5309: 300 }, noFeedInstant ? { 5309: null } : undefined);
    },
    request: () => request(app).get('/api/calculators/farming').query({ seed: 'Potato seed' }),
    figures(body) {
      const protection = body.prices.protections[0];
      const seed = body.prices.seed;
      return {
        // A farming figure names its amount `price`; the suite reads `value`.
        latest: { ...seed, value: seed.price },
        dump: body.prices.crop,
        unknown: { ...protection, value: protection.price }
      };
    }
  },
  {
    name: 'archaeology',
    latestValue: 500,
    seed(noFeedInstant) {
      seedArchaeologyWithUnpricedMaterial(noFeedInstant);
    },
    request: () => request(app).get('/api/calculators/archaeology').query({ collection: 'Test Collection' }),
    figures(body) {
      const row = body.collections[0];
      const material = (name) => row.materials.find((entry) => entry.name === name).price;
      return {
        latest: row.chronotes_price,
        dump: material('Ancient vis'),
        unknown: material('Ghost ink')
      };
    }
  }
];

// The suite's regular archaeology store: one artefact with a dump-priced
// material ('Ancient vis') and one priced nowhere ('Ghost ink'), Chronotes
// stubbed from /latest.
function seedArchaeologyWithUnpricedMaterial(noFeedInstant) {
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
  stubLatest({ 49430: 500 }, noFeedInstant ? { 49430: null } : undefined);
}

describe.each(LATEST_ROUTES)('GET /api/calculators/$name price ages', ({ seed, request: get, figures }) => {
  it('ages a latest figure by its /latest instant, a dump price by the catalogue and an unknown price null', async () => {
    seed();
    const res = await get().expect(200);
    const views = figures(res.body);

    // The reproduction: the /latest instant and the catalogue fetch are 36 h
    // apart, and the latest-priced figure reports the feed's, not the
    // catalogue's.
    expect(views.latest.kind).toBe('latest');
    expect(priceMeta(views.latest)).toEqual({
      fetched_at: FEED_INSTANT,
      age_seconds: FEED_AGE_SECONDS
    });
    expect(views.latest.fetched_at).not.toBe(CATALOGUE_INSTANT);
    expect(views.latest.age_seconds).not.toBe(CATALOGUE_AGE_SECONDS);

    expect(views.dump.kind).toBe('dump');
    expect(priceMeta(views.dump)).toEqual({
      fetched_at: CATALOGUE_INSTANT,
      age_seconds: CATALOGUE_AGE_SECONDS
    });

    // No source answered, so no instant describes the figure.
    expect(views.unknown.value).toBeNull();
    expect(views.unknown.kind).toBe('unknown');
    expect(priceMeta(views.unknown)).toEqual({ fetched_at: null, age_seconds: null });
  });
});

// A /latest entry the feed did not timestamp prices the figure but describes
// no instant for it. The catalogue's instant describes the guide prices -
// never this figure - so the meta is honest unknowns, the unknown price's
// own shape, with the value and kind kept.
describe.each(LATEST_ROUTES)('GET /api/calculators/$name latest price with no feed instant', ({ seed, request: get, figures, latestValue }) => {
  it('keeps the feed price and kind, answering no instant - never the catalogue\'s age', async () => {
    seed(true);
    const res = await get().expect(200);
    const view = figures(res.body).latest;

    expect(view.value).toBe(latestValue);
    expect(view.kind).toBe('latest');
    // The reproduction: the catalogue fetch and a timestamped entry are 36 h
    // apart, so a catalogue-aged answer is unmistakable here.
    expect(priceMeta(view)).toEqual({ fetched_at: null, age_seconds: null });
    expect(priceMeta(view)).not.toEqual({ fetched_at: CATALOGUE_INSTANT, age_seconds: CATALOGUE_AGE_SECONDS });
  });
});

// The archaeology route's live-computed totals: each ages by the stalest
// instant among the priced inputs that entered it, not by the catalogue's
// unconditionally. The store below prices every material from the catalogue
// (dump) and Chronotes from /latest, so the two instants can be told apart
// per total.
function seedTotalsCollection() {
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
    seedTotalsCollection();
    stubLatest({ 49430: 500 }); // Chronotes from /latest, with its instant
    const row = await getRow();

    // chronotes_value's only input is the /latest-priced Chronotes: the feed's
    // own instant, not the catalogue's (the reproduction).
    expect(row.chronotes_value).toMatchObject({ value: 200 * 500 });
    expect(priceMeta(row.chronotes_value)).toEqual(FEED_META);

    // materials_cost and cost_per_xp are computed from the dump-priced
    // material alone: the catalogue's instant, their only input's.
    expect(row.materials_cost).toMatchObject({ value: 10 * 2115 });
    expect(priceMeta(row.materials_cost)).toEqual(CATALOGUE_META);
    expect(priceMeta(row.cost_per_xp)).toEqual(CATALOGUE_META);

    // profit and profit_per_xp take both inputs: the stalest one (here the
    // catalogue) describes them.
    expect(priceMeta(row.profit)).toEqual(CATALOGUE_META);
    expect(priceMeta(row.profit_per_xp)).toEqual(CATALOGUE_META);
  });

  it('ages a total by a feed instant older than the catalogue, not by the catalogue', async () => {
    seedTotalsCollection();
    stubLatest({ 49430: 500 }, { 49430: OLD_FEED_INSTANT });
    const row = await getRow();

    // The stalest input is the /latest-priced Chronotes: its older instant
    // describes chronotes_value, profit and profit_per_xp - never the
    // catalogue's, whose prices are the fresher input here.
    expect(priceMeta(row.chronotes_value)).toEqual(OLD_FEED_META);
    expect(priceMeta(row.profit)).toEqual(OLD_FEED_META);
    expect(priceMeta(row.profit_per_xp)).toEqual(OLD_FEED_META);
    expect(priceMeta(row.materials_cost)).toEqual(CATALOGUE_META);
    expect(priceMeta(row.cost_per_xp)).toEqual(CATALOGUE_META);
  });

  it('answers no instant on totals whose priced input carries none', async () => {
    seedTotalsCollection();
    stubLatest({ 49430: 500 }, { 49430: null }); // no feed instant after fix 1
    const row = await getRow();

    expect(row.chronotes_price).toMatchObject({ kind: 'latest', fetched_at: null, age_seconds: null });
    // A priced input with no instant stands outside the stalest comparison:
    // the totals it entered cannot claim any age.
    expect(priceMeta(row.chronotes_value)).toEqual(NO_INSTANT);
    expect(priceMeta(row.profit)).toEqual(NO_INSTANT);
    expect(priceMeta(row.profit_per_xp)).toEqual(NO_INSTANT);
    // The materials-only totals keep their input's instant (the catalogue's).
    expect(priceMeta(row.materials_cost)).toEqual(CATALOGUE_META);
    expect(priceMeta(row.cost_per_xp)).toEqual(CATALOGUE_META);
  });

  it('answers no instant when a priced material carries none', async () => {
    seedTotalsCollection();
    stubLatest({ 90001: 100 }, { 90001: null }); // the material from /latest, no instant
    const row = await getRow();

    // The material's own figure answers no instant (the fix 1 shape); the
    // Chronotes figure stays dump-priced from the catalogue.
    expect(row.materials[0].price).toMatchObject({ value: 100, kind: 'latest', fetched_at: null, age_seconds: null });
    expect(priceMeta(row.chronotes_price)).toEqual(CATALOGUE_META);
    // The totals the instant-less material entered claim no age; the
    // Chronotes-only total keeps its dump input's instant.
    expect(priceMeta(row.materials_cost)).toEqual(NO_INSTANT);
    expect(priceMeta(row.cost_per_xp)).toEqual(NO_INSTANT);
    expect(priceMeta(row.profit)).toEqual(NO_INSTANT);
    expect(priceMeta(row.profit_per_xp)).toEqual(NO_INSTANT);
    expect(priceMeta(row.chronotes_value)).toEqual(CATALOGUE_META);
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
    expect(priceMeta(row.chronotes_value)).toEqual(FEED_META);
  });
});

// --- Drops and farming totals ----------------------------------------------
//
// The route's other two live-computed totals obey the same stalest-instant
// rule the archaeology totals pin above: a drops value per kill (and its
// per-hour figure) sums the included drop lines' priced views, a farming
// profit nets the run's priced inputs (seed, crop, protections), and each
// total is as fresh as the stalest instant among the priced inputs that
// entered it - honest unknowns when the total has no figure or a
// contributing view carries no readable instant.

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
  // Bones prices from /latest (the suite's stub below), Feather from the
  // catalogue: the two instants are far apart, so a stalest-input answer is
  // unmistakable.
  for (const [lineKey, name, id] of lines) insert.run('Chicken', lineKey, name, id);
}

describe('GET /api/calculators/drops total ages', () => {
  const getBody = async (query) => {
    const res = await request(app).get('/api/calculators/drops').query(query).expect(200);
    return res.body;
  };

  it('ages value_per_kill and value_per_hour by the stalest instant among the included lines', async () => {
    seedDropsTotals();
    stubLatest({ 526: 20 }); // Bones from /latest with its instant; Feather stays dump-priced
    const body = await getBody({ monster: 'Chicken', kills_per_hour: 120 });

    expect(body.value_per_kill).toMatchObject({ value: 20 + 4, kind: 'live-computed' });
    // The stalest included input is the catalogue-priced Feather: the
    // catalogue's instant describes the total, never the feed's.
    expect(priceMeta(body.value_per_kill)).toEqual(CATALOGUE_META);
    expect(body.value_per_hour).toMatchObject({ value: (20 + 4) * 120 });
    expect(priceMeta(body.value_per_hour)).toEqual(CATALOGUE_META);
  });

  it('ages the totals by a feed instant older than the catalogue, not by the catalogue', async () => {
    seedDropsTotals();
    stubLatest({ 526: 20 }, { 526: OLD_FEED_INSTANT });
    const body = await getBody({ monster: 'Chicken', kills_per_hour: 120 });

    // The stalest included input is now the latest-priced Bones: its older
    // instant describes both totals - never the catalogue's.
    expect(priceMeta(body.value_per_kill)).toEqual(OLD_FEED_META);
    expect(priceMeta(body.value_per_hour)).toEqual(OLD_FEED_META);
  });

  it("answers no instant when an included line's price carries none", async () => {
    seedDropsTotals();
    stubLatest({ 526: 20 }, { 526: null }); // Bones priced, no feed instant
    const body = await getBody({ monster: 'Chicken', kills_per_hour: 120 });

    const bones = body.drops.find((drop) => drop.item_name === 'Bones');
    expect(bones.price).toMatchObject({ value: 20, kind: 'latest', fetched_at: null, age_seconds: null });
    // A priced input with no instant stands outside the stalest comparison:
    // the totals it entered cannot claim any age.
    expect(priceMeta(body.value_per_kill)).toEqual(NO_INSTANT);
    expect(priceMeta(body.value_per_hour)).toEqual(NO_INSTANT);
  });

  it('answers no instant on a total that has no figure', async () => {
    // Nothing prices (the relic is unknown), so no line enters the sum; the
    // per-hour figure is absent with it.
    seedDropsTotals([['relic', 'Unpriced relic', 901]]);
    stubLatest({});
    const body = await getBody({ monster: 'Chicken', kills_per_hour: 120 });

    expect(body.value_per_kill.value).toBeNull();
    expect(body.value_per_hour.value).toBeNull();
    expect(priceMeta(body.value_per_kill)).toEqual(NO_INSTANT);
    expect(priceMeta(body.value_per_hour)).toEqual(NO_INSTANT);
  });
});

// One potato run whose inputs are stubbed per test: the seed and its payment
// ride /latest (with the suite's instants), the crop stays dump-priced, and
// the cycle length gives six runs an hour.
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
    stubLatest({ 5309: 300, 6032: 25 }); // seed and payment from /latest with instants; crop stays dump-priced
    const body = await getBody();

    // Profit = crop value - seed cost - payment cost, off the response's own
    // yield figure; the hour is six runs of it (a 10-minute cycle).
    const profit = body.yield.expected * 1000 - 1 * 300 - 2 * 25;
    expect(body.profit_per_run).toMatchObject({ value: round(profit), kind: 'live-computed' });
    // The stalest input is the dump-priced crop: the catalogue's instant,
    // never the feed's.
    expect(priceMeta(body.profit_per_run)).toEqual(CATALOGUE_META);
    expect(body.profit_per_hour).toMatchObject({ value: round(profit * 6), runs_per_hour: 6 });
    expect(priceMeta(body.profit_per_hour)).toEqual(CATALOGUE_META);
  });

  it('ages the profits by a feed instant older than the catalogue, not by the catalogue', async () => {
    seedFarmingTotals();
    stubLatest({ 5309: 300, 6032: 25 }, { 5309: OLD_FEED_INSTANT, 6032: OLD_FEED_INSTANT });
    const body = await getBody();

    // The stalest inputs are now the latest-priced seed and payment: their
    // older instant describes both profits - never the catalogue's.
    expect(priceMeta(body.profit_per_run)).toEqual(OLD_FEED_META);
    expect(priceMeta(body.profit_per_hour)).toEqual(OLD_FEED_META);
  });

  it('answers no instant when a priced input carries none', async () => {
    seedFarmingTotals();
    stubLatest({ 5309: 300, 6032: 25 }, { 5309: null, 6032: null });
    const body = await getBody();

    expect(body.prices.seed).toMatchObject({ price: 300, kind: 'latest', fetched_at: null, age_seconds: null });
    // A priced input with no instant stands outside the stalest comparison:
    // the profits it entered cannot claim any age.
    expect(priceMeta(body.profit_per_run)).toEqual(NO_INSTANT);
    expect(priceMeta(body.profit_per_hour)).toEqual(NO_INSTANT);
  });

  it('answers no instant on a profit that has no figure (an input priced nowhere)', async () => {
    // 'Ghost ink' is priced nowhere: the payment's cost is unknown, so no
    // profit figure stands for the run or the hour.
    seedFarmingTotals('[{"type":"payment","name":"Ghost ink","amount":1}]');
    stubLatest({ 5309: 300 });
    const body = await getBody();

    expect(body.profit_per_run.value).toBeNull();
    expect(body.profit_per_hour.value).toBeNull();
    expect(priceMeta(body.profit_per_run)).toEqual(NO_INSTANT);
    expect(priceMeta(body.profit_per_hour)).toEqual(NO_INSTANT);
  });

  it('answers no instant on profit_per_hour when no cycle length gives it a figure', async () => {
    seedFarmingTotals(undefined, null);
    stubLatest({ 5309: 300, 6032: 25 });
    const body = await getBody();

    expect(body.profit_per_run.value).not.toBeNull();
    expect(body.profit_per_hour.value).toBeNull();
    expect(priceMeta(body.profit_per_run)).toEqual(CATALOGUE_META);
    expect(priceMeta(body.profit_per_hour)).toEqual(NO_INSTANT);
  });
});

// The three routes that read only the catalogue: there is no /latest source
// to thread, so every figure they emit keeps the catalogue's instant and age.
const CATALOGUE_ROUTES = [
  {
    name: 'smithing',
    request: () => request(app).get('/api/calculators/smithing').query({ metal: 'bronze' }),
    figures: (body) => [body]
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

describe.each(CATALOGUE_ROUTES)('GET /api/calculators/$name price ages', ({ seed, request: get, figures }) => {
  it("keeps the catalogue's instant and age on every figure (no /latest source feeds this route)", async () => {
    if (seed) seed();
    const res = await get().expect(200);
    for (const figure of figures(res.body)) {
      expect(priceMeta(figure)).toEqual({
        fetched_at: CATALOGUE_INSTANT,
        age_seconds: CATALOGUE_AGE_SECONDS
      });
    }
  });
});
