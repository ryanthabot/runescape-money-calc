const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.requireActual('../src/services/wikiBucket').buildQuery,
  API_URL: 'https://example.invalid'
}));

const { getDatabase, getOne, getAll } = require('../src/models/database');
const { fetchAllRows, buildQuery } = require('../src/services/wikiBucket');
const cookingHarvest = require('../src/services/cookingHarvest');
const { foodFromRow } = cookingHarvest;
const weirdgloop = require('../src/services/weirdgloop');
const methodsSeed = require('../src/services/methodsSeed');
const FIXTURE = require('./fixtures/cooking-foods.json');

// A catalogue that can resolve the fixture's fish, meats and a shark, in the
// recorded fish-profit prices where the calculator test replays them.
const CATALOGUE = [
  { id: 321, name: 'Raw shrimps', price: 948, value: 5, icon: null, highalch: 0 },
  { id: 315, name: 'Shrimps', price: 698, value: 5, icon: null, highalch: 0 },
  { id: 322, name: 'Raw sardine', price: 485, value: 10, icon: null, highalch: 0 },
  { id: 325, name: 'Sardine', price: 12, value: 10, icon: null, highalch: 0 },
  { id: 339, name: 'Raw cod', price: 200, value: 25, icon: null, highalch: 0 },
  { id: 337, name: 'Cod', price: 100, value: 50, icon: null, highalch: 0 },
  { id: 371, name: 'Raw swordfish', price: 305, value: 120, icon: null, highalch: 40 },
  { id: 373, name: 'Swordfish', price: 119, value: 220, icon: null, highalch: 80 },
  { id: 383, name: 'Raw shark', price: 371, value: 200, icon: null, highalch: 80 },
  { id: 385, name: 'Shark', price: 227, value: 400, icon: null, highalch: 160 },
  { id: 2136, name: 'Raw rat meat', price: 55, value: 1, icon: null, highalch: 0 },
  { id: 2140, name: 'Raw bear meat', price: 60, value: 1, icon: null, highalch: 0 },
  { id: 2132, name: 'Raw chicken', price: 70, value: 1, icon: null, highalch: 0 },
  { id: 2138, name: 'Cooked chicken', price: 80, value: 1, icon: null, highalch: 0 }
];

function clearStore() {
  getDatabase().exec('DELETE FROM cooking_foods; DELETE FROM harvest_meta;');
}

function primeBucket(rows) {
  fetchAllRows.mockImplementation(async (bucket, select, options, onProgress) => {
    if (bucket !== 'recipe') return [];
    if (onProgress) onProgress(rows.length);
    return rows;
  });
}

beforeEach(async () => {
  clearStore();
  fetchAllRows.mockReset();
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
});

describe('the recorded bucket answer', () => {
  it('carries the wiki pages and revisions the route cites', () => {
    const titles = FIXTURE.wiki_revisions.map((r) => r.title);
    expect(titles).toContain('Cooking/Burn level');
    expect(titles).toContain('Calculator:Cooking/Fish profit');
    expect(titles).toContain('Module:Cooking burn level table');
    for (const page of FIXTURE.wiki_revisions) {
      expect(page.revision_id).toBeGreaterThan(0);
    }
    expect(FIXTURE.rows.length).toBe(172);
  });
});

