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
const archaeologyHarvest = require('../src/services/archaeologyHarvest');
const { getDatabase } = require('../src/models/database');

// Deterministic clock: the catalogue snapshot was fetched at 00:00, the
// request runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');
const CATALOGUE_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');
// A trade on the feed a minute before the request: fresh, inside the basis's
// 15-minute window.
const TRADE_AT = '2026-12-18T00:04:00.000Z';

// The live feed answers one item trading at `price` on both sides a minute
// ago (the recorded fixture's entry shape), so the basis prices that item
// from the trade; everything else falls back to the guide price.
function feedTrade(id, price) {
  livePrices.getLatest.mockResolvedValueOnce({
    fetchedAt: '2026-12-18T00:04:30.000Z',
    items: { [String(id)]: { buy: price, buyTime: TRADE_AT, sell: price, sellTime: TRADE_AT } }
  });
}

// The catalogue recorded beside the wiki's rendered tables (Chronotes page
// and the Collections page, accessed 2026-12-20): Chronotes trades at 282 gp
// and the fixture's unit prices are solved from the wiki's recorded
// per-artefact material costs, so the route must reproduce the recorded row
// exactly. White oak is stored with a NULL item id on purpose: the route
// resolves it by name, as the market tables' collection members do.
const CATALOGUE = [
  { id: 49430, name: 'Chronotes', members: false, icon: null, highalch: 30, lowalch: 20, limit: 50000, value: 1000, price: 282, volume: null },
  { id: 90001, name: 'Ancient vis', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 2115, price: 2115, volume: null },
  { id: 90002, name: 'Samite silk', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 2145, price: 2145, volume: null },
  { id: 90003, name: 'Zarosian insignia', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 3780, price: 3780, volume: null },
  { id: 90004, name: 'Death rune', members: false, icon: null, highalch: 0, lowalch: 0, limit: null, value: 96, price: 96, volume: null },
  { id: 90005, name: 'Imperial steel', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 2378, price: 2378, volume: null },
  { id: 90006, name: 'White oak', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 2230, price: 2230, volume: null },
  { id: 90007, name: 'Tyrian purple', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 6674, price: 6674, volume: null },
  { id: 90008, name: 'Vellum', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 2223, price: 2223, volume: null }
];

// The harvested store rows for Zarosian IV and its museum sibling, exactly as
// services/archaeologyHarvest.js stores them from the wiki's buckets (the
// damaged artefact inputs are already gone; the one damaged row under the
// hood exercises the calculator's own exclusion rule instead).
const FIXTURE_ARTEFACTS = [
  { page_name: 'Praetorian hood', item_id: 91001, chronotes: 1096, level: 114, experience: 36666.7 },
  { page_name: 'Praetorian robes', item_id: 91002, chronotes: 1096, level: 114, experience: 36666.7 },
  { page_name: 'Praetorian staff', item_id: 91003, chronotes: 1096, level: 114, experience: 36666.7 },
  { page_name: 'Ancient globe', item_id: 91004, chronotes: 1174, level: 118, experience: 43333.3 },
  { page_name: 'Battle plans', item_id: 91005, chronotes: 1174, level: 118, experience: 43333.3 },
  { page_name: "'Prima Legio' painting", item_id: 91006, chronotes: 1174, level: 118, experience: 43333.3 },
  { page_name: 'Unpriced artefact', item_id: 91007, chronotes: 50, level: 50, experience: 1000 },
  { page_name: 'Unpriced artefact II', item_id: 91008, chronotes: 60, level: 60, experience: 2000 },
  { page_name: 'Tie artefact', item_id: 91009, chronotes: 100, level: 70, experience: 1000 }
];

// artefact page name -> [material, item id, quantity]
const FIXTURE_MATERIALS = {
  'Praetorian hood': [
    ['Ancient vis', 90001, 36],
    ['Samite silk', 90002, 48],
    ['Zarosian insignia', 90003, 40],
    ['Death rune', 90004, 30],
    ['Praetorian hood (damaged)', null, 1] // the calculator must exclude this
  ],
  'Praetorian robes': [
    ['Ancient vis', 90001, 30],
    ['Samite silk', 90002, 54],
    ['Zarosian insignia', 90003, 40],
    ['Death rune', 90004, 50]
  ],
  'Praetorian staff': [
    ['Imperial steel', 90005, 36],
    ['Ancient vis', 90001, 58],
    ['Zarosian insignia', 90003, 30],
    ['Death rune', 90004, 100]
  ],
  'Ancient globe': [
    ['White oak', null, 20],
    ['Tyrian purple', 90007, 54],
    ['Ancient vis', 90001, 60]
  ],
  'Battle plans': [
    ['Vellum', 90008, 40],
    ['Tyrian purple', 90007, 60],
    ['Ancient vis', 90001, 34]
  ],
  "'Prima Legio' painting": [
    ['White oak', null, 20],
    ['Samite silk', 90002, 20],
    ['Tyrian purple', 90007, 74],
    ['Zarosian insignia', 90003, 20]
  ],
  'Unpriced artefact': [
    ['Death rune', 90004, 10],
    ['Ghost ink', null, 5] // priced nowhere: the collection's gp figures answer null
  ],
  'Unpriced artefact II': [
    ['Death rune', 90004, 4],
    ['Ghost dye', null, 7] // a second unpriced material: a second null ranking row
  ],
  'Tie artefact': [['Death rune', 90004, 10]]
};

