const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/geCatalogue', () => ({ fetchWholeCatalogue: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// Issue #685: slugify caps at 64 characters (issue #606's canonical slug
// space), and the curated-table ids are built from it ('boss:' + slugify(page
// name), 'collection:' + slugify(page name)). Two distinct page names whose
// first 64 slug characters are equal therefore produced the SAME id: the
// tables list showed a duplicate id, and GET /tables/:slug resolved it with
// Array#find, so only the first table could ever open. These tests pin the
// collision contract: only the colliding ids grow a deterministic suffix, the
// first name in page-name order keeps the plain slug, and every served id
// opens its own rows.
const SHARED_PREFIX =
  'The Ultra Magnificent Boss With An Extremely Long Wiki Page Name Indeed';
const COLLIDING_PAGE = SHARED_PREFIX + ' Two';
// Spelled out, not computed: the 64-character cap of the shared prefix.
const SHARED_SLUG =
  'the-ultra-magnificent-boss-with-an-extremely-long-wiki-page-name';

let stampCounter = 0;

beforeEach(() => {
  const db = getDatabase();
  db.exec(
    'DELETE FROM monsters; DELETE FROM monster_drops; DELETE FROM harvest_meta;' +
      ' DELETE FROM archaeology_collection_artefacts; DELETE FROM archaeology_collections;' +
      ' DELETE FROM archaeology_artefacts;'
  );
  // A direct write that swaps the stores' content re-stamps the same way a
  // harvest does, uniquely per test, so the tables caches built for an
  // earlier test never serve a later one.
  stampCounter += 1;
  const setMeta = db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)');
  setMeta.run('drops_last_harvest', `test-${stampCounter}`);
  setMeta.run('archaeology_last_harvest', `test-${stampCounter}`);
  weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
});

function seedBoss(pageName, dropNames) {
  const db = getDatabase();
  db.prepare('INSERT INTO monsters (page_name, version_anchor, name) VALUES (?, ?, ?)').run(
    pageName,
    '',
    pageName
  );
  const insertDrop = db.prepare(
    'INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)'
  );
  dropNames.forEach((itemName, i) => insertDrop.run(pageName, 'k' + i, itemName, null));
}

function seedCollection(pageName, artefactNames) {
  const db = getDatabase();
  db.prepare('INSERT INTO archaeology_collections (page_name, name, level) VALUES (?, ?, ?)').run(
    pageName,
    pageName,
    42
  );
  const insertMember = db.prepare(
    'INSERT INTO archaeology_collection_artefacts (collection_page_name, artefact_page_name, position, item_id) VALUES (?, ?, ?, ?)'
  );
  artefactNames.forEach((artefactPageName, i) => insertMember.run(pageName, artefactPageName, i + 1, null));
}

const idsByPrefix = (body, prefix) =>
  body.tables.filter((t) => typeof t.id === 'string' && t.id.startsWith(prefix)).map((t) => t.id);

const open = (id) => request(app).get('/api/market/tables/' + encodeURIComponent(id));

describe('two curated page names sharing a 64-character prefix (issue #685)', () => {
  it('lists two distinct boss ids instead of one duplicate', async () => {
    seedBoss(SHARED_PREFIX, ['Abyssal whip']);
    seedBoss(COLLIDING_PAGE, ['Coins']);

    const res = await request(app).get('/api/market/tables');
    expect(res.status).toBe(200);
    const ids = idsByPrefix(res.body, 'boss:');
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    // The first page name in the stable page-name order keeps the plain
    // 64-character slug; only the later colliding name is disambiguated.
    expect(ids[0]).toBe('boss:' + SHARED_SLUG);
    expect(ids[1]).toMatch(new RegExp('^boss:' + SHARED_SLUG + '-[0-9a-f]+$'));
  });

  it('opens each colliding boss table with its own drop rows', async () => {
    seedBoss(SHARED_PREFIX, ['Abyssal whip']);
    seedBoss(COLLIDING_PAGE, ['Coins']);

    const list = await request(app).get('/api/market/tables');
    const ids = idsByPrefix(list.body, 'boss:');
    const first = await open(ids[0]);
    const second = await open(ids[1]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.table.id).toBe(ids[0]);
    expect(second.body.table.id).toBe(ids[1]);
    expect(first.body.items.map((i) => i.name)).toEqual(['Abyssal whip']);
    expect(second.body.items.map((i) => i.name)).toEqual(['Coins']);
  });

  it('lists two distinct collection ids and opens each with its own artefacts', async () => {
    seedCollection(SHARED_PREFIX, ['Abyssal whip']);
    seedCollection(COLLIDING_PAGE, ['Coins']);

    const list = await request(app).get('/api/market/tables');
    const ids = idsByPrefix(list.body, 'collection:');
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toBe('collection:' + SHARED_SLUG);
    expect(ids[1]).toMatch(new RegExp('^collection:' + SHARED_SLUG + '-[0-9a-f]+$'));

    const first = await open(ids[0]);
    const second = await open(ids[1]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.table.id).toBe(ids[0]);
    expect(second.body.table.id).toBe(ids[1]);
    expect(first.body.items.map((i) => i.name)).toEqual(['Abyssal whip']);
    expect(second.body.items.map((i) => i.name)).toEqual(['Coins']);
  });

  it('keeps a single long page name on its plain 64-character slug, with no suffix', async () => {
    seedBoss(SHARED_PREFIX, ['Abyssal whip']);

    const res = await request(app).get('/api/market/tables');
    expect(idsByPrefix(res.body, 'boss:')).toEqual(['boss:' + SHARED_SLUG]);
    const page = await open('boss:' + SHARED_SLUG);
    expect(page.status).toBe(200);
    expect(page.body.table.id).toBe('boss:' + SHARED_SLUG);
  });

  it('leaves non-colliding ids exactly as they are today', async () => {
    // A sample pinned literally: these ids are published by the tables list
    // and may be bookmarked, so the collision fix must not touch them.
    seedBoss('Giant mole', ['Abyssal whip']);
    seedCollection('Test dustheap', ['Coins']);

    const res = await request(app).get('/api/market/tables');
    expect(idsByPrefix(res.body, 'boss:')).toEqual(['boss:giant-mole']);
    expect(idsByPrefix(res.body, 'collection:')).toEqual(['collection:test-dustheap']);
  });
});
