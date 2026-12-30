const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get }));
  return { __esModule: true, default: { get, create }, get, create };
});
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const axiosMock = require('axios').default;
const wikiTitles = require('../src/services/wikiTitles');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const KEY = 'Money making guide/Test guide';
const INDEX = [{ key: KEY, url: 'https://runescape.wiki/w/Money_making_guide/Test_guide' }];

function legacyBody() {
  return { data: { parse: { wikitext: 'some legacy wikitext', text: '' } } };
}
function malformedBody() {
  return { data: {} };
}
// One level deeper than #333's malformed body: parse is an object, but a
// field is present and wrong-shaped. Reading it as '' used to resolve a
// legacy-shaped page (or stamp a fresh wiki_fetched_at on the refresh route)
// instead of rejecting (issue #491).
function wrongShapedBody(field) {
  return { data: { parse: { wikitext: field === 'wikitext' ? 42 : undefined, text: field === 'text' ? 42 : undefined } } };
}
// A key that is absent entirely (not merely wrong-shaped) is the same
// unreadable body: the field the wiki never sent must not resolve as an empty
// page (issue #645).
function absentKeyBody(field) {
  const parse = { wikitext: '{{Mmgtable|Activity=Test guide}}', text: '<th>Profit</th><td>123</td>' };
  delete parse[field];
  return { data: { parse } };
}

function mockAxiosFor(parseFactory) {
  axiosMock.get.mockImplementation((url, config) => {
    const params = (config && config.params) || {};
    if (params.action === 'query') {
      return Promise.resolve({ data: { query: { embeddedin: INDEX.map((e) => ({ title: e.key })) } } });
    }
    if (params.action === 'parse') {
      return Promise.resolve(parseFactory(params.page));
    }
    return Promise.resolve({ data: {} });
  });
}

const app = require('../src/index');

// Each test runs two sync passes (seed + malformed), each waiting up to 5 s;
// give Jest room so a wait's own timeout wins over the default test timeout.
const WAIT_TIMEOUT_MS = 5000;
jest.setTimeout(4 * WAIT_TIMEOUT_MS);

async function waitForSyncDone(timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await request(app).get('/api/guides/sync-status');
    if (res.body.status !== 'syncing') return res.body;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('sync did not finish');
}

