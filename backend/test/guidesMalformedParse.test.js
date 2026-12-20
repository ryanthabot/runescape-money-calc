const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get }));
  return { __esModule: true, default: { get, create }, get, create };
});
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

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

async function waitForSyncDone(timeoutMs = 5000) {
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