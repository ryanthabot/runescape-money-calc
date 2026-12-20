const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The read route must never start a harvest. Stubbing the bucket makes that a
// direct assertion here, and the offline guard would fail any real call anyway.
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const { getDatabase } = require('../src/models/database');

// GET /api/items/:itemId/bonuses serves the equipment_bonuses store for the
// open item: the stored rows verbatim, labelled as the wiki's stated numbers
// (kind 'wiki-stated') with the bonuses harvest's timestamp. Only the shared
// catalogue read touches upstream, and no harvest is ever started.

// The catalogue fixture holds Abyssal whip (4151) and Rune sword (1342).
const WHIP = { item_id: 4151, name: 'Abyssal whip' };
const SWORD = { item_id: 1342, name: 'Rune sword' };

// One stored row, wiki-shaped: weapon_attack_speed is the bucket's TEXT ('4',
// 'no'), raw_json is the wiki's own JSON string, and armour is the REAL the
// harvest parsed from the bucket's TEXT decimal.
const BASE_ROW = {
  page_name: 'Abyssal whip',
  page_name_sub: '',
  api_item_id: '4151',
  combat_class: 'melee',
  equipment_slot: 'main hand weapon',
  equipment_type: null,
  weapon_damage: 1728,
  weapon_accuracy: 1924,
  attack_style: 'slash',
  attack_range: 1,
  equipment_armour: 0,
  equipment_life_points: 0,
  weapon_attack_speed: '4',
  prayer_bonus: 0,
  strength_bonus: 0,
  ranged_bonus: 0,
  magic_bonus: 0,
  necromancy_bonus: 0,
  equipment_tier: 70,
  degradation_charges: null,
  invention_tier: 70,
  pvm_damage_reduction: 0,
  pvp_damage_reduction: 0,
  raw_json: '{"class":"melee","slot":"main hand weapon","damage":1728}'
};

function insertBonus(overrides = {}) {
  const row = { ...BASE_ROW, ...overrides };
  const columns = Object.keys(row);
  getDatabase()
    .prepare(
      `INSERT INTO equipment_bonuses (${columns.join(', ')})
       VALUES (${columns.map((column) => `@${column}`).join(', ')})`
    )
    .run(row);
  return row;
}

function setBonusesHarvestedAt(value) {
  getDatabase()
    .prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('bonuses_last_harvest', ?)")
    .run(value);
}

function storedRows() {
  return getDatabase().prepare('SELECT * FROM equipment_bonuses ORDER BY id ASC').all();
}

beforeEach(() => {
  const db = getDatabase();
  db.exec('DELETE FROM equipment_bonuses; DELETE FROM harvest_meta;');
  fetchAllRows.mockClear();
  weirdgloop.getItemMapping.mockClear();
  weirdgloop.getLatestPrices.mockClear();
  weirdgloop.getLast90d.mockClear();
  weirdgloop.getLatestEntries.mockClear();
});

