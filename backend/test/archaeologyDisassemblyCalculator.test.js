const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators read the feed's block averages for each output's volume (#1515).
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const archaeologyHarvest = require('../src/services/archaeologyHarvest');
const disassemblyHarvest = require('../src/services/disassemblyHarvest');
const { getDatabase } = require('../src/models/database');

// Deterministic clock: the catalogue snapshot was fetched at 00:00, the
// request runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');
const CATALOGUE_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');

// The recorded source for every wiki-stated number below is the RuneScape
// Wiki's Calculator:Archaeology/Disassembly profit, revision 37207467
// (2026-10-14T15:30:59Z): the "Artefact disassembly" table's rows for the two
// fixture artefacts
//
//   Venator dagger   | level 5   | XP 305.1   | materials 81,736  |
//     components 181,900 | small crates 173,623 | large crates 180,287 |
//     profit (best price) 98,578 | profit/XP 323.11
//   Praetorian hood  | level 114 | XP 36,666.7 | materials 340,398 |
//     components 894,840 | small crates 839,128 | large crates 854,720 |
//     profit (best price) 525,237 | profit/XP 14.33
//
// and the "Disassembly valuation" table's band texts (80%/18%/1%/1% with
// quantities 20/5/1/1 below level 71; 50%/50% with quantity 8 above 110).
// The two artefacts' disassembly profiles are their real bucket rows
// (services/disassemblyHarvest.js stores `json` verbatim in raw_json).
//
// The crate prices are solved from that revision: the wiki prices each
// ancient component at the better of its two crate bases — (crate price -
// 25 Padded parts - 1 Protective components) / small-crate size and (crate
// price - 100 Padded parts - 2 Protective components) / large-crate size —
// with the band value rounded once at the end (floor(x + 0.5)). With Padded
// parts at 1,900 gp and Protective components at 2,000 gp, the eight crate
// prices below make every recorded column reproduce exactly (the two
// components' own displayed bases round back to the recorded 9,458 / 31,483
// / 59,607 / 159,813 too).
const CATALOGUE = [
  { id: 50162, name: 'Small crate (historic components)', members: true, limit: 1000, value: 1, price: 947152 },
  { id: 50163, name: 'Large crate (historic components)', members: true, limit: 1000, value: 1, price: 9539530 },
  { id: 50164, name: 'Small crate (classic components)', members: true, limit: 1000, value: 1, price: 3149600 },
  { id: 50165, name: 'Large crate (classic components)', members: true, limit: 1000, value: 1, price: 31995500 },
  { id: 50166, name: 'Small crate (timeworn components)', members: true, limit: 1000, value: 1, price: 347533 },
  { id: 50167, name: 'Large crate (timeworn components)', members: true, limit: 1000, value: 1, price: 1615950 },
  { id: 50168, name: 'Small crate (vintage components)', members: true, limit: 1000, value: 1, price: 800377 },
  { id: 50169, name: 'Large crate (vintage components)', members: true, limit: 1000, value: 1, price: 4114052 },
  { id: 50041, name: 'Padded parts', members: true, limit: 20000, value: 1, price: 1900 },
  { id: 50042, name: 'Protective components', members: true, limit: 20000, value: 1, price: 2000 },
  { id: 51001, name: 'Base parts', members: false, limit: 20000, value: 1, price: 1300 },
  { id: 51002, name: 'Blade parts', members: false, limit: 20000, value: 1, price: 1450 },
  { id: 51003, name: 'Spiked parts', members: false, limit: 20000, value: 1, price: 1600 },
  { id: 51004, name: 'Precise components', members: false, limit: 20000, value: 1, price: 2100 },
  { id: 51005, name: 'Light components', members: false, limit: 20000, value: 1, price: 3000 },
  { id: 51006, name: 'Cover parts', members: false, limit: 20000, value: 1, price: 1700 },
  { id: 51007, name: 'Magic parts', members: false, limit: 20000, value: 1, price: 1800 },
  { id: 51008, name: 'Deflecting parts', members: false, limit: 20000, value: 1, price: 1900 },
  { id: 51009, name: 'Powerful components', members: false, limit: 20000, value: 1, price: 2500 },
  { id: 51101, name: 'Third Age iron', members: true, limit: 5000, value: 1, price: 3311 },
  { id: 51102, name: 'Zarosian insignia', members: true, limit: 5000, value: 1, price: 3453 },
  { id: 51103, name: 'Ancient vis', members: true, limit: 5000, value: 1, price: 2114 },
  { id: 51104, name: 'Samite silk', members: true, limit: 5000, value: 1, price: 2568 },
  { id: 51105, name: 'Death rune', members: false, limit: 12000, value: 1, price: 97 }
];

// The harvested archaeology store for the fixture collections. Restoration
// XP and the archaeology level are the artefacts' own wiki rows; the stored
// materials are their real restore recipes, with unit prices solved so each
// artefact's materials cost equals the wiki's recorded Materials cost
// (Venator dagger: 8 Third Age iron at 3,311 and 16 Zarosian insignia at
// 3,453 = 81,736; Praetorian hood: 36 Ancient vis at 2,114, 48 Samite silk
// at 2,568, 40 Zarosian insignia at 3,453 and 30 Death runes at 97 =
// 340,398).
const FIXTURE_ARTEFACTS = [
  { page_name: 'Venator dagger', item_id: 91011, chronotes: 392, level: 5, experience: 305.1 },
  { page_name: 'Praetorian hood', item_id: 91012, chronotes: 1096, level: 114, experience: 36666.7 },
  { page_name: 'Fixture Unpriced artefact', item_id: 91013, chronotes: 50, level: 10, experience: 1000 },
  { page_name: 'Fixture Unprofiled artefact', item_id: 91014, chronotes: 60, level: 20, experience: 2000 },
  // No item id anywhere in the store: the profile must resolve through the
  // page name, whose stored spelling differs in case.
  { page_name: 'Fixture Casename artefact', item_id: null, chronotes: 70, level: 10, experience: 1500 }
];

// artefact page name -> [material, item id, quantity]
const FIXTURE_MATERIALS = {
  'Venator dagger': [
    ['Third Age iron', 51101, 8],
    ['Zarosian insignia', 51102, 16]
  ],
  'Praetorian hood': [
    ['Ancient vis', 51103, 36],
    ['Samite silk', 51104, 48],
    ['Zarosian insignia', 51102, 40],
    ['Death rune', 51105, 30],
    // The artefact's own damaged input, priced nowhere: the route must
    // exclude it from the materials cost, its price view and prices_known.
    ['Praetorian hood (damaged)', null, 1]
  ],
  'Fixture Unpriced artefact': [
    ['Death rune', 51105, 10],
    ['Ghost ink', null, 5] // priced nowhere: the artefact's gp figures answer null
  ],
  'Fixture Unprofiled artefact': [['Death rune', 51105, 1]],
  'Fixture Casename artefact': [['Death rune', 51105, 2]]
};

// The disassembly profiles: the two real artefact bucket rows (the wiki's
// recorded json column, verbatim) and a fixture profile for the unpriced
// artefact. The 'Fixture Unprofiled artefact' deliberately has none.
const VENATOR_RAW = {
  totalweight: 100,
  junk: [94.5, 93.555, 91.665, 89.775, 87.885, 85.995, 83.16, 81.27, 78.435, 75.6],
  mat_quantity: 6,
  special: {
    'Historic components': { chance: 80, quantity: 20 },
    'Timeworn components': { chance: 1, quantity: 1 },
    'Classic components': { chance: 18, quantity: 5 },
    'Vintage components': { chance: 1, quantity: 1 }
  },
  xp: '1.5',
  calcvalue: 81736,
  base_cost_method: 'recipe',
  calccomp: 1,
  materials: { 'Precise components': 3, 'Spiked parts': 30, 'Light components': 2, 'Base parts': 35, 'Blade parts': 30 },
  category: 'dagger 6',
  mastermod: 0.9894736842105263,
  level: 5,
  item_quantity: 1,
  name: 'Venator dagger'
};

const PRAETORIAN_RAW = {
  totalweight: 100,
  junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  mat_quantity: 24,
  special: {
    'Timeworn components': { chance: 50, quantity: 8 },
    'Vintage components': { chance: 50, quantity: 8 }
  },
  xp: '34.2',
  calcvalue: 340398,
  base_cost_method: 'recipe',
  calccomp: 1,
  materials: {
    'Cover parts': 35,
    'Magic parts': 30,
    'Deflecting parts': 30,
    'Powerful components': 3,
    'Protective components': 2
  },
  category: 'magic 24',
  mastermod: 0.9894736842105263,
  level: 114,
  item_quantity: 1,
  name: 'Praetorian hood'
};

const UNPRICED_RAW = {
  totalweight: 100,
  junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  mat_quantity: 2,
  special: { 'Historic components': { chance: 80, quantity: 20 } },
  xp: '2.0',
  materials: { 'Base parts': 100 },
  category: 'default',
  mastermod: 1,
  level: 10,
  item_quantity: 1,
  name: 'Fixture Unpriced artefact'
};

// The stored spelling differs from the artefact's page name in case, and
// carries no item id: only the case-insensitive page-name fallback can
// resolve it.
const CASENAME_RAW = {
  totalweight: 100,
  junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  mat_quantity: 2,
  special: { 'Historic components': { chance: 80, quantity: 20 } },
  xp: '2.0',
  materials: { 'Base parts': 100 },
  category: 'default',
  mastermod: 1,
  level: 10,
  item_quantity: 1,
  name: 'FIXTURE CASENAME ARTEFACT'
};

const DISASSEMBLY_PROFILES = [
  {
    name: 'Venator dagger',
    level: 5,
    category: 'dagger 6',
    normal_materials: ['Base parts', 'Blade parts', 'Spiked parts', 'Precise components', 'Light components'],
    special_materials: ['Historic components', 'Classic components', 'Timeworn components', 'Vintage components'],
    augmented: 0,
    required_quantity: 1,
    normal_material_quantity: 6,
    item_id: 91011,
    profile_key: 'venator-dagger',
    raw: VENATOR_RAW
  },
  {
    name: 'Praetorian hood',
    level: 114,
    category: 'magic 24',
    normal_materials: ['Cover parts', 'Deflecting parts', 'Magic parts', 'Powerful components', 'Protective components'],
    special_materials: ['Timeworn components', 'Vintage components'],
    augmented: 0,
    required_quantity: 1,
    normal_material_quantity: 24,
    item_id: 91012,
    profile_key: 'praetorian-hood',
    raw: PRAETORIAN_RAW
  },
  {
    name: 'Fixture Unpriced artefact',
    level: 10,
    category: 'default',
    normal_materials: ['Base parts'],
    special_materials: ['Historic components'],
    augmented: 0,
    required_quantity: 1,
    normal_material_quantity: 2,
    item_id: 91013,
    profile_key: 'unpriced-artefact',
    raw: UNPRICED_RAW
  },
  {
    name: 'FIXTURE CASENAME ARTEFACT',
    level: 10,
    category: 'default',
    normal_materials: ['Base parts'],
    special_materials: ['Historic components'],
    augmented: 0,
    required_quantity: 1,
    normal_material_quantity: 2,
    item_id: null,
    profile_key: 'casename-artefact',
    raw: CASENAME_RAW
  }
];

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

function seedFixture() {
  addCollection({
    page_name: 'Fixture Disassembly',
    name: 'Fixture Disassembly',
    level: 5,
    chronotes: 2108
  });
  addCollection({
    page_name: 'Fixture Disassembly Unpriced',
    name: 'Fixture Disassembly Unpriced',
    level: 10,
    chronotes: 100
  });
  addCollection({
    page_name: 'Fixture Disassembly ByName',
    name: 'Fixture Disassembly ByName',
    level: 10,
    chronotes: 50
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
    for (const [name, itemId, quantity] of FIXTURE_MATERIALS[artefact.page_name] || []) {
      materialStmt.run(artefact.page_name, name, itemId, quantity);
    }
  }

  const membershipStmt = db.prepare(
    `INSERT INTO archaeology_collection_artefacts
       (collection_page_name, artefact_page_name, position, item_id)
     VALUES (?, ?, ?, ?)`
  );
  ['Venator dagger', 'Praetorian hood', 'Fixture Unprofiled artefact'].forEach((name, index) => {
    const artefact = FIXTURE_ARTEFACTS.find((a) => a.page_name === name);
    membershipStmt.run('Fixture Disassembly', name, index + 1, artefact.item_id);
  });
  membershipStmt.run('Fixture Disassembly Unpriced', 'Fixture Unpriced artefact', 1, 91013);
  membershipStmt.run('Fixture Disassembly ByName', 'Fixture Casename artefact', 1, null);

  const profileStmt = db.prepare(
    `INSERT INTO disassembly_items
       (name, level, category, normal_materials, special_materials, augmented,
        required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
     VALUES (@name, @level, @category, @normal_materials, @special_materials, @augmented,
        @required_quantity, @normal_material_quantity, @item_id, @raw_json, @profile_key)`
  );
  for (const row of DISASSEMBLY_PROFILES) {
    profileStmt.run({
      ...row,
      normal_materials: JSON.stringify(row.normal_materials),
      special_materials: JSON.stringify(row.special_materials),
      raw_json: JSON.stringify(row.raw)
    });
  }
}

function calc(query = {}) {
  return request(app).get('/api/calculators/archaeology/disassembly').query(query);
}

function venatorArtefact(body) {
  return body.collections[0].artefacts.find((a) => a.name === 'Venator dagger');
}

function praetorianArtefact(body) {
  return body.collections[0].artefacts.find((a) => a.name === 'Praetorian hood');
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
      ' DELETE FROM archaeology_artefacts; DELETE FROM archaeology_artefact_materials;' +
      ' DELETE FROM disassembly_items;'
  );
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GET /api/calculators/archaeology/disassembly with an empty store', () => {
  it('answers an empty ranked list with a pointer to the harvest, starting none', async () => {
    const harvestSpy = jest.spyOn(archaeologyHarvest, 'runArchaeologyHarvest');
    const disassemblySpy = jest.spyOn(disassemblyHarvest, 'runDisassemblyHarvest');
    const res = await calc().expect(200);
    expect(res.body.collections).toEqual([]);
    expect(res.body.count).toBe(0);
    expect(res.body.prices_known).toBe(false);
    expect(res.body.ranked_by).toBe('profit_per_artefact');
    expect(res.body.note).toContain('store is empty');
    expect(res.body.note).toContain('POST /api/archaeology/harvest');
    expect(res.body.wiki.page).toBe('Calculator:Archaeology/Disassembly profit');
    expect(harvestSpy).not.toHaveBeenCalled();
    expect(disassemblySpy).not.toHaveBeenCalled();
  });
});

