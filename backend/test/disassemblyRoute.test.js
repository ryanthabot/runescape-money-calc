const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// The catalogue the route joins prices from. Black dagger is priced at the
// wiki's own sample (240 gp); the relic is catalogued but priced nowhere.
const CATALOGUE = [
  { id: 1217, name: 'Black dagger', price: 240, value: 240, members: false, limit: 100 },
  { id: 4151, name: 'Augmented Armadyl godsword', price: 1000, value: 1000, members: true, limit: 2 },
  { id: 555, name: 'Air rune', price: 4, value: 4, members: false, limit: 12000 },
  { id: 900, name: 'Unpriced relic', price: null, value: null, members: true, limit: null }
];

// Live-shaped junk array for Black dagger (item level 25): base chance plus
// the nine junk-reduction research tiers.
const BLACK_DAGGER_JUNK = [72.5, 71.775, 70.325, 68.875, 67.425, 65.975, 63.8, 62.35, 60.175, 58];

const BLACK_DAGGER = {
  name: 'Black dagger', level: 25, category: 'dagger',
  normal_materials: ['Base parts', 'Blade parts', 'Spiked parts', 'Precise components', 'Light components'],
  special_materials: ['Knightly components'],
  augmented: 0, required_quantity: 1, normal_material_quantity: 8, item_id: 1217,
  profile_key: 'black-dagger',
  raw: {
    totalweight: 100, mat_quantity: 8,
    special: { 'Knightly components': { chance: 100, quantity: 1 } },
    xp: '7.5', base_cost_method: 'gemw',
    junk: BLACK_DAGGER_JUNK,
    materials: { 'Precise components': 3, 'Spiked parts': 30, 'Light components': 2, 'Base parts': 35, 'Blade parts': 30 },
    category: 'dagger', mastermod: 0.9894736842105263, level: 25, item_quantity: 1
  }
};

const AUGMENTED_GODSWORD = {
  name: 'Augmented Armadyl godsword', level: 75, category: '2h sword',
  normal_materials: ['Base parts', 'Blade parts', 'Cover parts', 'Deflecting parts'],
  special_materials: null,
  augmented: 1, required_quantity: 1, normal_material_quantity: 8, item_id: 4151,
  profile_key: 'agodsword',
  raw: {
    totalweight: 100, mat_quantity: 8, xp: '21.0',
    junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    materials: { 'Blade parts': 30, 'Base parts': 35, 'Cover parts': 5, 'Deflecting parts': 30 },
    category: '2h sword', level: 75, item_quantity: 1, version: 'agodsword'
  }
};

const UNPRICED_RELIC = {
  name: 'Unpriced relic', level: 1, category: 'default',
  normal_materials: ['Base parts'], special_materials: null,
  augmented: 0, required_quantity: 1, normal_material_quantity: 2, item_id: 900,
  profile_key: 'unpriced-relic',
  raw: {
    mat_quantity: 2,
    junk: [98.9, 97.911, 95.933, 93.955, 91.977, 89.999, 87.032, 85.054, 82.087, 79.12],
    materials: { 'Base parts': 35, 'Blade parts': 65 },
    category: 'default', mastermod: 0.997979797979798, level: 1, item_quantity: 1
  }
};

let insert;

beforeEach(() => {
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  // The disassembly route joins through the shared catalogue index; keep the
  // index stub in step with the catalogue this suite answers.
  weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(CATALOGUE));
  const db = getDatabase();
  db.exec('DELETE FROM disassembly_items');
  insert = db.prepare(`INSERT INTO disassembly_items
    (name, level, category, normal_materials, special_materials, augmented,
     required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
    VALUES (@name, @level, @category, @normal_materials, @special_materials, @augmented,
     @required_quantity, @normal_material_quantity, @item_id, @raw_json, @profile_key)`);
  for (const row of [BLACK_DAGGER, AUGMENTED_GODSWORD, UNPRICED_RELIC]) {
    insert.run({
      ...row,
      normal_materials: JSON.stringify(row.normal_materials),
      special_materials: row.special_materials ? JSON.stringify(row.special_materials) : null,
      raw_json: JSON.stringify(row.raw)
    });
  }
});

function get(query) {
  return request(app).get('/api/calculators/disassembly').query(query);
}

function byName(body, name) {
  return body.results.find((r) => r.item.name === name);
}