describe('guides sync/refresh with malformed parse bodies', () => {
  beforeEach(() => {
    axiosMock.get.mockReset();
  });

  it('a malformed parse body keeps the stored row and records an error', async () => {
    // Seed a stored guide row first via a good sync.
    mockAxiosFor(() => ({ data: { parse: { wikitext: '{{Mmgtable|Activity=Test guide}}', text: '<th>Profit</th><td>123</td>' } } }));
    let res = await request(app).post('/api/guides/sync');
    expect(res.status).toBe(202);
    await waitForSyncDone();

    const before = await request(app).get('/api/guides');
    const stored = before.body.guides[0];
    const fetchedAtBefore = stored.wiki_fetched_at;

    // Now sync again with a malformed body.
    mockAxiosFor(() => malformedBody());
    res = await request(app).post('/api/guides/sync');
    expect(res.status).toBe(202);
    const done = await waitForSyncDone();
    expect(done.status).toBe('done');
    expect(done.errors).toBe(1);

    const after = await request(app).get('/api/guides');
    const row = after.body.guides[0];
    expect(row.name).toBe(stored.name);
    expect(row.wiki_fetched_at).toBe(fetchedAtBefore);
  });

  // Issue #491: one level deeper than the malformed body above — parse is an
  // object, but a field is present and wrong-shaped. The fetch must reject
  // (the sync records an error, errors was 0 when the shape resolved as a
  // legacy page) and the stored guide's non-null fields must survive.
  it.each(['wikitext', 'text'])(
    'a sync meeting a 200 whose %s is not a string records an error and leaves the stored row untouched',
    async (field) => {
      // Seed a stored guide row first via a good sync.
      mockAxiosFor(() => ({ data: { parse: { wikitext: '{{Mmgtable|Activity=Test guide}}', text: '<th>Profit</th><td>123</td>' } } }));
      let res = await request(app).post('/api/guides/sync');
      expect(res.status).toBe(202);
      await waitForSyncDone();

      const before = await request(app).get('/api/guides');
      const stored = before.body.guides[0];
      expect(stored.name).toBe('Test guide');
      expect(stored.profit_per_hour_stated).toBe(123);

      mockAxiosFor(() => wrongShapedBody(field));
      res = await request(app).post('/api/guides/sync');
      expect(res.status).toBe(202);
      const done = await waitForSyncDone();
      expect(done.status).toBe('done');
      expect(done.errors).toBe(1);

      const after = await request(app).get('/api/guides');
      const row = after.body.guides[0];
      expect(row).toMatchObject({
        name: stored.name,
        category: stored.category,
        members: stored.members,
        profit_per_hour_stated: stored.profit_per_hour_stated,
        description: stored.description,
        requirements: stored.requirements,
        wiki_url: stored.wiki_url,
        wiki_fetched_at: stored.wiki_fetched_at,
        updated_at: stored.updated_at
      });
    }
  );

  it.each(['wikitext', 'text'])(
    'a sync meeting a 200 whose %s key is absent records an error and leaves the stored row untouched',
    async (field) => {
      mockAxiosFor(() => ({ data: { parse: { wikitext: '{{Mmgtable|Activity=Test guide}}', text: '<th>Profit</th><td>123</td>' } } }));
      let res = await request(app).post('/api/guides/sync');
      expect(res.status).toBe(202);
      await waitForSyncDone();

      const before = await request(app).get('/api/guides');
      const stored = before.body.guides[0];
      expect(stored.name).toBe('Test guide');
      expect(stored.profit_per_hour_stated).toBe(123);

      mockAxiosFor(() => absentKeyBody(field));
      res = await request(app).post('/api/guides/sync');
      expect(res.status).toBe(202);
      const done = await waitForSyncDone();
      expect(done.status).toBe('done');
      expect(done.errors).toBe(1);

      const after = await request(app).get('/api/guides');
      const row = after.body.guides[0];
      expect(row).toMatchObject({
        name: stored.name,
        category: stored.category,
        members: stored.members,
        profit_per_hour_stated: stored.profit_per_hour_stated,
        description: stored.description,
        requirements: stored.requirements,
        wiki_url: stored.wiki_url,
        wiki_fetched_at: stored.wiki_fetched_at,
        updated_at: stored.updated_at
      });
    }
  );

  it('a refresh meeting an absent key answers 502 and leaves the stored row untouched', async () => {
    mockAxiosFor(() => ({ data: { parse: { wikitext: '{{Mmgtable|Activity=Test guide}}', text: '<th>Profit</th><td>123</td>' } } }));
    let res = await request(app).post('/api/guides/sync');
    expect(res.status).toBe(202);
    await waitForSyncDone();
    const before = await request(app).get('/api/guides');
    const stored = before.body.guides[0];

    mockAxiosFor(() => absentKeyBody('wikitext'));
    res = await request(app).post(`/api/guides/${stored.id}/refresh`);
    expect(res.status).toBe(502);

    const after = await request(app).get('/api/guides');
    const row = after.body.guides[0];
    expect(row.name).toBe(stored.name);
    expect(row.profit_per_hour_stated).toBe(123);
    expect(row.wiki_fetched_at).toBe(stored.wiki_fetched_at);
  });

  it('a refresh meeting a wrong-shaped body answers 502 and leaves the stored row untouched', async () => {
    mockAxiosFor(() => ({ data: { parse: { wikitext: '{{Mmgtable|Activity=Test guide}}', text: '<th>Profit</th><td>123</td>' } } }));
    let res = await request(app).post('/api/guides/sync');
    expect(res.status).toBe(202);
    await waitForSyncDone();
    const before = await request(app).get('/api/guides');
    const stored = before.body.guides[0];

    mockAxiosFor(() => wrongShapedBody('wikitext'));
    res = await request(app).post(`/api/guides/${stored.id}/refresh`);
    expect(res.status).toBe(502);

    const after = await request(app).get('/api/guides');
    const row = after.body.guides[0];
    expect(row.name).toBe(stored.name);
    expect(row.profit_per_hour_stated).toBe(123);
    // The unreadable body never stamps a fresh fetch time.
    expect(row.wiki_fetched_at).toBe(stored.wiki_fetched_at);
  });

  it('a genuine legacy page still updates name and raw_wikitext', async () => {
    mockAxiosFor(() => legacyBody());
    const res = await request(app).post('/api/guides/sync');
    expect(res.status).toBe(202);
    const done = await waitForSyncDone();
    expect(done.status).toBe('done');
    expect(done.errors).toBe(0);

    const list = await request(app).get('/api/guides');
    const row = list.body.guides[0];
    expect(row.name).toBe('Test guide');
  });
});