const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const dropHarvest = require('../src/services/dropHarvest');
const { getDatabase } = require('../src/models/database');

// Catalogue rows for the name -> item id join. "Unknown item" is deliberately
// absent: an unresolved drop is still stored, with a null item id.
const DUMP_ITEMS = [
  { id: 526, name: 'Bones', members: false, price: 15 },
  { id: 2138, name: 'Raw chicken', members: false, price: 36 },
  { id: 199, name: 'Grimy tarromin', members: true, price: 300 },
  { id: 985, name: 'Crystal key', members: true, price: 20000 }
];

// Mirrors the live infobox_monster shape: one row per version, numbers as
// numbers or strings, slayer_category an array, is_members_only omitted when
// false and '' when true (Bucket boolean serialization).
const MONSTER_ROWS = [
  { page_name: 'Chicken', version_anchor: 'Brown', name: 'Chicken', combat_level: '1', life_points: '250', slayer_category: ['birds'], slayer_level: '1' },
  { page_name: 'Chicken', version_anchor: 'Blooming Burrow', name: 'Chicken', combat_level: 1, life_points: 250, slayer_category: ['birds'], slayer_level: 1, is_members_only: '' },
  { page_name: '', version_anchor: '', name: 'No page' }
];

function dropRow(overrides, data) {
  return {
    page_name: 'Chicken',
    item_name: 'Bones',
    drop_json: JSON.stringify(data),
    ...overrides
  };
}

// drop_json mirrors the live fields the harvest reads.
const DROP_ROWS = [
  dropRow({ item_name: 'Bones' }, { Rarity: 'Always', Rolls: 1, 'Quantity Low': 1, 'Quantity High': 1, 'Dropped from': 'Chicken', 'Dropped item': 'Bones', 'Drop Value': 15 }),
  // Normalized-name join: casing/whitespace must not block the catalogue match.
  dropRow({ item_name: 'raw  chicken' }, { Rarity: 'Always', Rolls: 1, 'Quantity Low': 1, 'Quantity High': 1, 'Dropped from': 'Chicken', 'Dropped item': 'Raw chicken', 'Drop Value': 36 }),
  dropRow(
    { page_name: 'Hobgoblin', item_name: 'Grimy tarromin' },
    { Rarity: '1/130', Rolls: 2, 'Quantity Low': 1, 'Quantity High': 3, 'Dropped from': 'Hobgoblin#Level 15', 'Drop Value': 300 }
  ),
  dropRow(
    { page_name: 'Locust ranger', item_name: 'Crystal key', rare_drop_table: '', needs_exact_rarity: 'yes' },
    { Rarity: '1/570,653.61', Rolls: 2, 'Quantity Low': 9, 'Quantity High': 11, 'Dropped from': 'Locust ranger', 'Drop Value': 20000 }
  ),
  // Not in the catalogue: stored with item_id null and counted unresolved.
  dropRow({ page_name: 'Some monster', item_name: 'Unknown item' }, { Rarity: 'Rare', Rolls: 1, 'Quantity Low': 1, 'Quantity High': 1, 'Drop Value': 1 }),
  // Unparseable drop_json: skipped, never stored.
  { page_name: 'Some monster', item_name: 'Broken', drop_json: 'not json' }
];

function clearStore() {
  const db = getDatabase();
  db.exec('DELETE FROM monster_drops; DELETE FROM monsters; DELETE FROM harvest_meta;');
}

beforeEach(() => {
  clearStore();
  fetchAllRows.mockReset();
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(DUMP_ITEMS);
});

function primeBuckets(drops = DROP_ROWS, monsters = MONSTER_ROWS) {
  fetchAllRows.mockImplementation(async (table, select, options, onProgress) => {
    const rows = table === 'infobox_monster' ? monsters : drops;
    if (onProgress) onProgress(rows.length);
    return rows;
  });
}

describe('rarity parsing', () => {
  it('parses exact fractions, treats Always as certainty and leaves words unknown', () => {
    expect(dropHarvest.parseRarityFraction('1/130')).toBeCloseTo(1 / 130, 12);
    expect(dropHarvest.parseRarityFraction('1/570,653.61')).toBeCloseTo(1 / 570653.61, 12);
    expect(dropHarvest.parseRarityFraction('Always')).toBe(1);
    expect(dropHarvest.parseRarityFraction('always')).toBe(1);
    expect(dropHarvest.parseRarityFraction('Rare')).toBeNull();
    expect(dropHarvest.parseRarityFraction('Common')).toBeNull();
    expect(dropHarvest.parseRarityFraction('')).toBeNull();
    expect(dropHarvest.parseRarityFraction(null)).toBeNull();
  });
});

