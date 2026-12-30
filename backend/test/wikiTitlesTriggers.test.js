const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The market poller/backfill are separate background machinery with their own
// tests; no-op them here so their timers can't touch the throwaway database.
jest.mock('../src/services/poller', () => ({
  startPoller: jest.fn(),
  stopPoller: jest.fn()
}));
jest.mock('../src/services/backfill', () => ({
  startBackfill: jest.fn(),
  stopBackfill: jest.fn(),
  notifySnapshotComplete: jest.fn(),
  getProgress: jest.fn(() => ({ state: null, done: 0, total: 0 }))
}));

// Upstream mocks — no live network in tests.
jest.mock('../src/services/weirdgloop', () => {
  const base = require('./weirdgloopMock');
  return {
    ...base,
    getItemMapping: jest.fn().mockResolvedValue([...base.FIXTURE_ITEMS])
  };
});
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));

// The wiki service is mocked wholesale: fetchGuideIndex/fetchGuidePage drive
// the guides sync; resolveTitles records what the pending-titles pass asked
// for and resolves every title to itself (so a pass leaves cached rows).
const mockResolveTitles = jest.fn();
const mockFetchGuideIndex = jest.fn();
const mockFetchGuidePage = jest.fn();
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: mockFetchGuideIndex,
  fetchGuidePage: mockFetchGuidePage,
  resolveTitles: mockResolveTitles,
  MAX_CONCURRENT: 3,
  POLITE_DELAY_MS: 0,
  pageUrl: (title) =>
    'https://runescape.wiki/w/' +
    String(title || '')
      .split('/')
      .map((p) => encodeURIComponent(p))
      .join('/')
      .replace(/%3A/g, ':')
}));

const request = require('supertest');
const app = require('../src/index');
const { fetchAllRows } = require('../src/services/wikiBucket');
const wiki = require('../src/services/wiki');
const wikiHarvest = require('../src/services/wikiHarvest');
const guideSync = require('../src/services/guideSync');
const wikiTitles = require('../src/services/wikiTitles');
const { getOne, run } = require('../src/models/database');

// production_json arrives from the Bucket as a JSON STRING; the recipe's
// Smithing requirement is what the resolution pass should pick up.
const RECIPE_ROWS = [
  {
    page_name: 'Steel bar',
    production_json: JSON.stringify({
      skill: true,
      facility: 'Anvil',
      members: 'No',
      outputs: [{ name: 'Steel bar', quantity: '1' }],
      materials: [
        { name: 'Iron ore', quantity: '1' },
        { name: 'Coal', quantity: '2' }
      ],
      skills: [{ name: 'Smithing', level: '30', experience: '17.5' }]
    })
  }
];

function guidePage(requirements) {
  return {
    name: 'Alpha',
    category: 'Collecting',
    members: false,
    profitPerHourStated: 1000,
    requirements,
    description: 'Wiki page for Alpha',
    wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Alpha',
    rawWikitext: '{{Mmgtable|Activity=Alpha}}'
  };
}

// Poll until the wiki_titles cache holds the candidate title (the trigger is
// debounced and fire-and-forget, so the pass lands a beat after the write).
// The waits below can stack (sync + cached + resolution), and the debounced
// pass fires after 1 s, so give Jest room beyond its 5 s default.
const WAIT_TIMEOUT_MS = 5000;
jest.setTimeout(4 * WAIT_TIMEOUT_MS);

async function waitFor(fn, timeoutMs = WAIT_TIMEOUT_MS, message = 'condition not met in time') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
}

async function waitForCached(inputTitle, timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const row = wikiTitles.getCached(inputTitle);
    if (row && !row.missing && row.title) return row;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`'${inputTitle}' was never resolved after the triggering write`);
}

async function waitForSyncDone(timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (guideSync.getSyncStatus().status === 'done') return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('guides sync never reached status "done"');
}

beforeEach(() => {
  jest.clearAllMocks();
  // Resolve every requested title to itself with a fixed page id.
  mockResolveTitles.mockImplementation(async (titles) =>
    new Map(titles.map((t) => [t, { title: t, page_id: 123, missing: false }]))
  );
});

