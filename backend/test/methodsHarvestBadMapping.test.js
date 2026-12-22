// Regression tests for issue #241: a malformed-but-200 item-mapping body
// used to parse to an empty CATALOGUE (cached as a successful refresh), and
// the same harvest replace sweep then deleted every stored wiki-sourced
// method — recipes outright, and even wiki-mmg rows re-resolved through the
// valued fallback under pseudo item ids, which changed their identity hash
// and re-numbered them.
//
// These tests drive the real weirdgloop client through the app (only axios
// is stubbed — the mapping guard lives in services/weirdgloop.js): a 200
// body that parses to zero usable items must fail a cold harvest into its
// catch path (methods_status='error', stage 'recipes', no bucket query, no
// sweep) with every stored wiki row intact, and a warm harvest must ride the
// stale catalogue instead of sweeping on empty.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('axios', () => {
  const get = jest.fn();
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const axiosMock = require('axios').default;
const { getDatabase } = require('../src/models/database');
const { ensureSeeded } = require('../src/services/methodsSeed');
const wikiTitles = require('../src/services/wikiTitles');

const MAPPING_URL = 'https://prices.runescape.wiki/api/v2/rs/mapping';
const WIKI_API = 'https://runescape.wiki/api.php';
const SEED_COUNT = 25;

// The mapping endpoint's real body shape: an array of items with numeric
// ids. Prices/volumes overlay from the bulk modules, which the stub answers
// empty — the harvest joins items by name only.
const VALID_MAPPING = [
  { id: 440, name: 'Iron ore', examine: 'This needs refining.', members: false, highalch: 14, lowalch: 9, limit: 25000, value: 34 },
  { id: 453, name: 'Coal', examine: 'Hmm, a non-renewable energy source.', members: false, highalch: 27, lowalch: 18, limit: 25000, value: 45 },
  { id: 2353, name: 'Steel bar', examine: "It's a bar of steel.", members: false, highalch: 120, lowalch: 80, limit: 25000, value: 350 },
  { id: 1737, name: 'Wool', examine: 'Soft and fluffy.', members: false, highalch: 0, lowalch: 0, limit: 5000, value: 2 },
  { id: 1759, name: 'Ball of wool', examine: 'I could use this.', members: false, highalch: 96, lowalch: 64, limit: 5000, value: 5 }
];

// A CDN/proxy interstitial served with status 200: JSON to nobody.
const UNREADABLE_MAPPING = '<html><body>502 Service Unavailable</body></html>';

// production_json / json arrive from the Bucket as JSON STRINGS.
function recipeRow(pageName, production) {
  return { page_name: pageName, production_json: JSON.stringify(production) };
}

function mmgRow(pageName, data) {
  return { page_name: pageName, json: JSON.stringify(data) };
}

const RECIPE_ROWS = [
  recipeRow('Steel bar', {
    skill: true,
    facility: 'Anvil',
    members: 'No',
    outputs: [{ name: 'Steel bar', quantity: '1', cost_method: 'gemw' }],
    materials: [
      { name: 'Iron ore', quantity: '1' },
      { name: 'Coal', quantity: '2' }
    ],
    skills: [{ name: 'Smithing', level: '30', experience: '17.5', boostable: true }],
    ticks: '4'
  })
];

const MMG_ROWS = [
  mmgRow('Money making guide/Spinning wool', {
    activity: 'Spinning [[wool]]',
    inputs: [{ name: 'Wool', value: 938, qty: 28, isph: false, pricetype: 'gemw' }],
    outputs: [{ name: 'Ball of wool', value: 1912, qty: 28, isph: false, pricetype: 'gemw' }],
    members: false,
    prices: { default_kph: 50, default_value: 1363600 },
    xp: [{ skill: 'Crafting', xp: 70, isph: false }],
    category: 'Processing',
    intensity: 'Moderate',
    skill: '',
    quest: 'None',
    isperkill: true
  })
];

// The whole file runs on a manual clock: the catalogue TTL (1h) and the
// failure negative-cache (5min) must move between tests without waiting in
// real time. Each stubbed upstream call and each status poll advances it, so
// the shared politeness budget (starts paced 200ms apart on Date.now) never
// waits behind a frozen clock.
let clock;
let nowSpy;

beforeAll(() => {
  clock = Date.now();
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
});

afterAll(() => {
  nowSpy.mockRestore();
  // Harvest completions schedule the debounced pending-titles pass; cancel
  // it so no pass fires after Jest tears the environment down.
  wikiTitles.cancelPendingTitlesResolution();
});

// Answer every upstream URL the app can reach. The mapping body is chosen
// per test; the bucket pages default to the valid rows so the assertions can
// tell "failed before any wiki work" apart from "imported on an empty
// catalogue"; the GE bulk modules get an inert but READABLE parse body (an
// unreadable one rejects the catalogue refresh into the harvest's failure
// path since issue #491) and the wiki-titles queries the inert empty answer
// their own guard already classifies.
function stubUpstream({ mapping, recipe = { bucket: RECIPE_ROWS }, mmg = { bucket: MMG_ROWS } }) {
  axiosMock.get.mockImplementation(async (url, config = {}) => {
    clock += 200;
    if (url === MAPPING_URL) return { data: mapping };
    if (url === WIKI_API) {
      const action = config.params && config.params.action;
      if (action === 'bucket') {
        const query = String(config.params.query || '');
        if (query.includes("bucket('recipe')")) return { data: recipe };
        if (query.includes("bucket('money_making_guide')")) return { data: mmg };
        return { data: { bucket: [] } };
      }
      if (action === 'parse') return { data: { parse: { wikitext: '{}' } } };
      return { data: {} };
    }
    throw new Error(`unexpected URL ${url}`);
  });
}

