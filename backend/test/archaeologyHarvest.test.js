const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const archaeologyHarvest = require('../src/services/archaeologyHarvest');
const { getDatabase } = require('../src/models/database');

// Catalogue rows for the name -> item id join. "Zaros effigy" and "Vellum"
// are deliberately absent: unresolved names are still stored with a null id.
const DUMP_ITEMS = [
  { id: 1, name: "'Hallowed Be the Everlight' painting", members: true, price: 100000 },
  { id: 2, name: 'Cobalt blue', members: true, price: 100 },
  { id: 3, name: 'White oak', members: true, price: 200 },
  { id: 4, name: 'Chronotes', members: true, price: 500 }
];

// Mirrors the live infobox_collection shape: repeated fields are arrays,
// numbers may arrive as strings, and page_name is the collection's page.
const COLLECTION_ROWS = [
  {
    page_name: 'Radiant Renaissance',
    name: 'Radiant Renaissance',
    level: '105',
    chronotes: 2730,
    artefacts: 3,
    collector: 'Art Critic Jacques',
    achievement: 'Art Critic Jacques: Radiant Renaissance',
    release_date: '30 March 2020',
    first: ['Replica Saradominist art'],
    first_quantity: [1],
    recurring: ['pylon battery', 'rex skeleton fragments'],
    recurring_quantity: [10, 5]
  },
  // The wiki module excludes this one by name.
  { page_name: 'Museum - Training Weapons', name: 'Museum - Training Weapons', level: 1, chronotes: 1, artefacts: 1 },
  { page_name: '', name: 'No page' }
];

const ARTEFACT_A = "'Hallowed Be the Everlight' painting";
const ARTEFACT_B = 'Zaros effigy';

// Mirrors infobox_collection_artefacts: the ordered membership.
const MEMBERSHIP_ROWS = [
  { collection: 'Radiant Renaissance', artefact: ARTEFACT_A, index: 2 },
  { collection: 'Radiant Renaissance', artefact: ARTEFACT_B, index: 1 },
  // A collection the harvest excluded, and one it never saw.
  { collection: 'Museum - Training Weapons', artefact: 'Training sword', index: 1 },
  { collection: 'Unknown collection', artefact: 'Orphan', index: 1 }
];

const ARTEFACT_INFO_ROWS = [
  { page_name: ARTEFACT_A, chronotes: 200 },
  { page_name: ARTEFACT_B, chronotes: 244 }
];

function recipeRow(pageName, outputs, production) {
  return {
    page_name: pageName,
    production_main_output: outputs,
    production_json: JSON.stringify(production)
  };
}

// production_json mirrors the live fields the harvest reads: skills and
// materials carry string numbers, and the damaged artefact is an input too.
const RECIPE_ROWS = [
  recipeRow(ARTEFACT_A, [ARTEFACT_A], {
    skills: [{ name: 'Archaeology', level: '105', experience: '24500.0' }],
    materials: [
      { name: `${ARTEFACT_A} (damaged)`, quantity: '1' },
      { name: 'Cobalt blue', quantity: '52' },
      { name: 'White oak', quantity: '16' },
      { name: 'Vellum', quantity: '16' }
    ]
  }),
  recipeRow(ARTEFACT_B, [ARTEFACT_B], {
    skills: [{ name: 'Archaeology', level: '81', experience: '12000' }],
    materials: [
      { name: `${ARTEFACT_B} (damaged)`, quantity: '1' },
      { name: 'Cobalt blue', quantity: '5' }
    ]
  })
];

function clearStore() {
  const db = getDatabase();
  db.exec(
    'DELETE FROM archaeology_artefact_materials; DELETE FROM archaeology_artefacts;' +
      ' DELETE FROM archaeology_collection_artefacts; DELETE FROM archaeology_collections;' +
      ' DELETE FROM harvest_meta;'
  );
}

beforeEach(() => {
  clearStore();
  fetchAllRows.mockReset();
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(DUMP_ITEMS);
});

function primeBuckets(overrides = {}) {
  const data = {
    collections: COLLECTION_ROWS,
    memberships: MEMBERSHIP_ROWS,
    recipes: RECIPE_ROWS,
    artefactInfo: ARTEFACT_INFO_ROWS,
    ...overrides
  };
  fetchAllRows.mockImplementation(async (table, select, options, onProgress) => {
    let rows;
    if (table === 'infobox_collection') rows = data.collections;
    else if (table === 'infobox_collection_artefacts') rows = data.memberships;
    else if (table === 'recipe') rows = data.recipes;
    else if (table === 'infobox_artefact') rows = data.artefactInfo;
    else rows = [];
    if (onProgress) onProgress(rows.length);
    return rows;
  });
}

