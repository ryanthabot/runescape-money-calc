const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The market poller/backfill are separate background machinery with their own
// tests; no-op them here so their timers can't touch the throwaway database
// or inflate the upstream call counts this file asserts on.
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
// The methods and guides routes price their figures on the live feed (issue
// #1513): answer it from the recorded fixture, never the network. The idle
// refresh timer is the live service's own concern: a no-op here, like the
// poller and backfill above.
jest.mock('../src/services/livePrices', () => ({
  ...require('./livePricesMock'),
  startLiveRefresh: jest.fn(),
  stopLiveRefresh: jest.fn()
}));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// The GE catalogue walk: the client itself is under test elsewhere; here it
// resolves to an empty sweep (or a rejection where a test asks for one).
jest.mock('../src/services/geCatalogue', () => ({ fetchWholeCatalogue: jest.fn() }));
jest.mock('../src/services/newsHarvest', () => ({
  runNewsHarvest: jest.fn().mockResolvedValue(),
  isRunning: jest.fn(() => false),
  getNewsHarvestStatus: jest.fn(() => ({
    status: 'idle',
    failed_at: null,
    last_success: null,
    ttl_minutes: 30
  })),
  isStale: jest.fn(() => true)
}));
jest.mock('../src/services/updateHarvest', () => ({
  runUpdateHarvest: jest.fn().mockResolvedValue(),
  joinNewsUpdates: jest.fn().mockResolvedValue({ joined: 0, considered: 0 }),
  isRunning: jest.fn(() => false),
  getUpdateHarvestStatus: jest.fn(() => ({
    status: 'idle',
    failed_at: null,
    last_success: null,
    rows_total: 0,
    join: { status: 'idle', last_run: null, joined: 0 }
  }))
}));
// The seasonal calendar's wiki pages are answered by the real service's own
// suite (seasonalHarvest.test.js); here the harvest is mocked so the startup
// suite stays about refresh timing and never fetches a page.
jest.mock('../src/services/seasonalHarvest', () => ({
  runSeasonalRefresh: jest.fn(),
  isRunning: jest.fn(() => false),
  getSeasonalRefreshStatus: jest.fn(() => ({
    status: 'idle',
    failed_at: null,
    last_success: null
  }))
}));

const mockFetchGuideIndex = jest.fn();
const mockFetchGuidePage = jest.fn();
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: mockFetchGuideIndex,
  fetchGuidePage: mockFetchGuidePage,
  MAX_CONCURRENT: 3,
  POLITE_DELAY_MS: 250
}));

const request = require('supertest');
const app = require('../src/index');
const { startServer } = app;
const { fetchAllRows } = require('../src/services/wikiBucket');
const geCatalogue = require('../src/services/geCatalogue');
const weirdgloop = require('../src/services/weirdgloop');
const newsHarvest = require('../src/services/newsHarvest');
const updateHarvest = require('../src/services/updateHarvest');
const seasonalHarvest = require('../src/services/seasonalHarvest');
const { REFRESH_MAX_AGE_MS } = require('../src/services/wikiRefresh');
const { getOne, run } = require('../src/models/database');
const wikiTitles = require('../src/services/wikiTitles');

// The startup refresh's harvests and syncs schedule the debounced
// pending-titles pass; cancel it so no pass fires after Jest tears the
// environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// --- Fixtures ----------------------------------------------------------------

const GUIDE_KEYS = [
  'Money making guide/Alpha',
  'Money making guide/Beta',
  'Money making guide/Gamma',
  'Money making guide/Delta',
  'Money making guide/Epsilon'
];

function guidePage(key) {
  return {
    name: key.split('/').pop(),
    category: 'Collecting',
    members: false,
    profitPerHourStated: 1000,
    requirements: [],
    description: `Wiki page for ${key}`,
    wikiUrl: `https://runescape.wiki/w/${encodeURIComponent(key)}`,
    rawWikitext: `{{Mmgtable|Activity=${key}}}`
  };
}

// production_json / json arrive from the Bucket as JSON STRINGS. Every item
// below resolves in the shared FIXTURE_ITEMS catalogue.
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

const MMG_ROWS = [
  {
    page_name: 'Money making guide/Stringing maple longbows',
    json: JSON.stringify({
      activity: 'Stringing maple longbows',
      inputs: [
        { name: 'Maple longbow (unstrung)', qty: 28, isph: false, pricetype: 'gemw' },
        { name: 'Bowstring', qty: 28, isph: false, pricetype: 'gemw' }
      ],
      outputs: [{ name: 'Maple longbow', qty: 28, isph: false, pricetype: 'gemw' }],
      members: false,
      prices: { default_kph: 50, default_value: 1363600 },
      xp: [{ skill: 'Fletching', xp: 70, isph: false }],
      category: 'Processing'
    })
  }
];