describe('GET /api/calculators/disassembly', () => {
  it('reproduces the wiki calculator\'s base numbers by default', async () => {
    const res = await get({ component: 'Base parts' }).expect(200);
    expect(res.body.invention_level).toBe(1);
    const dagger = byName(res.body, 'Black dagger');
    expect(dagger.junk).toBe(72.5);
    expect(dagger.expected_materials_per_disassembly).toBeCloseTo(0.77, 12);
    expect(dagger.cost_per_material).toBeCloseTo(311.68831168831167, 8);
    expect(dagger.materials_per_hour).toBeCloseTo(2310, 10);
    expect(dagger.price.value).toBe(240);
    expect(dagger.prices_known).toBe(true);
  });

  it('selects the row\'s junk tier from the player\'s Invention level', async () => {
    const at34 = byName((await get({ component: 'Base parts', invention_level: '34' }).expect(200)).body, 'Black dagger');
    expect(at34.junk).toBe(71.775);

    const at99 = await get({ component: 'Base parts', invention_level: '99' }).expect(200);
    expect(at99.body.invention_level).toBe(99);
    const dagger = byName(at99.body, 'Black dagger');
    expect(dagger.junk).toBe(60.175);
    expect(dagger.expected_materials_per_disassembly).toBeCloseTo((1 - 0.60175) * 0.35 * 8, 12);
    expect(dagger.cost_per_material).toBeCloseTo(240 / ((1 - 0.60175) * 0.35 * 8), 8);

    const at105 = byName((await get({ component: 'Base parts', invention_level: '105' }).expect(200)).body, 'Black dagger');
    expect(at105.junk).toBe(58);
  });

  it('ranks by cost per material ascending with unknowns last', async () => {
    const res = await get({ component: 'Base parts' }).expect(200);
    expect(res.body.results.map((r) => r.item.name)).toEqual([
      'Augmented Armadyl godsword', 'Black dagger', 'Unpriced relic'
    ]);
    expect(res.body.count).toBe(3);
    expect(res.body.prices_known).toBe(false);
  });

  it('answers null figures and prices_known false for an unknown price', async () => {
    const res = await get({ component: 'Base parts' }).expect(200);
    const relic = byName(res.body, 'Unpriced relic');
    expect(relic.price.value).toBeNull();
    expect(relic.cost_per_material).toBeNull();
    expect(relic.materials_per_hour).toBeNull();
    expect(relic.prices_known).toBe(false);
    // Never a folded-in 0.
    expect(relic.cost_per_material).not.toBe(0);
  });

  it('applies the augmented x4 rule, junk 0 and reports the flag', async () => {
    const res = await get({ component: 'Base parts' }).expect(200);
    const sword = byName(res.body, 'Augmented Armadyl godsword');
    expect(sword.profile.augmented).toBe(true);
    expect(sword.junk).toBe(0);
    expect(sword.quantity).toBe(32);
    expect(sword.expected_materials_per_disassembly).toBeCloseTo(11.2, 12);
    expect(sword.cost_per_material).toBeCloseTo(1000 / 11.2, 8);
  });

  it('computes special materials from the bucket object', async () => {
    const res = await get({ component: 'Knightly components' }).expect(200);
    expect(res.body.count).toBe(1);
    const dagger = byName(res.body, 'Black dagger');
    expect(dagger.kind).toBe('special');
    expect(dagger.special_chance).toEqual({ numerator: 100, denominator: 100 });
    expect(dagger.quantity).toBe(1);
    expect(dagger.expected_materials_per_disassembly).toBe(1);
    expect(dagger.cost_per_material).toBe(240);
    expect(dagger.materials_per_hour).toBe(3000);
    expect(dagger.prices_known).toBe(true);
  });

  it('answers 400 for an unknown component', async () => {
    const res = await get({ component: 'Not a component' }).expect(400);
    expect(res.body.error.message).toMatch(/Not a component/);
  });

  it('answers 400 for a missing component', async () => {
    const res = await get({}).expect(400);
    expect(res.body.error.message).toBe('component is required');
    await get({ component: '   ' }).expect(400);
  });

  it('answers 400 for an out-of-range or junk level through the shared parser', async () => {
    const junk = await get({ component: 'Base parts', invention_level: 'abc' }).expect(400);
    expect(junk.body.error.message).toBe('invention_level must be a whole number');
    const zero = await get({ component: 'Base parts', invention_level: '0' }).expect(400);
    expect(zero.body.error.message).toBe('invention_level must be at least 1');
    const tooHigh = await get({ component: 'Base parts', invention_level: '121' }).expect(400);
    expect(tooHigh.body.error.message).toBe('invention_level must be at most 120');
    const float = await get({ component: 'Base parts', invention_level: '1.5' }).expect(400);
    expect(float.body.error.message).toBe('invention_level must be a whole number');
  });
});