function addCollection(row) {
  getDatabase()
    .prepare(
      `INSERT INTO archaeology_collections
         (page_name, name, level, chronotes, artefacts_count, collector,
          achievement, release_date, first, first_quantity, recurring,
          recurring_quantity)
       VALUES (@page_name, @name, @level, @chronotes, @artefacts_count,
               @collector, @achievement, @release_date, @first,
               @first_quantity, @recurring, @recurring_quantity)`
    )
    .run({
      artefacts_count: null,
      collector: null,
      achievement: null,
      release_date: null,
      first: null,
      first_quantity: null,
      recurring: null,
      recurring_quantity: null,
      ...row
    });
}

// Seed the recorded fixture: the two Zarosian IV collections (with and
// without the recurring batteries) plus a collection carrying an unpriced
// material, so every honest-unknown branch is reachable.
function seedFixture() {
  addCollection({
    page_name: 'Zarosian IV',
    name: 'Zarosian IV',
    level: 118,
    chronotes: 6810,
    collector: 'Soran, Emissary of Zaros',
    // The bucket's raw value is singular; the wiki module's note gsub
    // pluralises battery -> batteries.
    recurring: '["Kharid-et pylon battery"]',
    recurring_quantity: '[100]'
  });
  addCollection({
    page_name: 'Museum - Zarosian IV',
    name: 'Museum - Zarosian IV',
    level: 118,
    chronotes: 8512,
    collector: 'Velucia'
  });
  addCollection({
    page_name: 'Fixture Unpriced',
    name: 'Fixture Unpriced',
    level: 50,
    chronotes: 100,
    collector: 'Nobody'
  });
  addCollection({
    page_name: 'Fixture Unpriced II',
    name: 'Fixture Unpriced II',
    level: 60,
    chronotes: 50,
    collector: 'Nobody'
  });
  // An exact tie: identical artefact, materials and chronotes, so both rank
  // on the same profit_per_xp and the ordering must fall to the name.
  addCollection({
    page_name: 'Tie Alpha',
    name: 'Tie Alpha',
    level: 70,
    chronotes: 100,
    collector: 'Nobody'
  });
  addCollection({
    page_name: 'Tie Beta',
    name: 'Tie Beta',
    level: 70,
    chronotes: 100,
    collector: 'Nobody'
  });

  const db = getDatabase();
  const artefactStmt = db.prepare(
    `INSERT INTO archaeology_artefacts (page_name, item_id, chronotes, level, experience)
     VALUES (@page_name, @item_id, @chronotes, @level, @experience)`
  );
  for (const artefact of FIXTURE_ARTEFACTS) artefactStmt.run(artefact);

  const materialStmt = db.prepare(
    `INSERT INTO archaeology_artefact_materials
       (artefact_page_name, material_name, item_id, quantity)
     VALUES (?, ?, ?, ?)`
  );
  for (const artefact of FIXTURE_ARTEFACTS) {
    const materials = FIXTURE_MATERIALS[artefact.page_name] || [];
    for (const [name, itemId, quantity] of materials) {
      materialStmt.run(artefact.page_name, name, itemId, quantity);
    }
  }

  // Both Zarosian IV collections hold the same six artefacts, in the wiki's
  // membership order; the unpriced collections and the tie pair hold their
  // own single artefacts (the tie pair shares one, like museum siblings do).
  const membershipStmt = db.prepare(
    `INSERT INTO archaeology_collection_artefacts
       (collection_page_name, artefact_page_name, position, item_id)
     VALUES (?, ?, ?, ?)`
  );
  const zarosianArtefacts = [
    'Praetorian hood',
    'Praetorian robes',
    'Praetorian staff',
    'Ancient globe',
    'Battle plans',
    "'Prima Legio' painting"
  ];
  ['Zarosian IV', 'Museum - Zarosian IV'].forEach((collection) => {
    FIXTURE_ARTEFACTS.filter((a) => zarosianArtefacts.includes(a.page_name)).forEach(
      (artefact, index) => {
        membershipStmt.run(collection, artefact.page_name, index + 1, artefact.item_id);
      }
    );
  });
  membershipStmt.run('Fixture Unpriced', 'Unpriced artefact', 1, 91007);
  membershipStmt.run('Fixture Unpriced II', 'Unpriced artefact II', 1, 91008);
  membershipStmt.run('Tie Alpha', 'Tie artefact', 1, 91009);
  membershipStmt.run('Tie Beta', 'Tie artefact', 1, 91009);
}