function bucketRequests(bucketName) {
  return axiosMock.get.mock.calls.filter(
    ([url, config]) =>
      url === WIKI_API &&
      config &&
      config.params &&
      config.params.action === 'bucket' &&
      String(config.params.query || '').includes(`bucket('${bucketName}')`)
  );
}

// Stored identity is what the replace sweep keys on, and what must never
// change silently; the list API is unusable while the upstream is broken
// (its decoration fetches the catalogue), so assertions read the database.
function wikiIdentity() {
  return getDatabase()
    .prepare(
      `SELECT id, slug, source, wiki_page, variant_key FROM methods
       WHERE source IN ('wiki-recipe', 'wiki-mmg') ORDER BY id`
    )
    .all()
    .map((r) => `${r.id} ${r.slug} ${r.source} ${r.wiki_page} ${r.variant_key}`);
}

function countSeeds() {
  return getDatabase().prepare(`SELECT COUNT(*) AS n FROM methods WHERE source = 'seed'`).get().n;
}

async function seedWikiRows() {
  await ensureSeeded(); // the shipped seed set, counted in every test below
  const insert = getDatabase().prepare(
    `INSERT INTO methods (slug, name, source, wiki_page, variant_key) VALUES (?, ?, ?, ?, ?)`
  );
  insert.run('wr-seeded-bar', 'Seeded Steel bar', 'wiki-recipe', 'Steel bar', 'seeded-recipe-a');
  insert.run('mmg-seeded-wool', 'Seeded Spinning wool', 'wiki-mmg', 'Money making guide/Spinning wool', 'seeded-mmg-b');
}

async function getStatus() {
  const res = await request(app).get('/api/methods/harvest-status');
  expect(res.status).toBe(200);
  return res.body;
}

async function waitFor(predicate, description) {
  // Under Jest's 5s default test timeout the deadline must fire first, so a
  // wrong final state surfaces as the descriptive error below (naming the
  // status the harvest actually reached), not as a bare timeout: the fake
  // clock advances 100ms per poll, so the 4500ms deadline fires after ~45
  // polls (~1s real time).
  const deadline = clock + 4500;
  for (;;) {
    const body = await getStatus();
    if (predicate(body)) return body;
    if (clock > deadline) {
      throw new Error(`harvest never reached ${description}: ${JSON.stringify(body)}`);
    }
    clock += 100;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function startHarvest() {
  const res = await request(app).post('/api/methods/harvest');
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ status: 'running' });
}

describe('harvest consequences of an unreadable item-mapping body (issue #241)', () => {
  it('a 200 mapping body that parses to zero items fails a cold harvest: every stored wiki row survives', async () => {
    await seedWikiRows();
    const identityBefore = wikiIdentity();
    expect(identityBefore).toHaveLength(2);
    expect(countSeeds()).toBe(SEED_COUNT);

    stubUpstream({ mapping: UNREADABLE_MAPPING });
    const before = (await getStatus()).last_success;
    await startHarvest();
    const body = await waitFor((b) => b.status === 'error', "status 'error'");
    expect(body.stage).toBe('recipes'); // failed before any replace sweep
    // The failure serves no counters of its own: the last success is unchanged.
    expect(body.last_success).toEqual(before);
    // The unreadable mapping ends the harvest before any wiki work starts.
    expect(bucketRequests('recipe')).toHaveLength(0);
    expect(bucketRequests('money_making_guide')).toHaveLength(0);

    expect(wikiIdentity()).toEqual(identityBefore);
    expect(countSeeds()).toBe(SEED_COUNT);
  });

  it('a warm harvest rides the stale catalogue through an unreadable refresh instead of sweeping on empty', async () => {
    // Refresh the catalogue from a valid body and import the bucket rows.
    clock += 2 * 60 * 60 * 1000; // past the catalogue TTL and the failure cache
    stubUpstream({ mapping: VALID_MAPPING });
    await startHarvest();
    const done = await waitFor((b) => b.status === 'done', "status 'done'");
    expect(done.last_success.imported_recipes).toBe(1);
    expect(done.last_success.imported_mmg).toBe(1);
    // The sweep works as designed here: the rows seeded in the first test
    // are gone (their identities are not in the buckets), replaced by the
    // bucket rows.
    expect(wikiIdentity()).toHaveLength(2);
    const identityBefore = wikiIdentity();

    // Now the mapping goes bad while the catalogue stays warm: the harvest
    // must run on the stale catalogue and upsert the SAME identities —
    // never sweep.
    clock += 2 * 60 * 60 * 1000; // expire the catalogue TTL again
    stubUpstream({ mapping: UNREADABLE_MAPPING });
    await startHarvest();
    const second = await waitFor((b) => b.status === 'done', 'a second done harvest');
    expect(second.last_success.imported_recipes).toBe(1);
    expect(second.last_success.imported_mmg).toBe(1);
    expect(wikiIdentity()).toEqual(identityBefore);
    expect(countSeeds()).toBe(SEED_COUNT);
  });
});
