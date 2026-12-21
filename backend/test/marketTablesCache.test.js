const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/geCatalogue', () => ({ fetchWholeCatalogue: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const { getDatabase } = require('../src/models/database');

// The list-building full scans market.js runs per request at the issue's
// filing: listBossTables' monsters scan and its drop-count group, the
// drops-only fallback DISTINCT it runs when monsters is empty, and
// listCollectionTables' archaeology scans. The cache tests count prepares of
// exactly these statements across repeated requests.
const BOSS_MONSTERS_SCAN =
  'SELECT page_name, name, version_anchor FROM monsters ORDER BY page_name, version_anchor';
const BOSS_DROPS_FALLBACK = 'SELECT DISTINCT page_name FROM monster_drops ORDER BY page_name';
const BOSS_DROPS_COUNTS =
  'SELECT page_name, COUNT(DISTINCT item_name) AS n FROM monster_drops GROUP BY page_name';
const COLLECTIONS_SCAN = 'SELECT page_name, name FROM archaeology_collections ORDER BY page_name';
const COLLECTION_ARTEFACT_COUNTS =
  'SELECT collection_page_name, COUNT(*) AS n FROM archaeology_collection_artefacts GROUP BY collection_page_name';
const GE_CATEGORY_COUNTS =
  'SELECT category_id, COUNT(*) AS n FROM ge_category_items GROUP BY category_id';

beforeEach(() => {
  const db = getDatabase();
  db.exec(
    'DELETE FROM monsters; DELETE FROM monster_drops; DELETE FROM harvest_meta;' +
      ' DELETE FROM ge_category_items;' +
      ' DELETE FROM archaeology_artefact_materials; DELETE FROM archaeology_artefacts;' +
      ' DELETE FROM archaeology_collection_artefacts; DELETE FROM archaeology_collections;'
  );
});

function seedBoss(pageName, name, drops) {
  const db = getDatabase();
  db.prepare('INSERT INTO monsters (page_name, version_anchor, name) VALUES (?, ?, ?)').run(
    pageName,
    '',
    name || pageName
  );
  const insertDrop = db.prepare(
    'INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)'
  );
  (drops || ['Abyssal whip', 'Ghost drop']).forEach((itemName, i) => {
    insertDrop.run(pageName, 'k' + i, itemName, itemName === 'Abyssal whip' ? 4151 : null);
  });
}

// A harvest's sweep-write without the count moving: the same number of
// monster and drop rows land under a new page_name.
function replaceBoss(oldPageName, newPageName, name) {
  const db = getDatabase();
  db.prepare('DELETE FROM monsters WHERE page_name = ?').run(oldPageName);
  db.prepare('DELETE FROM monster_drops WHERE page_name = ?').run(oldPageName);
  seedBoss(newPageName, name, ['Abyssal whip', 'Ghost drop']);
}

function setHarvestMeta(key, value) {
  getDatabase()
    .prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)')
    .run(key, value);
}

function seedCollection(pageName, name, artefactCount) {
  const db = getDatabase();
  db.prepare('INSERT INTO archaeology_collections (page_name, name, level) VALUES (?, ?, ?)').run(
    pageName,
    name || pageName,
    42
  );
  const artefacts = artefactCount === undefined ? ['Abyssal whip', 'Ythris awakening'] : ['Abyssal whip'];
  const insertMember = db.prepare(
    'INSERT INTO archaeology_collection_artefacts (collection_page_name, artefact_page_name, position, item_id) VALUES (?, ?, ?, ?)'
  );
  artefacts.forEach((artefactPageName, i) => {
    insertMember.run(pageName, artefactPageName, i + 1, artefactPageName === 'Abyssal whip' ? 4151 : null);
  });
}

// Count every prepare of the scan statements while `fn` runs. The database is
// a per-file singleton, so wrapping the instance's prepare sees exactly what
// the routes prepare.
async function countScansDuring(fn) {
  const db = getDatabase();
  const counts = new Map();
  const original = db.prepare;
  db.prepare = (sql, ...args) => {
    counts.set(sql, (counts.get(sql) || 0) + 1);
    return original.apply(db, [sql, ...args]);
  };
  try {
    return { result: await fn(), counts };
  } finally {
    delete db.prepare;
  }
}

// price_meta.age_seconds is a live clock; blank it so responses taken moments
// apart compare field for field.
function stripAge(body) {
  const copy = JSON.parse(JSON.stringify(body));
  if (copy.price_meta) copy.price_meta.age_seconds = 0;
  return copy;
}

const tableIds = (res) => res.body.tables.map((table) => String(table.id));