function calc(query = {}) {
  return request(app).get('/api/calculators/archaeology').query(query);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  weirdgloop.getLatestPrices.mockResolvedValue({});
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(CATALOGUE_FETCHED_AT);
  const db = getDatabase();
  db.exec(
    'DELETE FROM archaeology_collections; DELETE FROM archaeology_collection_artefacts;' +
      ' DELETE FROM archaeology_artefacts; DELETE FROM archaeology_artefact_materials;'
  );
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GET /api/calculators/archaeology with an empty store', () => {
  it('answers an empty ranked list with a pointer to the harvest, starting none', async () => {
    const harvestSpy = jest.spyOn(archaeologyHarvest, 'runArchaeologyHarvest');
    const res = await calc().expect(200);
    expect(res.body.collections).toEqual([]);
    expect(res.body.count).toBe(0);
    expect(res.body.prices_known).toBe(false);
    expect(res.body.note).toContain('store is empty');
    expect(res.body.note).toContain('POST /api/archaeology/harvest');
    expect(harvestSpy).not.toHaveBeenCalled();
  });
});

describe('GET /api/calculators/archaeology over the recorded fixture', () => {
  beforeEach(() => {
    seedFixture();
  });

  it('pins Zarosian IV end-to-end against the wiki rendered row', async () => {
    const res = await calc({ collection: 'Zarosian IV' }).expect(200);
    expect(res.body.count).toBe(1);
    const row = res.body.collections[0];
    expect(row.collection).toMatchObject({
      page_name: 'Zarosian IV',
      name: 'Zarosian IV',
      level: 118,
      chronotes: 6810
    });
    expect(row.collection.wiki_url).toContain('runescape.wiki/w/Zarosian');
    // The wiki's rendered Chronotes-page row (accessed 2026-12-20):
    // Materials cost 2,749,880 | Chronotes 13,620 | GE price 3,840,840 |
    // Profit/loss 1,090,960 | XP with outfit 329,951.7 | Cost per XP -8.33 |
    // Profit per XP 3.31, with the batteries footnote.
    expect(row.materials_cost.value).toBe(2749880);
    expect(row.total_chronotes).toEqual({ value: 13620, kind: 'wiki-stated' });
    expect(row.chronotes_value.value).toBe(3840840);
    expect(row.profit.value).toBe(1090960);
    expect(row.xp_with_outfit.value).toBe(329951.7);
    expect(row.cost_per_xp.value).toBe(-8.33);
    expect(row.profit_per_xp.value).toBe(3.31);
    expect(row.xp_note).toBe(' Includes XP from Kharid-et pylon batteries at level 118.');
    expect(row.xp_known).toBe(true);
    expect(row.prices_known).toBe(true);
    expect(row.recurring).toEqual([
      { name: 'Kharid-et pylon battery', quantity: 100, contributes_xp: true }
    ]);
    expect(row.chronotes_price).toMatchObject({ item_id: 49430, name: 'Chronotes', value: 282 });
    expect(res.body.prices_known).toBe(true);
  });

  it('pins the museum sibling: the same artefacts, no recurring XP, Velucia chronotes', async () => {
    const res = await calc({ collection: 'Museum - Zarosian IV' }).expect(200);
    const row = res.body.collections[0];
    expect(row.collection.chronotes).toBe(8512);
    // 8,512 own + 6,810 artefact chronotes = 15,322; GE price 4,320,804;
    // XP with outfit is the artefact sum alone (no recurring reward).
    expect(row.total_chronotes.value).toBe(15322);
    expect(row.chronotes_value.value).toBe(4320804);
    expect(row.profit.value).toBe(1570924);
    expect(row.xp_with_outfit.value).toBe(254399.7);
    expect(row.cost_per_xp.value).toBe(-10.81);
    expect(row.profit_per_xp.value).toBe(6.18);
    expect(row.xp_note).toBeNull();
    expect(row.recurring).toEqual([]);
    // Materials cost is identical: the same six artefacts.
    expect(row.materials_cost.value).toBe(2749880);
  });

  it('ranks by profit per XP: ties by name, nulls last — with no 500 on null pairs', async () => {
    const res = await calc().expect(200);
    expect(res.body.ranked_by).toBe('profit_per_xp');
    expect(res.body.count).toBe(6);
    // 52.3 (the exact tie, alphabetical), 6.18, 3.31, then the two null
    // profit_per_xp rows last, themselves ordered by name. Two null rows
    // reach the comparator's tie-break: a regression here used to 500.
    expect(res.body.collections.map((row) => row.collection.name)).toEqual([
      'Tie Alpha',
      'Tie Beta',
      'Museum - Zarosian IV', // 6.18
      'Zarosian IV', // 3.31
      'Fixture Unpriced',
      'Fixture Unpriced II'
    ]);
    const ties = res.body.collections.filter((row) => row.collection.name.startsWith('Tie '));
    expect(ties[0].profit_per_xp.value).toBe(52.3);
    expect(ties[1].profit_per_xp.value).toBe(52.3);
    const nulls = res.body.collections.slice(4);
    expect(nulls.every((row) => row.profit_per_xp.value === null)).toBe(true);
  });

  it('answers null figures with prices_known false for an unpriced material', async () => {
    const res = await calc({ collection: 'Fixture Unpriced' }).expect(200);
    const row = res.body.collections[0];
    expect(row.prices_known).toBe(false);
    expect(row.unpriced).toEqual([{ name: 'Ghost ink', reason: 'no price' }]);
    // The affected gp figures are null, never a folded 0...
    expect(row.materials_cost.value).toBeNull();
    expect(row.profit.value).toBeNull();
    expect(row.cost_per_xp.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    // ...while every figure that does not need the missing price stays honest.
    expect(row.total_chronotes.value).toBe(150);
    expect(row.chronotes_value.value).toBe(150 * 282);
    expect(row.xp_with_outfit.value).toBe(1060);
    expect(res.body.prices_known).toBe(false);
  });

  it('carries the catalogue snapshot kind and age on the priced figures', async () => {
    const res = await calc({ collection: 'Zarosian IV' }).expect(200);
    const row = res.body.collections[0];
    for (const key of ['materials_cost', 'chronotes_value', 'profit', 'cost_per_xp', 'profit_per_xp']) {
      expect(row[key].kind).toBe('live-computed');
      expect(row[key].fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
      expect(row[key].age_seconds).toBe(300); // the mocked five minutes
    }
    // The wiki-stated and formula figures carry their kind, no price age.
    expect(row.total_chronotes.kind).toBe('wiki-stated');
    expect(row.xp_with_outfit.kind).toBe('live-computed (wiki formula)');
    expect(row.total_chronotes.fetched_at).toBeUndefined();
  });

  it('labels a traded price instant-sell and prices the total with it', async () => {
    feedTrade(49430, 300);
    const res = await calc({ collection: 'Zarosian IV' }).expect(200);
    const row = res.body.collections[0];
    // Chronotes are the hand-in's output, sold: a fresh trade prices them at
    // the instant-sell price with the trade's own instant.
    expect(row.chronotes_price).toMatchObject({
      kind: 'instant-sell',
      value: 300,
      guide_price: 282,
      fetched_at: TRADE_AT,
      age_seconds: 60
    });
    expect(row.chronotes_value.value).toBe(13620 * 300);
    expect(row.chronotes_value).toMatchObject({ fetched_at: TRADE_AT, age_seconds: 60 });
    // The materials did not trade: bought at the guide price, saying so.
    expect(row.materials[0].price.kind).toBe('guide');
    expect(res.body.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 0, 'instant-sell': 1, guide: 8, 'fixed-cost': 0, unknown: 0 }
    });
  });

  it('answers null chronotes figures when Chronotes itself is unpriced', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE.filter((c) => c.name !== 'Chronotes'));
    const res = await calc({ collection: 'Zarosian IV' }).expect(200);
    const row = res.body.collections[0];
    expect(row.unpriced).toEqual([{ name: 'Chronotes', reason: 'no price' }]);
    expect(row.chronotes_price.value).toBeNull();
    expect(row.chronotes_price.item_id).toBeNull();
    expect(row.chronotes_value.value).toBeNull();
    expect(row.profit.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    expect(row.prices_known).toBe(false);
    // The materials-only figures stay honest.
    expect(row.materials_cost.value).toBe(2749880);
    expect(row.cost_per_xp.value).toBe(-8.33);
    expect(row.xp_with_outfit.value).toBe(329951.7);
  });

  it('lists the aggregated materials with their one price, resolving White oak by name', async () => {
    const res = await calc({ collection: 'Zarosian IV' }).expect(200);
    const row = res.body.collections[0];
    const names = row.materials.map((m) => m.name);
    expect(names).toEqual([
      'Ancient vis',
      'Samite silk',
      'Zarosian insignia',
      'Death rune',
      'Imperial steel',
      'White oak',
      'Tyrian purple',
      'Vellum'
    ]);
    const whiteOak = row.materials.find((m) => m.name === 'White oak');
    expect(whiteOak.quantity_total).toBe(40);
    expect(whiteOak.item_id).toBe(90006); // resolved from the catalogue by name
    expect(whiteOak.price.value).toBe(2230);
    // The damaged artefact never entered the aggregation.
    expect(names).not.toContain('Praetorian hood (damaged)');
  });

  it('carries per-artefact chronotes, experience and the buffed XP', async () => {
    const res = await calc({ collection: 'Zarosian IV' }).expect(200);
    const row = res.body.collections[0];
    expect(row.artefacts).toHaveLength(6);
    const hood = row.artefacts.find((a) => a.name === 'Praetorian hood');
    expect(hood.chronotes).toEqual({ value: 1096, kind: 'wiki-stated' });
    expect(hood.experience).toEqual({ value: 36666.7, kind: 'wiki-stated' });
    expect(hood.xp_with_outfit.value).toBe(38866.7);
    expect(hood.materials).toEqual([
      { name: 'Ancient vis', quantity: 36 },
      { name: 'Samite silk', quantity: 48 },
      { name: 'Zarosian insignia', quantity: 40 },
      { name: 'Death rune', quantity: 30 }
    ]);
    const globe = row.artefacts.find((a) => a.name === 'Ancient globe');
    expect(globe.xp_with_outfit.value).toBe(45933.2);
    expect(globe.materials.map((m) => m.name)).toEqual(['White oak', 'Tyrian purple', 'Ancient vis']);
  });

  it('matches the filter case-insensitively on name and page name', async () => {
    const byNameLower = await calc({ collection: 'zarosian iv' }).expect(200);
    expect(byNameLower.body.count).toBe(1);
    expect(byNameLower.body.collections[0].collection.page_name).toBe('Zarosian IV');

    const byPageName = await calc({ collection: 'MUSEUM - zarosian iv' }).expect(200);
    expect(byPageName.body.count).toBe(1);
    expect(byPageName.body.collections[0].collection.page_name).toBe('Museum - Zarosian IV');
  });

  it('answers 400 with an error message for an unknown collection', async () => {
    const res = await calc({ collection: 'Nope' }).expect(400);
    expect(res.body.error).toMatchObject({ status: 400 });
    expect(res.body.error.message).toBe('Unknown collection: Nope');
  });

  it('answers 400 for an empty or repeated collection filter', async () => {
    const empty = await calc({ collection: '   ' }).expect(400);
    expect(empty.body.error.message).toBe('collection must not be empty');

    const repeated = await calc({ collection: ['A', 'B'] }).expect(400);
    expect(repeated.body.error.message).toBe('collection must be a single value');
  });

  it('starts no harvest and makes no upstream call beyond the price path', async () => {
    const harvestSpy = jest.spyOn(archaeologyHarvest, 'runArchaeologyHarvest');
    await calc().expect(200);
    await calc({ collection: 'Zarosian IV' }).expect(200);
    expect(harvestSpy).not.toHaveBeenCalled();
    // The mocked services record exactly the two price-path reads: the
    // catalogue, and the live feed's one cached bulk read per request.
    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(2);
    expect(livePrices.getLatest).toHaveBeenCalledTimes(2);
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
  });

  it('states the wiki attribution and what the calculator does not cover', async () => {
    const res = await calc().expect(200);
    expect(res.body.wiki).toMatchObject({
      page: 'Chronotes',
      module: 'Module:Archaeology collection costs',
      accessed: '2026-12-20'
    });
    expect(res.body.not_covered).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Disassembly of the artefacts and materials is a separate money-maker'),
        expect.stringContaining('No money-maker in Methods duplicates this table'),
        expect.stringContaining('Grand Exchange sale tax is not subtracted')
      ])
    );
    expect(res.body.assumptions.length).toBeGreaterThan(0);
  });
});
