const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/geCatalogue', () => ({ fetchWholeCatalogue: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// Issue #606: the slug space the stored data uses (wikiHarvest.js writes
// `wr-<slug>` / `mmg-<slug>` into the methods table with it, methods.js keeps
// custom slugs in it) is lowercase, non-alphanumeric runs collapsed to one
// dash, leading/trailing dashes stripped, CAPPED AT 64 CHARACTERS, never
// empty ('method' as the fallback). market.js recomputes the served boss and
// collection ids from the stored page names with its own copy of slugify,
// which has neither the cap nor the fallback — so a stored page name whose
// slug exceeds 64 characters was SERVED uncapped (disagreeing with the stored
// slug space), and an all-punctuation name served an empty slug ('boss:').
// These tests pin the served ids to the canonical, stored slug space. The
// expected slugs are spelled out, not computed, so the suite stands on its
// own against any implementation.
const LONG_PAGE =
  'The Ultra Magnificent Boss With An Extremely Long Wiki Page Name Indeed';
const LONG_SLUG_CAPPED =
  'the-ultra-magnificent-boss-with-an-extremely-long-wiki-page-name';
const LONG_SLUG_UNCAPPED =
  'the-ultra-magnificent-boss-with-an-extremely-long-wiki-page-name-indeed';
const PUNCTUATION_PAGE = '!!!';

let stampCounter = 0;

beforeEach(() => {
  const db = getDatabase();
  db.exec(
    'DELETE FROM monsters; DELETE FROM monster_drops; DELETE FROM harvest_meta;' +
      ' DELETE FROM archaeology_collections; DELETE FROM archaeology_collection_artefacts;' +
      ' DELETE FROM archaeology_artefacts;'
  );
  // A direct write that swaps the stores' content re-stamps the same way a
  // harvest does (the cache tests model this), uniquely per test, so the
  // tables caches built for an earlier test never serve a later one.
  stampCounter += 1;
  const setMeta = db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)');
  setMeta.run('drops_last_harvest', `test-${stampCounter}`);
  setMeta.run('archaeology_last_harvest', `test-${stampCounter}`);
  weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
});

function seedBoss(pageName) {
  const db = getDatabase();
  db.prepare('INSERT INTO monsters (page_name, version_anchor, name) VALUES (?, ?, ?)').run(
    pageName,
    '',
    pageName
  );
  db.prepare(
    'INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)'
  ).run(pageName, 'k1', 'Abyssal whip', 4151);
}

function seedCollection(pageName, name) {
  const db = getDatabase();
  db.prepare('INSERT INTO archaeology_collections (page_name, name, level) VALUES (?, ?, ?)').run(
    pageName,
    name || pageName,
    42
  );
}

const bossIds = (body) =>
  body.tables.filter((t) => typeof t.id === 'string' && t.id.startsWith('boss:')).map((t) => t.id);
const collectionIds = (body) =>
  body.tables
    .filter((t) => typeof t.id === 'string' && t.id.startsWith('collection:'))
    .map((t) => t.id);

describe('served boss slugs agree with the stored slug space (issue #606)', () => {
  it('serves a long stored page name with the capped slug, not the uncapped one', async () => {
    // Sanity: the literals describe the same name under the two semantics.
    expect(LONG_SLUG_UNCAPPED.length).toBeGreaterThan(64);
    expect(LONG_SLUG_CAPPED).toBe(LONG_SLUG_UNCAPPED.slice(0, 64));

    seedBoss(LONG_PAGE);
    const res = await request(app).get('/api/market/tables');
    expect(res.status).toBe(200);
    expect(bossIds(res.body)).toEqual(['boss:' + LONG_SLUG_CAPPED]);
  });

  it('resolves that table by its stored (capped) slug, with or without the boss: prefix', async () => {
    seedBoss(LONG_PAGE);
    for (const path of [
      '/api/market/tables/' + LONG_SLUG_CAPPED,
      '/api/market/tables/boss:' + LONG_SLUG_CAPPED
    ]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.body.table).toEqual({
        id: 'boss:' + LONG_SLUG_CAPPED,
        name: LONG_PAGE,
        kind: 'boss'
      });
      expect(res.body.items).toHaveLength(1);
    }
  });

  it('converges every spelling of the name onto the one capped table id', async () => {
    // The request key runs through the same capped helper as the page name,
    // so the uncapped spelling (pre-fix it was a table id of its own) now
    // slugifies onto the capped key and resolves the same single table —
    // the route's usual case/spacing forgiveness, one id per name.
    seedBoss(LONG_PAGE);
    const res = await request(app).get('/api/market/tables/' + LONG_SLUG_UNCAPPED);
    expect(res.status).toBe(200);
    expect(res.body.table.id).toBe('boss:' + LONG_SLUG_CAPPED);
  });

  it('falls back on an all-punctuation page name instead of serving an empty slug', async () => {
    seedBoss(PUNCTUATION_PAGE);
    const res = await request(app).get('/api/market/tables');
    expect(res.status).toBe(200);
    expect(bossIds(res.body)).toEqual(['boss:method']);
    for (const path of ['/api/market/tables/method', '/api/market/tables/boss:method']) {
      const resolved = await request(app).get(path);
      expect(resolved.status).toBe(200);
      expect(resolved.body.table.id).toBe('boss:method');
    }
  });
});

describe('served collection slugs agree with the stored slug space (issue #606)', () => {
  it('caps a long stored collection page name and never serves an empty slug', async () => {
    seedCollection(LONG_PAGE);
    seedCollection(PUNCTUATION_PAGE);
    const res = await request(app).get('/api/market/tables');
    expect(res.status).toBe(200);
    expect(collectionIds(res.body)).toEqual([
      'collection:method',
      'collection:' + LONG_SLUG_CAPPED
    ]);
    for (const id of collectionIds(res.body)) {
      const resolved = await request(app).get('/api/market/tables/' + encodeURIComponent(id));
      expect(resolved.status).toBe(200);
      expect(resolved.body.table.id).toBe(id);
    }
  });
});

describe('the stored tables walk: every served boss and collection id resolves', () => {
  it('each served id round-trips through GET /tables/:slug', async () => {
    seedBoss('Giant mole');
    seedBoss(LONG_PAGE);
    seedBoss(PUNCTUATION_PAGE);
    seedCollection('Test dustheap', 'Test dustheap II');
    seedCollection(LONG_PAGE);

    const res = await request(app).get('/api/market/tables');
    expect(res.status).toBe(200);
    const served = [...bossIds(res.body), ...collectionIds(res.body)];
    expect(served).toEqual([
      'boss:method',
      'boss:giant-mole',
      'boss:' + LONG_SLUG_CAPPED,
      'collection:test-dustheap',
      'collection:' + LONG_SLUG_CAPPED
    ]);
    for (const id of served) {
      const resolved = await request(app).get('/api/market/tables/' + encodeURIComponent(id));
      expect(resolved.status).toBe(200);
      expect(resolved.body.table.id).toBe(id);
    }
  });
});