describe('market table list caching (issue #593)', () => {
  it('builds the boss and collection lists once and reuses them across /tables and :slug requests', async () => {
    seedBoss('TestBoss', 'TestBoss');
    seedCollection('TestCollection', 'TestCollection');

    const { counts } = await countScansDuring(async () => {
      await request(app).get('/api/market/tables');
      await request(app).get('/api/market/tables');
      await request(app).get('/api/market/tables/testboss');
      await request(app).get('/api/market/tables/testcollection');
    });

    // One build per list serves every request — both slug reads included,
    // since they resolve bosses and collections from the same cached list.
    // Before the cache each request re-ran the full scans: four monsters
    // scans, four drop-count groups, two collection scans here.
    expect(counts.get(BOSS_MONSTERS_SCAN)).toBe(1);
    expect(counts.get(BOSS_DROPS_COUNTS)).toBe(1);
    expect(counts.get(COLLECTIONS_SCAN)).toBe(1);
    expect(counts.get(COLLECTION_ARTEFACT_COUNTS)).toBe(1);
    // monsters held rows, so the drops-only fallback never ran.
    expect(counts.get(BOSS_DROPS_FALLBACK) || 0).toBe(0);
  });

  it('cached responses stay field for field identical to the cold-built ones', async () => {
    // Shapes distinct from the earlier tests' cached stamps (different row
    // counts), so this test's first request rebuilds from its own fixtures —
    // a direct store write that keeps the counts is the harvests' contract to
    // re-stamp harvest_meta, as the rename test below models.
    seedBoss('Giant mole', 'Giant mole', ['Abyssal whip']);
    seedCollection('Test dustheap', 'Test dustheap II', 1);

    const coldList = await request(app).get('/api/market/tables');
    const coldBoss = await request(app).get('/api/market/tables/giant-mole');
    const coldCollection = await request(app).get('/api/market/tables/test-dustheap');

    const warmList = await request(app).get('/api/market/tables');
    const warmBoss = await request(app).get('/api/market/tables/boss:Giant%20mole');
    const warmCollection = await request(app).get('/api/market/tables/collection:Test%20dustheap');

    expect(warmList.status).toBe(200);
    expect(warmBoss.status).toBe(200);
    expect(warmCollection.status).toBe(200);
    expect(stripAge(warmList.body)).toEqual(stripAge(coldList.body));
    expect(stripAge(warmBoss.body)).toEqual(stripAge(coldBoss.body));
    expect(stripAge(warmCollection.body)).toEqual(stripAge(coldCollection.body));
  });

  it('a newly harvested boss appears in the cached list without a restart', async () => {
    await request(app).get('/api/market/tables'); // cold build; no bosses yet
    seedBoss('TestBoss', 'TestBoss'); // a drop harvest lands

    const res = await request(app).get('/api/market/tables');
    expect(tableIds(res).filter((id) => id === 'boss:testboss')).toEqual(['boss:testboss']);
    expect(res.body.tables.find((t) => t.id === 'boss:testboss')).toEqual({
      id: 'boss:testboss',
      name: 'TestBoss',
      item_count: 2
    });
    const page = await request(app).get('/api/market/tables/testboss');
    expect(page.status).toBe(200);
    expect(page.body.items).toHaveLength(2);
  });

  it('a newly harvested collection appears in the cached list without a restart', async () => {
    await request(app).get('/api/market/tables'); // cold build; no collections yet
    seedCollection('TestCollection', 'TestCollection'); // an archaeology harvest lands

    const res = await request(app).get('/api/market/tables');
    expect(res.body.tables.find((t) => t.id === 'collection:testcollection')).toEqual({
      id: 'collection:testcollection',
      name: 'TestCollection',
      item_count: 2
    });
    const page = await request(app).get('/api/market/tables/testcollection');
    expect(page.status).toBe(200);
    expect(page.body.items).toHaveLength(2);
  });

  it('a harvest that re-stamps without moving the counts still refreshes the list', async () => {
    seedBoss('Old page', 'Old page');
    const before = await request(app).get('/api/market/tables');
    expect(tableIds(before)).toContain('boss:old-page');
    expect(tableIds(before)).not.toContain('boss:renamed-page');

    // The sweep-write of a harvest whose page renamed but whose row counts
    // did not move, followed by the harvest's own re-stamp of
    // harvest_meta.drops_last_harvest — exactly what dropHarvest lands.
    replaceBoss('Old page', 'Renamed page', 'Renamed page');
    setHarvestMeta('drops_last_harvest', new Date().toISOString());

    const res = await request(app).get('/api/market/tables');
    expect(tableIds(res)).toContain('boss:renamed-page');
    expect(tableIds(res)).not.toContain('boss:old-page');
    expect(res.body.tables.find((t) => t.id === 'boss:renamed-page')).toEqual({
      id: 'boss:renamed-page',
      name: 'Renamed page',
      item_count: 2
    });
    const page = await request(app).get('/api/market/tables/renamed-page');
    expect(page.status).toBe(200);
    expect(page.body.table).toEqual({ id: 'boss:renamed-page', name: 'Renamed page', kind: 'boss' });
  });

  it('serves the drops-only fallback list identically from the cache', async () => {
    // No monsters rows at all: the boss list falls back to DISTINCT
    // monster_drops pages, and the cached list must reproduce that exactly.
    const db = getDatabase();
    const insertDrop = db.prepare(
      'INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)'
    );
    insertDrop.run('DropsOnlyBoss', 'k1', 'Abyssal whip', 4151);
    insertDrop.run('DropsOnlyBoss', 'k2', 'Ghost drop', null);

    const cold = await request(app).get('/api/market/tables');
    expect(cold.body.tables.find((t) => t.id === 'boss:dropsonlyboss')).toEqual({
      id: 'boss:dropsonlyboss',
      name: 'DropsOnlyBoss',
      item_count: 2
    });

    const warm = await request(app).get('/api/market/tables');
    expect(warm.body.tables.find((t) => t.id === 'boss:dropsonlyboss')).toEqual(
      cold.body.tables.find((t) => t.id === 'boss:dropsonlyboss')
    );

    const page = await request(app).get('/api/market/tables/dropsonlyboss');
    expect(page.status).toBe(200);
    expect(page.body.table).toEqual({
      id: 'boss:dropsonlyboss',
      name: 'DropsOnlyBoss',
      kind: 'boss'
    });
    expect(page.body.items).toHaveLength(2);
  });
});