describe('archaeology harvest lifecycle', () => {
  it('starts idle with no counters', async () => {
    const res = await request(app).get('/api/archaeology/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'idle',
      collections: 0,
      artefacts: 0,
      materials: 0,
      unresolved: 0,
      skipped: 0,
      progress: { collections: 0, artefacts: 0, recipes: 0 },
      last_harvest: null
    });
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", () => {
    const db = getDatabase();
    db.prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('archaeology_status', 'running')").run();
    expect(archaeologyHarvest.getArchaeologyHarvestStatus().status).toBe('error');
  });

  it('does not start a harvest when the status is read', async () => {
    await request(app).get('/api/archaeology/harvest-status');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchAllRows).not.toHaveBeenCalled();
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  it('accepts a start, returns 409 while one is running, then completes', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    fetchAllRows.mockImplementation((table) => (table === 'infobox_collection' ? gate : Promise.resolve([])));

    const first = await request(app).post('/api/archaeology/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/archaeology/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    const mid = await request(app).get('/api/archaeology/harvest-status');
    expect(mid.body.status).toBe('running');

    release([]);
    let body;
    for (let i = 0; i < 100; i++) {
      body = (await request(app).get('/api/archaeology/harvest-status')).body;
      if (body.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.status).toBe('done');
    expect(body.collections).toBe(0);
  });
});

describe('archaeology harvest store rules', () => {
  it('stores collections, ordered membership, artefact economics and materials', async () => {
    primeBuckets();
    await archaeologyHarvest.runArchaeologyHarvest();

    const db = getDatabase();
    const collections = db.prepare('SELECT * FROM archaeology_collections').all();
    expect(collections).toHaveLength(1); // the excluded and page-less rows are skipped
    expect(collections[0]).toMatchObject({
      page_name: 'Radiant Renaissance',
      name: 'Radiant Renaissance',
      level: 105,
      chronotes: 2730,
      artefacts_count: 3,
      collector: 'Art Critic Jacques',
      achievement: 'Art Critic Jacques: Radiant Renaissance',
      release_date: '30 March 2020'
    });
    expect(JSON.parse(collections[0].first)).toEqual(['Replica Saradominist art']);
    expect(JSON.parse(collections[0].first_quantity)).toEqual([1]);
    expect(JSON.parse(collections[0].recurring)).toEqual(['pylon battery', 'rex skeleton fragments']);
    expect(JSON.parse(collections[0].recurring_quantity)).toEqual([10, 5]);

    // The wiki module's recurring-content exclusion is part of the query.
    expect(fetchAllRows).toHaveBeenCalledWith(
      'infobox_collection',
      expect.any(Array),
      { whereNotCategory: 'Category:Recurring content' },
      expect.any(Function)
    );

    const membership = db
      .prepare('SELECT * FROM archaeology_collection_artefacts ORDER BY position')
      .all();
    expect(membership).toHaveLength(2); // only the kept collection
    expect(membership[0]).toMatchObject({ collection_page_name: 'Radiant Renaissance', artefact_page_name: ARTEFACT_B, position: 1, item_id: null });
    expect(membership[1]).toMatchObject({ collection_page_name: 'Radiant Renaissance', artefact_page_name: ARTEFACT_A, position: 2, item_id: 1 });

    const artefacts = db.prepare('SELECT * FROM archaeology_artefacts ORDER BY page_name').all();
    expect(artefacts).toHaveLength(2);
    const a = artefacts.find((row) => row.page_name === ARTEFACT_A);
    expect(a).toMatchObject({ item_id: 1, chronotes: 200, level: 105, experience: 24500 });
    const b = artefacts.find((row) => row.page_name === ARTEFACT_B);
    expect(b).toMatchObject({ item_id: null, chronotes: 244, level: 81, experience: 12000 });

    const materials = db.prepare('SELECT * FROM archaeology_artefact_materials ORDER BY artefact_page_name, material_name').all();
    expect(materials).toHaveLength(4); // each damaged input is excluded
    expect(materials.filter((row) => row.artefact_page_name === ARTEFACT_A)).toEqual([
      expect.objectContaining({ material_name: 'Cobalt blue', item_id: 2, quantity: 52 }),
      expect.objectContaining({ material_name: 'Vellum', item_id: null, quantity: 16 }),
      expect.objectContaining({ material_name: 'White oak', item_id: 3, quantity: 16 })
    ]);
    expect(materials.find((row) => row.artefact_page_name === ARTEFACT_B)).toMatchObject({
      material_name: 'Cobalt blue',
      item_id: 2,
      quantity: 5
    });

    expect(archaeologyHarvest.getArchaeologyHarvestStatus()).toMatchObject({
      status: 'done',
      collections: 1,
      artefacts: 2,
      materials: 4,
      unresolved: 2, // Zaros effigy + Vellum
      skipped: 4, // two collection rows, two membership rows
      progress: { collections: COLLECTION_ROWS.length, artefacts: MEMBERSHIP_ROWS.length, recipes: RECIPE_ROWS.length }
    });
    expect(typeof archaeologyHarvest.getArchaeologyHarvestStatus().last_harvest).toBe('string');
  });

  it('re-running upserts instead of duplicating and keeps row ids stable', async () => {
    primeBuckets();
    await archaeologyHarvest.runArchaeologyHarvest();
    const db = getDatabase();
    const snapshot = () => ({
      collections: db.prepare('SELECT id, page_name FROM archaeology_collections ORDER BY id').all(),
      membership: db.prepare('SELECT id, collection_page_name, artefact_page_name FROM archaeology_collection_artefacts ORDER BY id').all(),
      artefacts: db.prepare('SELECT id, page_name FROM archaeology_artefacts ORDER BY id').all(),
      materials: db.prepare('SELECT id, artefact_page_name, material_name FROM archaeology_artefact_materials ORDER BY id').all()
    });
    const before = snapshot();

    await archaeologyHarvest.runArchaeologyHarvest();

    expect(snapshot()).toEqual(before);
  });

  it('sweeps rows absent from a later successful harvest', async () => {
    primeBuckets();
    await archaeologyHarvest.runArchaeologyHarvest();

    primeBuckets({
      memberships: [MEMBERSHIP_ROWS[1]],
      recipes: [RECIPE_ROWS[1]],
      artefactInfo: [ARTEFACT_INFO_ROWS[1]]
    });
    await archaeologyHarvest.runArchaeologyHarvest();

    const db = getDatabase();
    expect(db.prepare('SELECT COUNT(*) AS n FROM archaeology_collections').get().n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM archaeology_collection_artefacts').get().n).toBe(1);
    expect(db.prepare('SELECT page_name FROM archaeology_artefacts').get().page_name).toBe(ARTEFACT_B);
    expect(db.prepare('SELECT COUNT(*) AS n FROM archaeology_artefact_materials').get().n).toBe(1);
  });

  it.each(['infobox_collection', 'infobox_collection_artefacts', 'recipe', 'infobox_artefact'])(
    'leaves the store untouched and records an error when the %s bucket fails',
    async (failing) => {
      primeBuckets();
      await archaeologyHarvest.runArchaeologyHarvest();
      const before = {
        collections: getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_collections').get().n,
        artefacts: getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_artefacts').get().n,
        materials: getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_artefact_materials').get().n
      };

      fetchAllRows.mockImplementation(async (table) => {
        if (table === failing) throw new Error('bucket down');
        if (table === 'infobox_collection') return COLLECTION_ROWS;
        if (table === 'infobox_collection_artefacts') return MEMBERSHIP_ROWS;
        if (table === 'recipe') return RECIPE_ROWS;
        return ARTEFACT_INFO_ROWS;
      });
      // The run promise always resolves: the failure is recorded, not thrown.
      await expect(archaeologyHarvest.runArchaeologyHarvest()).resolves.toBeUndefined();

      expect(archaeologyHarvest.getArchaeologyHarvestStatus().status).toBe('error');
      expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_collections').get().n).toBe(before.collections);
      expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_artefacts').get().n).toBe(before.artefacts);
      expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_artefact_materials').get().n).toBe(before.materials);

      // Recover: a later successful run flips the status back to done.
      primeBuckets();
      await archaeologyHarvest.runArchaeologyHarvest();
      expect(archaeologyHarvest.getArchaeologyHarvestStatus().status).toBe('done');
    }
  );

  it('never writes when the item catalogue is unavailable', async () => {
    primeBuckets();
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('catalogue down'));
    await archaeologyHarvest.runArchaeologyHarvest();

    expect(archaeologyHarvest.getArchaeologyHarvestStatus().status).toBe('error');
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_collections').get().n).toBe(0);
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_artefacts').get().n).toBe(0);
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM archaeology_artefact_materials').get().n).toBe(0);
  });
});
