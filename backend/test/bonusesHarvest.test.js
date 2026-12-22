const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const bonusesHarvest = require('../src/services/bonusesHarvest');
const { getDatabase } = require('../src/models/database');

// Catalogue rows for the page_name -> api_item_id join. "Mystery cape" is
// deliberately absent: an unresolved page is still stored, with a null id.
const CATALOGUE = [
  { id: 526, name: 'Rubber chicken' },
  { id: 1234, name: 'Bronze med helm' },
  { id: 1704, name: 'Amulet of glory' }
];

// Mirrors the live infobox_bonuses shape (2026-12-20): long column names, the
// TEXT decimals ("30.0"), weapon_attack_speed as text ("4"/"no"), numbers as
// numbers, page_name_sub carrying a version, and `json` as a JSON string.
const BONUS_ROWS = [
  {
    page_name: 'Rubber chicken',
    page_name_sub: 'Rubber chicken',
    combat_class: 'melee',
    equipment_slot: 'main hand weapon',
    weapon_damage: '48',
    weapon_accuracy: '110',
    attack_style: 'crush',
    attack_range: 1,
    equipment_armour: '0.0',
    equipment_life_points: 0,
    weapon_attack_speed: '4',
    prayer_bonus: 0,
    strength_bonus: 0,
    ranged_bonus: 0,
    magic_bonus: 0,
    necromancy_bonus: 0,
    equipment_tier: 1,
    pvm_damage_reduction: 0,
    pvp_damage_reduction: 0,
    json: '{"class":"melee","slot":"main hand weapon","damage":48,"armour":"0.0"}'
  },
  {
    // Lowercase page name: the catalogue join normalizes casing/whitespace.
    page_name: 'bronze med helm',
    page_name_sub: 'bronze med helm',
    combat_class: 'melee',
    equipment_slot: 'head',
    equipment_type: 'Tank armour',
    weapon_damage: '0',
    weapon_accuracy: '0',
    equipment_armour: '30.0',
    equipment_life_points: 50,
    weapon_attack_speed: 'no',
    prayer_bonus: 0,
    strength_bonus: 0,
    ranged_bonus: 0,
    magic_bonus: 0,
    necromancy_bonus: 0,
    equipment_tier: 5,
    degradation_charges: 1000,
    invention_tier: 5,
    pvm_damage_reduction: 0.1,
    pvp_damage_reduction: 0.1875,
    json: '{"class":"melee","slot":"head","type":"Tank armour","armour":"30.0"}'
  },
  {
    // One wiki page, several versions: identity is (page_name, page_name_sub).
    page_name: 'Amulet of glory',
    page_name_sub: 'Amulet of glory#(3)',
    combat_class: 'hybrid',
    equipment_slot: 'neck',
    prayer_bonus: 3,
    magic_bonus: 6.5,
    equipment_tier: 40,
    json: '{"class":"hybrid","slot":"neck","prayer":3,"magic":6.5}'
  },
  {
    // Not in the catalogue: stored with api_item_id null and counted.
    page_name: 'Mystery cape',
    page_name_sub: '',
    combat_class: 'melee',
    equipment_tier: 1
  },
  // No page name: nothing the store can key on, so it is skipped.
  { page_name: '', page_name_sub: '', combat_class: 'melee' }
];

function clearStore() {
  const db = getDatabase();
  db.exec('DELETE FROM equipment_bonuses; DELETE FROM harvest_meta;');
}

beforeEach(() => {
  clearStore();
  fetchAllRows.mockReset();
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
});

function primeBucket(rows = BONUS_ROWS) {
  fetchAllRows.mockImplementation(async (table, select, options, onProgress) => {
    if (table !== 'infobox_bonuses') return [];
    if (onProgress) onProgress(rows.length);
    return rows;
  });
}

