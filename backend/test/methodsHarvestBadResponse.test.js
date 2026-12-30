// Regression tests for issue #224: a malformed-but-200 Bucket response used
// to read as an empty page, so wikiHarvest's replace sweep deleted EVERY
// stored wiki-sourced method while reporting status 'done' — silent total
// data loss on one unreadable answer.
//
// These tests drive the real wikiBucket client through the app (only axios
// is stubbed): a body that is neither {error} nor {bucket: [...]} must fail
// the harvest into its catch path (methods_status='error') with every stored
// wiki row intact; a genuine {bucket: []} must still end pagination and
// sweep as before.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => {
  const base = require('./weirdgloopMock');
  // Items beyond the shared fixture that the rows below need.
  const extras = [
    { id: 1737, name: 'Wool', members: false, price: 100, volume: 500 },
    { id: 1759, name: 'Ball of wool', members: false, price: 200, volume: 800 }
  ];
  return {
    ...base,
    getItemMapping: jest.fn().mockResolvedValue([...base.FIXTURE_ITEMS, ...extras])
  };
});
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// Bucket pages and the background wiki-titles pass both ride this mock;
// respondBuckets re-arms it per test.
jest.mock('axios', () => {
  const get = jest.fn();
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const axiosMock = require('axios').default;
const wikiTitles = require('../src/services/wikiTitles');

// Harvest completions schedule the debounced pending-titles pass; cancel it
// so no pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const SEED_COUNT = 25;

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

// Answer bucket queries per bucket; anything else (the background titles
// pass) gets the empty wiki-api answer.
function respondBuckets({ recipe, mmg }) {
  axiosMock.get.mockImplementation(async (url, config = {}) => {
    if (url === 'https://runescape.wiki/api.php' && config.params && config.params.action === 'bucket') {
      const query = String(config.params.query || '');
      const body = query.includes("bucket('recipe')") ? recipe : mmg;
      return { data: body };
    }
    return { data: { query: { pages: [] } } };
  });
}

function bucketRequests(bucketName) {
  return axiosMock.get.mock.calls.filter(
    ([url, config]) =>
      url === 'https://runescape.wiki/api.php' &&
      config &&
      config.params &&
      config.params.action === 'bucket' &&
      String(config.params.query || '').includes(`bucket('${bucketName}')`)
  );
}

async function getStatus() {
  const res = await request(app).get('/api/methods/harvest-status');
  expect(res.status).toBe(200);
  return res.body;
}

async function waitFor(predicate, description) {
  // Under Jest's 5s default test timeout the deadline must fire first, so a
  // wrong final state surfaces as the descriptive error below (naming the
  // status the harvest actually reached), not as a bare timeout.
  const deadline = Date.now() + 4500;
  for (;;) {
    const body = await getStatus();
    if (predicate(body)) return body;
    if (Date.now() > deadline) {
      throw new Error(`harvest never reached ${description}: ${JSON.stringify(body)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function startHarvest() {
  const res = await request(app).post('/api/methods/harvest');
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ status: 'running' });
}

async function listMethods(query = '') {
  const res = await request(app).get(`/api/methods${query}`);
  expect(res.status).toBe(200);
  return res.body;
}

describe('harvest consequences of unreadable Bucket responses (issue #224)', () => {
  it('a successful harvest stores wiki rows from valid bucket pages', async () => {
    respondBuckets({ recipe: { bucket: RECIPE_ROWS }, mmg: { bucket: MMG_ROWS } });
    await startHarvest();
    const body = await waitFor((b) => b.status === 'done', "status 'done'");
    expect(body.last_success.imported_recipes).toBe(1);
    expect(body.last_success.imported_mmg).toBe(1);

    const wiki = await listMethods('?origin=wiki&limit=200');
    expect(wiki.total).toBe(2);
    expect(wiki.methods.map((m) => m.slug).sort()).toEqual([
      'mmg-money-making-guide-spinning-wool',
      'wr-steel-bar'
    ]);
    expect((await listMethods('?origin=seed')).total).toBe(SEED_COUNT);
  });

  it('a 200 response without an array bucket is an error, not an empty page: every stored wiki method survives', async () => {
    const before = await listMethods('?origin=wiki&limit=200');
    expect(before.total).toBe(2);
    const identityBefore = before.methods.map((m) => `${m.id} ${m.slug}`).sort();

    // Both buckets answer 200 with JSON that has no bucket key (an API
    // format change or a proxy interstitial): unreadable, not empty.
    respondBuckets({ recipe: {}, mmg: {} });
    await startHarvest();
    const body = await waitFor((b) => b.status === 'error', "status 'error'");
    expect(body.stage).toBe('recipes'); // failed before any replace sweep

    const after = await listMethods('?origin=wiki&limit=200');
    expect(after.total).toBe(2);
    expect(after.methods.map((m) => `${m.id} ${m.slug}`).sort()).toEqual(identityBefore);
    // Nothing else moved either: seeds keep their rows, no status 'done'.
    expect((await listMethods('?origin=seed')).total).toBe(SEED_COUNT);
    expect((await getStatus()).status).toBe('error');
  });

  it('a genuine empty bucket still ends pagination and sweeps as today', async () => {
    respondBuckets({ recipe: { bucket: [] }, mmg: { bucket: [] } });
    axiosMock.get.mockClear();
    await startHarvest();
    const body = await waitFor(
      (b) => b.status === 'done' && b.last_success?.imported_recipes === 0 && b.last_success?.imported_mmg === 0,
      'a done empty harvest'
    );
    expect(body.last_success.imported_recipes).toBe(0);
    expect(body.last_success.imported_mmg).toBe(0);

    // One page per bucket: a genuine empty answer ends pagination at once.
    expect(bucketRequests('recipe')).toHaveLength(1);
    expect(bucketRequests('money_making_guide')).toHaveLength(1);

    // The legitimate replace sweep still runs: wiki rows gone, seeds kept.
    expect((await listMethods('?origin=wiki&limit=200')).total).toBe(0);
    expect((await listMethods('?origin=seed')).total).toBe(SEED_COUNT);
  });
});