function primeUpstream() {
  mockFetchGuideIndex.mockImplementation(async () =>
    GUIDE_KEYS.map((key) => ({
      key,
      url: `https://runescape.wiki/w/${encodeURIComponent(key)}`
    }))
  );
  mockFetchGuidePage.mockImplementation((key) => Promise.resolve(guidePage(key)));
  geCatalogue.fetchWholeCatalogue.mockResolvedValue({ rows: [], requests: 0, skipped: 0 });
  fetchAllRows.mockImplementation(async (table) => {
    if (table === 'recipe') return RECIPE_ROWS;
    // The drop, archaeology and disassembly harvests' buckets: empty keeps
    // this suite about refresh timing.
    if (table === 'infobox_monster' || table === 'dropsline') return [];
    if (
      table === 'infobox_collection' ||
      table === 'infobox_collection_artefacts' ||
      table === 'infobox_artefact'
    ) {
      return [];
    }
    if (table === 'disassembly') return [];
    if (table === 'infobox_bonuses') return [];
    if (table === 'infobox_seed') return [];
    return MMG_ROWS;
  });
}

// --- Startup-seeding helpers ---------------------------------------------------

function seedMeta(key, value) {
  // A seeded harvest stamp is the whole last-success state: drop any snapshot
  // an earlier test's real harvest left in this shared database, so the
  // legacy stamp and the snapshot never disagree.
  if (key.endsWith('_last_harvest')) {
    run('DELETE FROM harvest_meta WHERE key = ?', [`${key.slice(0, -'_last_harvest'.length)}_last_success`]);
  }
  run('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)', [key, String(value)]);
}

function getMetaValue(key) {
  const row = getOne('SELECT value FROM harvest_meta WHERE key = ?', [key]);
  return row ? row.value : null;
}

function seedSyncValue(key, value) {
  run(
    'INSERT INTO guides_sync (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value]
  );
}

function getSyncValue(key) {
  const row = getOne('SELECT value FROM guides_sync WHERE key = ?', [key]);
  return row ? row.value : null;
}

// Every harvest/sync except news is fresh, so a test can watch the news kick
// alone.
function seedEveryOtherRefreshFresh() {
  const harvests = [
    'methods',
    'shops',
    'drops',
    'archaeology',
    'bonuses',
    'farming_seeds',
    'disassembly',
    'ge_catalogue'
  ];
  for (const name of harvests) {
    seedMeta(`${name}_last_harvest`, recentIso());
    seedMeta(`${name}_status`, 'done');
  }
  seedSyncValue('last_sync', recentIso());
  seedSyncValue('sync_status', 'done');
}

// Timestamps relative to the real threshold constant — never a hard-coded
// 7 days — so the constant can move without rewriting these tests.
function recentIso() {
  return new Date(Date.now() - REFRESH_MAX_AGE_MS + 60 * 1000).toISOString();
}

function staleIso() {
  return new Date(Date.now() - REFRESH_MAX_AGE_MS - 60 * 1000).toISOString();
}

// Re-stamp pins for the tests that seed stale stamps and start the app
// (issue #974's audit; the upper bound is issue #1019). The old form,
// `Date.now() - stamp < 60 * 1000`, was a DURATION: it measured this test
// process's own scheduling between the harvest's write and the assert - the
// load-sensitive class #927 fixed in marketTickBounded. A throwaway database
// has exactly one other writer per key: the stale seed the test itself wrote.
// So "the fresh run re-stamped this key" is pinned by ORDER, which load
// cannot invert: the stored stamp must parse, be strictly newer than the
// seeded one, and not predate the run - `runStartedAt` is Date.now() taken
// just before startApp, so a stamp from a cached Date, a misread clock or the
// last success's time written again reds even though it beats the seed. Both
// bounds are orders, never wall-clock windows: the seed is
// REFRESH_MAX_AGE_MS + 60 s old, so no single-test stretch and no plausible
// clock step crosses the lower gap, and the upper bound only asks that the
// stamp come from this run. An unwritten or corrupt stamp reds on a line.
function expectRestamped(getter, seededValue, runStartedAt) {
  const stored = getter();
  const storedMs = Date.parse(stored);
  expect(Number.isNaN(storedMs)).toBe(false);
  expect(storedMs).toBeGreaterThan(Date.parse(seededValue));
  expect(storedMs).toBeGreaterThanOrEqual(runStartedAt);
}

// --- Waiting helpers -------------------------------------------------------------

// A single wait can take up to 5 s; under parallel load Jest's default 5 s
// test timeout can fire first and surface a bare timeout instead of this
// helper's message. Give the suite room beyond its longest wait.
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

async function waitForStatus(url, expected, timeoutMs = WAIT_TIMEOUT_MS) {
  let body;
  await waitFor(
    async () => {
      body = (await request(app).get(url)).body;
      return body.status === expected;
    },
    timeoutMs,
    `${url} never reached status "${expected}"`
  );
  return body;
}

// --- Server lifecycle --------------------------------------------------------------

// Each test starts the REAL server (random port) and closes it afterwards.
// The in-flight test starts a second one to re-run the startup refresh.
let server;
let secondServer;