describe('GET /api/items/:itemId/bonuses — stored rows', () => {
  it('answers the stored rows verbatim, as wiki-stated, with the harvest age', async () => {
    insertBonus();
    // A page with several versions: identity is (page_name, page_name_sub).
    insertBonus({ page_name_sub: 'Abyssal whip#(degraded)', equipment_tier: 1, magic_bonus: 2.5 });
    setBonusesHarvestedAt('2026-12-19T08:30:00.000Z');

    const res = await request(app).get(`/api/items/${WHIP.item_id}/bonuses`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      item_id: WHIP.item_id,
      name: WHIP.name,
      kind: 'wiki-stated',
      bonuses_kind: 'wiki-stated',
      harvested_at: '2026-12-19T08:30:00.000Z',
      bonuses_harvested_at: '2026-12-19T08:30:00.000Z'
    });

    // Verbatim: exactly the rows the store holds, in id order, nothing added
    // or rounded on the way out (TEXT attack speed and raw_json included).
    const stored = storedRows();
    expect(res.body.bonuses).toEqual(stored);
    expect(res.body.bonus).toEqual(stored[0]);
    expect(res.body.bonuses[0]).toMatchObject({
      weapon_attack_speed: '4',
      equipment_armour: 0,
      pvm_damage_reduction: 0
    });
  });

  it('serves only the open item’s rows, keyed by api_item_id', async () => {
    insertBonus();
    insertBonus({ page_name: 'Rune sword', api_item_id: '1342', combat_class: 'melee' });

    const res = await request(app).get(`/api/items/${WHIP.item_id}/bonuses`);
    expect(res.body.bonuses).toHaveLength(1);
    expect(res.body.bonuses[0].api_item_id).toBe('4151');

    const sword = await request(app).get(`/api/items/${SWORD.item_id}/bonuses`);
    expect(sword.body.bonuses).toHaveLength(1);
    expect(sword.body.bonuses[0].api_item_id).toBe('1342');
  });

  it('does not parse the wiki-shaped TEXT fields, so a malformed raw json cannot 500 it', async () => {
    // The review follow-up on #322: weapon_attack_speed is TEXT ('no') and
    // raw_json is wiki-provided JSON. The route serves both as stored.
    insertBonus({ weapon_attack_speed: 'no', raw_json: '{not json' });

    const res = await request(app).get(`/api/items/${WHIP.item_id}/bonuses`);
    expect(res.status).toBe(200);
    expect(res.body.bonuses[0]).toMatchObject({
      weapon_attack_speed: 'no',
      raw_json: '{not json'
    });
  });
});

describe('GET /api/items/:itemId/bonuses — empty and unknown', () => {
  // Pinned: with no stored rows the route still labels the answer
  // 'wiki-stated' (the source of the numbers, not a claim that there are any)
  // and answers `bonuses: []` with `bonus: null` and a null harvest stamp when
  // no harvest has run. It never fabricates zeros or a default stat row.
  it('answers the empty shape for a known item with no stored bonuses', async () => {
    const res = await request(app).get(`/api/items/${SWORD.item_id}/bonuses`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      item_id: SWORD.item_id,
      name: SWORD.name,
      kind: 'wiki-stated',
      bonuses_kind: 'wiki-stated',
      harvested_at: null,
      bonuses_harvested_at: null,
      bonuses: [],
      bonus: null
    });
  });

  it('keeps the harvest age beside an empty list', async () => {
    setBonusesHarvestedAt('2026-12-19T08:30:00.000Z');

    const res = await request(app).get(`/api/items/${SWORD.item_id}/bonuses`);
    expect(res.body.bonuses).toEqual([]);
    expect(res.body.bonus).toBeNull();
    expect(res.body.harvested_at).toBe('2026-12-19T08:30:00.000Z');
  });

  it('answers 404 for an item the catalogue does not hold', async () => {
    const res = await request(app).get('/api/items/999999/bonuses');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { message: 'Item not found', status: 404 } });
  });

  it('answers 404 for a non-numeric id', async () => {
    const res = await request(app).get('/api/items/whip/bonuses');
    expect(res.status).toBe(404);
    expect(res.body.error.status).toBe(404);
  });
});

describe('GET /api/items/:itemId/bonuses — no upstream call of its own', () => {
  it('reads the shared catalogue only: no price, no harvest, no bucket', async () => {
    insertBonus();
    setBonusesHarvestedAt('2026-12-19T08:30:00.000Z');

    await request(app).get(`/api/items/${WHIP.item_id}/bonuses`);
    await request(app).get('/api/items/999999/bonuses');

    // The one allowed upstream read: the shared cached catalogue mapping.
    expect(weirdgloop.getItemMapping).toHaveBeenCalled();
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
    expect(weirdgloop.getLast90d).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestEntries).not.toHaveBeenCalled();
    // No harvest is started: the bucket is never fetched and no run status
    // is written (POST /api/bonuses/harvest is the only starter).
    expect(fetchAllRows).not.toHaveBeenCalled();
    const status = getDatabase()
      .prepare("SELECT value FROM harvest_meta WHERE key = 'bonuses_status'")
      .get();
    expect(status).toBeUndefined();
    // The read never rewrites the harvest stamp it reports.
    const stamp = getDatabase()
      .prepare("SELECT value FROM harvest_meta WHERE key = 'bonuses_last_harvest'")
      .get();
    expect(stamp.value).toBe('2026-12-19T08:30:00.000Z');
  });
});
