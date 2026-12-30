const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// Extra allow-listed origin for the RS_CALC_ALLOWED_ORIGIN test; must be set
// before the app (which reads it at module load) is required below.
process.env.RS_CALC_ALLOWED_ORIGIN = 'https://extra.example';

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// No upstream traffic: the harvest and the sync must never be requested by a
// refused cross-site post, but if they are (the bug) they stay in-process.
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn().mockResolvedValue([]),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: jest.fn().mockResolvedValue([]),
  fetchGuidePage: jest.fn(),
  MAX_CONCURRENT: 3,
  // pageUrl() is a pure string helper (no request): the item-detail route
  // builds each row's wiki_url with it, so it stays the real function.
  pageUrl: jest.requireActual('../src/services/wiki').pageUrl
}));

const request = require('supertest');
const app = require('../src/index');
const { fetchAllRows } = require('../src/services/wikiBucket');
const { fetchGuideIndex } = require('../src/services/wiki');
const { run, getOne } = require('../src/models/database');

const CROSS_SITE = 'https://attacker.example';

// What a browser sends for a cross-site form post: an Origin and a form body,
// no preflight.
function crossSitePost(path) {
  return request(app)
    .post(path)
    .set('Origin', CROSS_SITE)
    .set('Content-Type', 'application/x-www-form-urlencoded')
    .send('a=b');
}

function insertEditedWikiGuide() {
  const original = {
    name: 'Original wiki name',
    category: 'Processing',
    members: true,
    profit_per_hour_stated: 1000,
    requirements: [],
    description: 'wiki text'
  };
  const result = run(
    `INSERT INTO guides (wiki_key, origin, name, category, members,
       profit_per_hour_stated, requirements, description, wiki_url,
       wiki_fetched_at, is_modified, original_snapshot)
     VALUES (?, 'wiki', ?, 'Processing', 1, 555, '[]', 'edited text',
       'https://runescape.wiki/w/Guard_test', datetime('now'), 1, ?)`,
    ['Money making guide/Guard test', 'My edited name', JSON.stringify(original)]
  );
  return Number(result.lastInsertRowid);
}

describe('local API guard: Host', () => {
  it.each(['127.0.0.1:3003', 'localhost:3003', '127.0.0.1', 'localhost'])(
    'serves GET for Host %s',
    async (host) => {
      const res = await request(app).get('/api/health').set('Host', host);
      expect(res.status).toBe(200);
    }
  );

  it.each(['attacker.example', 'attacker.example:3003'])(
    'refuses GET with Host %s',
    async (host) => {
      const res = await request(app).get('/api/collections').set('Host', host);
      expect(res.status).toBe(403);
      expect(res.body.error.status).toBe(403);
    }
  );

  it.each(['attacker.example', 'attacker.example:3003'])(
    'refuses a JSON POST with Host %s and writes nothing',
    async (host) => {
      const name = `host-${host}`;
      const res = await request(app)
        .post('/api/collections')
        .set('Host', host)
        .send({ collection_name: name });
      expect(res.status).toBe(403);
      expect(res.body.error.status).toBe(403);
      expect(getOne('SELECT id FROM collections WHERE collection_name = ?', [name])).toBeUndefined();
    }
  );
});