describe('GET /api/calculators/archaeology/disassembly over the recorded fixture', () => {
  beforeEach(() => {
    seedFixture();
  });

  it('reproduces the wiki calculator\'s ancient-component yield for both artefacts', async () => {
    const res = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    const venator = venatorArtefact(res.body);
    // The "Disassembly valuation" band text for levels 1-70 (revision
    // 37207467): 80% 20 Historic, 18% 5 Classic, 1% 1 Timeworn, 1% 1
    // Vintage - the real bucket row's own special definition, in stored
    // order.
    expect(venator.special_components.map((c) => c.name)).toEqual([
      'Historic components',
      'Timeworn components',
      'Classic components',
      'Vintage components'
    ]);
    expect(venator.special_components[0]).toMatchObject({
      chance: { numerator: 80, denominator: 100 },
      quantity: 20
    });
    expect(venator.special_components[0].expected_per_artefact).toBeCloseTo(16, 12);
    expect(venator.special_components[1]).toMatchObject({
      chance: { numerator: 1, denominator: 100 },
      quantity: 1
    });
    expect(venator.special_components[1].expected_per_artefact).toBeCloseTo(0.01, 12);
    expect(venator.special_components[2]).toMatchObject({
      chance: { numerator: 18, denominator: 100 },
      quantity: 5
    });
    expect(venator.special_components[2].expected_per_artefact).toBeCloseTo(0.9, 12);
    expect(venator.special_components[3]).toMatchObject({
      chance: { numerator: 1, denominator: 100 },
      quantity: 1
    });
    expect(venator.special_components[3].expected_per_artefact).toBeCloseTo(0.01, 12);

    const hood = praetorianArtefact(res.body);
    // The 111-120 band: 50% 8 Timeworn, 50% 8 Vintage.
    expect(hood.special_components.map((c) => c.name)).toEqual([
      'Timeworn components',
      'Vintage components'
    ]);
    expect(hood.special_components[0]).toMatchObject({
      chance: { numerator: 50, denominator: 100 },
      quantity: 8
    });
    expect(hood.special_components[0].expected_per_artefact).toBeCloseTo(4, 12);
  });

  it('reproduces the wiki calculator\'s three recorded disassembly values for the Venator dagger', async () => {
    const res = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    const venator = venatorArtefact(res.body);
    // Revision 37207467's row: components 181,900 | small crates 173,623 |
    // large crates 180,287 - and the profit basis (the better crate per
    // component) rounds to 180,314. The components-value column prices each
    // component at the wiki's own curated material price (RS:Material
    // prices), which this route does not serve - the crate bases are its
    // "Selling small/large crates" columns and the profit basis.
    expect(venator.ancient_components_value.small_crates.value).toBe(173623);
    expect(venator.ancient_components_value.large_crates.value).toBe(180287);
    expect(venator.ancient_components_value.best.value).toBe(180314);
    // The winning bases: Historic and Classic sell better as large crates,
    // Timeworn as small crates, Vintage as large.
    expect(venator.special_components.map((c) => c.price.basis)).toEqual([
      'large crate',
      'small crate',
      'large crate',
      'large crate'
    ]);
  });

  it('reproduces the recorded materials cost, wiki-stated cost, profit and profit/XP', async () => {
    const res = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    const venator = venatorArtefact(res.body);
    // The recorded row: materials 81,736 | profit (best price) 98,578 |
    // profit/XP 323.11, with the profile's own recipe cost (the bucket's
    // calcvalue) stating the same materials figure.
    expect(venator.materials_cost.value).toBe(81736);
    expect(venator.wiki_stated_materials_cost).toEqual({ value: 81736, kind: 'wiki-stated' });
    expect(venator.wiki_basis_profit_per_artefact.value).toBe(98578);
    expect(venator.profit_per_xp.value).toBe(323.11);
    expect(venator.xp_per_artefact).toEqual({ value: 305.1, kind: 'wiki-stated' });

    const hood = praetorianArtefact(res.body);
    // The recorded row: materials 340,398 | profit 525,237 | profit/XP 14.33.
    expect(hood.materials_cost.value).toBe(340398);
    expect(hood.wiki_stated_materials_cost).toEqual({ value: 340398, kind: 'wiki-stated' });
    expect(hood.wiki_basis_profit_per_artefact.value).toBe(525237);
    expect(hood.profit_per_xp.value).toBe(14.33);
    // The band values behind the recorded profits: best 865,635, small
    // 839,128, large 854,720.
    expect(hood.ancient_components_value.best.value).toBe(865635);
    expect(hood.ancient_components_value.small_crates.value).toBe(839128);
    expect(hood.ancient_components_value.large_crates.value).toBe(854720);
  });

  it('prices the normal Invention components through the chance table (and carries the master modifier)', async () => {
    const res = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    const venator = venatorArtefact(res.body);
    // The profile's category is the bucket's compound "dagger 6": its base
    // category "dagger" answers from the shipped chance table (35/30/30/3/2
    // over 100), junk 94.5 at Invention 1 (no junk-reduction research), 6
    // material rolls per disassembly. The wiki's own profit figure leaves
    // these out; the route serves them beside it.
    expect(venator.disassembly_profile).toEqual({
      category: 'dagger 6',
      invention_level: { value: 5, kind: 'wiki-stated' },
      augmented: false,
      rolls: 6,
      junk: 94.5,
      master_modifier: 0.9894736842105263
    });
    const base = venator.normal_components.find((c) => c.name === 'Base parts');
    expect(base.chance).toBeCloseTo(0.35, 12);
    expect(base.junk).toBe(94.5);
    expect(base.rolls).toBe(6);
    expect(base.expected_per_artefact).toBeCloseTo((1 - 0.945) * 0.35 * 6, 12);
    // Base is a common material: the master disassembler's modifier scales
    // it down; Precise is uncommon and takes the +20% instead.
    expect(base.master_modifier).toBeCloseTo(94 / 95, 12);
    expect(base.master_modified_chance).toBeCloseTo(0.35 * (94 / 95), 12);
    const precise = venator.normal_components.find((c) => c.name === 'Precise components');
    expect(precise.chance).toBeCloseTo(0.03, 12);
    expect(precise.master_modified_chance).toBeCloseTo(0.03 * 1.2, 12);
    expect(precise.expected_per_artefact).toBeCloseTo((1 - 0.945) * 0.03 * 6, 12);
    // The normal components' value: expected x price, summed.
    expect(venator.normal_components_value.value).toBeCloseTo(492.69, 6);
    // components_value = the ancient best + the normal components' value.
    expect(venator.components_value.value).toBeCloseTo(180314 + 492.69, 6);
    expect(venator.profit_per_artefact.value).toBeCloseTo(180314 + 492.69 - 81736, 6);
  });

  it('resolves a compound category not in the chance table through the profile\'s own weights', async () => {
    const res = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    const hood = praetorianArtefact(res.body);
    // The trailing-digit base of "magic 24" is "magic", which is no row in
    // the shipped table (its weights sit under "magic armour", a name the
    // base-name rule cannot reach), so the profile's own stored weights
    // answer: 35/30/30/3/2 over 100 - the same numbers, with the row's own
    // master modifier.
    const cover = hood.normal_components.find((c) => c.name === 'Cover parts');
    expect(cover.chance).toBeCloseTo(0.35, 12);
    expect(cover.junk).toBe(0); // artefact rows carry an all-zero junk table
    expect(cover.rolls).toBe(24);
    expect(cover.expected_per_artefact).toBeCloseTo(0.35 * 24, 12);
    const powerful = hood.normal_components.find((c) => c.name === 'Powerful components');
    expect(powerful.chance).toBeCloseTo(0.03, 12);
    expect(powerful.master_modified_chance).toBeCloseTo(0.03 * 1.2, 12);
    expect(hood.normal_components_value.value).toBeCloseTo(43680, 6);
    expect(hood.components_value.value).toBe(865635 + 43680);
    expect(hood.profit_per_artefact.value).toBe(865635 + 43680 - 340398);
  });

  it('selects the junk tier from the player\'s Invention level', async () => {
    const res = await calc({ collection: 'Fixture Disassembly', invention_level: '105' }).expect(200);
    expect(res.body.invention_level).toBe(105);
    const venator = venatorArtefact(res.body);
    expect(venator.disassembly_profile.junk).toBe(75.6); // the 9th research tier
    const base = venator.normal_components.find((c) => c.name === 'Base parts');
    expect(base.expected_per_artefact).toBeCloseTo((1 - 0.756) * 0.35 * 6, 12);
    // The ancient components are unaffected (guaranteed): the recorded
    // profit stands.
    expect(venator.wiki_basis_profit_per_artefact.value).toBe(98578);

    const junk = await calc({ collection: 'Fixture Disassembly', invention_level: '121' });
    expect(junk.status).toBe(400);
    expect(junk.body.error.message).toBe('invention_level must be at most 120');
  });

  it('answers profit per hour at the artefacts-per-hour assumption and null without it', async () => {
    // The route rounds each artefact's profit to two decimals, means the
    // rounded values, and multiplies the unrounded mean by the rate; mirror
    // that arithmetic exactly.
    const venatorProfit = Math.round((180314 + 492.69 - 81736) * 100) / 100;
    const rawMean = (venatorProfit + 568917) / 2;
    const withRate = await calc({ collection: 'Fixture Disassembly', artefacts_per_hour: '25' }).expect(200);
    const row = withRate.body.collections[0];
    expect(withRate.body.artefacts_per_hour).toBe(25);
    expect(row.profit_per_artefact.value).toBe(Math.round(rawMean * 100) / 100);
    expect(row.profit_per_hour.kind).toBe('live-computed (assumed artefacts per hour)');
    expect(row.profit_per_hour.artefacts_per_hour).toBe(25);
    expect(row.profit_per_hour.value).toBe(Math.round(rawMean * 25 * 100) / 100);

    const withoutRate = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    expect(withoutRate.body.artefacts_per_hour).toBeNull();
    expect(withoutRate.body.collections[0].profit_per_hour).toBeNull();
  });

  it('resolves a profile through the page name, case-insensitively, when the artefact has no item id', async () => {
    // 'Fixture Casename artefact' carries no item id and the store's row is
    // spelled 'FIXTURE CASENAME ARTEFACT': only the case-insensitive
    // page-name fallback can resolve it.
    const res = await calc({ collection: 'Fixture Disassembly ByName' }).expect(200);
    const row = res.body.collections[0];
    expect(row.disassemblable_artefacts).toBe(1);
    const artefact = row.artefacts[0];
    expect(artefact.name).toBe('Fixture Casename artefact');
    expect(artefact.excluded_reason).toBeUndefined();
    expect(artefact.disassembly_profile.category).toBe('default');
    // Fully priced: the ancient band (16 Historic at the large crate), the
    // normal component (chance 1 from the profile's own weights, 2 rolls)
    // and the stored materials.
    expect(artefact.prices_known).toBe(true);
    expect(artefact.unpriced).toEqual([]);
    expect(artefact.ancient_components_value.best.value).toBe(149528);
    expect(artefact.normal_components[0].expected_per_artefact).toBeCloseTo(2, 12);
    expect(artefact.components_value.value).toBe(149528 + 2 * 1300);
    expect(artefact.materials_cost.value).toBe(2 * 97);
    expect(artefact.profit_per_artefact.value).toBe(149528 + 2 * 1300 - 2 * 97);
    // Its own age meta: the catalogue snapshot, not an unknown.
    expect(artefact.materials_cost.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
    expect(row.profit_per_artefact.value).toBe(149528 + 2 * 1300 - 2 * 97);
  });

  it('ranks by profit per artefact with nulls last and answers the filter case-insensitively', async () => {
    const res = await calc({ artefacts_per_hour: '10' }).expect(200);
    expect(res.body.ranked_by).toBe('profit_per_artefact');
    expect(res.body.count).toBe(3);
    expect(res.body.collections.map((row) => row.collection.name)).toEqual([
      'Fixture Disassembly',
      'Fixture Disassembly ByName',
      'Fixture Disassembly Unpriced'
    ]);
    expect(res.body.prices_known).toBe(false); // the unpriced collection answers last

    const byPageLower = await calc({ collection: 'fixture disassembly' }).expect(200);
    expect(byPageLower.body.count).toBe(1);
    expect(byPageLower.body.collections[0].collection.page_name).toBe('Fixture Disassembly');
    expect(byPageLower.body.prices_known).toBe(true);
  });

  it('answers 400 for an unknown, empty or repeated collection filter', async () => {
    const unknown = await calc({ collection: 'Nope' }).expect(400);
    expect(unknown.body.error).toMatchObject({ status: 400 });
    expect(unknown.body.error.message).toBe('Unknown collection: Nope');

    const empty = await calc({ collection: '   ' }).expect(400);
    expect(empty.body.error.message).toBe('collection must not be empty');

    const repeated = await calc({ collection: ['A', 'B'] }).expect(400);
    expect(repeated.body.error.message).toBe('collection must be a single value');
  });

  it('answers 400 for a malformed artefacts_per_hour assumption', async () => {
    const junk = await calc({ artefacts_per_hour: 'abc' }).expect(400);
    expect(junk.body.error.message).toBe('artefacts_per_hour must be a positive number');

    const zero = await calc({ artefacts_per_hour: '0' }).expect(400);
    expect(zero.body.error.message).toBe('artefacts_per_hour must be greater than 0 and at most 1000000');

    const negative = await calc({ artefacts_per_hour: '-2' }).expect(400);
    expect(negative.body.error.message).toBe('artefacts_per_hour must be a positive number');
  });

  it('answers null figures with prices_known false for an unpriced material', async () => {
    const res = await calc({ collection: 'Fixture Disassembly Unpriced' }).expect(200);
    const row = res.body.collections[0];
    expect(row.prices_known).toBe(false);
    const artefact = row.artefacts[0];
    expect(artefact.name).toBe('Fixture Unpriced artefact');
    expect(artefact.unpriced).toEqual(['Ghost ink']);
    expect(artefact.prices_known).toBe(false);
    // The affected figures are null, never a folded 0...
    expect(artefact.materials_cost.value).toBeNull();
    expect(artefact.profit_per_artefact.value).toBeNull();
    expect(artefact.wiki_basis_profit_per_artefact.value).toBeNull();
    expect(artefact.wiki_stated_materials_cost).toBeNull();
    // ...while every figure that does not need the missing price stays
    // honest: the ancient components price through their crates, the normal
    // component through its own price.
    expect(artefact.ancient_components_value.best.value).toBe(149528);
    expect(artefact.normal_components[0].expected_per_artefact).toBeCloseTo(1 * 2, 12);
    expect(artefact.components_value.value).toBe(149528 + 2 * 1300);
    expect(row.profit_per_artefact.value).toBeNull();
    expect(row.profit_per_hour).toBeNull(); // no artefacts_per_hour given
    expect(res.body.prices_known).toBe(false);
  });

  it('lists an artefact without a disassembly profile with its reason and excludes it from the mean', async () => {
    const res = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    const row = res.body.collections[0];
    expect(row.disassemblable_artefacts).toBe(2);
    const unprofiled = row.artefacts.find((a) => a.name === 'Fixture Unprofiled artefact');
    expect(unprofiled.excluded_reason).toContain('no disassembly profile');
    expect(unprofiled.profit_per_artefact).toBeUndefined();
    // The mean is the two priced artefacts' only (mirrored rounding).
    const venatorProfit = Math.round((180314 + 492.69 - 81736) * 100) / 100;
    expect(row.profit_per_artefact.value).toBe(
      Math.round(((venatorProfit + 568917) / 2) * 100) / 100
    );
  });

  it('serves an empty disassembly store as per-artefact exclusions, never a harvest', async () => {
    getDatabase().prepare('DELETE FROM disassembly_items').run();
    const harvestSpy = jest.spyOn(archaeologyHarvest, 'runArchaeologyHarvest');
    const disassemblySpy = jest.spyOn(disassemblyHarvest, 'runDisassemblyHarvest');
    const res = await calc().expect(200);
    expect(res.body.count).toBe(3);
    for (const row of res.body.collections) {
      expect(row.profit_per_artefact.value).toBeNull();
      for (const artefact of row.artefacts) {
        expect(artefact.excluded_reason).toContain('no disassembly profile');
      }
    }
    expect(harvestSpy).not.toHaveBeenCalled();
    expect(disassemblySpy).not.toHaveBeenCalled();
  });

  it('starts no harvest and makes no upstream call beyond the price path', async () => {
    const harvestSpy = jest.spyOn(archaeologyHarvest, 'runArchaeologyHarvest');
    const disassemblySpy = jest.spyOn(disassemblyHarvest, 'runDisassemblyHarvest');
    await calc().expect(200);
    await calc({ collection: 'Fixture Disassembly' }).expect(200);
    expect(harvestSpy).not.toHaveBeenCalled();
    expect(disassemblySpy).not.toHaveBeenCalled();
    // The mocked service records exactly the two price-path reads.
    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(2);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(2);
  });

  it('carries the price kind and the catalogue snapshot\'s age on the priced figures', async () => {
    const res = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    const venator = venatorArtefact(res.body);
    expect(venator.components_value.kind).toBe('live-computed');
    expect(venator.components_value.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
    expect(venator.components_value.age_seconds).toBe(300); // the mocked five minutes
    expect(venator.profit_per_artefact.kind).toBe('live-computed');
    // The artefact-level totals age by the stalest instant among the priced
    // inputs that entered them - the snapshot here, not an unknown.
    expect(venator.materials_cost).toEqual({
      value: 81736,
      kind: 'live-computed',
      fetched_at: new Date(CATALOGUE_FETCHED_AT).toISOString(),
      age_seconds: 300
    });
    expect(venator.profit_per_artefact.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
    expect(venator.profit_per_artefact.age_seconds).toBe(300);
    expect(venator.wiki_basis_profit_per_artefact.kind).toBe('live-computed (wiki basis)');
    expect(venator.wiki_basis_profit_per_artefact.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
    expect(venator.wiki_basis_profit_per_artefact.age_seconds).toBe(300);
    // A special component's price is the crate arithmetic itself.
    const historic = venator.special_components[0];
    expect(historic.price.kind).toBe('live-computed (material crate)');
    expect(historic.price.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
    expect(historic.price.value).toBeCloseTo(9345.53, 8);
    expect(venator.crate_pricing.padded_parts).toEqual({
      value: 1900,
      kind: 'dump',
      fetched_at: new Date(CATALOGUE_FETCHED_AT).toISOString(),
      age_seconds: 300
    });
    // The wiki-stated figures carry their kind, no price age.
    expect(venator.xp_per_artefact.kind).toBe('wiki-stated');
    expect(venator.xp_per_artefact.fetched_at).toBeUndefined();
  });

  it('excludes the artefact\'s own damaged input from the materials cost and its price view', async () => {
    const res = await calc({ collection: 'Fixture Disassembly' }).expect(200);
    const hood = praetorianArtefact(res.body);
    // 'Praetorian hood (damaged)' sits among the stored materials, priced
    // nowhere: the module's own exclusion keeps it out of the cost, out of
    // the age's inputs and out of prices_known - so the snapshot instant
    // survives an unpriced stored row.
    expect(hood.materials_cost.value).toBe(340398);
    expect(hood.materials_cost.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
    expect(hood.materials_cost.age_seconds).toBe(300);
    expect(hood.prices_known).toBe(true);
    expect(hood.unpriced).toEqual([]);
    expect(hood.profit_per_artefact.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
  });

  it('states the wiki attribution and what the money-maker assumes and does not cover', async () => {
    const res = await calc().expect(200);
    expect(res.body.wiki).toMatchObject({
      page: 'Calculator:Archaeology/Disassembly profit',
      module: 'Module:Restoration profit',
      accessed: '2026-12-29'
    });
    // The structural no-duplicate shape: the route's source page is a
    // Calculator page, never a money-making guide page, so it shares no wiki
    // page id with a Methods row.
    expect(res.body.not_covered).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Chronotes are not priced here'),
        expect.stringContaining('Only restored artefacts are disassembled'),
        expect.stringContaining('Components value'),
        expect.stringContaining('artefacts-per-hour assumption stands in'),
        expect.stringContaining('Grand Exchange sale tax is not subtracted'),
        // The honest Methods sentence: page identity is not activity
        // identity - the shipped ledger's verified guide prices the same
        // activity for one spot, this route every collection at live prices.
        expect.stringContaining('complements Methods and duplicates no row'),
        expect.stringContaining('Excavating saurthen debris and disassembling artefacts'),
        expect.stringContaining('one hourly figure for one excavation spot')
      ])
    );
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining('excavated, restored'),
        expect.stringContaining("the player's own assumption"),
        expect.stringContaining('guaranteed on disassembly and unaffected by junk'),
        expect.stringContaining('25 Padded parts - 1 Protective components'),
        expect.stringContaining('master disassembler changes the mix')
      ])
    );
  });
});

// --- Traded volume and liquidity (issue #1515) --------------------------------
//
// A collection is judged on its lead output: the item the player sells that
// carries the most value per artefact. Over the fixture's priced collection
// that is the Vintage components' large crate - the Praetorian hood expects 4
// Vintage components (50% x 8), 25 to a crate, at the large crate's base the
// better one - and never a smaller output that happens to trade.

const livePricesMock = require('./livePricesMock');
const liquidity = require('../src/services/liquidity');
const archaeologyDisassembly = require('../src/services/archaeologyDisassembly');

describe('GET /api/calculators/archaeology/disassembly: the lead output’s volume', () => {
  const FETCHED_AT = '2026-12-17T22:01:00.000Z';

  function feedWith(items) {
    const entries = Object.fromEntries(
      Object.entries(items).map(([id, [buyVolume, sellVolume]]) => [
        id,
        { buy: 1, sell: 1, buyVolume, sellVolume }
      ])
    );
    livePricesMock.getAverages.mockImplementation(async (step) => ({
      fetchedAt: FETCHED_AT,
      blockTime: null,
      items: step === '1h' ? entries : {}
    }));
  }

  beforeEach(() => {
    seedFixture();
  });

  it('carries the fields on every collection, over the lead output at the artefact rate', async () => {
    feedWith({ 50169: [120000, 80000] });
    const res = await calc({ artefacts_per_hour: 15 }).expect(200);
    for (const row of res.body.collections) {
      for (const field of ['volume', 'volume_reason', 'volume_item', 'output_per_hour', 'sell_through_minutes', 'liquidity', 'liquidity_reason']) {
        expect(Object.prototype.hasOwnProperty.call(row, field)).toBe(true);
      }
    }
    const priced = res.body.collections.find((row) => row.collection.name === 'Fixture Disassembly');
    expect(priced.volume_item).toEqual({ id: 50169, name: 'Large crate (vintage components)' });
    expect(priced.volume).toEqual({ one_hour: 200000, five_minute: null, fetched_at: FETCHED_AT });
    // The mean Vintage crates per artefact over the collection's two priced
    // artefacts (the Praetorian hood's 4 and the Venator dagger's 0.01, 25
    // to a crate), times the 15 artefacts an hour.
    const size = archaeologyDisassembly.familyFor('vintage').large_crate_size;
    const vintageOf = (name) =>
      res.body.collections[0].artefacts
        .find((a) => a.name === name)
        .special_components.find((c) => c.short_name === 'vintage').expected_per_artefact;
    expect(priced.output_per_hour).toBeCloseTo(((vintageOf('Praetorian hood') + vintageOf('Venator dagger')) / 2 / size) * 15, 6);
    expect(priced.output_per_hour).toBeCloseTo(0.0802 * 15, 6);
    expect(priced.liquidity).toBe('liquid');
    expect(priced.sell_through_minutes).toBe(0); // a fraction of a crate against 200,000 traded
    // With no rate named, the volume alone.
    const unRated = await calc({}).expect(200);
    const unRatedRow = unRated.body.collections.find((row) => row.collection.name === 'Fixture Disassembly');
    expect(unRatedRow.volume.one_hour).toBe(200000);
    expect(unRatedRow.output_per_hour).toBeNull();
    expect(unRatedRow.liquidity).toBeNull();
    expect(unRatedRow.liquidity_reason).toBe(liquidity.LIQUIDITY_REASONS.noRate);
  });

  it('answers thin when the lead output did not trade, though a smaller output did', async () => {
    // Only the Historic components' large crate traded: not the lead.
    feedWith({ 50163: [120000, 80000] });
    const res = await calc({ artefacts_per_hour: 15 }).expect(200);
    const priced = res.body.collections.find((row) => row.collection.name === 'Fixture Disassembly');
    expect(priced.volume).toBeNull();
    expect(priced.volume_reason).toBe(liquidity.VOLUME_REASONS.notTraded);
    expect(priced.liquidity).toBe('thin');
    expect(priced.volume_item).toEqual({ id: 50169, name: 'Large crate (vintage components)' });
    // A collection with no profit figure stays last of all.
    const names = res.body.collections.map((row) => row.collection.name);
    expect(names[names.length - 1]).toBe('Fixture Disassembly Unpriced');
  });
});
