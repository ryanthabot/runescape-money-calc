const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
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

// Real rows recorded from the wiki's dropsline bucket for King Black Dragon
// (fixtures/dropsline-kbd.json): three "7/100" rune lines and the gloves whose
// main 1/100 carries a luck-tier Alt Rarities 1/99.
const KBD_ROWS = require('./fixtures/dropsline-kbd.json');

// The catalogue rows those lines join to, with round prices so the exact
// contributions are easy to state.
const KBD_ITEMS = [
  { id: 563, name: 'Law rune', members: true, price: 100 },
  { id: 560, name: 'Death rune', members: true, price: 200 },
  { id: 565, name: 'Blood rune', members: true, price: 300 },
  { id: 30300, name: 'Dragon Rider gloves', members: true, price: 1000 }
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
  // Every accepted shape: the wiki's certainty, its 1/N (decimal denominator
  // included) and the common-table N/M integers.
  it.each([
    ['Always', 1],
    ['always', 1],
    ['1/130', 1 / 130],
    ['1/570,653.61', 1 / 570653.61],
    ['7/100', 0.07],
    ['2/128', 2 / 128],
    ['3/128', 3 / 128],
    ['2/2', 1],
    [' 5 / 100 ', 0.05]
  ])('parses %p as an exact chance', (raw, expected) => {
    expect(dropHarvest.parseRarityFraction(raw)).toBeCloseTo(expected, 12);
  });

  // Every rejected shape stays null: never a guessed chance.
  it.each([
    '3/2',
    '0/128',
    '2.5/128',
    '~1/100',
    '1/128 (listed)',
    '2/128.5',
    '01/100',
    '1/0',
    'Rare',
    'Common',
    '',
    '   '
  ])('leaves %p unknown', (raw) => {
    expect(dropHarvest.parseRarityFraction(raw)).toBeNull();
  });

  it('leaves a missing rarity unknown', () => {
    expect(dropHarvest.parseRarityFraction(null)).toBeNull();
    expect(dropHarvest.parseRarityFraction(undefined)).toBeNull();
  });
});

describe('drop harvest lifecycle', () => {
  it('starts idle with no counters', async () => {
    const res = await request(app).get('/api/drops/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'idle', failed_at: null, last_success: null });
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
    expect(body.last_success.imported).toBe(0);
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
      last_success: {
        monsters: 2,
        imported: 5,
        unresolved: 1,
        skipped: 1,
        progress: { monsters: MONSTER_ROWS.length, drops: DROP_ROWS.length }
      }
    });
    expect(typeof dropHarvest.getDropsHarvestStatus().last_success.harvested_at).toBe('string');
  });

  it('parses N/M rarities and uses Alt Rarities only when the main rarity has no fraction', async () => {
    primeBuckets(
      [
        dropRow(
          { page_name: 'Boss', item_name: 'Bones' },
          { Rarity: '7/100', Rolls: 2, 'Quantity Low': 1, 'Quantity High': 1 }
        ),
        // A word rarity with the wiki's exact statement beside it: the alt is
        // read through the same parser.
        dropRow(
          { page_name: 'Boss', item_name: 'Raw chicken' },
          { Rarity: 'Rare', 'Alt Rarities': [{ value: 0.0078125, text: '1/128' }], Rolls: 1, 'Quantity Low': 1, 'Quantity High': 1 }
        ),
        // An exact main always wins over the luck-conditional alt.
        dropRow(
          { page_name: 'Boss', item_name: 'Crystal key' },
          { Rarity: '1/100', 'Alt Rarities': [{ value: 0.010101010101010102, text: '1/99' }], Rolls: 1, 'Quantity Low': 1, 'Quantity High': 1 }
        ),
        // The first alt entry that parses wins; an unparseable one is skipped
        // and the alt's numeric value is never used on its own.
        dropRow(
          { page_name: 'Boss', item_name: 'Grimy tarromin' },
          { Rarity: 'Rare', 'Alt Rarities': [{ value: 0.9, text: 'Rare' }, { value: 0.9, text: '1/2' }], Rolls: 1, 'Quantity Low': 1, 'Quantity High': 1 }
        )
      ],
      []
    );
    await dropHarvest.runDropHarvest();

    const rows = getDatabase().prepare('SELECT * FROM monster_drops').all();
    const byName = Object.fromEntries(rows.map((row) => [row.item_name, row]));

    expect(byName.Bones.rarity_raw).toBe('7/100');
    expect(byName.Bones.rarity_fraction).toBeCloseTo(0.07, 12);
    expect(byName.Bones.rolls).toBe(2);

    expect(byName['Raw chicken']).toMatchObject({ rarity_raw: 'Rare' });
    expect(byName['Raw chicken'].rarity_fraction).toBeCloseTo(1 / 128, 12);

    expect(byName['Crystal key']).toMatchObject({ rarity_raw: '1/100' });
    expect(byName['Crystal key'].rarity_fraction).toBeCloseTo(0.01, 12);

    expect(byName['Grimy tarromin'].rarity_fraction).toBeCloseTo(0.5, 12);
  });

  it('prices the harvested N/M rune lines exactly through the drop calculator', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(KBD_ITEMS);
    primeBuckets(KBD_ROWS, []);
    await dropHarvest.runDropHarvest();

    const rows = getDatabase().prepare('SELECT * FROM monster_drops').all();
    const gloves = rows.find((row) => row.item_name === 'Dragon Rider gloves');
    expect(gloves.rarity_raw).toBe('1/100');
    expect(gloves.rarity_fraction).toBeCloseTo(0.01, 12);

    const res = await request(app)
      .get('/api/calculators/drops')
      .query({ monster: 'King Black Dragon', kills_per_hour: 60 });
    expect(res.status).toBe(200);

    // Law: 7/100 x 50 x 100 = 350; Death: 7/100 x 50 x 200 = 700;
    // Blood: 7/100 x midpoint(30..40)=35 x 300 = 735; gloves: 1/100 x 1 x 1000 = 10.
    expect(res.body.value_per_kill.value).toBe(1795);
    expect(res.body.value_per_hour).toEqual({
      value: 1795 * 60,
      kills_per_hour: 60,
      kind: 'user-entered assumption',
      // As fresh as the stalest priced line that entered the sum: every line
      // is catalogue-priced, so the catalogue snapshot's instant (this suite
      // runs the real clock, so the age is only pinned as a number).
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    expect(res.body.value_per_kill.coverage).toEqual({
      lines: KBD_ROWS.length,
      included: KBD_ROWS.length,
      excluded: 0,
      excluded_by_reason: {}
    });
    for (const name of ['Law rune', 'Death rune', 'Blood rune']) {
      const line = res.body.drops.find((drop) => drop.item_name === name);
      expect(line).toMatchObject({ included: true, excluded_reason: null });
      expect(line.rarity.fraction).toBeCloseTo(0.07, 12);
    }
  });

  it('counts an unresolved dropped item without dropping its row', async () => {
    primeBuckets([DROP_ROWS[4]], []);
    await dropHarvest.runDropHarvest();

    const row = getDatabase().prepare('SELECT * FROM monster_drops').get();
    expect(row).toMatchObject({ item_name: 'Unknown item', item_id: null });
    expect(dropHarvest.getDropsHarvestStatus().last_success.unresolved).toBe(1);
    expect(dropHarvest.getDropsHarvestStatus().last_success.imported).toBe(1);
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