describe('pending requirement titles resolve after the writes that create them', () => {
  test('a completed methods harvest resolves its new requirement labels', async () => {
    fetchAllRows.mockImplementation(async (table) => (table === 'recipe' ? RECIPE_ROWS : []));

    await wikiHarvest.runMethodsHarvest();

    // The harvest stores the stable wiki page id it resolved beside the title,
    // so the review ledger can match the row after a rename (issue #753).
    expect(getOne("SELECT wiki_page_id FROM methods WHERE wiki_page = 'Steel bar'").wiki_page_id).toBe(123);

    // The harvest itself is done; the debounced pass must follow without a
    // restart and cache 'Smithing' from the freshly imported row.
    const cached = await waitForCached('Smithing');
    expect(cached).toMatchObject({ title: 'Smithing', missing: 0 });
    expect(wiki.resolveTitles).toHaveBeenCalled();
  });

  test('a completed guides sync resolves its new requirement labels', async () => {
    wiki.fetchGuideIndex.mockResolvedValue([
      { key: 'Money making guide/Alpha', url: 'https://runescape.wiki/w/Money_making_guide/Alpha' }
    ]);
    wiki.fetchGuidePage.mockResolvedValue(guidePage([{ type: 'skill', label: 'Fishing 68' }]));

    expect(guideSync.startSync()).toBe(true);
    await waitForSyncDone();

    const cached = await waitForCached('Fishing');
    expect(cached).toMatchObject({ title: 'Fishing', missing: 0 });
    expect(wiki.resolveTitles).toHaveBeenCalled();
  });

  test('creating and updating a custom method resolves their requirement labels', async () => {
    const created = await request(app)
      .post('/api/methods')
      .send({ name: 'My method', requirements: [{ type: 'skill', label: 'Agility 5' }] });
    expect(created.status).toBe(201);
    const id = created.body.method.id;

    await waitForCached('Agility');

    const updated = await request(app)
      .put(`/api/methods/${id}`)
      .send({ requirements: [{ type: 'skill', label: 'Herblore 40' }] });
    expect(updated.status).toBe(200);

    await waitForCached('Herblore');
    expect(getOne('SELECT title FROM wiki_titles WHERE input_title = ?', ['Herblore']).title).toBe(
      'Herblore'
    );
  });

  test('a failing resolution pass does not fail the harvest or the request', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    mockResolveTitles.mockRejectedValue(new Error('wiki api down'));
    fetchAllRows.mockImplementation(async (table) => (table === 'recipe' ? RECIPE_ROWS : []));
    // A cold cache plus a requirement label nothing has resolved yet, so the
    // debounced pass really has pending work and hits the failing wiki call.
    run('DELETE FROM wiki_titles');
    run("INSERT INTO methods (name, requirements, source) VALUES (?, ?, 'custom')", [
      'Cache miss method',
      JSON.stringify([{ type: 'skill', label: 'Divination 77' }])
    ]);

    // The harvest still completes with status done — a resolution failure is
    // contained and logged, never propagated to the trigger.
    await wikiHarvest.runMethodsHarvest();
    expect(wikiHarvest.getMethodsHarvestStatus().status).toBe('done');
    // And a failed pass never erases the page id an earlier harvest stored,
    // nor caches the titles as missing.
    expect(getOne("SELECT wiki_page_id FROM methods WHERE wiki_page = 'Steel bar'").wiki_page_id).toBe(123);
    expect(wikiTitles.getCached('Steel bar')).toBeFalsy();

    const created = await request(app)
      .post('/api/methods')
      .send({
        name: 'Still saved',
        requirements: [{ type: 'skill', label: 'Agility 5' }]
      });
    expect(created.status).toBe(201);

    // The pass ran, hit the failure, logged it for the next trigger to retry,
    // and left the titles uncached (no half-written rows).
    await waitFor(() => wiki.resolveTitles.mock.calls.length > 0);
    await waitFor(
      () =>
        logSpy.mock.calls.filter(
          (c) => c[0] === '[wiki-titles] resolution failed, will retry next time:'
        ).length > 0
    );
    expect(wikiTitles.getCached('Divination')).toBeFalsy();
    expect(wikiTitles.getCached('Agility')).toBeFalsy();
    logSpy.mockRestore();
  });
});
