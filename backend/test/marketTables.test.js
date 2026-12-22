const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/geCatalogue', () => ({ fetchWholeCatalogue: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const geCatalogue = require('../src/services/geCatalogue');
const { getDatabase } = require('../src/models/database');

// The stored membership the tests join against. 'Whip' shows the catalogue's
// name winning over the harvested one; 999999 has no catalogue entry; 901 is
// the mock's priced-nowhere item.
const STORE_ROWS = [
  { category_id: 1, item_id: 4151, name: 'Whip', members: 1 },
  { category_id: 1, item_id: 1342, name: 'Rune sword', members: 0 },
  { category_id: 1, item_id: 901, name: 'Unpriced relic', members: 1 },
  { category_id: 1, item_id: 999999, name: 'Ghost item', members: 0 },
  { category_id: 41, item_id: 1513, name: 'Magic logs', members: 1 }
];

beforeEach(() => {
  const db = getDatabase();
  db.exec(
    'DELETE FROM ge_category_items; DELETE FROM harvest_meta;' +
      ' DELETE FROM archaeology_artefact_materials; DELETE FROM archaeology_artefacts;' +
      ' DELETE FROM archaeology_collection_artefacts; DELETE FROM archaeology_collections;'
  );
  const insert = db.prepare(
    'INSERT INTO ge_category_items (category_id, item_id, name, members) VALUES (?, ?, ?, ?)'
  );
  for (const row of STORE_ROWS) insert.run(row.category_id, row.item_id, row.name, row.members);
  weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  geCatalogue.fetchWholeCatalogue.mockReset();
});

const TABLE_NAMES = (body) => body.tables.map((table) => table.id);

describe('GET /api/market/tables', () => {
  it('lists all 51 documented categories with stored counts and the harvest lifecycle', async () => {
    const res = await request(app).get('/api/market/tables');
    expect(res.status).toBe(200);
    expect(res.body.tables).toHaveLength(53);
    expect(TABLE_NAMES(res.body)[0]).toBe(0);
    expect(TABLE_NAMES(res.body)[50]).toBe(50);
    // The wiki-documented names, not the endpoint's echoed type.
    expect(res.body.tables[1]).toEqual({ id: 1, name: 'Ammo', item_count: 4 });
    expect(res.body.tables[41]).toEqual({ id: 41, name: 'Archaeology materials', item_count: 1 });
    expect(res.body.tables[2]).toEqual({ id: 2, name: 'Arrows', item_count: 0 });
    expect(res.body.harvest).toEqual({ status: 'idle', failed_at: null, last_success: null });
  });

  it('serves stored rows only: reading never starts a harvest', async () => {
    await request(app).get('/api/market/tables');
    await request(app).get('/api/market/tables/1');
    await request(app).get('/api/market/tables/harvest-status');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(geCatalogue.fetchWholeCatalogue).not.toHaveBeenCalled();
  });
});

