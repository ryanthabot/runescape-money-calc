const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const disassemblyHarvest = require('../src/services/disassemblyHarvest');
const { getDatabase } = require('../src/models/database');

// Catalogue rows for the name -> item id join. "Mystery goo" is deliberately
// absent: an unresolved item is still stored, with a null id.
const CATALOGUE = [
  { id: 555, name: 'Air rune' },
  { id: 6571, name: 'Onyx amulet' },
  { id: 8844, name: 'Warpriest of Saradomin boots' },
  { id: 31396, name: 'Black dagger' },
  { id: 2, name: 'Manual' },
  { id: 31201, name: 'Charge pack' }
];

// Mirrors the live disassembly shape (2026-12-20): `json` is a JSON STRING,
// repeated fields are arrays, augmented serializes true as '' and omits the
// key when false, and the wiki's own mastermod sits inside json.
const AIR_RUNE = {
  name: 'Air rune',
  category: 'runes',
  level: 1,
  normal_materials: ['Magic parts', 'Crafted parts', 'Powerful components'],
  augmented: '',
  estimated_cost_per: 1,
  required_quantity: 50,
  normal_material_quantity: 8,
  json: JSON.stringify({
    totalweight: 100,
    mat_quantity: 8,
    xp: '0.1',
    junk: [98.9, 97.911, 95.933, 93.955, 91.977, 89.999, 87.032, 85.054, 82.087, 79.12],
    materials: { 'Crafted parts': 13, 'Magic parts': 85, 'Powerful components': 2 },
    category: 'runes',
    mastermod: 0.9959183673469387,
    level: 1,
    item_quantity: 5
  })
};

const BLACK_DAGGER = {
  // Lowercase name: the catalogue join normalizes casing/whitespace.
  name: 'black dagger',
  category: 'dagger',
  level: 25,
  normal_materials: ['Base parts', 'Blade parts', 'Spiked parts', 'Precise components', 'Light components'],
  special_materials: ['Knightly components'],
  normal_material_quantity: 8,
  required_quantity: 1,
  json: JSON.stringify({
    totalweight: 100,
    mat_quantity: 8,
    special: { 'Knightly components': { chance: 100, quantity: 1 } },
    xp: '7.5',
    junk: [72.5, 71.775, 70.325, 68.875, 67.425, 65.975, 63.8, 62.35, 60.175, 58],
    materials: { 'Precise components': 3, 'Spiked parts': 30, 'Light components': 2, 'Base parts': 35, 'Blade parts': 30 },
    category: 'dagger',
    mastermod: 0.9894736842105263,
    level: 25,
    item_quantity: 1
  })
};

// One wiki page, two profiles at the same level (the live Onyx amulet rows):
// jewellery and unstrung jewellery, differing in json and category.
const ONYX_AMULET_JEWELLERY = {
  name: 'Onyx amulet',
  category: 'jewellery',
  level: 90,
  normal_materials: ['Delicate parts', 'Connector parts', 'Smooth parts', 'Precious components', 'Enhancing components'],
  normal_material_quantity: 5,
  required_quantity: 1,
  estimated_cost_per: 1,
  json: JSON.stringify({
    totalweight: 100, mat_quantity: 5, xp: '27.0', base_cost_method: 'gemw',
    junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    materials: { 'Enhancing components': 2, 'Smooth parts': 30, 'Connector parts': 30, 'Precious components': 3, 'Delicate parts': 35 },
    category: 'jewellery', mastermod: 0.9894736842105263, level: 90, item_quantity: 1
  })
};

const ONYX_AMULET_UNSTRUNG = {
  name: 'Onyx amulet',
  category: 'unstrung jewellery',
  level: 90,
  normal_materials: ['Delicate parts', 'Connector parts', 'Smooth parts', 'Precious components', 'Enhancing components'],
  normal_material_quantity: 2,
  required_quantity: 1,
  estimated_cost_per: 1,
  json: JSON.stringify({
    totalweight: 100, mat_quantity: 2, junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], xp: '27.0',
    calcvalue: 1075736, base_cost_method: 'recipe', calccomp: 1,
    materials: { 'Enhancing components': 2, 'Smooth parts': 30, 'Connector parts': 30, 'Precious components': 3, 'Delicate parts': 35 },
    category: 'unstrung jewellery', mastermod: 0.9894736842105263, level: 90, item_quantity: 1
  })
};