async function startApp() {
  server = await startServer({ port: 0 });
}

afterEach(async () => {
  if (secondServer) {
    await new Promise((resolve) => secondServer.close(resolve));
    secondServer = null;
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
});

beforeEach(() => {
  jest.clearAllMocks();
  // News is fresh/fresh-agnostic per test; the default is stale so the other
  // tests keep the startup refresh's news kick they always had.
  newsHarvest.isStale.mockReturnValue(true);
  // The seasonal calendar's stamp is fresh by default, so the tests that seed
  // every other refresh fresh still assert "nothing starts"; the seasonal
  // tests below make it stale/missing, in flight or failing.
  seasonalHarvest.isRunning.mockReturnValue(false);
  seasonalHarvest.getSeasonalRefreshStatus.mockReturnValue({
    status: 'done',
    failed_at: null,
    last_success: { status: 'done', harvested_at: recentIso() }
  });
  seasonalHarvest.runSeasonalRefresh.mockResolvedValue({ status: 'done' });
  // The Update index is likewise stale by default (a missing stamp is stale),
  // so the tests that seed every other stamp fresh must also say so here.
  updateHarvest.isRunning.mockReturnValue(false);
  updateHarvest.getUpdateHarvestStatus.mockReturnValue({
    status: 'idle',
    failed_at: null,
    last_success: null,
    rows_total: 0,
    join: { status: 'idle', last_run: null, joined: 0 }
  });
});

// --- Tests -------------------------------------------------------------------------

describe('startup wiki refresh', () => {
  test('empty database: health answers immediately and one harvest + one sync run in the background', async () => {
    primeUpstream();
    await startApp();

    // Readiness is never blocked by the background refresh.
    expect((await request(app).get('/api/health')).status).toBe(200);

    const harvest = await waitForStatus('/api/methods/harvest-status', 'done');
    expect(harvest.last_success.harvested_at).toBeTruthy();
    const sync = await waitForStatus('/api/guides/sync-status', 'done');
    expect(sync.last_sync).toBeTruthy();
    const shop = await waitForStatus('/api/shops/harvest-status', 'done');
    expect(shop.last_success.harvested_at).toBeTruthy();
    const drops = await waitForStatus('/api/drops/harvest-status', 'done');
    expect(drops.last_success.harvested_at).toBeTruthy();
    const archaeology = await waitForStatus('/api/archaeology/harvest-status', 'done');
    expect(archaeology.last_success.harvested_at).toBeTruthy();
    const bonuses = await waitForStatus('/api/bonuses/harvest-status', 'done');
    expect(bonuses.last_success.harvested_at).toBeTruthy();
    const disassembly = await waitForStatus('/api/disassembly/harvest-status', 'done');
    expect(disassembly.last_success.harvested_at).toBeTruthy();
    const geTables = await waitForStatus('/api/market/tables/harvest-status', 'done');
    expect(geTables.last_success.harvested_at).toBeTruthy();
    const farmingSeeds = await waitForStatus('/api/farming/harvest-status', 'done');
    expect(farmingSeeds.last_success.harvested_at).toBeTruthy();

    // One methods harvest (one item-index build), one guides sync (one index
    // fetch), one shop, drop, archaeology, equipment bonuses, disassembly and
    // farming seed harvest (one item-index build each). The GE catalogue walk
    // fetches no item index — its rows carry the ids the read route joins
    // with — but its removal labelling reads the catalogue once (diff against
    // the fresh membership).
    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(8);
    expect(mockFetchGuideIndex).toHaveBeenCalledTimes(1);
    expect(geCatalogue.fetchWholeCatalogue).toHaveBeenCalledTimes(1);
    // The Update index kick ran with them (its own suite pins the sweep).
    expect(updateHarvest.runUpdateHarvest).toHaveBeenCalledTimes(1);

    // Rows landed.
    expect(
      getOne("SELECT COUNT(*) AS n FROM methods WHERE source IN ('wiki-recipe', 'wiki-mmg')").n
    ).toBe(RECIPE_ROWS.length + MMG_ROWS.length);
    expect(getOne('SELECT COUNT(*) AS n FROM guides').n).toBe(GUIDE_KEYS.length);
  });

  test('a last harvest/sync just inside the threshold starts nothing', async () => {
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    // The Update index's stamp is fresh too.
    updateHarvest.getUpdateHarvestStatus.mockReturnValue({
      status: 'done',
      failed_at: null,
      last_success: { status: 'done', harvested_at: recentIso(), imported: 1, progress: 1 },
      rows_total: 1,
      join: { status: 'done', last_run: null, joined: 0 }
    });
    await startApp();

    // Both kicks happen synchronously inside startServer, so a short settle
    // wait is enough to prove nothing started.
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(fetchAllRows).not.toHaveBeenCalled();
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    expect(mockFetchGuideIndex).not.toHaveBeenCalled();
    expect(mockFetchGuidePage).not.toHaveBeenCalled();
    expect(geCatalogue.fetchWholeCatalogue).not.toHaveBeenCalled();
    expect(updateHarvest.runUpdateHarvest).not.toHaveBeenCalled();
    expect((await request(app).get('/api/methods/harvest-status')).body.status).toBe('done');
    expect((await request(app).get('/api/guides/sync-status')).body.status).toBe('done');
    expect((await request(app).get('/api/shops/harvest-status')).body.status).toBe('done');
    expect((await request(app).get('/api/drops/harvest-status')).body.status).toBe('done');
    expect((await request(app).get('/api/archaeology/harvest-status')).body.status).toBe('done');
    expect((await request(app).get('/api/bonuses/harvest-status')).body.status).toBe('done');
    expect((await request(app).get('/api/disassembly/harvest-status')).body.status).toBe('done');
    expect((await request(app).get('/api/market/tables/harvest-status')).body.status).toBe('done');
    expect((await request(app).get('/api/farming/harvest-status')).body.status).toBe('done');
  });

  test('a last harvest/sync just outside the threshold starts exactly one of each', async () => {
    primeUpstream();
    // The stale stamps this test seeds, kept for the re-stamp pins at the end
    // (issue #974: order, not a wall-clock window).
    const seeded = {};
    const seedStale = (key) => {
      seeded[key] = staleIso();
      return seeded[key];
    };
    seedMeta('methods_last_harvest', seedStale('methods_last_harvest'));
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', seedStale('last_sync'));
    seedSyncValue('sync_status', 'done');
    seedMeta('shops_last_harvest', seedStale('shops_last_harvest'));
    seedMeta('shops_status', 'done');
    seedMeta('drops_last_harvest', seedStale('drops_last_harvest'));
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', seedStale('archaeology_last_harvest'));
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', seedStale('bonuses_last_harvest'));
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', seedStale('farming_seeds_last_harvest'));
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', seedStale('disassembly_last_harvest'));
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', seedStale('ge_catalogue_last_harvest'));
    seedMeta('ge_catalogue_status', 'done');
    const runStartedAt = Date.now();
    await startApp();

    await waitForStatus('/api/methods/harvest-status', 'done');
    await waitForStatus('/api/guides/sync-status', 'done');
    await waitForStatus('/api/shops/harvest-status', 'done');
    await waitForStatus('/api/drops/harvest-status', 'done');
    await waitForStatus('/api/archaeology/harvest-status', 'done');
    await waitForStatus('/api/bonuses/harvest-status', 'done');
    await waitForStatus('/api/disassembly/harvest-status', 'done');
    await waitForStatus('/api/market/tables/harvest-status', 'done');
    await waitForStatus('/api/farming/harvest-status', 'done');

    // Seven harvest/sync passes read the catalogue (methods, shops, drops,
    // archaeology, bonuses, disassembly, farming — guides reads its index
    // instead), and the GE catalogue harvest's removal labelling reads it
    // once more (diff the catalogue against the fresh membership).
    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(8);
    expect(mockFetchGuideIndex).toHaveBeenCalledTimes(1);
    expect(geCatalogue.fetchWholeCatalogue).toHaveBeenCalledTimes(1);
    // The Update index kick ran exactly once with them.
    expect(updateHarvest.runUpdateHarvest).toHaveBeenCalledTimes(1);

    // All nine stamps were re-stamped by the fresh runs (see expectRestamped:
    // strictly newer than the stale seed this test wrote and not before the
    // run started - orders, never wall-clock windows; issues #974, #1019).
    expectRestamped(() => getMetaValue('methods_last_harvest'), seeded.methods_last_harvest, runStartedAt);
    expectRestamped(() => getSyncValue('last_sync'), seeded.last_sync, runStartedAt);
    expectRestamped(() => getMetaValue('shops_last_harvest'), seeded.shops_last_harvest, runStartedAt);
    expectRestamped(() => getMetaValue('drops_last_harvest'), seeded.drops_last_harvest, runStartedAt);
    expectRestamped(() => getMetaValue('archaeology_last_harvest'), seeded.archaeology_last_harvest, runStartedAt);
    expectRestamped(() => getMetaValue('bonuses_last_harvest'), seeded.bonuses_last_harvest, runStartedAt);
    expectRestamped(() => getMetaValue('disassembly_last_harvest'), seeded.disassembly_last_harvest, runStartedAt);
    expectRestamped(() => getMetaValue('ge_catalogue_last_harvest'), seeded.ge_catalogue_last_harvest, runStartedAt);
    expectRestamped(() => getMetaValue('farming_seeds_last_harvest'), seeded.farming_seeds_last_harvest, runStartedAt);
  });

  test('a stored syncing status with no live sync reports error and does not restart by itself', async () => {
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    // What an app kill mid-pass leaves behind (audit §7.12: syncing, cursor
    // 81/590, the anchor beside it). last_sync is fresh, so startup must not
    // auto-restart the sync.
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    seedSyncValue('sync_status', 'syncing');
    seedSyncValue('sync_cursor', '2');
    seedSyncValue('sync_cursor_anchor', GUIDE_KEYS[2]);
    seedSyncValue('sync_progress', JSON.stringify({ synced: 2, total: 5, errors: [] }));
    const lastSync = recentIso();
    seedSyncValue('last_sync', lastSync);
    await startApp();
    await new Promise((resolve) => setTimeout(resolve, 200));

    const status = (await request(app).get('/api/guides/sync-status')).body;
    expect(status.status).toBe('error');
    expect(status.last_sync).toBe(lastSync);
    expect(mockFetchGuideIndex).not.toHaveBeenCalled();
    expect(fetchAllRows).not.toHaveBeenCalled();
  });

  test('the next sync after an interrupted pass resumes from the stored cursor', async () => {
    primeUpstream();
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    seedSyncValue('sync_status', 'syncing');
    seedSyncValue('sync_cursor', '2');
    // The anchor a killed pass writes beside the cursor: with it, the stored
    // position is verifiable against the unchanged index and the sync really
    // resumes from the suffix instead of refetching every page.
    seedSyncValue('sync_cursor_anchor', GUIDE_KEYS[2]);
    seedSyncValue('sync_progress', JSON.stringify({ synced: 2, total: 5, errors: [] }));
    seedSyncValue('last_sync', recentIso());
    await startApp();

    const res = await request(app).post('/api/guides/sync');
    expect(res.status).toBe(202);
    const done = await waitForStatus('/api/guides/sync-status', 'done');

    // Pages before the cursor were never fetched; the rest were, once.
    const fetched = mockFetchGuidePage.mock.calls.map((call) => call[0]).sort();
    expect(fetched).toEqual(GUIDE_KEYS.slice(2).sort());
    expect(mockFetchGuideIndex).toHaveBeenCalledTimes(1);

    // The pass counted on from the cursor and completed, not restarted.
    expect(done.synced).toBe(GUIDE_KEYS.length);
    expect(done.total).toBe(GUIDE_KEYS.length);
    expect(done.last_sync).toBeTruthy();
    expect(getSyncValue('sync_cursor')).toBe('0');
  });

  test('a failing upstream leaves the server up with error statuses and no unhandled rejection', async () => {
    seedMeta('methods_last_harvest', staleIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', staleIso());
    seedSyncValue('sync_status', 'done');
    seedSyncValue('sync_cursor', '0');
    seedMeta('shops_last_harvest', staleIso());
    seedMeta('shops_status', 'done');
    seedMeta('drops_last_harvest', staleIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', staleIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', staleIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', staleIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', staleIso());
    seedMeta('ge_catalogue_status', 'done');
    fetchAllRows.mockRejectedValue(new Error('upstream down'));
    mockFetchGuideIndex.mockRejectedValue(new Error('upstream down'));
    geCatalogue.fetchWholeCatalogue.mockRejectedValue(new Error('walk down'));

    await startApp();
    expect((await request(app).get('/api/health')).status).toBe(200);

    await waitForStatus('/api/methods/harvest-status', 'error');
    await waitForStatus('/api/guides/sync-status', 'error');
    await waitForStatus('/api/drops/harvest-status', 'error');
    await waitForStatus('/api/bonuses/harvest-status', 'error');
    await waitForStatus('/api/disassembly/harvest-status', 'error');
    await waitForStatus('/api/market/tables/harvest-status', 'error');
    await waitForStatus('/api/farming/harvest-status', 'error');

    // Still serving after both background runs failed. An unhandled rejection
    // from the fire-and-forget runs would fail this test run outright; the
    // catch-everything paths in wikiHarvest and guideSync keep it clean.
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
  test('a missing shop stamp starts exactly one shop harvest', async () => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    await startApp();

    const shop = await waitForStatus('/api/shops/harvest-status', 'done');
    expect(shop.last_success.harvested_at).toBeTruthy();
    expect(mockFetchGuideIndex).not.toHaveBeenCalled();
  });

  test('a stale shop stamp starts exactly one shop harvest', async () => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    const shopsSeededStale = staleIso();
    seedMeta('shops_last_harvest', shopsSeededStale);
    seedMeta('shops_status', 'done');
    const runStartedAt = Date.now();
    await startApp();

    await waitForStatus('/api/shops/harvest-status', 'done');
    // Re-stamped by the fresh run - by order, not a wall-clock window: newer
    // than the seed and not before the run (see expectRestamped; issues #974,
    // #1019).
    expectRestamped(() => getMetaValue('shops_last_harvest'), shopsSeededStale, runStartedAt);
  });

  test('a fresh shop stamp starts no shop harvest', async () => {
    fetchAllRows.mockReset();
    fetchAllRows.mockResolvedValue([]);
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    await startApp();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(fetchAllRows).not.toHaveBeenCalled();
    expect((await request(app).get('/api/shops/harvest-status')).body.status).toBe('done');
  });

  test('a shop harvest already in flight is not restarted by a second server start', async () => {
    // Only the shop pass can be stale: methods, guides, drops and bonuses are fresh.
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    seedMeta('shops_last_harvest', staleIso());
    seedMeta('shops_status', 'done');

    // The wiki table fetch hangs for storeline until the test releases it,
    // so the first server's shop harvest stays in flight below.
    let releaseStoreline;
    const gate = new Promise((resolve) => {
      releaseStoreline = resolve;
    });
    fetchAllRows.mockReset();
    fetchAllRows.mockImplementation((table) => {
      if (table === 'storeline') return gate.then(() => []);
      return Promise.resolve([]);
    });

    await startApp();
    expect((await request(app).get('/api/shops/harvest-status')).body.status).toBe('running');

    // A second start in the same process runs startWikiRefresh() again; it
    // must see the in-flight run and start nothing. runShopHarvest() joins an
    // existing run rather than fetching again, so the fetch count alone would
    // hide a redundant kick — the refresh log line is where one would show.
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      secondServer = await startServer({ port: 0 });

      const storelineCalls = fetchAllRows.mock.calls.filter((call) => call[0] === 'storeline');
      expect(storelineCalls).toHaveLength(1);
      const kicks = logSpy.mock.calls.filter((args) =>
        String(args[0]).includes('[wiki-refresh] shop harvest')
      );
      expect(kicks).toEqual([]);

      // Release the hanging fetch: the one in-flight run completes and the
      // list of storeline fetches never grew.
      releaseStoreline();
      const shop = await waitForStatus('/api/shops/harvest-status', 'done');
      expect(shop.last_success.harvested_at).toBeTruthy();
      expect(fetchAllRows.mock.calls.filter((call) => call[0] === 'storeline')).toHaveLength(1);
      // Exactly one harvest ran to the end: one item-catalogue build.
      expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('a drops harvest already in flight is not restarted by a second server start', async () => {
    // Only the drop pass can be stale: methods, guides, shops, archaeology and
    // bonuses are fresh.
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    seedMeta('drops_last_harvest', staleIso());
    seedMeta('drops_status', 'done');

    // The monster bucket hangs until the test releases it, so the first
    // server's drop harvest stays in flight below.
    let releaseMonsters;
    const gate = new Promise((resolve) => {
      releaseMonsters = resolve;
    });
    fetchAllRows.mockReset();
    fetchAllRows.mockImplementation((table) => {
      if (table === 'infobox_monster') return gate.then(() => []);
      return Promise.resolve([]);
    });

    await startApp();
    expect((await request(app).get('/api/drops/harvest-status')).body.status).toBe('running');

    // A second start in the same process runs startWikiRefresh() again; it
    // must see the in-flight run and start nothing. runDropHarvest() joins an
    // existing run rather than fetching again, so the fetch count alone would
    // hide a redundant kick — the refresh log line is where one would show.
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      secondServer = await startServer({ port: 0 });

      const monsterCalls = fetchAllRows.mock.calls.filter((call) => call[0] === 'infobox_monster');
      expect(monsterCalls).toHaveLength(1);
      const kicks = logSpy.mock.calls.filter((args) =>
        String(args[0]).includes('[wiki-refresh] drop harvest')
      );
      expect(kicks).toEqual([]);

      releaseMonsters();
      const drops = await waitForStatus('/api/drops/harvest-status', 'done');
      expect(drops.last_success.harvested_at).toBeTruthy();
      expect(fetchAllRows.mock.calls.filter((call) => call[0] === 'infobox_monster')).toHaveLength(1);
      // Exactly one drops harvest ran to the end: one item-catalogue build.
      expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('an archaeology harvest already in flight is not restarted by a second server start', async () => {
    // Only the archaeology pass can be stale: the others are fresh.
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    seedMeta('archaeology_last_harvest', staleIso());
    seedMeta('archaeology_status', 'done');

    // The collection bucket hangs until the test releases it, so the first
    // server's archaeology harvest stays in flight below.
    let releaseCollections;
    const gate = new Promise((resolve) => {
      releaseCollections = resolve;
    });
    fetchAllRows.mockReset();
    fetchAllRows.mockImplementation((table) => {
      if (table === 'infobox_collection') return gate.then(() => []);
      return Promise.resolve([]);
    });

    await startApp();
    expect((await request(app).get('/api/archaeology/harvest-status')).body.status).toBe('running');

    // A second start runs startWikiRefresh() again; it must see the in-flight
    // run and start nothing. runArchaeologyHarvest() joins an existing run
    // rather than fetching again, so the fetch count alone would hide a
    // redundant kick — the refresh log line is where one would show.
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      secondServer = await startServer({ port: 0 });

      expect(fetchAllRows.mock.calls.filter((call) => call[0] === 'infobox_collection')).toHaveLength(1);
      const kicks = logSpy.mock.calls.filter((args) =>
        String(args[0]).includes('[wiki-refresh] archaeology harvest')
      );
      expect(kicks).toEqual([]);

      releaseCollections();
      const archaeology = await waitForStatus('/api/archaeology/harvest-status', 'done');
      expect(archaeology.last_success.harvested_at).toBeTruthy();
      expect(fetchAllRows.mock.calls.filter((call) => call[0] === 'infobox_collection')).toHaveLength(1);
      // Exactly one archaeology harvest ran to the end: one item-catalogue build.
      expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('a disassembly harvest already in flight is not restarted by a second server start', async () => {
    // Only the disassembly pass can be stale: the others are fresh.
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');
    seedMeta('disassembly_last_harvest', staleIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');

    // The disassembly bucket hangs until the test releases it, so the first
    // server's disassembly harvest stays in flight below.
    let releaseDisassembly;
    const gate = new Promise((resolve) => {
      releaseDisassembly = resolve;
    });
    fetchAllRows.mockReset();
    fetchAllRows.mockImplementation((table) => {
      if (table === 'disassembly') return gate.then(() => []);
      return Promise.resolve([]);
    });

    await startApp();
    expect((await request(app).get('/api/disassembly/harvest-status')).body.status).toBe('running');

    // A second start runs startWikiRefresh() again; it must see the in-flight
    // run and start nothing. runDisassemblyHarvest() joins an existing run
    // rather than fetching again, so the fetch count alone would hide a
    // redundant kick — the refresh log line is where one would show.
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      secondServer = await startServer({ port: 0 });

      const bucketCalls = fetchAllRows.mock.calls.filter((call) => call[0] === 'disassembly');
      expect(bucketCalls).toHaveLength(1);
      const kicks = logSpy.mock.calls.filter((args) =>
        String(args[0]).includes('[wiki-refresh] disassembly harvest')
      );
      expect(kicks).toEqual([]);

      releaseDisassembly();
      const disassembly = await waitForStatus('/api/disassembly/harvest-status', 'done');
      expect(disassembly.last_success.harvested_at).toBeTruthy();
      expect(fetchAllRows.mock.calls.filter((call) => call[0] === 'disassembly')).toHaveLength(1);
      // Exactly one disassembly harvest ran to the end: one item-catalogue build.
      expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('a GE catalogue harvest already in flight is not restarted by a second server start', async () => {
    // Only the GE catalogue pass can be stale: the others are fresh.
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', staleIso());
    seedMeta('ge_catalogue_status', 'done');
    seedMeta('farming_seeds_last_harvest', recentIso());
    seedMeta('farming_seeds_status', 'done');

    // The whole-catalogue walk hangs until the test releases it, so the
    // first server's GE harvest stays in flight below.
    let releaseWalk;
    const gate = new Promise((resolve) => {
      releaseWalk = resolve;
    });
    geCatalogue.fetchWholeCatalogue.mockImplementation(() => gate.then(() => ({ rows: [], requests: 0, skipped: 0 })));

    await startApp();
    expect((await request(app).get('/api/market/tables/harvest-status')).body.status).toBe('running');

    // A second start runs startWikiRefresh() again; it must see the in-flight
    // run and start nothing. runGeCatalogueHarvest() joins an existing run
    // rather than fetching again, so the fetch count alone would hide a
    // redundant kick — the refresh log line is where one would show.
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      secondServer = await startServer({ port: 0 });

      expect(geCatalogue.fetchWholeCatalogue).toHaveBeenCalledTimes(1);
      const kicks = logSpy.mock.calls.filter((args) =>
        String(args[0]).includes('[wiki-refresh] GE catalogue harvest')
      );
      expect(kicks).toEqual([]);

      releaseWalk();
      const geTables = await waitForStatus('/api/market/tables/harvest-status', 'done');
      expect(geTables.last_success.harvested_at).toBeTruthy();
      expect(geCatalogue.fetchWholeCatalogue).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('a farming seed harvest already in flight is not restarted by a second server start', async () => {
    // Only the farming seed pass can be stale: the others are fresh.
    seedMeta('methods_last_harvest', recentIso());
    seedMeta('methods_status', 'done');
    seedSyncValue('last_sync', recentIso());
    seedSyncValue('sync_status', 'done');
    seedMeta('shops_last_harvest', recentIso());
    seedMeta('shops_status', 'done');
    seedMeta('drops_last_harvest', recentIso());
    seedMeta('drops_status', 'done');
    seedMeta('archaeology_last_harvest', recentIso());
    seedMeta('archaeology_status', 'done');
    seedMeta('bonuses_last_harvest', recentIso());
    seedMeta('bonuses_status', 'done');
    seedMeta('disassembly_last_harvest', recentIso());
    seedMeta('disassembly_status', 'done');
    seedMeta('ge_catalogue_last_harvest', recentIso());
    seedMeta('ge_catalogue_status', 'done');
    seedMeta('farming_seeds_last_harvest', staleIso());
    seedMeta('farming_seeds_status', 'done');

    // The seed bucket hangs until the test releases it, so the first server's
    // farming seed harvest stays in flight below.
    let releaseSeeds;
    const gate = new Promise((resolve) => {
      releaseSeeds = resolve;
    });
    fetchAllRows.mockReset();
    fetchAllRows.mockImplementation((table) => {
      if (table === 'infobox_seed') return gate.then(() => []);
      return Promise.resolve([]);
    });

    await startApp();
    expect((await request(app).get('/api/farming/harvest-status')).body.status).toBe('running');

    // A second start runs startWikiRefresh() again; it must see the in-flight
    // run and start nothing. runFarmingSeedHarvest() joins an existing run
    // rather than fetching again, so the fetch count alone would hide a
    // redundant kick - the refresh log line is where one would show.
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      secondServer = await startServer({ port: 0 });

      const bucketCalls = fetchAllRows.mock.calls.filter((call) => call[0] === 'infobox_seed');
      expect(bucketCalls).toHaveLength(1);
      const kicks = logSpy.mock.calls.filter((args) =>
        String(args[0]).includes('[wiki-refresh] farming seed harvest')
      );
      expect(kicks).toEqual([]);

      releaseSeeds();
      const seeds = await waitForStatus('/api/farming/harvest-status', 'done');
      expect(seeds.last_success.harvested_at).toBeTruthy();
      expect(fetchAllRows.mock.calls.filter((call) => call[0] === 'infobox_seed')).toHaveLength(1);
      // Exactly one farming seed harvest ran to the end: one item-catalogue build.
      expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('a stale news stamp starts the news harvest', async () => {
    primeUpstream();
    seedEveryOtherRefreshFresh();
    newsHarvest.isStale.mockReturnValue(true);
    await startApp();

    expect(newsHarvest.isStale).toHaveBeenCalled();
    expect(newsHarvest.runNewsHarvest).toHaveBeenCalledTimes(1);
  });

  test('a fresh news stamp starts no news harvest', async () => {
    primeUpstream();
    seedEveryOtherRefreshFresh();
    newsHarvest.isStale.mockReturnValue(false);
    await startApp();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(newsHarvest.isStale).toHaveBeenCalled();
    expect(newsHarvest.runNewsHarvest).not.toHaveBeenCalled();
  });

  test('a stale seasonal stamp starts the seasonal calendar harvest', async () => {
    primeUpstream();
    seedEveryOtherRefreshFresh();
    seasonalHarvest.getSeasonalRefreshStatus.mockReturnValue({
      status: 'done',
      failed_at: null,
      last_success: { status: 'done', harvested_at: staleIso() }
    });
    await startApp();

    expect(seasonalHarvest.runSeasonalRefresh).toHaveBeenCalledTimes(1);
  });

  test('a missing seasonal stamp starts the seasonal calendar harvest', async () => {
    primeUpstream();
    seedEveryOtherRefreshFresh();
    seasonalHarvest.getSeasonalRefreshStatus.mockReturnValue({
      status: 'idle',
      failed_at: null,
      last_success: null
    });
    await startApp();

    expect(seasonalHarvest.runSeasonalRefresh).toHaveBeenCalledTimes(1);
  });

  test('a fresh seasonal stamp starts no seasonal harvest', async () => {
    primeUpstream();
    seedEveryOtherRefreshFresh();
    await startApp();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(seasonalHarvest.runSeasonalRefresh).not.toHaveBeenCalled();
  });

  test('a seasonal refresh already in flight is not restarted by a second server start', async () => {
    primeUpstream();
    seedEveryOtherRefreshFresh();
    seasonalHarvest.isRunning.mockReturnValue(true);
    seasonalHarvest.getSeasonalRefreshStatus.mockReturnValue({
      status: 'running',
      failed_at: null,
      last_success: { status: 'done', harvested_at: staleIso() }
    });

    await startApp();
    secondServer = await startServer({ port: 0 });

    expect(seasonalHarvest.runSeasonalRefresh).not.toHaveBeenCalled();
  });

  test('a failing seasonal harvest is caught and logged, and the server keeps serving', async () => {
    primeUpstream();
    seedEveryOtherRefreshFresh();
    seasonalHarvest.getSeasonalRefreshStatus.mockReturnValue({
      status: 'done',
      failed_at: null,
      last_success: { status: 'done', harvested_at: staleIso() }
    });
    // The run rethrows on failure (its status write records 'error'); the
    // startup kick must catch it instead of leaving an unhandled rejection.
    seasonalHarvest.runSeasonalRefresh.mockRejectedValue(new Error('seasonal upstream down'));
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await startApp();
      await waitFor(() =>
        logSpy.mock.calls.some((args) =>
          String(args[0]).includes('[wiki-refresh] seasonal refresh failed')
        )
      );
      expect((await request(app).get('/api/health')).status).toBe(200);
    } finally {
      logSpy.mockRestore();
    }
  });

});