describe('equipment bonuses harvest lifecycle', () => {
  it('starts idle with no counters', async () => {
    const res = await request(app).get('/api/bonuses/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'idle', failed_at: null, last_success: null });
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", () => {
    const db = getDatabase();
    db.prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('bonuses_status', 'running')").run();
    expect(bonusesHarvest.getBonusesHarvestStatus().status).toBe('error');
  });

  it('does not start a harvest when the status is read', async () => {
    await request(app).get('/api/bonuses/harvest-status');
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

    const first = await request(app).post('/api/bonuses/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/bonuses/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    const mid = await request(app).get('/api/bonuses/harvest-status');
    expect(mid.body.status).toBe('running');

    release([]);
    let body;
    for (let i = 0; i < 100; i++) {
      body = (await request(app).get('/api/bonuses/harvest-status')).body;
      if (body.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.status).toBe('done');
    expect(body.last_success.imported).toBe(0);
  });
});

describe('equipment bonuses store rules', () => {
  it('stores each row with its parsed stats, raw json and resolved item id', async () => {
    primeBucket();
    await bonusesHarvest.runBonusesHarvest();

    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM equipment_bonuses ORDER BY id').all();
    expect(rows).toHaveLength(4); // 5 source rows: the page-less one is skipped

    const chicken = rows.find((r) => r.page_name === 'Rubber chicken');
    expect(chicken).toMatchObject({
      page_name_sub: 'Rubber chicken',
      api_item_id: '526',
      combat_class: 'melee',
      equipment_slot: 'main hand weapon',
      equipment_type: null,
      weapon_damage: 48,
      weapon_accuracy: 110,
      attack_style: 'crush',
      attack_range: 1,
      equipment_armour: 0,
      equipment_life_points: 0,
      weapon_attack_speed: '4',
      equipment_tier: 1
    });
    expect(chicken.raw_json).toBe('{"class":"melee","slot":"main hand weapon","damage":48,"armour":"0.0"}');

    const helm = rows.find((r) => r.page_name === 'bronze med helm');
    expect(helm).toMatchObject({
      api_item_id: '1234', // normalized-name join
      equipment_type: 'Tank armour',
      equipment_armour: 30, // TEXT decimal "30.0" -> number
      equipment_life_points: 50,
      weapon_attack_speed: 'no',
      equipment_tier: 5,
      degradation_charges: 1000,
      invention_tier: 5,
      pvm_damage_reduction: 0.1,
      pvp_damage_reduction: 0.1875
    });

    const glory = rows.find((r) => r.page_name === 'Amulet of glory');
    expect(glory).toMatchObject({
      page_name_sub: 'Amulet of glory#(3)',
      api_item_id: '1704',
      prayer_bonus: 3,
      magic_bonus: 6.5,
      equipment_tier: 40
    });

    expect(bonusesHarvest.getBonusesHarvestStatus()).toMatchObject({
      status: 'done',
      last_success: {
        imported: 4,
        unresolved: 1,
        skipped: 1,
        progress: BONUS_ROWS.length
      }
    });
    expect(typeof bonusesHarvest.getBonusesHarvestStatus().last_success.harvested_at).toBe('string');
  });

  it('counts an unresolved page without dropping its row', async () => {
    primeBucket([BONUS_ROWS[3]]);
    await bonusesHarvest.runBonusesHarvest();

    const row = getDatabase().prepare('SELECT * FROM equipment_bonuses').get();
    expect(row).toMatchObject({ page_name: 'Mystery cape', api_item_id: null });
    expect(bonusesHarvest.getBonusesHarvestStatus().last_success.unresolved).toBe(1);
    expect(bonusesHarvest.getBonusesHarvestStatus().last_success.imported).toBe(1);
  });

  it('re-running upserts instead of duplicating and keeps row ids stable', async () => {
    primeBucket();
    await bonusesHarvest.runBonusesHarvest();
    const db = getDatabase();
    const before = db.prepare('SELECT id, page_name, page_name_sub FROM equipment_bonuses ORDER BY id').all();

    await bonusesHarvest.runBonusesHarvest();

    expect(db.prepare('SELECT id, page_name, page_name_sub FROM equipment_bonuses ORDER BY id').all()).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM equipment_bonuses').get().n).toBe(4);
  });

  it('sweeps rows absent from a later successful harvest', async () => {
    primeBucket();
    await bonusesHarvest.runBonusesHarvest();

    primeBucket([BONUS_ROWS[0]]);
    await bonusesHarvest.runBonusesHarvest();

    const db = getDatabase();
    expect(db.prepare('SELECT COUNT(*) AS n FROM equipment_bonuses').get().n).toBe(1);
    expect(db.prepare('SELECT page_name FROM equipment_bonuses').get().page_name).toBe('Rubber chicken');
  });

  it('leaves the store untouched and records an error when the bucket fails', async () => {
    primeBucket();
    await bonusesHarvest.runBonusesHarvest();
    const before = getDatabase().prepare('SELECT COUNT(*) AS n FROM equipment_bonuses').get().n;

    fetchAllRows.mockRejectedValue(new Error('bucket down'));
    // The run promise always resolves: the failure is recorded, not thrown.
    await expect(bonusesHarvest.runBonusesHarvest()).resolves.toBeUndefined();

    expect(bonusesHarvest.getBonusesHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM equipment_bonuses').get().n).toBe(before);

    // Recover: a later successful run flips the status back to done.
    primeBucket();
    await bonusesHarvest.runBonusesHarvest();
    expect(bonusesHarvest.getBonusesHarvestStatus().status).toBe('done');
  });

  it('never writes when the item catalogue is unavailable', async () => {
    primeBucket();
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('catalogue down'));
    await bonusesHarvest.runBonusesHarvest();

    expect(bonusesHarvest.getBonusesHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM equipment_bonuses').get().n).toBe(0);
  });
});
