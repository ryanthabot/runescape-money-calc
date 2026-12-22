const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const farmingSeedHarvest = require('../src/services/farmingSeedHarvest');
const { getDatabase } = require('../src/models/database');
const FIXTURE = require('./fixtures/farming-seeds.json');

// The two live-sampled rows (Acorn, Potato seed). They are the real bucket rows,
// so the parsed columns and the raw JSON passthrough are pinned to what the
// wiki actually stated.
const SEED_ROWS = FIXTURE.rows;

// Catalogue rows for the crop-name -> item id join. "None" (Acorn's crop) is
// deliberately absent: an unresolved crop is kept as null and counted.
const CATALOGUE = [
  { id: 1942, name: 'Raw potato' },
  { id: 5309, name: 'Potato seed' }
];

function clearStore() {
  const db = getDatabase();
  db.exec('DELETE FROM farming_seeds; DELETE FROM harvest_meta;');
}

beforeEach(() => {
  clearStore();
  fetchAllRows.mockReset();
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
});

function primeBucket(rows = SEED_ROWS) {
  fetchAllRows.mockImplementation(async (table, select, options, onProgress) => {
    if (table !== 'infobox_seed') return [];
    if (onProgress) onProgress(rows.length);
    return rows;
  });
}

describe('farming seed harvest lifecycle', () => {
  it('starts idle with no counters', async () => {
    const res = await request(app).get('/api/farming/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'idle', failed_at: null, last_success: null });
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", () => {
    const db = getDatabase();
    db.prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('farming_seeds_status', 'running')").run();
    expect(farmingSeedHarvest.getFarmingSeedHarvestStatus().status).toBe('error');
  });

  it('does not start a harvest when the status is read', async () => {
    await request(app).get('/api/farming/harvest-status');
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

    const first = await request(app).post('/api/farming/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/farming/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    const mid = await request(app).get('/api/farming/harvest-status');
    expect(mid.body.status).toBe('running');

    release([]);
    let body;
    for (let i = 0; i < 100; i++) {
      body = (await request(app).get('/api/farming/harvest-status')).body;
      if (body.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.status).toBe('done');
    expect(body.last_success.imported).toBe(0);
  });
});

describe('farming seed store rules', () => {
  it('stores each sampled row with its parsed columns and raw JSON passthrough', async () => {
    primeBucket();
    await farmingSeedHarvest.runFarmingSeedHarvest();

    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM farming_seeds ORDER BY page_name').all();
    expect(rows).toHaveLength(2);

    const acorn = rows.find((r) => r.page_name === 'Acorn');
    expect(acorn).toMatchObject({
      seed_name: 'Acorn',
      level: 15,
      patches_json: '["Tree patch"]',
      seed_amount: 1,
      growth_cycles: 4,
      cycle_minutes: 40,
      yield_per_harvest_raw: null,
      plant_xp: 14,
      check_xp: 467.5,
      harvest_xp: null,
      patch_xp: null,
      crop_names_json: '["None"]',
      // "None" is not a catalogue item: the id stays null, never dropped.
      crop_item_ids_json: '[null]'
    });
    // Raw JSON columns are the bucket's text, byte for byte.
    expect(acorn.protections_json).toBe(SEED_ROWS[0].protections_json);
    expect(acorn.crop_json).toBe(SEED_ROWS[0].crop_json);
    expect(typeof acorn.updated_at).toBe('string');

    const potato = rows.find((r) => r.page_name === 'Potato seed');
    expect(potato).toMatchObject({
      seed_name: 'Potato seed',
      level: 1,
      patches_json: '["Allotment patch"]',
      seed_amount: 3,
      growth_cycles: 4,
      cycle_minutes: 10,
      plant_xp: 8,
      harvest_xp: 9,
      check_xp: null,
      crop_names_json: '["Raw potato"]',
      crop_item_ids_json: '[1942]'
    });
    expect(potato.protections_json).toBe(SEED_ROWS[1].protections_json);
    expect(potato.crop_json).toBe(SEED_ROWS[1].crop_json);

    expect(farmingSeedHarvest.getFarmingSeedHarvestStatus()).toMatchObject({
      status: 'done',
      last_success: {
        imported: 2,
        unresolved_crops: 1,
        skipped: 0,
        progress: SEED_ROWS.length
      }
    });
    expect(typeof farmingSeedHarvest.getFarmingSeedHarvestStatus().last_success.harvested_at).toBe('string');
  });

  it('counts an unresolved crop without dropping it or its row', async () => {
    primeBucket([SEED_ROWS[0]]);
    await farmingSeedHarvest.runFarmingSeedHarvest();

    const row = getDatabase().prepare('SELECT * FROM farming_seeds').get();
    expect(row.page_name).toBe('Acorn');
    expect(JSON.parse(row.crop_names_json)).toEqual(['None']);
    expect(JSON.parse(row.crop_item_ids_json)).toEqual([null]);
    expect(farmingSeedHarvest.getFarmingSeedHarvestStatus().last_success.unresolved_crops).toBe(1);
    expect(farmingSeedHarvest.getFarmingSeedHarvestStatus().last_success.imported).toBe(1);
  });

  it('drops a row with malformed JSON with a count and keeps sweeping', async () => {
    primeBucket([
      ...SEED_ROWS,
      { page_name: 'Broken crop', crop_json: 'not json', protections_json: '[]' },
      { page_name: 'Broken protections', crop_json: '[]', protections_json: '{oops' },
      // No page name: nothing the store can key on.
      { page_name: '', crop_json: '[]' }
    ]);
    await farmingSeedHarvest.runFarmingSeedHarvest();

    const db = getDatabase();
    expect(db.prepare('SELECT COUNT(*) AS n FROM farming_seeds').get().n).toBe(2);
    expect(db.prepare("SELECT page_name FROM farming_seeds WHERE page_name = 'Broken crop'").get()).toBeUndefined();
    expect(farmingSeedHarvest.getFarmingSeedHarvestStatus()).toMatchObject({
      status: 'done',
      last_success: { imported: 2, skipped: 3 }
    });
  });

  it('re-running upserts instead of duplicating and keeps row identity', async () => {
    primeBucket();
    await farmingSeedHarvest.runFarmingSeedHarvest();
    const db = getDatabase();
    const before = db.prepare('SELECT page_name, seed_name, crop_item_ids_json FROM farming_seeds ORDER BY page_name').all();

    await farmingSeedHarvest.runFarmingSeedHarvest();

    expect(db.prepare('SELECT page_name, seed_name, crop_item_ids_json FROM farming_seeds ORDER BY page_name').all()).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM farming_seeds').get().n).toBe(2);
  });

  it('sweeps rows absent from a later successful harvest', async () => {
    primeBucket();
    await farmingSeedHarvest.runFarmingSeedHarvest();

    primeBucket([SEED_ROWS[1]]);
    await farmingSeedHarvest.runFarmingSeedHarvest();

    const db = getDatabase();
    expect(db.prepare('SELECT COUNT(*) AS n FROM farming_seeds').get().n).toBe(1);
    expect(db.prepare('SELECT page_name FROM farming_seeds').get().page_name).toBe('Potato seed');
  });

  it('leaves the store untouched and records an error when the bucket fails', async () => {
    primeBucket();
    await farmingSeedHarvest.runFarmingSeedHarvest();
    const before = getDatabase().prepare('SELECT COUNT(*) AS n FROM farming_seeds').get().n;

    fetchAllRows.mockRejectedValue(new Error('bucket down'));
    // The run promise always resolves: the failure is recorded, not thrown.
    await expect(farmingSeedHarvest.runFarmingSeedHarvest()).resolves.toBeUndefined();

    expect(farmingSeedHarvest.getFarmingSeedHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM farming_seeds').get().n).toBe(before);

    // Recover: a later successful run flips the status back to done.
    primeBucket();
    await farmingSeedHarvest.runFarmingSeedHarvest();
    expect(farmingSeedHarvest.getFarmingSeedHarvestStatus().status).toBe('done');
  });

  it('never writes when the item catalogue is unavailable', async () => {
    primeBucket();
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('catalogue down'));
    await farmingSeedHarvest.runFarmingSeedHarvest();

    expect(farmingSeedHarvest.getFarmingSeedHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM farming_seeds').get().n).toBe(0);
  });
});