// --- the GE category membership counts (issue #724) -------------------------

let categoryStamp = 0;

// A harvest's store write: replace the membership rows and re-stamp the
// catalogue's harvest_meta timestamp, uniquely per test, so a count map
// cached for an earlier test never serves a later one.
function seedCategoryRows(rows) {
  const db = getDatabase();
  db.prepare('DELETE FROM ge_category_items').run();
  const insert = db.prepare(
    'INSERT INTO ge_category_items (category_id, item_id, name, members) VALUES (?, ?, ?, ?)'
  );
  for (const [categoryId, itemId] of rows) insert.run(categoryId, itemId, `Item ${itemId}`, 1);
  categoryStamp += 1;
  setHarvestMeta('ge_catalogue_last_harvest', `test-${categoryStamp}`);
}

const categoryEntry = (body, id) => body.tables.find((table) => table.id === id);

describe('GE category count caching (issue #724)', () => {
  it('builds the per-category counts once and reuses them across /tables requests', async () => {
    seedCategoryRows([
      [1, 4151],
      [1, 1342],
      [1, 901],
      [41, 1513]
    ]);

    let first;
    const { counts } = await countScansDuring(async () => {
      first = await request(app).get('/api/market/tables');
      await request(app).get('/api/market/tables');
      await request(app).get('/api/market/tables/1');
    });

    // One aggregate serves every request; the by-slug read never runs it.
    expect(counts.get(GE_CATEGORY_COUNTS)).toBe(1);
    expect(categoryEntry(first.body, 1)).toEqual({ id: 1, name: 'Ammo', item_count: 3 });
    expect(categoryEntry(first.body, 41)).toEqual({
      id: 41,
      name: 'Archaeology materials',
      item_count: 1
    });
    expect(categoryEntry(first.body, 2)).toEqual({ id: 2, name: 'Arrows', item_count: 0 });
  });

  it('rebuilds when rows are added without a re-stamp (the row count half of the stamp)', async () => {
    seedCategoryRows([[1, 4151]]);
    const before = await request(app).get('/api/market/tables');
    expect(categoryEntry(before.body, 1).item_count).toBe(1);

    // A direct write: the store's total moves, harvest_meta does not.
    getDatabase()
      .prepare(
        'INSERT INTO ge_category_items (category_id, item_id, name, members) VALUES (?, ?, ?, ?)'
      )
      .run(1, 1342, 'Rune sword', 0);

    const after = await request(app).get('/api/market/tables');
    expect(categoryEntry(after.body, 1).item_count).toBe(2);
  });

  it('rebuilds on a re-stamp that moves members without moving the row count', async () => {
    seedCategoryRows([
      [1, 4151],
      [1, 1342]
    ]);
    const before = await request(app).get('/api/market/tables');
    expect(categoryEntry(before.body, 1).item_count).toBe(2);
    expect(categoryEntry(before.body, 41).item_count).toBe(0);

    // The sweep-write of a harvest that renumbers a membership: the total is
    // unchanged, so only the timestamp can tell the cache it moved.
    const db = getDatabase();
    db.prepare('DELETE FROM ge_category_items WHERE category_id = 1 AND item_id = 1342').run();
    db.prepare(
      'INSERT INTO ge_category_items (category_id, item_id, name, members) VALUES (?, ?, ?, ?)'
    ).run(41, 1342, 'Rune sword', 0);
    categoryStamp += 1;
    setHarvestMeta('ge_catalogue_last_harvest', `moved-${categoryStamp}`);

    const after = await request(app).get('/api/market/tables');
    expect(categoryEntry(after.body, 1).item_count).toBe(1);
    expect(categoryEntry(after.body, 41).item_count).toBe(1);
  });
});
