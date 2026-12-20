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
  db.exec('DELETE FROM ge_category_items; DELETE FROM harvest_meta;');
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
    expect(res.body.harvest).toEqual({ status: 'idle', last_harvest: null });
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

    // Every price carries its kind and age once in the response: the shared
    // catalogue snapshot the guide prices come from.
    expect(res.body.price).toEqual({
      kind: 'guide price (daily)',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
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
    expect(res.body.price.kind).toBe('guide price (daily)');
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
    expect(body.last_harvest).toBeTruthy();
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
    expect(body.harvest.last_harvest).toBeTruthy();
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

  it('answers 404 for unknown slug', async () => {
    expect((await request(app).get('/api/market/tables/nope-slug')).status).toBe(404);
  });
});