describe('drop harvest lifecycle', () => {
  it('starts idle with no counters', async () => {
    const res = await request(app).get('/api/drops/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'idle',
      monsters: 0,
      imported: 0,
      unresolved: 0,
      skipped: 0,
      progress: { monsters: 0, drops: 0 },
      last_harvest: null
    });
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", () => {
    const db = getDatabase();
    db.prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('drops_status', 'running')").run();
    expect(dropHarvest.getDropsHarvestStatus().status).toBe('error');
  });

  it('does not start a harvest when the status is read', async () => {
    await request(app).get('/api/drops/harvest-status');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchAllRows).not.toHaveBeenCalled();
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  it('accepts a start, returns 409 while one is running, then completes', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    fetchAllRows.mockImplementation((table) => (table === 'infobox_monster' ? gate : Promise.resolve([])));

    const first = await request(app).post('/api/drops/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/drops/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    const mid = await request(app).get('/api/drops/harvest-status');
    expect(mid.body.status).toBe('running');

    release([]);
    let body;
    for (let i = 0; i < 100; i++) {
      body = (await request(app).get('/api/drops/harvest-status')).body;
      if (body.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.status).toBe('done');
    expect(body.imported).toBe(0);
  });
});

describe('drop harvest store rules', () => {
  it('stores monsters with their stats and parses each drop line', async () => {
    primeBuckets();
    await dropHarvest.runDropHarvest();

    const db = getDatabase();
    const monsters = db.prepare('SELECT * FROM monsters ORDER BY version_anchor').all();
    expect(monsters).toHaveLength(2); // the page-less row is skipped
    expect(monsters[0]).toMatchObject({
      page_name: 'Chicken',
      version_anchor: 'Blooming Burrow',
      combat_level: 1,
      life_points: 250,
      slayer_category: '["birds"]',
      slayer_level: 1,
      is_members_only: 1 // '' serializes true
    });
    expect(monsters[1]).toMatchObject({ version_anchor: 'Brown', is_members_only: 0 });

    const drops = db.prepare('SELECT * FROM monster_drops ORDER BY id').all();
    expect(drops).toHaveLength(5); // 6 source rows: one unparseable row skipped

    const bones = drops.find((d) => d.item_name === 'Bones');
    expect(bones).toMatchObject({
      page_name: 'Chicken',
      dropped_from: 'Chicken',
      item_id: 526,
      quantity_low: 1,
      quantity_high: 1,
      rolls: 1,
      rarity_raw: 'Always',
      rarity_fraction: 1,
      rare_drop_table: 0,
      needs_exact_rarity: null,
      drop_value: 15
    });

    const chicken = drops.find((d) => d.item_name === 'raw  chicken');
    expect(chicken.item_id).toBe(2138); // normalized-name join

    const tarromin = drops.find((d) => d.item_name === 'Grimy tarromin');
    expect(tarromin).toMatchObject({
      page_name: 'Hobgoblin',
      dropped_from: 'Hobgoblin#Level 15',
      item_id: 199,
      quantity_low: 1,
      quantity_high: 3,
      rolls: 2
    });
    expect(tarromin.rarity_fraction).toBeCloseTo(1 / 130, 12);

    const key = drops.find((d) => d.item_name === 'Crystal key');
    expect(key).toMatchObject({ rare_drop_table: 1, needs_exact_rarity: 'yes', item_id: 985 });
    expect(key.rarity_fraction).toBeCloseTo(1 / 570653.61, 12);

    const unknown = drops.find((d) => d.item_name === 'Unknown item');
    expect(unknown.item_id).toBeNull();
    expect(unknown.rarity_raw).toBe('Rare');
    expect(unknown.rarity_fraction).toBeNull();

    expect(dropHarvest.getDropsHarvestStatus()).toMatchObject({
      status: 'done',
      monsters: 2,
      imported: 5,
      unresolved: 1,
      skipped: 1,
      progress: { monsters: MONSTER_ROWS.length, drops: DROP_ROWS.length }
    });
    expect(typeof dropHarvest.getDropsHarvestStatus().last_harvest).toBe('string');
  });

  it('counts an unresolved dropped item without dropping its row', async () => {
    primeBuckets([DROP_ROWS[4]], []);
    await dropHarvest.runDropHarvest();

    const row = getDatabase().prepare('SELECT * FROM monster_drops').get();
    expect(row).toMatchObject({ item_name: 'Unknown item', item_id: null });
    expect(dropHarvest.getDropsHarvestStatus().unresolved).toBe(1);
    expect(dropHarvest.getDropsHarvestStatus().imported).toBe(1);
  });

  it('re-running upserts instead of duplicating and keeps row ids stable', async () => {
    primeBuckets();
    await dropHarvest.runDropHarvest();
    const db = getDatabase();
    const before = {
      monsters: db.prepare('SELECT id, page_name, version_anchor FROM monsters ORDER BY id').all(),
      drops: db.prepare('SELECT id, page_name, line_key FROM monster_drops ORDER BY id').all()
    };

    await dropHarvest.runDropHarvest();

    expect(db.prepare('SELECT id, page_name, version_anchor FROM monsters ORDER BY id').all()).toEqual(before.monsters);
    expect(db.prepare('SELECT id, page_name, line_key FROM monster_drops ORDER BY id').all()).toEqual(before.drops);
    expect(db.prepare('SELECT COUNT(*) AS n FROM monster_drops').get().n).toBe(5);
  });

  it('stores Drop Value and refreshes it on a later harvest', async () => {
    primeBuckets();
    await dropHarvest.runDropHarvest();
    const db = getDatabase();
    expect(db.prepare("SELECT drop_value FROM monster_drops WHERE item_name = 'Bones'").get().drop_value).toBe(15);

    // The wiki edits Bones' stated value. The line identity is the raw line
    // hash, so the edited line is a new row and the old one is swept; what
    // matters here is that the Value column exists once and carries the new
    // number after the harvest.
    const edited = DROP_ROWS.map((row, index) => {
      if (index !== 0) return row;
      const data = { ...JSON.parse(row.drop_json), 'Drop Value': 16 };
      return { ...row, drop_json: JSON.stringify(data) };
    });
    primeBuckets(edited);
    await dropHarvest.runDropHarvest();

    expect(db.prepare("SELECT drop_value FROM monster_drops WHERE item_name = 'Bones'").get().drop_value).toBe(16);
    expect(db.prepare('SELECT COUNT(*) AS n FROM monster_drops').get().n).toBe(5);
    const columns = db.prepare('PRAGMA table_info(monster_drops)').all().filter((c) => c.name === 'drop_value');
    expect(columns).toHaveLength(1);
  });

  it('adds the Drop Value column idempotently', () => {
    const db = getDatabase();
    dropHarvest.ensureDropValueColumn(db);
    dropHarvest.ensureDropValueColumn(db);
    expect(db.prepare('PRAGMA table_info(monster_drops)').all().filter((c) => c.name === 'drop_value')).toHaveLength(1);
  });

  it('sweeps rows absent from a later successful harvest', async () => {
    primeBuckets();
    await dropHarvest.runDropHarvest();

    primeBuckets([DROP_ROWS[0]], [MONSTER_ROWS[0]]);
    await dropHarvest.runDropHarvest();

    const db = getDatabase();
    expect(db.prepare('SELECT COUNT(*) AS n FROM monster_drops').get().n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM monsters').get().n).toBe(1);
    expect(db.prepare('SELECT item_name FROM monster_drops').get().item_name).toBe('Bones');
  });

  it.each(['infobox_monster', 'dropsline'])(
    'leaves the store untouched and records an error when the %s bucket fails',
    async (failing) => {
      primeBuckets();
      await dropHarvest.runDropHarvest();
      const before = {
        drops: getDatabase().prepare('SELECT COUNT(*) AS n FROM monster_drops').get().n,
        monsters: getDatabase().prepare('SELECT COUNT(*) AS n FROM monsters').get().n
      };

      fetchAllRows.mockImplementation(async (table) => {
        if (table === failing) throw new Error('bucket down');
        return table === 'infobox_monster' ? MONSTER_ROWS : DROP_ROWS;
      });
      // The run promise always resolves: the failure is recorded, not thrown.
      await expect(dropHarvest.runDropHarvest()).resolves.toBeUndefined();

      expect(dropHarvest.getDropsHarvestStatus().status).toBe('error');
      expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM monster_drops').get().n).toBe(before.drops);
      expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM monsters').get().n).toBe(before.monsters);

      // Recover: a later successful run flips the status back to done.
      primeBuckets();
      await dropHarvest.runDropHarvest();
      expect(dropHarvest.getDropsHarvestStatus().status).toBe('done');
    }
  );

  it('never writes when the item catalogue is unavailable', async () => {
    primeBuckets();
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('catalogue down'));
    await dropHarvest.runDropHarvest();

    expect(dropHarvest.getDropsHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM monster_drops').get().n).toBe(0);
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM monsters').get().n).toBe(0);
  });
});