describe('GET /api/market/tables/:categoryId', () => {
  it('serves the category members priced live from the catalogue, ordered by name', async () => {
    const res = await request(app).get('/api/market/tables/1');
    expect(res.status).toBe(200);
    expect(res.body.category).toEqual({ id: 1, name: 'Ammo' });
    expect(res.body.total).toBe(4);
    // Name order, COLLATE NOCASE: Abyssal whip (catalogue name beats the
    // stored 'Whip'), Ghost item, Rune sword, Unpriced relic.
    expect(res.body.items.map((item) => item.name)).toEqual([
      'Abyssal whip',
      'Ghost item',
      'Rune sword',
      'Unpriced relic'
    ]);

    const whip = res.body.items[0];
    expect(whip).toMatchObject({
      item_id: 4151,
      name: 'Abyssal whip',
      members: true,
      price: 1523456,
      prices_known: true,
      wiki_url: 'https://runescape.wiki/w/Abyssal%20whip'
    });
    // The icon falls back to the item name when the catalogue has none.
    expect(whip.icon).toBe('https://runescape.wiki/w/Special:FilePath/Abyssal_whip.png');

    // The response's kind/age object is price_meta — `price` is the bare
    // number on each row, so one level up it would name two different things —
    // carrying the shared catalogue snapshot the guide prices come from.
    expect(res.body.price_meta).toEqual({
      kind: 'guide price (daily)',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    expect(res.body).not.toHaveProperty('price');
  });

  it('orders members by the lowercased name in code-unit order, not the machine locale (#879)', async () => {
    // Two stored rows outside the catalogue, so the stored name is served.
    // The route compares lowercased names: 'a' is one UTF-16 code unit and
    // 'á' is another with a higher value, so code units put 'apple charm'
    // first, but every locale-aware collation orders 'ábrot charm' first
    // (b < p at primary strength) — localeCompare would flip this pair
    // depending on the machine's locale.
    const db = getDatabase();
    const insert = db.prepare(
      'INSERT INTO ge_category_items (category_id, item_id, name, members) VALUES (?, ?, ?, ?)'
    );
    insert.run(1, 991001, 'apple charm', 0);
    insert.run(1, 991002, 'Ábrot charm', 0);

    const res = await request(app).get('/api/market/tables/1');
    expect(res.status).toBe(200);
    const names = res.body.items.map((item) => item.name);
    expect(names.indexOf('apple charm')).toBeLessThan(names.indexOf('Ábrot charm'));
  });

  it('lists unpriced members with price null and prices_known false', async () => {
    const res = await request(app).get('/api/market/tables/1');
    const items = res.body.items;
    // 901 is priced nowhere in the catalogue; 999999 is not in the catalogue
    // at all (the harvested row still lists, with its stored name).
    const relic = items.find((item) => item.item_id === 901);
    expect(relic).toMatchObject({ name: 'Unpriced relic', price: null, prices_known: false, members: true });
    const ghost = items.find((item) => item.item_id === 999999);
    expect(ghost).toMatchObject({ name: 'Ghost item', price: null, prices_known: false, members: false });
  });

  it('filters by the harvested GE membership flag', async () => {
    const f2p = await request(app).get('/api/market/tables/1?members=f2p');
    expect(f2p.body.items.map((item) => item.item_id)).toEqual([999999, 1342]);
    const members = await request(app).get('/api/market/tables/1?members=members');
    expect(members.body.items.map((item) => item.item_id)).toEqual([4151, 901]);
  });

  it('paginates with limit/offset against the filtered total', async () => {
    const res = await request(app).get('/api/market/tables/1?limit=2&offset=1');
    expect(res.body.total).toBe(4);
    expect(res.body.limit).toBe(2);
    expect(res.body.offset).toBe(1);
    expect(res.body.items.map((item) => item.name)).toEqual(['Ghost item', 'Rune sword']);

    const junk = await request(app).get('/api/market/tables/1?limit=0');
    expect(junk.status).toBe(400);
    const badOffset = await request(app).get('/api/market/tables/1?offset=-1');
    expect(badOffset.status).toBe(400);
    const badMembers = await request(app).get('/api/market/tables/1?members=everyone');
    expect(badMembers.status).toBe(400);
  });

  it('answers 404 for an unknown or non-numeric category', async () => {
    expect((await request(app).get('/api/market/tables/51')).status).toBe(404);
    expect((await request(app).get('/api/market/tables/abc')).status).toBe(404);
    expect((await request(app).get('/api/market/tables/51')).body.error.status).toBe(404);
  });

  it('serves the empty store of an unharvested category as an empty page', async () => {
    const res = await request(app).get('/api/market/tables/50');
    expect(res.status).toBe(200);
    expect(res.body.category).toEqual({ id: 50, name: 'Skip tickets' });
    expect(res.body.total).toBe(0);
    expect(res.body.items).toEqual([]);
    // The price kind/age is carried even when nothing is priced yet.
    expect(res.body.price_meta.kind).toBe('guide price (daily)');
  });
});

describe('GE catalogue harvest lifecycle routes', () => {
  it('starts on POST, answers 409 while running and reports counters', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    geCatalogue.fetchWholeCatalogue.mockImplementation(() => gate);

    const first = await request(app).post('/api/market/tables/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/market/tables/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    release({ rows: [], requests: 0, skipped: 0 });
    let body;
    for (let i = 0; i < 100; i++) {
      body = (await request(app).get('/api/market/tables/harvest-status')).body;
      if (body.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.status).toBe('done');
    expect(body.last_success.harvested_at).toBeTruthy();
  });

  it('exposes the harvest block in the tables list after a run', async () => {
    geCatalogue.fetchWholeCatalogue.mockResolvedValue({ rows: [], requests: 3, skipped: 0 });
    await request(app).post('/api/market/tables/harvest');
    let body;
    for (let i = 0; i < 100; i++) {
      body = (await request(app).get('/api/market/tables')).body;
      if (body.harvest.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.harvest.status).toBe('done');
    expect(body.harvest.last_success.harvested_at).toBeTruthy();
  });
});

describe('GET /api/market/tables rares/dyes/bosses', () => {
  it('serves rares and dyes tables', async () => {
    const rares = await request(app).get('/api/market/tables/rares');
    expect(rares.status).toBe(200);
    expect(rares.body.table).toMatchObject({ id: 'rares', name: 'Rares' });
    expect(rares.body.items.length).toBeGreaterThan(0);
    const dyes = await request(app).get('/api/market/tables/dyes');
    expect(dyes.status).toBe(200);
    expect(dyes.body.table).toMatchObject({ id: 'dyes', name: 'Dyes' });
  });

  it('resolves boss tables by slug, boss:slug and name', async () => {
    const db = getDatabase();
    db.prepare('INSERT INTO monsters (page_name, version_anchor, name) VALUES (?, ?, ?)').run('TestBoss', '', 'TestBoss');
    db.prepare('INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)').run('TestBoss', 'k1', 'Abyssal whip', 4151);
    db.prepare('INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)').run('TestBoss', 'k2', 'Ghost drop', null);

    const slug = 'testboss';
    for (const path of ['/api/market/tables/' + slug, '/api/market/tables/boss:' + slug, '/api/market/tables/TestBoss']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBe(2);
    }
    const res = await request(app).get('/api/market/tables/' + slug);
    const whip = res.body.items.find((i) => i.item_id === 4151);
    expect(whip.prices_known).toBe(true);
    const ghost = res.body.items.find((i) => i.name === 'Ghost drop');
    expect(ghost.prices_known).toBe(false);

    db.exec("DELETE FROM monster_drops WHERE page_name='TestBoss'; DELETE FROM monsters WHERE page_name='TestBoss';");
  });

  it('resolves a multi-word boss by the request key slugified: space- and underscore-spelled as typed', async () => {
    const db = getDatabase();
    db.prepare('INSERT INTO monsters (page_name, version_anchor, name) VALUES (?, ?, ?)').run('Giant mole', '', 'Giant mole');
    db.prepare('INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)').run('Giant mole', 'k1', 'Abyssal whip', 4151);
    try {
      // The slug itself keeps resolving (regression), and the player/UI
      // spellings — space- or underscore-joined, any case, with or without
      // the boss: prefix — slugify to the same key instead of 404ing.
      for (const path of [
        '/api/market/tables/giant-mole',
        '/api/market/tables/Giant%20mole',
        '/api/market/tables/giant%20mole',
        '/api/market/tables/Giant_mole',
        '/api/market/tables/boss:Giant%20mole',
        '/api/market/tables/boss:giant_mole'
      ]) {
        const res = await request(app).get(path);
        expect(res.status).toBe(200);
        expect(res.body.table).toEqual({ id: 'boss:giant-mole', name: 'Giant mole', kind: 'boss' });
        expect(res.body.items).toHaveLength(1);
        expect(res.body.items[0]).toMatchObject({ item_id: 4151, prices_known: true });
      }
    } finally {
      db.exec("DELETE FROM monster_drops WHERE page_name='Giant mole'; DELETE FROM monsters WHERE page_name='Giant mole';");
    }
  });

  it('joins unjoined drop rows through one per-request name index: priced or prices_known false', async () => {
    const db = getDatabase();
    db.prepare('INSERT INTO monsters (page_name, version_anchor, name) VALUES (?, ?, ?)').run('NameJoinBoss', '', 'NameJoinBoss');
    const insertDrop = db.prepare(
      'INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)'
    );
    // item_id null: the row joins by name alone and prices from the
    // catalogue (the fallback's priced outcome).
    insertDrop.run('NameJoinBoss', 'k1', 'Abyssal whip', null);
    // item_id null and the name unknown to the catalogue: listed under the
    // stored name, never folded in as 0.
    insertDrop.run('NameJoinBoss', 'k2', 'Ghost drop', null);
    try {
      const res = await request(app).get('/api/market/tables/namejoinboss');
      expect(res.status).toBe(200);
      const whip = res.body.items.find((i) => i.name === 'Abyssal whip');
      expect(whip).toMatchObject({ item_id: 4151, price: 1523456, prices_known: true });
      const ghost = res.body.items.find((i) => i.name === 'Ghost drop');
      expect(ghost).toMatchObject({ item_id: null, price: null, prices_known: false });
    } finally {
      db.exec("DELETE FROM monster_drops WHERE page_name='NameJoinBoss'; DELETE FROM monsters WHERE page_name='NameJoinBoss';");
    }
  });

  it('lists one boss table per page even when the page has several versions', async () => {
    const db = getDatabase();
    const insertMonster = db.prepare(
      'INSERT INTO monsters (page_name, version_anchor, name) VALUES (?, ?, ?)'
    );
    // One page, three infobox versions with different display names: schema
    // 010 stores one row per (page_name, version_anchor), so Chicken is
    // several rows — the tables list still answers one entry per page.
    insertMonster.run('Chicken', '', 'Chicken');
    insertMonster.run('Chicken', 'Blooming Burrow', 'Blooming chicken');
    insertMonster.run('Chicken', 'Brown', 'Brown chicken');
    // A single-version page beside it: its entry is untouched by the dedupe.
    insertMonster.run('TestBoss', '', 'TestBoss');
    const insertDrop = db.prepare(
      'INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)'
    );
    insertDrop.run('Chicken', 'c1', 'Raw chicken', null);
    insertDrop.run('Chicken', 'c2', 'Feather', null);
    insertDrop.run('TestBoss', 'k1', 'Abyssal whip', 4151);

    try {
      const res = await request(app).get('/api/market/tables');
      expect(res.status).toBe(200);
      const chicken = res.body.tables.filter((t) => t.id === 'boss:chicken');
      expect(chicken).toHaveLength(1);
      // One deterministic display name per page: the bare page title.
      expect(chicken[0]).toEqual({ id: 'boss:chicken', name: 'Chicken', item_count: 2 });
      expect(res.body.tables.filter((t) => t.id === 'boss:testboss')).toEqual([
        { id: 'boss:testboss', name: 'TestBoss', item_count: 1 }
      ]);
      // The deduped id still resolves through the by-slug lookup.
      for (const path of ['/api/market/tables/boss:chicken', '/api/market/tables/chicken']) {
        const detail = await request(app).get(path);
        expect(detail.status).toBe(200);
        expect(detail.body.table).toMatchObject({ id: 'boss:chicken', kind: 'boss' });
        expect(detail.body.items).toHaveLength(2);
      }
    } finally {
      db.exec(
        "DELETE FROM monster_drops WHERE page_name IN ('Chicken','TestBoss');" +
          " DELETE FROM monsters WHERE page_name IN ('Chicken','TestBoss');"
      );
    }
  });

  it('names a multi-version boss table after its page when no version carries the page title', async () => {
    const db = getDatabase();
    const insertMonster = db.prepare(
      'INSERT INTO monsters (page_name, version_anchor, name) VALUES (?, ?, ?)'
    );
    // Issue #769: every version is named differently from the page, so the
    // first by version_anchor is an arbitrary version label. The table
    // represents the whole page (its id is boss:<slug> of the page), so it is
    // named after the page.
    insertMonster.run('King Black Dragon', '', 'King Black Dragon (Normal)');
    insertMonster.run('King Black Dragon', 'Hard', 'King Black Dragon (Hard)');
    const insertDrop = db.prepare(
      'INSERT INTO monster_drops (page_name, line_key, item_name, item_id) VALUES (?, ?, ?, ?)'
    );
    insertDrop.run('King Black Dragon', 'k1', 'Dragon bones', null);

    try {
      const res = await request(app).get('/api/market/tables');
      expect(res.status).toBe(200);
      expect(res.body.tables.filter((t) => t.id === 'boss:king-black-dragon')).toEqual([
        { id: 'boss:king-black-dragon', name: 'King Black Dragon', item_count: 1 }
      ]);
    } finally {
      db.exec(
        "DELETE FROM monster_drops WHERE page_name='King Black Dragon';" +
          " DELETE FROM monsters WHERE page_name='King Black Dragon';"
      );
    }
  });

  it('answers 404 for unknown slug', async () => {
    expect((await request(app).get('/api/market/tables/nope-slug')).status).toBe(404);
  });
});

// The Archaeology collection store (schema 017) as the harvest writes it:
// membership with the catalogue resolution (item_id, or NULL when the
// artefact's name never resolved) and per-artefact chronotes in
// archaeology_artefacts. 'Ythris awakening' has no artefacts row at all, so
// its chronotes are unknown.
function seedCollections() {
  const db = getDatabase();
  const insertCollection = db.prepare(
    'INSERT INTO archaeology_collections (page_name, name, level) VALUES (?, ?, ?)'
  );
  insertCollection.run('TestCollection', 'TestCollection', 42);
  insertCollection.run('Test dustheap', 'Test dustheap II', 20);
  const insertMember = db.prepare(
    'INSERT INTO archaeology_collection_artefacts (collection_page_name, artefact_page_name, position, item_id) VALUES (?, ?, ?, ?)'
  );
  // Position order deliberately differs from name order: a curated table
  // answers name-ordered like every other one.
  insertMember.run('TestCollection', 'Unpriced relic', 1, 901);
  insertMember.run('TestCollection', 'Ythris awakening', 2, null);
  insertMember.run('TestCollection', 'Abyssal whip', 3, 4151);
  insertMember.run('TestCollection', 'Rune sword', 4, 1342);
  insertMember.run('Test dustheap', 'Abyssal whip', 1, 4151);
  const insertArtefact = db.prepare(
    'INSERT INTO archaeology_artefacts (page_name, item_id, chronotes) VALUES (?, ?, ?)'
  );
  insertArtefact.run('Abyssal whip', 4151, 120);
  insertArtefact.run('Unpriced relic', 901, 80);
}

describe('GET /api/market/tables collections (Archaeology)', () => {
  it('lists one table per stored collection after the boss tables, with its stored count', async () => {
    seedCollections();
    const res = await request(app).get('/api/market/tables');
    expect(res.status).toBe(200);
    // Nothing follows the collection entries: they are the list's last kind.
    expect(TABLE_NAMES(res.body).slice(-2)).toEqual([
      'collection:test-dustheap',
      'collection:testcollection'
    ]);
    expect(res.body.tables[53]).toEqual({
      id: 'collection:test-dustheap',
      name: 'Test dustheap II',
      item_count: 1
    });
    expect(res.body.tables[54]).toEqual({
      id: 'collection:testcollection',
      name: 'TestCollection',
      item_count: 4
    });
  });

  it('adds no collection tables when the store is unharvested', async () => {
    const res = await request(app).get('/api/market/tables');
    expect(res.body.tables.filter((t) => String(t.id).startsWith('collection:'))).toEqual([]);
  });

  it('serves a collection by collection:slug, bare slug and page name', async () => {
    seedCollections();
    for (const path of [
      '/api/market/tables/collection:testcollection',
      '/api/market/tables/testcollection',
      '/api/market/tables/TestCollection'
    ]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.body.table).toEqual({
        id: 'collection:testcollection',
        name: 'TestCollection',
        kind: 'collection'
      });
      expect(res.body.category).toEqual({ id: 'collection:testcollection', name: 'TestCollection' });
      expect(res.body.total).toBe(4);
      // Name-ordered like every other curated table, not the wiki's
      // membership position order.
      expect(res.body.items.map((item) => item.name)).toEqual([
        'Abyssal whip',
        'Rune sword',
        'Unpriced relic',
        'Ythris awakening'
      ]);
    }
  });

  it('resolves a collection by page-name slug and by name slug', async () => {
    seedCollections();
    for (const path of [
      '/api/market/tables/test-dustheap',
      '/api/market/tables/collection:test-dustheap',
      '/api/market/tables/test-dustheap-ii'
    ]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.body.table).toEqual({
        id: 'collection:test-dustheap',
        name: 'Test dustheap II',
        kind: 'collection'
      });
      expect(res.body.total).toBe(1);
    }
  });

  it('resolves a multi-word collection by the request key slugified: space- and underscore-spelled as typed', async () => {
    seedCollections();
    // 'Test dustheap' is the multi-word page; the slug itself keeps
    // resolving (regression) and the as-typed spellings slugify to it.
    for (const path of [
      '/api/market/tables/test-dustheap',
      '/api/market/tables/Test%20dustheap',
      '/api/market/tables/test_dustheap',
      '/api/market/tables/collection:Test%20dustheap'
    ]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.body.table).toEqual({
        id: 'collection:test-dustheap',
        name: 'Test dustheap II',
        kind: 'collection'
      });
      expect(res.body.total).toBe(1);
    }
  });

  it('prices members live from the catalogue and lists unpriced and unresolved artefacts unpriced', async () => {
    seedCollections();
    const res = await request(app).get('/api/market/tables/testcollection');
    // Joined and priced: the catalogue price with the shared kind/age object.
    const whip = res.body.items.find((item) => item.name === 'Abyssal whip');
    expect(whip).toMatchObject({
      item_id: 4151,
      price: 1523456,
      prices_known: true,
      members: true,
      chronotes: 120,
      wiki_url: 'https://runescape.wiki/w/Abyssal%20whip',
      icon: 'https://runescape.wiki/w/Special:FilePath/Abyssal_whip.png'
    });
    expect(res.body.price_meta).toEqual({
      kind: 'guide price (daily)',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    // Catalogued but priced nowhere: listed, never folded in as 0.
    const relic = res.body.items.find((item) => item.name === 'Unpriced relic');
    expect(relic).toMatchObject({ item_id: 901, price: null, prices_known: false, chronotes: 80 });
    // Never resolved at harvest (item_id NULL): listed under its stored
    // artefact name, unpriced, members-only by default, chronotes unknown.
    const unresolved = res.body.items.find((item) => item.name === 'Ythris awakening');
    expect(unresolved).toMatchObject({
      item_id: null,
      price: null,
      prices_known: false,
      members: true,
      chronotes: null
    });
  });

  it('adds chronotes to collection rows only', async () => {
    seedCollections();
    const category = await request(app).get('/api/market/tables/1');
    for (const item of category.body.items) expect('chronotes' in item).toBe(false);
    const collection = await request(app).get('/api/market/tables/testcollection');
    for (const item of collection.body.items) expect('chronotes' in item).toBe(true);
  });

  it('filters and paginates a collection against its own filtered total', async () => {
    seedCollections();
    const f2p = await request(app).get('/api/market/tables/testcollection?members=f2p');
    expect(f2p.body.total).toBe(1);
    expect(f2p.body.items.map((item) => item.name)).toEqual(['Rune sword']);
    const members = await request(app).get('/api/market/tables/testcollection?members=members');
    expect(members.body.total).toBe(3);
    const page = await request(app).get('/api/market/tables/testcollection?limit=2&offset=1');
    expect(page.body.total).toBe(4);
    expect(page.body.limit).toBe(2);
    expect(page.body.offset).toBe(1);
    expect(page.body.items.map((item) => item.name)).toEqual(['Rune sword', 'Unpriced relic']);
    const junk = await request(app).get('/api/market/tables/testcollection?members=everyone');
    expect(junk.status).toBe(400);
  });

  it('answers 404 for an unknown collection slug', async () => {
    seedCollections();
    expect((await request(app).get('/api/market/tables/collection:nope')).status).toBe(404);
  });

  it('serves stored rows only: reading a collection never starts the archaeology harvest', async () => {
    seedCollections();
    await request(app).get('/api/market/tables');
    await request(app).get('/api/market/tables/collection:testcollection');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const status = await request(app).get('/api/archaeology/harvest-status');
    expect(status.status).toBe(200);
    expect(status.body.status).toBe('idle');
  });
});