describe('foodFromRow (the wiki module\'s own row rules)', () => {
  it('parses the recorded Cod row: level, XP and the per-variant stop-burn levels verbatim', () => {
    const source = FIXTURE.rows.find((row) => row.page_name === 'Cod');
    const parsed = foodFromRow(source, new Map());
    expect(parsed).not.toBeNull();
    expect(parsed.row.page_name).toBe('Cod');
    expect(parsed.row.raw_name).toBe('Raw cod');
    expect(parsed.row.cooked_name).toBe('Cod');
    expect(parsed.row.level).toBe(18);
    expect(parsed.row.xp).toBe(75);
    // The wiki's own distinction, kept verbatim: range 49, fire 51,
    // Cook-o-matic 46, no gauntlets level stated.
    expect(parsed.row.stops_burning_range).toBe('49');
    expect(parsed.row.stops_burning_fire).toBe('51');
    expect(parsed.row.stops_burning_cook_o_matic).toBe('46');
    expect(parsed.row.stops_burning_gauntlets_range).toBeNull();
    expect(parsed.row.stops_burning_gauntlets_fire).toBeNull();
    expect(parsed.row.ticks).toBe('4');
    expect(parsed.row.members).toBe(1);
  });

  it('keeps "Never" and "Unknown" as the wiki states them', () => {
    const shark = foodFromRow(FIXTURE.rows.find((row) => row.page_name === 'Shark'), new Map());
    expect(shark.row.stops_burning_range).toBe('Never');
    // The gauntlets level the wiki states for sharks.
    expect(shark.row.stops_burning_gauntlets_range).toBe('94');
    const meat = foodFromRow(FIXTURE.rows.find((row) => row.page_name === 'Cooked meat'), new Map());
    expect(meat.row.stops_burning_cook_o_matic).toBe('Unknown');
  });

  it('skips the Bake Pie spell and rows without a Cooking skill entry, like the wiki module', () => {
    const bakePie = FIXTURE.rows.find((row) => {
      const p = JSON.parse(row.production_json);
      return p.process === 'Bake Pie';
    });
    expect(foodFromRow(bakePie, new Map())).toBeNull();
    const noCooking = FIXTURE.rows.find((row) => {
      const p = JSON.parse(row.production_json);
      return !(p.skills || []).some((s) => s && s.name === 'Cooking');
    });
    expect(noCooking).toBeDefined();
    expect(foodFromRow(noCooking, new Map())).toBeNull();
  });

  it('drops a malformed JSON column and a row with no raw or cooked name', () => {
    expect(foodFromRow({ page_name: 'X', production_json: '{oops' }, new Map())).toBeNull();
    expect(foodFromRow({ page_name: 'X', production_json: '{"skills":[]}' }, new Map())).toBeNull();
    expect(foodFromRow({ page_name: '', production_json: '{}' }, new Map())).toBeNull();
  });

  it('resolves catalogue ids and counts an unknown food as unresolved, never dropped', () => {
    const byName = new Map(CATALOGUE.map((item) => [item.name.toLowerCase(), item]));
    const source = FIXTURE.rows.find((row) => row.page_name === 'Cod');
    const parsed = foodFromRow(source, byName);
    expect(parsed.row.raw_item_id).toBe(339);
    expect(parsed.row.cooked_item_id).toBe(337);
    expect(parsed.unresolved).toBe(0);

    const unknown = foodFromRow(
      { page_name: 'Mystery', production_json: JSON.stringify({
        skills: [{ name: 'Cooking', level: '1', experience: '30' }],
        materials: [{ name: 'Raw mystery' }],
        outputs: [{ name: 'Mystery' }]
      }) },
      byName
    );
    expect(unknown.row.raw_item_id).toBeNull();
    expect(unknown.row.cooked_item_id).toBeNull();
    expect(unknown.unresolved).toBe(2);
  });

  it('keys variants by page, raw food and facility', () => {
    const byName = new Map(CATALOGUE.map((item) => [item.name.toLowerCase(), item]));
    const chicken = FIXTURE.rows.filter((row) => row.page_name === 'Cooked chicken');
    expect(chicken.length).toBeGreaterThan(1);
    const keys = chicken.map((row) => foodFromRow(row, byName).row.store_key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('runCookingHarvest over the recorded fixture', () => {
  it('fills the store with the fixture\'s usable rows and counts the module\'s exclusions', async () => {
    primeBucket(FIXTURE.rows);
    await cookingHarvest.runCookingHarvest();

    // 172 recorded rows: 11 Bake Pie and 6 without a Cooking skill entry
    // skipped by the wiki module's own rules, 155 stored (no duplicates).
    const status = cookingHarvest.getCookingHarvestStatus();
    expect(status.status).toBe('done');
    expect(getOne("SELECT value FROM harvest_meta WHERE key = 'cooking_foods_imported'").value).toBe('155');
    expect(getOne("SELECT value FROM harvest_meta WHERE key = 'cooking_foods_skipped'").value).toBe('17');

    const stored = getAll('SELECT * FROM cooking_foods');
    expect(stored).toHaveLength(155);
    const cod = stored.find((row) => row.page_name === 'Cod');
    expect(cod.level).toBe(18);
    expect(cod.xp).toBe(75);
    expect(cod.raw_item_id).toBe(339);
    expect(cod.cooked_item_id).toBe(337);
    // Unresolved names stay in the store with null ids and are counted.
    const unresolved = getOne("SELECT value FROM harvest_meta WHERE key = 'cooking_foods_unresolved'");
    expect(Number(unresolved.value)).toBeGreaterThan(0);
  });

  it('sweeps rows the next harvest no longer states', async () => {
    primeBucket(FIXTURE.rows);
    await cookingHarvest.runCookingHarvest();
    expect(getAll('SELECT * FROM cooking_foods')).toHaveLength(155);

    primeBucket(FIXTURE.rows.filter((row) => row.page_name === 'Cod'));
    await cookingHarvest.runCookingHarvest();
    const stored = getAll('SELECT * FROM cooking_foods');
    expect(stored).toHaveLength(1);
    expect(stored[0].page_name).toBe('Cod');
  });

  it('leaves the previous store untouched when the bucket read fails', async () => {
    primeBucket(FIXTURE.rows);
    await cookingHarvest.runCookingHarvest();
    fetchAllRows.mockRejectedValueOnce(new Error('bucket down'));
    await cookingHarvest.runCookingHarvest();
    const status = cookingHarvest.getCookingHarvestStatus();
    expect(status.status).toBe('error');
    expect(getAll('SELECT * FROM cooking_foods')).toHaveLength(155);
  });
});

describe('the harvest lifecycle routes', () => {
  const request = require('supertest');
  const app = require('../src/index');

  it('GET /api/cooking/harvest-status answers the lifecycle without starting a run', async () => {
    const res = await request(app).get('/api/cooking/harvest-status').expect(200);
    expect(['idle', 'running', 'error']).toContain(res.body.status);
    expect(cookingHarvest.isRunning()).toBe(false);
  });

  it('POST /api/cooking/harvest answers 202 and fills the store from the recorded fixture', async () => {
    primeBucket(FIXTURE.rows);
    const res = await request(app).post('/api/cooking/harvest').expect(202);
    expect(res.body).toEqual({ status: 'running' });
    // The run is awaited via a second status read (the route joins the run).
    await cookingHarvest.runCookingHarvest();
    expect(getOne("SELECT value FROM harvest_meta WHERE key = 'cooking_foods_imported'").value).toBe('155');
  });

  it('a second POST while a run is in flight answers 409', async () => {
    // Hold the bucket read open so the run stays in flight while the POST
    // arrives, then release it so no run leaks into the next test.
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    fetchAllRows.mockImplementationOnce(() => gate);
    const first = cookingHarvest.runCookingHarvest();
    const res = await request(app).post('/api/cooking/harvest').expect(409);
    expect(res.body.error.message).toBe('Cooking harvest already running');
    release([]);
    await first;
  });
});

describe('buildQuery', () => {
  it('renders the wiki module\'s category where as the bare-string Bucket condition', () => {
    const query = buildQuery('recipe', ['page_name', 'production_json'], {
      whereCategory: cookingHarvest.COOKING_CATEGORY,
      limit: 500
    });
    expect(query).toBe(
      "bucket('recipe').select('page_name','production_json')" +
        ".where('Category:Food with conditional burn immunity').limit(500).offset(0).run()"
    );
  });
});

describe('listRows (the structural-check loader)', () => {
  it('serves every stored pair minus the pairs Methods already carries as seeds', async () => {
    await methodsSeed.ensureSeeded();
    primeBucket(FIXTURE.rows);
    await cookingHarvest.runCookingHarvest();

    const rows = cookingHarvest.listRows();
    // 155 stored pairs minus the four the curated seeds already produce
    // (Swordfish and Shark under Cooking — the Swordfish/Shark pages cook
    // both the plain and the big variants into them).
    expect(rows).toHaveLength(151);

    for (const row of rows) {
      expect(row.calculator).toBe('cooking');
      expect(typeof row.label).toBe('string');
      expect(typeof row.wiki_page).toBe('string');
      expect(row.skill).toBe('Cooking');
      expect(Array.isArray(row.outputs)).toBe(true);
      expect(row.outputs).toHaveLength(1);
      expect(typeof row.outputs[0].name).toBe('string');
    }

    // The two seed-covered pairs are the loader's only exclusions, named.
    const cooked = new Set(rows.map((row) => row.outputs[0].name));
    expect(cooked.has('Swordfish')).toBe(false);
    expect(cooked.has('Shark')).toBe(false);
    expect(cooked.has('Cod')).toBe(true);
    expect(cooked.has('Shrimps')).toBe(true);

    // The store keeps the wiki's truth even for the excluded pairs; the
    // exclusion is derived from the methods table, not the store.
    const stored = getAll('SELECT cooked_name FROM cooking_foods');
    const storedNames = new Set(stored.map((row) => row.cooked_name));
    expect(storedNames.has('Swordfish')).toBe(true);
    expect(storedNames.has('Shark')).toBe(true);

    // The cited pages are the recipe pages, never the seed methods' own
    // page (the structural page check compares these strings).
    const codRow = rows.find((row) => row.outputs[0].name === 'Cod');
    expect(codRow.wiki_page).toBe('Cod');
    // Catalogue ids ride beside the names where the harvest resolved them.
    expect(codRow.outputs[0].id).toBe(337);
  });
});