// The bucket repeats byte-identical rows (Clue scroll (CS Week) appeared 29
// times): the store must collapse them to one row.
const MANUAL_ROW = {
  name: 'Manual',
  category: 'default',
  level: 1,
  normal_materials: ['Simple parts', 'Variable components'],
  required_quantity: 1,
  normal_material_quantity: 1,
  json: JSON.stringify({
    totalweight: 100, mat_quantity: 1, xp: '0.1',
    junk: [98.9, 97.911, 95.933, 93.955, 91.977, 89.999, 87.032, 85.054, 82.087, 79.12],
    materials: { 'Simple parts': 99, 'Variable components': 1 },
    category: 'default', mastermod: 0.997979797979798, level: 1, item_quantity: 1
  })
};

// An augmented item: augmented serializes true as ''.
const AUGMENTED_GODSWORD = {
  name: 'Augmented Armadyl godsword',
  category: '2h sword',
  level: 75,
  augmented: '',
  normal_materials: ['Base parts', 'Blade parts', 'Cover parts', 'Deflecting parts'],
  required_quantity: 1,
  normal_material_quantity: 8,
  json: JSON.stringify({
    totalweight: 100, mat_quantity: 8, xp: '21.0',
    junk: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    materials: { 'Blade parts': 30, 'Base parts': 35, 'Cover parts': 5, 'Deflecting parts': 30 },
    category: '2h sword', level: 75, item_quantity: 1, version: 'agodsword'
  })
};

// Not in the catalogue: stored with a null item id and counted.
const MYSTERY_GOO = {
  name: 'Mystery goo',
  category: 'default',
  level: 1,
  normal_materials: ['Simple parts', 'Variable components'],
  required_quantity: 1,
  normal_material_quantity: 1,
  json: JSON.stringify({ materials: { 'Simple parts': 99, 'Variable components': 1 }, mastermod: 0.997979797979798 })
};

// No name: nothing the store can key on, so it is skipped.
const NAMELESS_ROW = { name: '', category: 'default', level: 1 };

// The wiki states recurring costs for transforming items; estimated_cost is
// free text exactly as stated.
const CHARGE_PACK_ROW = {
  name: 'Charge pack',
  category: 'default',
  level: 1,
  transformed_items: ['Divine charge'],
  recurring_cost: '1,500',
  recurring_cost_per: 1,
  normal_materials: ['Simple parts'],
  required_quantity: 1,
  normal_material_quantity: 8,
  estimated_cost: '7,855',
  json: JSON.stringify({ materials: { 'Simple parts': 99 }, mastermod: 1 })
};

const BUCKET_ROWS = [
  AIR_RUNE,
  BLACK_DAGGER,
  ONYX_AMULET_JEWELLERY,
  ONYX_AMULET_UNSTRUNG,
  MANUAL_ROW,
  { ...MANUAL_ROW },
  AUGMENTED_GODSWORD,
  MYSTERY_GOO,
  NAMELESS_ROW,
  CHARGE_PACK_ROW
];

function clearStore() {
  const db = getDatabase();
  db.exec('DELETE FROM disassembly_items; DELETE FROM harvest_meta;');
}

beforeEach(() => {
  clearStore();
  fetchAllRows.mockReset();
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
});

function primeBucket(rows = BUCKET_ROWS) {
  fetchAllRows.mockImplementation(async (table, select, options, onProgress) => {
    if (table !== 'disassembly') return [];
    if (onProgress) onProgress(rows.length);
    return rows;
  });
}