describe('local API guard: Origin on writes', () => {
  it('refuses a cross-site form post to the methods harvest', async () => {
    const res = await crossSitePost('/api/methods/harvest');
    expect(res.status).toBe(403);
    expect(res.body.error.status).toBe(403);

    const status = await request(app).get('/api/methods/harvest-status');
    expect(status.body.status).toBe('idle');
    expect(fetchAllRows).not.toHaveBeenCalled();
  });

  it('refuses a cross-site form post to the guides sync', async () => {
    const before = (await request(app).get('/api/guides/sync-status')).body;

    const res = await crossSitePost('/api/guides/sync');
    expect(res.status).toBe(403);
    expect(res.body.error.status).toBe(403);

    const after = (await request(app).get('/api/guides/sync-status')).body;
    expect(after.last_sync).toBe(before.last_sync);
    expect(fetchGuideIndex).not.toHaveBeenCalled();
  });

  // Reads serve what is on disk: a cross-site GET needs no preflight and
  // carries the valid Host the guard asks for, so it must not start the wiki
  // work the matching POST is refused for. A GET with no Origin header at all
  // (a no-cors fetch or an image element) must behave the same.
  describe('reads start no wiki work', () => {
    async function statusSettles() {
      // Let any kicked background pass run to completion before reading state.
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    it.each([
      ['with a foreign Origin', CROSS_SITE],
      ['with no Origin header (no-cors fetch)', undefined]
    ])('a cross-site GET of /api/guides serves the disk list and starts no sync %s', async (_name, origin) => {
      fetchGuideIndex.mockClear();
      const before = (await request(app).get('/api/guides/sync-status')).body;

      let req = request(app).get('/api/guides');
      if (origin) req = req.set('Origin', origin);
      const res = await req;
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(0); // what is on disk: an empty table
      expect(res.body.syncing).toBeUndefined();

      await statusSettles();
      const after = (await request(app).get('/api/guides/sync-status')).body;
      expect(after.status).toBe('idle');
      expect(after.last_sync).toBe(before.last_sync);
      expect(fetchGuideIndex).not.toHaveBeenCalled();
      expect(fetchAllRows).not.toHaveBeenCalled();
    });

    it.each([
      ['with a foreign Origin', CROSS_SITE],
      ['with no Origin header (no-cors fetch)', undefined]
    ])('a cross-site GET of /api/methods serves the disk list and starts no harvest %s', async (_name, origin) => {
      fetchAllRows.mockClear();
      const before = (await request(app).get('/api/methods/harvest-status')).body;

      let req = request(app).get('/api/methods?limit=1');
      if (origin) req = req.set('Origin', origin);
      const res = await req;
      expect(res.status).toBe(200);
      expect(res.body.total).toBeGreaterThan(0); // what is on disk: the seeds

      await statusSettles();
      const after = (await request(app).get('/api/methods/harvest-status')).body;
      expect(after.status).toBe('idle');
      expect(after.last_harvest).toBe(before.last_harvest);
      expect(fetchAllRows).not.toHaveBeenCalled();
      expect(fetchGuideIndex).not.toHaveBeenCalled();
    });
  });

  it('refuses a cross-site reset and keeps the edited guide', async () => {
    const id = insertEditedWikiGuide();

    const res = await crossSitePost(`/api/guides/${id}/reset`);
    expect(res.status).toBe(403);
    expect(res.body.error.status).toBe(403);

    const row = getOne('SELECT name, is_modified FROM guides WHERE id = ?', [id]);
    expect(row.is_modified).toBe(1);
    expect(row.name).toBe('My edited name');
  });

  it('refuses a cross-site collection create and writes nothing', async () => {
    const res = await request(app)
      .post('/api/collections')
      .set('Origin', CROSS_SITE)
      .send({ collection_name: 'attacker collection' });
    expect(res.status).toBe(403);
    expect(res.body.error.status).toBe(403);
    expect(
      getOne('SELECT id FROM collections WHERE collection_name = ?', ['attacker collection'])
    ).toBeUndefined();
  });

  it('refuses cross-site duplicates and adds no rows', async () => {
    const guideId = getOne("SELECT id FROM guides WHERE wiki_key = 'Money making guide/Guard test'").id;

    const guideDup = await crossSitePost(`/api/guides/${guideId}/duplicate`);
    expect(guideDup.status).toBe(403);
    expect(getOne('SELECT COUNT(*) AS c FROM guides WHERE parent_id = ?', [guideId]).c).toBe(0);

    // Seed the built-in methods, then try to duplicate one cross-site.
    const seeds = await request(app).get('/api/methods?limit=1');
    const methodId = seeds.body.methods[0].id;
    const methodDup = await crossSitePost(`/api/methods/${methodId}/duplicate`);
    expect(methodDup.status).toBe(403);
    expect((await request(app).get('/api/methods?origin=custom')).body.total).toBe(0);
  });

  it.each([
    'http://127.0.0.1:3003',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'https://extra.example'
  ])('lets Origin %s through to the handler', async (origin) => {
    const res = await request(app)
      .post('/api/collections')
      .set('Origin', origin)
      .send({ collection_name: `allowed ${origin}` });
    expect(res.status).toBe(201);
  });

  it('lets a request without Origin through', async () => {
    const res = await request(app).post('/api/collections').send({ collection_name: 'no origin' });
    expect(res.status).toBe(201);
  });
});

describe('item detail views', () => {
  it('GET /api/search/:itemId leaves frequent_items unchanged', async () => {
    const before = getOne('SELECT COUNT(*) AS c FROM frequent_items').c;
    const res = await request(app).get('/api/search/4151');
    expect(res.status).toBe(200);
    expect(getOne('SELECT COUNT(*) AS c FROM frequent_items').c).toBe(before);
  });

  it('POST /api/frequent_items/:itemId/view inserts once and then counts up', async () => {
    const first = await request(app).post('/api/frequent_items/4151/view');
    expect(first.status).toBe(200);

    let list = await request(app).get('/api/frequent_items');
    let entry = list.body.items.find((i) => i.api_item_id === '4151');
    expect(entry.search_count).toBe(1);

    const second = await request(app).post('/api/frequent_items/4151/view');
    expect(second.status).toBe(200);

    list = await request(app).get('/api/frequent_items');
    entry = list.body.items.find((i) => i.api_item_id === '4151');
    expect(entry.search_count).toBe(2);
    expect(list.body.items.filter((i) => i.api_item_id === '4151')).toHaveLength(1);
  });

  it('records a view without touching the pin state', async () => {
    const list = await request(app).get('/api/frequent_items');
    const entry = list.body.items.find((i) => i.api_item_id === '4151');
    await request(app).put(`/api/frequent_items/${entry.id}/pin`).send({ is_pinned: true });

    await request(app).post('/api/frequent_items/4151/view');

    const after = await request(app).get('/api/frequent_items');
    const updated = after.body.items.find((i) => i.api_item_id === '4151');
    expect(updated.is_pinned).toBe(true);
    expect(updated.search_count).toBe(entry.search_count + 1);
  });

  it('answers 404 for an unknown item id', async () => {
    const res = await request(app).post('/api/frequent_items/999999/view');
    expect(res.status).toBe(404);
    expect(res.body.error.status).toBe(404);
  });
});


describe('shop deals reads stay read-only', () => {
  it('a cross-site GET of /api/shops/deals with a foreign Origin answers 200 and starts no harvest', async () => {
    fetchAllRows.mockClear();
    const before = getOne('SELECT COUNT(*) AS c FROM harvest_meta').c;
    const res = await request(app).get('/api/shops/deals').set('Origin', CROSS_SITE);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], total: 0 });
    expect(fetchAllRows).not.toHaveBeenCalled();
    const after = getOne('SELECT COUNT(*) AS c FROM harvest_meta').c;
    expect(after).toBe(before);
  });

  it('a cross-site GET of /api/shops/deals with no Origin answers 200 and starts no harvest', async () => {
    fetchAllRows.mockClear();
    const before = getOne('SELECT COUNT(*) AS c FROM harvest_meta').c;
    const res = await request(app).get('/api/shops/deals');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], total: 0 });
    expect(fetchAllRows).not.toHaveBeenCalled();
    const after = getOne('SELECT COUNT(*) AS c FROM harvest_meta').c;
    expect(after).toBe(before);
  });

  it('refuses a cross-site POST to /api/shops/harvest', async () => {
    fetchAllRows.mockClear();
    const res = await crossSitePost('/api/shops/harvest');
    expect(res.status).toBe(403);
    expect(res.body.error.status).toBe(403);
    const status = await request(app).get('/api/shops/harvest-status');
    expect(status.body.status).toBe('idle');
    expect(fetchAllRows).not.toHaveBeenCalled();
  });

  it('accepts a POST to /api/shops/harvest from the app origin', async () => {
    const res = await request(app)
      .post('/api/shops/harvest')
      .set('Origin', 'http://127.0.0.1:3003');
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'running' });
  });
});