describe('disassembly harvest lifecycle', () => {
  it('starts idle with no counters', async () => {
    const res = await request(app).get('/api/disassembly/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'idle', failed_at: null, last_success: null });
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", () => {
    const db = getDatabase();
    db.prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('disassembly_status', 'running')").run();
    expect(disassemblyHarvest.getDisassemblyHarvestStatus().status).toBe('error');
  });

  it('does not start a harvest when the status is read', async () => {
    await request(app).get('/api/disassembly/harvest-status');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchAllRows).not.toHaveBeenCalled();
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  it('accepts a start, returns 409 while one is running, then completes', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    fetchAllRows.mockImplementation(() => gate);

    const first = await request(app).post('/api/disassembly/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/disassembly/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    const mid = await request(app).get('/api/disassembly/harvest-status');
    expect(mid.body.status).toBe('running');

    release([]);
    let body;
    for (let i = 0; i < 100; i++) {
      body = (await request(app).get('/api/disassembly/harvest-status')).body;
      if (body.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.status).toBe('done');
    expect(body.last_success.imported).toBe(0);
  });
});

describe('disassembly store rules', () => {
  it('stores each profile with its parsed fields, raw json and resolved item id', async () => {
    primeBucket();
    await disassemblyHarvest.runDisassemblyHarvest();

    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM disassembly_items ORDER BY id').all();
    // 10 source rows: the nameless one is skipped, the identical Manual pair
    // collapses, the two Onyx amulet profiles both stay.
    expect(rows).toHaveLength(8);

    const air = rows.find((r) => r.name === 'Air rune');
    expect(air).toMatchObject({
      category: 'runes',
      level: 1,
      item_id: 555,
      normal_materials: JSON.stringify(['Magic parts', 'Crafted parts', 'Powerful components']),
      special_materials: null,
      augmented: 1,
      estimated_cost: null,
      estimated_cost_per: 1,
      required_quantity: 50,
      normal_material_quantity: 8
    });
    expect(JSON.parse(air.raw_json).mastermod).toBe(0.9959183673469387);

    const dagger = rows.find((r) => r.name === 'black dagger');
    expect(dagger).toMatchObject({
      item_id: 31396, // normalized-name join
      special_materials: JSON.stringify(['Knightly components']),
      augmented: 0 // the key is omitted when false
    });

    const godsword = rows.find((r) => r.name === 'Augmented Armadyl godsword');
    expect(godsword).toMatchObject({ augmented: 1, level: 75, item_id: null });

    const chargePack = rows.find((r) => r.name === 'Charge pack');
    expect(chargePack).toMatchObject({
      transformed_items: JSON.stringify(['Divine charge']),
      recurring_cost: '1,500', // kept as the wiki states it
      recurring_cost_per: 1,
      estimated_cost: '7,855',
      item_id: 31201
    });

    expect(disassemblyHarvest.getDisassemblyHarvestStatus()).toMatchObject({
      status: 'done',
      last_success: {
        imported: 8,
        unresolved: 2, // the godsword and the goo
        skipped: 1,
        progress: BUCKET_ROWS.length
      }
    });
    expect(typeof disassemblyHarvest.getDisassemblyHarvestStatus().last_success.harvested_at).toBe('string');
  });

  it('keeps both profiles of one item at one level (Onyx amulet case)', async () => {
    primeBucket([ONYX_AMULET_JEWELLERY, ONYX_AMULET_UNSTRUNG]);
    await disassemblyHarvest.runDisassemblyHarvest();

    const rows = getDatabase().prepare('SELECT * FROM disassembly_items ORDER BY id').all();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.category).sort()).toEqual(['jewellery', 'unstrung jewellery']);
  });

  it('collapses byte-identical rows to one stored profile', async () => {
    primeBucket([MANUAL_ROW, { ...MANUAL_ROW }, { ...MANUAL_ROW }]);
    await disassemblyHarvest.runDisassemblyHarvest();

    const rows = getDatabase().prepare('SELECT * FROM disassembly_items').all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Manual', item_id: 2 });
    expect(disassemblyHarvest.getDisassemblyHarvestStatus().last_success.imported).toBe(1);
  });

  it('counts an unresolved item without dropping its row', async () => {
    primeBucket([MYSTERY_GOO]);
    await disassemblyHarvest.runDisassemblyHarvest();

    const row = getDatabase().prepare('SELECT * FROM disassembly_items').get();
    expect(row).toMatchObject({ name: 'Mystery goo', item_id: null });
    expect(disassemblyHarvest.getDisassemblyHarvestStatus().last_success.unresolved).toBe(1);
    expect(disassemblyHarvest.getDisassemblyHarvestStatus().last_success.imported).toBe(1);
  });

  it('re-running upserts instead of duplicating and keeps row ids stable', async () => {
    primeBucket();
    await disassemblyHarvest.runDisassemblyHarvest();
    const db = getDatabase();
    const before = db.prepare('SELECT id, name, level, profile_key FROM disassembly_items ORDER BY id').all();

    await disassemblyHarvest.runDisassemblyHarvest();

    expect(db.prepare('SELECT id, name, level, profile_key FROM disassembly_items ORDER BY id').all()).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM disassembly_items').get().n).toBe(8);
  });

  it('sweeps rows absent from a later successful harvest', async () => {
    primeBucket();
    await disassemblyHarvest.runDisassemblyHarvest();

    primeBucket([AIR_RUNE]);
    await disassemblyHarvest.runDisassemblyHarvest();

    const db = getDatabase();
    expect(db.prepare('SELECT COUNT(*) AS n FROM disassembly_items').get().n).toBe(1);
    expect(db.prepare('SELECT name FROM disassembly_items').get().name).toBe('Air rune');
  });

  it('leaves the store untouched and records an error when the bucket fails', async () => {
    primeBucket();
    await disassemblyHarvest.runDisassemblyHarvest();
    const before = getDatabase().prepare('SELECT COUNT(*) AS n FROM disassembly_items').get().n;

    fetchAllRows.mockRejectedValue(new Error('bucket down'));
    // The run promise always resolves: the failure is recorded, not thrown.
    await expect(disassemblyHarvest.runDisassemblyHarvest()).resolves.toBeUndefined();

    expect(disassemblyHarvest.getDisassemblyHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM disassembly_items').get().n).toBe(before);

    // Recover: a later successful run flips the status back to done.
    primeBucket();
    await disassemblyHarvest.runDisassemblyHarvest();
    expect(disassemblyHarvest.getDisassemblyHarvestStatus().status).toBe('done');
  });

  it('never writes when the item catalogue is unavailable', async () => {
    primeBucket();
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('catalogue down'));
    await disassemblyHarvest.runDisassemblyHarvest();

    expect(disassemblyHarvest.getDisassemblyHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM disassembly_items').get().n).toBe(0);
  });
});

describe('disassemblyFromRow (pure)', () => {
  const byName = new Map(CATALOGUE.map((item) => [item.name.toLowerCase(), item]));

  it('parses a full row and hashes its identity from the whole row content', () => {
    const parsed = disassemblyHarvest.disassemblyFromRow(AIR_RUNE, byName);
    expect(parsed.resolved).toBe(true);
    expect(parsed.row).toMatchObject({
      name: 'Air rune',
      level: 1,
      category: 'runes',
      augmented: 1,
      estimated_cost_per: 1,
      item_id: 555
    });
    expect(parsed.row.profile_key).toMatch(/^[0-9a-f]{40}$/);
    // The raw json string is kept verbatim.
    expect(parsed.row.raw_json).toBe(AIR_RUNE.json);
  });

  it('gives equal rows equal keys and differing rows different keys', () => {
    const a = disassemblyHarvest.disassemblyFromRow(MANUAL_ROW, byName).row;
    const b = disassemblyHarvest.disassemblyFromRow({ ...MANUAL_ROW }, byName).row;
    expect(b.profile_key).toBe(a.profile_key);
    const changed = disassemblyHarvest.disassemblyFromRow(
      { ...MANUAL_ROW, normal_material_quantity: 2 },
      byName
    ).row;
    expect(changed.profile_key).not.toBe(a.profile_key);
  });

  it('is stable against key order in the source row', () => {
    const reordered = {};
    for (const key of Object.keys(MANUAL_ROW).reverse()) reordered[key] = MANUAL_ROW[key];
    const a = disassemblyHarvest.disassemblyFromRow(MANUAL_ROW, byName).row;
    const b = disassemblyHarvest.disassemblyFromRow(reordered, byName).row;
    expect(b.profile_key).toBe(a.profile_key);
  });

  it('wraps a single repeated value into an array and rejects nameless rows', () => {
    const single = disassemblyHarvest.disassemblyFromRow(
      { ...BLACK_DAGGER, special_materials: 'Knightly components' },
      byName
    );
    expect(JSON.parse(single.row.special_materials)).toEqual(['Knightly components']);

    expect(disassemblyHarvest.disassemblyFromRow(NAMELESS_ROW, byName)).toBeNull();
    expect(disassemblyHarvest.disassemblyFromRow({ name: '   ' }, byName)).toBeNull();
  });

  it('parses comma-number text into numbers but keeps the cost fields as text', () => {
    const parsed = disassemblyHarvest.disassemblyFromRow(CHARGE_PACK_ROW, byName).row;
    expect(parsed.estimated_cost).toBe('7,855');
    expect(parsed.recurring_cost).toBe('1,500');
    expect(parsed.required_quantity).toBe(1);
    expect(parsed.level).toBe(1);
  });
});
