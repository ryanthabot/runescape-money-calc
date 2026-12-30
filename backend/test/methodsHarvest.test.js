const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => {
  const base = require('./weirdgloopMock');
  // Wiki-row items beyond the shared fixture (Rune essence joins the Air
  // rune duplicate-variant; the rest back the mmg rows below).
  const extras = [
    { id: 1436, name: 'Rune essence', members: false, price: 30, volume: 1000 },
    { id: 1737, name: 'Wool', members: false, price: 100, volume: 500 },
    { id: 1759, name: 'Ball of wool', members: false, price: 200, volume: 800 },
    { id: 225, name: 'Limpwurt root', members: false, price: 933, volume: 700 },
    { id: 5300, name: 'Torstol seed', members: true, price: 4500, volume: 300 },
    { id: 259, name: 'Clean torstol', members: true, price: 8000, volume: 900 }
  ];
  return {
    ...base,
    getItemMapping: jest.fn().mockResolvedValue([...base.FIXTURE_ITEMS, ...extras])
  };
});
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// Harvest completions trigger a background pending-titles pass through the
// real wiki client — answer it from this stub instead of the network.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const { fetchAllRows } = require('../src/services/wikiBucket');
const wikiTitles = require('../src/services/wikiTitles');
const { getAll: dbGetAll, run: dbRun } = require('../src/models/database');
const wiki = require('../src/services/wiki');

// Harvest completions schedule the debounced pending-titles pass; cancel it so
// no pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const SEED_COUNT = 25;

// A decorated entry's basis fields when the feed has no fresh trade for the
// item (the recorded fixture's trades are days old at the real clock): the
// guide price, labelled as the guide price and aged by the catalogue's fetch.
const GUIDE = { price_kind: 'guide', price_time: '2026-12-18T00:00:00.000Z', price_age_seconds: expect.any(Number) };

// production_json / json arrive from the Bucket as JSON STRINGS.
function recipeRow(pageName, production) {
  return { page_name: pageName, production_json: JSON.stringify(production) };
}

function mmgRow(pageName, data, extra = {}) {
  return { page_name: pageName, json: JSON.stringify(data), ...extra };
}

// True when the text holds a high surrogate without its low partner (or the
// reverse): a cut that split one character in two.
function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    const highNext = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    const highPrev = i > 0 ? text.charCodeAt(i - 1) : 0;
    const isHigh = unit >= 0xd800 && unit <= 0xdbff;
    const isLow = unit >= 0xdc00 && unit <= 0xdfff;
    if (isHigh && !(highNext >= 0xdc00 && highNext <= 0xdfff)) return true;
    if (isLow && !(highPrev >= 0xd800 && highPrev <= 0xdbff)) return true;
  }
  return false;
}

const RECIPE_FIXTURES = [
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
  }),
  // Same page_name twice with DIFFERENT materials: distinct methods, so the
  // second import gets a -2 slug suffix.
  recipeRow('Air rune', {
    skill: true,
    facility: 'Air altar',
    members: 'No',
    outputs: [{ name: 'Air rune', quantity: '1' }],
    materials: [{ name: 'Pure essence', quantity: '1' }],
    skills: [{ name: 'Runecrafting', level: '1', experience: '5' }]
  }),
  recipeRow('Air rune', {
    skill: true,
    facility: 'Air altar',
    members: 'No',
    outputs: [{ name: 'Air rune', quantity: '1' }],
    materials: [{ name: 'Rune essence', quantity: '1' }],
    skills: [{ name: 'Runecrafting', level: '1', experience: '5' }]
  }),
  // Exact duplicate tuple of the first Air rune row: cache repeat, skipped.
  recipeRow('Air rune', {
    skill: true,
    facility: 'Air altar',
    members: 'No',
    outputs: [{ name: 'Air rune', quantity: '1' }],
    materials: [{ name: 'Pure essence', quantity: '1' }],
    skills: [{ name: 'Runecrafting', level: '1', experience: '5' }]
  }),
  // Untradeable material: cannot be priced, so the whole row is skipped.
  recipeRow('Silver pot (garlic)', {
    skill: false,
    members: 'Yes',
    outputs: [{ name: 'Silver pot (complete)', quantity: '1' }],
    materials: [{ name: 'Silver pot (garlic)', quantity: '1' }],
    skills: []
  }),
  // Nothing sellable: skipped.
  recipeRow('Empty output recipe', {
    skill: true,
    members: 'Yes',
    outputs: [],
    materials: [{ name: 'Iron ore', quantity: '1' }],
    skills: []
  })
];

const MMG_FIXTURES = [
  mmgRow('Money making guide/Obsolete method', {
    activity: 'Old thing',
    inputs: [{ name: 'Wool', qty: 1, pricetype: 'gemw' }],
    outputs: [{ name: 'Ball of wool', qty: 1, pricetype: 'gemw' }],
    members: true,
    prices: { default_kph: 100 },
    xp: [],
    category: 'Processing'
  }, { obsolete: 'yes' }),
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
  }),
  // Shop-priced input: fixed_cost wins over the dump price (10 vs 14).
  mmgRow('Money making guide/Buying eye of newts', {
    activity: 'Buying eyes',
    inputs: [{ name: 'Eye of newt', value: 10, qty: 28, isph: false, pricetype: 'shop' }],
    outputs: [{ name: 'Ball of wool', qty: 1, isph: false, pricetype: 'gemw' }],
    members: false,
    prices: { default_kph: 120 },
    xp: [],
    category: 'Collecting',
    intensity: 'Low',
    skill: '',
    quest: 'None'
  }),
  // No default_kph and every quantity already per-hour: one iteration per hour.
  mmgRow('Money making guide/Collecting limpwurt roots', {
    activity: 'Collecting [[limpwurt root]]s',
    inputs: [],
    outputs: [{ name: 'Limpwurt root', value: 933, qty: 290, isph: true, pricetype: 'gemw' }],
    members: false,
    prices: { value: 270570, output: 270570 },
    xp: [],
    category: 'Collecting',
    intensity: 'High',
    skill: '',
    quest: 'None'
  }),
  // Quest + skill levels parsed out of the wiki HTML requirement blob
  // (real wiki shape: data-mmg-* attributes, recommended flags).
  mmgRow('Money making guide/Fighting bloat', {
    activity: 'Killing things underground',
    inputs: [{ name: 'Coins', qty: 100, isph: false, pricetype: 'gemw' }],
    outputs: [{ name: 'Limpwurt root', qty: 2, isph: false, pricetype: 'gemw' }],
    members: true,
    prices: { default_kph: 60 },
    xp: [],
    category: 'Combat/Mid',
    intensity: 'High',
    skill:
      '* <span class="mmg-req mmg-skill" data-mmg-skill="dungeoneering" data-mmg-level="20" data-mmg-imp=""></span>\n' +
      '* <span class="mmg-req mmg-skill" data-mmg-skill="combat" data-mmg-level="53" data-mmg-imp="recommended"></span>',
    quest:
      '* <span class="mmg-req mmg-quest" data-mmg-quest="Dungeoneering training" data-mmg-imp="">[[Dungeoneering training]]</span>',
    isperkill: true
  }, { skill: ['dungeoneering', 'combat'] }),
  // Multi-version guide page: two rows distinguished by the wiki's version
  // label — display names must carry the label. Entries priced via `value`
  // (untradeable juju potions) import through the valued fallback.
  mmgRow('Money making guide/Farming torstol', {
    activity: 'Farming [[torstol]]',
    version: 'with Plant Power T4',
    inputs: [
      { name: 'Torstol seed', qty: 80, isph: true, pricetype: 'gemw', value: 2644 },
      { name: 'Juju farming potion (4)', qty: 0.5, isph: true, value: 25901 },
      { name: 'Ultracompost', qty: 8, isph: true, value: 12076 }
    ],
    outputs: [
      { name: 'Clean torstol', qty: 366, isph: true, pricetype: 'gemw', value: 3521 },
      { name: 'Torstol seed', qty: 0.96, isph: true, pricetype: 'gemw', value: 2644 }
    ],
    members: true,
    prices: {},
    xp: [],
    category: 'Processing',
    intensity: 'Moderate',
    skill: '',
    quest: 'None'
  }),
  mmgRow('Money making guide/Farming torstol', {
    activity: 'Farming [[torstol]]',
    version: 'without Plant Power T4',
    inputs: [
      { name: 'Torstol seed', qty: 8, isph: true, pricetype: 'gemw', value: 2644 },
      { name: 'Juju farming potion (4)', qty: 0.25, isph: true, value: 25901 }
    ],
    outputs: [
      { name: 'Clean torstol', qty: 122, isph: true, pricetype: 'gemw', value: 3521 },
      { name: 'Torstol seed', qty: 0.96, isph: true, pricetype: 'gemw', value: 2644 }
    ],
    members: true,
    prices: {},
    xp: [],
    category: 'Processing',
    intensity: 'Moderate',
    skill: '',
    quest: 'None'
  }),
  // Mixed isph: per-hour entries STACK on top of per-kill quantities (the
  // wiki's own model — verified against its stated values); hourly-only
  // items convert via kph.
  mmgRow('Money making guide/Crafting test runes', {
    activity: 'Crafting [[test rune]]s',
    inputs: [
      { name: 'Wool', qty: 10, isph: false, pricetype: 'gemw' },
      { name: 'Wool', qty: 500, isph: true, pricetype: 'gemw' },
      { name: 'Ball of wool', qty: 50, isph: true, pricetype: 'gemw' }
    ],
    outputs: [
      { name: 'Limpwurt root', qty: 4, isph: false, pricetype: 'gemw' },
      { name: 'Limpwurt root', qty: 200, isph: true, pricetype: 'gemw' }
    ],
    members: true,
    prices: { default_kph: 50 },
    xp: [{ skill: 'Runecrafting', xp: 100, isph: false }],
    category: 'Processing',
    intensity: 'High',
    skill: '',
    quest: 'None'
  }),
  // Untradeable output with no price: stores with the entry carried
  // price-unknown (#1448) — the row's economics answer null instead of the
  // whole variant vanishing.
  mmgRow('Money making guide/Selling javelins', {
    activity: 'Selling javelins',
    inputs: [],
    outputs: [{ name: 'Silver pot (complete)', qty: 1, isph: false, pricetype: 'gemw' }],
    members: true,
    prices: { default_kph: 30 },
    xp: [],
    category: 'Combat'
  })
];

function setBuckets({ recipes = [], mmg = [] }) {
  fetchAllRows.mockImplementation((bucket) =>
    Promise.resolve(bucket === 'recipe' ? recipes : bucket === 'money_making_guide' ? mmg : [])
  );
}

async function getStatus() {
  const res = await request(app).get('/api/methods/harvest-status');
  expect(res.status).toBe(200);
  return res.body;
}

// Starts a harvest via POST and resolves once THIS run finishes (a fresh
// last_harvest stamp distinguishes it from any earlier completed run).
async function harvestAndWait() {
  const before = (await getStatus()).last_success?.harvested_at;
  const res = await request(app).post('/api/methods/harvest');
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ status: 'running' });
  const deadline = Date.now() + 5000;
  for (;;) {
    const body = await getStatus();
    if (body.status === 'done' && body.last_success?.harvested_at !== before) return body;
    if (Date.now() > deadline) throw new Error(`harvest did not finish: ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function listMethods(query = '') {
  return request(app).get(`/api/methods${query}`);
}

async function findBySlug(slug, origin = 'wiki') {
  const res = await listMethods(`?origin=${origin}&limit=200&sort=name`);
  return res.body.methods.find((m) => m.slug === slug);
}

describe('POST /api/methods/harvest (wiki import)', () => {
  it('reports idle before any harvest has run', async () => {
    const body = await getStatus();
    expect(body).toEqual({
      status: 'idle',
      failed_at: null,
      last_success: null,
      stage: 'complete'
    });
  });

  it('imports recipes as live-computed production methods', async () => {
    setBuckets({ recipes: RECIPE_FIXTURES, mmg: MMG_FIXTURES });
    const body = await harvestAndWait();
    expect(body.last_success.imported_recipes).toBe(3); // steel + two Air rune variants
    expect(body.last_success.imported_mmg).toBe(8); // #1448: the unpriced javelins output stores too
    expect(body.last_success.skipped).toBe(4); // exact dup, untradeable recipe, no outputs, obsolete
    expect(body.stage).toBe('complete');

    const steel = await findBySlug('wr-steel-bar');
    expect(steel).toBeDefined();
    expect(steel.name).toBe('Steel bar');
    expect(steel.skill).toBe('Smithing');
    expect(steel.category).toBe('production');
    expect(steel.members).toBe(false);
    expect(steel.source).toBe('wiki-recipe');
    expect(steel.requirements).toEqual([{ type: 'skill', label: 'Smithing 30', wiki: null }]);
    // The entries carry the basis price with its kind and age and the guide
    // price beside; with no fresh trade in the feed each is the guide price.
    expect(steel.inputs).toEqual([
      { id: 440, name: 'Iron ore', quantity: 1, price: 545, ...GUIDE, guide_price: 545, total: 545, wiki_url: 'https://runescape.wiki/w/Iron%20ore' },
      { id: 453, name: 'Coal', quantity: 2, price: 167, ...GUIDE, guide_price: 167, total: 334, wiki_url: 'https://runescape.wiki/w/Coal' }
    ]);
    expect(steel.outputs).toEqual([
      {
        id: 2353,
        name: 'Steel bar',
        quantity: 1,
        price: 1324,
        ...GUIDE,
        guide_price: 1324,
        total: 1324,
        wiki_url: 'https://runescape.wiki/w/Steel%20bar',
        tax: 26,
        totalAfterTax: 1298
      }
    ]);
    expect(steel.base_xp).toBe(17.5);
    expect(steel.iterations_per_hour).toBeNull();
    expect(steel.profitPerIteration).toBe(1324 - (545 + 2 * 167));
    expect(steel.profitPerHour).toBeNull();
    expect(steel.wiki_url).toBe('https://runescape.wiki/w/Steel%20bar');
  });

  it('suffixes slugs for repeated page_names and skips exact duplicates', async () => {
    const pure = await findBySlug('wr-air-rune');
    const essence = await findBySlug('wr-air-rune-2');
    expect(pure.inputs[0]).toMatchObject({ id: 7936, name: 'Pure essence' });
    expect(essence.inputs[0]).toMatchObject({ id: 1436, name: 'Rune essence' });
    // Variant rows of the same page get distinct display names built from
    // what differs (material tier) — never two identical names with
    // different numbers.
    expect(pure.name).toBe('Air rune (Pure essence)');
    expect(essence.name).toBe('Air rune (Rune essence)');

    const res = await listMethods('?origin=wiki&limit=200');
    const airRuneSlugs = res.body.methods.filter((m) => m.slug.startsWith('wr-air-rune'));
    expect(airRuneSlugs).toHaveLength(2); // the exact tuple dup never inserted

    // No duplicate display names anywhere in the wiki set
    const names = res.body.methods.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('labels multi-version guide variants with the wiki version string', async () => {
    const withPower = await findBySlug('mmg-money-making-guide-farming-torstol');
    const withoutPower = await findBySlug('mmg-money-making-guide-farming-torstol-2');
    expect(withPower.name).toBe('Farming torstol (with Plant Power T4)');
    expect(withoutPower.name).toBe('Farming torstol (without Plant Power T4)');
    // All-hourly rows with no rate: one iteration == one hour, quantities
    // as stated; untradeable juju potions priced via the wiki's cached
    // value (valued fallback), tradeables via the live dump price.
    expect(withPower.iterations_per_hour).toBe(1);
    const juju = withPower.inputs.find((i) => i.name === 'Juju farming potion (4)');
    expect(juju).toMatchObject({ quantity: 0.5, price: 25901 });
    const seed = withPower.inputs.find((i) => i.name === 'Torstol seed');
    expect(seed).toMatchObject({ quantity: 80, price: 4500 }); // dump price, not the cached value
  });

  it('imports money-making guides with rates, fixed costs and requirements', async () => {
    const wool = await findBySlug('mmg-money-making-guide-spinning-wool');
    expect(wool).toBeDefined();
    expect(wool.name).toBe('Spinning wool'); // page-name prefix stripped for display
    expect(wool.skill).toBe('Crafting');
    expect(wool.category).toBe('processing');
    expect(wool.intensity).toBe('Moderate');
    expect(wool.members).toBe(false);
    expect(wool.iterations_per_hour).toBe(50);
    expect(wool.base_xp).toBe(70);
    expect(wool.description).toBe('Spinning wool (per kill)'); // wiki links stripped + isperkill
    // gemw entries use the live dump price, never the wiki's cached value
    expect(wool.inputs[0]).toMatchObject({ name: 'Wool', price: 100 });
    expect(wool.profitPerIteration).toBe((200 - 100) * 28);
    expect(wool.profitPerHour).toBe((200 - 100) * 28 * 50);
    expect(wool.xpPerHour).toBe(70 * 50);
    expect(wool.source).toBe('wiki-mmg');

    // Shop-priced input: fixed_cost (10) overrides the dump price (14)
    const newts = await findBySlug('mmg-money-making-guide-buying-eye-of-newts');
    expect(newts.inputs[0]).toMatchObject({ id: 221, quantity: 28, price: 10, total: 280 });
    expect(newts.inputs[0].price).not.toBe(14);

    // isph-only row: quantities already per hour -> one iteration per hour
    const roots = await findBySlug('mmg-money-making-guide-collecting-limpwurt-roots');
    expect(roots.iterations_per_hour).toBe(1);
    expect(roots.profitPerHour).toBe(933 * 290);
    expect(roots.description).toBe('Collecting limpwurt roots');

    // Quest + skill levels parsed from the wiki HTML blob (required first,
    // recommended last); skill falls back to the bucket's skill column
    const bloat = await findBySlug('mmg-money-making-guide-fighting-bloat');
    expect(bloat.skill).toBe('Dungeoneering');
    expect(bloat.category).toBe('combat');
    expect(bloat.requirements).toEqual([
      { type: 'skill', label: 'Dungeoneering 20', wiki: null },
      { type: 'quest', label: 'Dungeoneering training', wiki: null },
      { type: 'skill', label: 'Combat 53 (recommended)', wiki: null }
    ]);
    expect(bloat.description).toBe('Killing things underground (per kill)');

    // Mixed isph: per-hour entries STACK (wool: 10/kill + 500/hr ÷ 50 = 20
    // per kill; limpwurt: 4 + 200 ÷ 50 = 8); hourly-only ball of wool
    // converts via kph (50 ÷ 50 = 1).
    const runes = await findBySlug('mmg-money-making-guide-crafting-test-runes');
    expect(runes.iterations_per_hour).toBe(50);
    expect(runes.inputs).toEqual([
      { id: 1737, name: 'Wool', quantity: 20, price: 100, ...GUIDE, guide_price: 100, total: 2000, wiki_url: 'https://runescape.wiki/w/Wool' },
      { id: 1759, name: 'Ball of wool', quantity: 1, price: 200, ...GUIDE, guide_price: 200, total: 200, wiki_url: 'https://runescape.wiki/w/Ball%20of%20wool' }
    ]);
    expect(runes.outputs).toEqual([
      {
        id: 225,
        name: 'Limpwurt root',
        quantity: 8,
        price: 933,
        ...GUIDE,
        guide_price: 933,
        total: 7464,
        wiki_url: 'https://runescape.wiki/w/Limpwurt%20root',
        tax: 18,
        totalAfterTax: 7320
      }
    ]);
    expect(runes.profitPerIteration).toBe(5264);
    expect(runes.profitPerHour).toBe(263200);
    // No stated value on this fixture row
    expect(runes.stated_profit).toBeNull();

    // The wiki's own stated profit carries through for cross-checking
    const woolStated = await findBySlug('mmg-money-making-guide-spinning-wool');
    expect(woolStated.stated_profit).toBe(1363600);

    // obsolete row never imported
    const obsolete = await findBySlug('mmg-money-making-guide-obsolete-method');
    expect(obsolete).toBeUndefined();

    // #1448: the row whose only defect is an unpriceable output still
    // stores, the entry carried price-unknown on its stable pseudo id —
    // never a folded-in 0, and the economics answer null, not a guess.
    const javelins = await findBySlug('mmg-money-making-guide-selling-javelins');
    expect(javelins).toBeDefined();
    expect(javelins.outputs).toHaveLength(1);
    expect(javelins.outputs[0]).toMatchObject({
      name: 'Silver pot (complete)',
      price: null,
      total: null,
      wiki_url: null
    });
    expect(javelins.outputs[0].id).toBeGreaterThanOrEqual(100000000); // pseudo id, far above real ids
    expect(javelins.prices_known).toBe(false);
    expect(javelins.profitPerIteration).toBeNull();
    expect(javelins.profitPerHour).toBeNull();
  });

  it('filters GET /api/methods by origin', async () => {
    const seedOnly = await listMethods('?origin=seed');
    expect(seedOnly.body.total).toBe(SEED_COUNT);
    expect(seedOnly.body.methods.every((m) => m.source === 'seed')).toBe(true);

    const customOnly = await listMethods('?origin=custom');
    expect(customOnly.body.total).toBe(0);

    const wikiOnly = await listMethods('?origin=wiki');
    expect(wikiOnly.body.total).toBe(11); // 3 recipes + 8 guides (#1448 added the unpriced one)
    expect(wikiOnly.body.methods.every((m) => m.source.startsWith('wiki-'))).toBe(true);

    const all = await listMethods();
    expect(all.body.total).toBe(SEED_COUNT + 11);
  });

  it('rejects PUT/DELETE on wiki methods but allows duplicating them', async () => {
    const wool = await findBySlug('mmg-money-making-guide-spinning-wool');

    const put = await request(app).put(`/api/methods/${wool.id}`).send({ name: 'Hacked' });
    expect(put.status).toBe(403);
    expect(put.body.error.message).toMatch(/read-only/i);

    const del = await request(app).delete(`/api/methods/${wool.id}`);
    expect(del.status).toBe(403);

    const dup = await request(app).post(`/api/methods/${wool.id}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body.method.source).toBe('custom');
    expect(dup.body.method.name).toBe('Spinning wool (copy)');
  });

  it('409s a second concurrent harvest and replaces wiki rows on re-run', async () => {
    // Hold the recipe fetch open so the first run is still in flight.
    let releaseRecipes;
    const gate = new Promise((resolve) => {
      releaseRecipes = resolve;
    });
    fetchAllRows.mockImplementation((bucket) =>
      bucket === 'recipe' ? gate : Promise.resolve([])
    );

    const first = await request(app).post('/api/methods/harvest');
    expect(first.status).toBe(202);

    const second = await request(app).post('/api/methods/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    const during = await getStatus();
    expect(during.status).toBe('running');
    expect(during.stage).toBe('recipes');

    releaseRecipes([RECIPE_FIXTURES[0]]); // one recipe, no mmg
    const deadline = Date.now() + 5000;
    let body;
    for (;;) {
      body = await getStatus();
      if (body.status === 'done') break;
      if (Date.now() > deadline) throw new Error(`harvest did not finish: ${JSON.stringify(body)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.last_success.imported_recipes).toBe(1);
    expect(body.last_success.imported_mmg).toBe(0);

    // Full replace semantics: previous wiki rows are gone, seeds and the
    // custom copy from the duplicate test survive untouched.
    expect((await listMethods('?origin=wiki&limit=200')).body.total).toBe(1);
    expect((await listMethods('?origin=seed')).body.total).toBe(SEED_COUNT);
    expect((await listMethods('?origin=custom')).body.total).toBe(1);
  });

  it('GET /api/methods starts no harvest while no wiki rows exist; POST /harvest does', async () => {
    // Empty the wiki tables, then make real data available again.
    setBuckets({ recipes: [], mmg: [] });
    await harvestAndWait();
    expect((await listMethods('?origin=wiki&limit=200')).body.total).toBe(0);

    setBuckets({ recipes: RECIPE_FIXTURES, mmg: MMG_FIXTURES });
    fetchAllRows.mockClear();

    // Reads never start wiki work, however many times the list is read while
    // no wiki-sourced method exists (regression: the list used to auto-kick).
    for (let i = 0; i < 3; i += 1) {
      const res = await listMethods('?limit=1');
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(SEED_COUNT + 1); // seeds + the custom copy
    }
    // Let any wrongly kicked pass start before checking.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fetchAllRows).not.toHaveBeenCalled();
    expect((await getStatus()).status).toBe('done'); // the empty pass above, not a new one

    // The explicit POST (or the startup refresh) is what starts a pass.
    const kicked = await request(app).post('/api/methods/harvest');
    expect(kicked.status).toBe(202);

    const deadline = Date.now() + 5000;
    let body;
    for (;;) {
      body = await getStatus();
      if (body.status === 'done' && body.last_success?.imported_recipes === 3) break;
      if (Date.now() > deadline) throw new Error(`harvest did not finish: ${JSON.stringify(body)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(body.last_success.imported_mmg).toBe(8);

    const wikiOnly = await listMethods('?origin=wiki&limit=200');
    expect(wikiOnly.body.total).toBe(11);
  });

  // Issue #822: wiki_page_id is a page's identity, so every variant row of a
  // page must carry it (the review ledger matches by it). A regression that
  // wrote it only to the first variant would leave the others keyed to no page.
  it('stores the wiki page id on every variant row of a multi-variant page', async () => {
    const pageIds = new Map([
      ['Air rune', 501], // two recipe variants
      ['Money making guide/Farming torstol', 502] // two mmg versions
    ]);
    const variantRows = (page) =>
      dbGetAll('SELECT variant_key, wiki_page_id FROM methods WHERE wiki_page = ?', [page]);
    const expectEveryVariant = (page, pageId) => {
      const rows = variantRows(page);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((row) => row.variant_key)).size).toBe(2);
      for (const row of rows) expect(row.wiki_page_id).toBe(pageId);
    };

    // Harvest once with no page id known: the rows exist with a null id, so
    // the assertion below cannot pass on a stale id the update kept.
    setBuckets({ recipes: RECIPE_FIXTURES, mmg: MMG_FIXTURES });
    await harvestAndWait();
    for (const page of pageIds.keys()) expectEveryVariant(page, null);

    // The title cache knows each page id now (the cache-first path a real
    // harvest uses): the update path must write it to every variant row.
    for (const [page, pageId] of pageIds) {
      wikiTitles.cacheResult(page, { title: page, page_id: pageId });
    }
    await harvestAndWait();
    for (const [page, pageId] of pageIds) expectEveryVariant(page, pageId);

    // And the insert path writes it too: sweep the wiki rows, then harvest the
    // same pages again from scratch.
    setBuckets({ recipes: [], mmg: [] });
    await harvestAndWait();
    setBuckets({ recipes: RECIPE_FIXTURES, mmg: MMG_FIXTURES });
    await harvestAndWait();
    for (const [page, pageId] of pageIds) expectEveryVariant(page, pageId);
  });

  // Issue #903: a page id is stable identity (the review ledger matches by it
  // first, #753), so a harvest whose page-id resolution failed — resolvePageIds
  // swallows the error and answers only what the cache knew — hands the update
  // a null for every page. The update must keep the stored id (the COALESCE,
  // wikiHarvest.js: `wiki_page_id = COALESCE(?, wiki_page_id)`), never write
  // the null through: one transient wiki failure must not unkey every method
  // on a page from its reviews. This test fails if the COALESCE is replaced
  // with a plain ?.
  it('keeps the stored wiki page id when a harvest fails to resolve page ids', async () => {
    // Ids distinct from the earlier test's (501/502) so every phase below
    // proves itself on rows this test wrote, not on leftovers.
    const pages = new Map([
      ['Air rune', 601],
      ['Money making guide/Farming torstol', 602]
    ]);
    // A page the resolution never answers an id for must stay null, so the
    // surviving ids below are the stored ones, not any non-null value.
    const neverResolvedPage = 'Money making guide/Spinning wool';
    // Each queried page's row count per the fixtures (two variants each for
    // the pages above, one for the never-resolved page), asserted before the
    // loops: on an empty result the loops would run zero iterations and pass
    // vacuously (#940), so the length guard is what makes a drift — a column
    // rename, a seed that stops matching, a page spelling change — fail here.
    const expectedRowCount = new Map([
      ['Air rune', 2],
      ['Money making guide/Farming torstol', 2],
      [neverResolvedPage, 1]
    ]);
    const variantRows = (page) =>
      dbGetAll('SELECT variant_key, wiki_page_id FROM methods WHERE wiki_page = ?', [page]);
    const expectPageIds = (page, pageId) => {
      const rows = variantRows(page);
      expect(rows).toHaveLength(expectedRowCount.get(page));
      for (const row of rows) expect(row.wiki_page_id).toBe(pageId);
    };
    const expectNeverResolved = () => {
      const rows = variantRows(neverResolvedPage);
      expect(rows).toHaveLength(expectedRowCount.get(neverResolvedPage));
      for (const row of rows) expect(row.wiki_page_id).toBeNull();
    };

    // This test seeds its own buckets: its phases' preconditions live here,
    // not in whatever implementation a previous test's setBuckets left
    // behind (#940).
    setBuckets({ recipes: RECIPE_FIXTURES, mmg: MMG_FIXTURES });

    // Precondition: the rows carry their page ids, resolved cache-first.
    wikiTitles.cancelPendingTitlesResolution();
    dbRun('DELETE FROM wiki_titles');
    for (const [page, pageId] of pages) {
      wikiTitles.cacheResult(page, { title: page, page_id: pageId });
    }
    await harvestAndWait();
    for (const [page, pageId] of pages) expectPageIds(page, pageId);
    expectNeverResolved();

    // The next pass fails to resolve: the cached rows are gone, so every page
    // is pending, and the wiki client throws. resolvePageIds never fails the
    // harvest — it answers no ids, so the update is handed null for every
    // page (wikiHarvest.js: `pageIds.get(...) || null`).
    dbRun('DELETE FROM wiki_titles');
    const resolveSpy = jest
      .spyOn(wiki, 'resolveTitles')
      .mockRejectedValueOnce(new Error('simulated transient wiki outage'));
    let body;
    try {
      body = await harvestAndWait();
    } finally {
      resolveSpy.mockRestore(); // a rejected harvest must not leak the mock (#940)
    }
    expect(body.last_success.imported_recipes).toBe(3); // the harvest still succeeded
    expect(body.last_success.imported_mmg).toBe(8); // #1448: the unpriced javelins output stores too

    // The stored ids survive the failed pass on every variant row; the page
    // that never resolved stays null (kept null, not folded into a value).
    for (const [page, pageId] of pages) expectPageIds(page, pageId);
    expectNeverResolved();

    // Recovery: once resolution works again, the same ids are still in place —
    // identity unchanged across the failed pass and the next success.
    for (const [page, pageId] of pages) {
      wikiTitles.cacheResult(page, { title: page, page_id: pageId });
    }
    await harvestAndWait();
    for (const [page, pageId] of pages) expectPageIds(page, pageId);
    expectNeverResolved();
  });

  // Issue #1166: a recipe's display name is the full page_name, which can sit
  // at or near the methods name ceiling (validate.js's NAME_MAX = 200). The
  // variant suffix must survive that ceiling (the base is cut to reserve room
  // for it — #1147's rule at this end), two candidates must never collapse
  // onto one string (the pre-fix uniqueness loop then never terminated and
  // the harvest hung with its worker pinned), and no cut may split a
  // surrogate pair. These tests run LAST: each harvest replaces the whole
  // wiki set, and the earlier tests assert the counts the fixture rows leave.
  describe('variant names on page names at the 200-char cap (#1166)', () => {
    // Two variants of one page: different materials (each sibling yields the
    // other's material as its suffix) and different outputs (distinct rows).
    function twoVariantRecipes(pageName) {
      const production = (material, output) => JSON.stringify({
        skill: true,
        facility: 'Test altar',
        members: 'No',
        outputs: [{ name: output, quantity: '1' }],
        materials: [{ name: material, quantity: '1' }],
        skills: [{ name: 'Runecrafting', level: '1', experience: '5' }]
      });
      return [
        { page_name: pageName, production_json: production('Pure essence', 'Air rune') },
        { page_name: pageName, production_json: production('Rune essence', 'Limpwurt root') }
      ];
    }

    async function variantsOf(pageName) {
      const res = await listMethods('?origin=wiki&limit=200');
      return res.body.methods.filter((m) => m.wiki_page === pageName);
    }

    it('keeps the full variant suffix when the page name sits at the cap', async () => {
      const longPage = 'Harvesting an absurdly long page title'.padEnd(200, 'x');
      expect(longPage).toHaveLength(200);
      setBuckets({ recipes: twoVariantRecipes(longPage) });
      const body = await harvestAndWait();
      expect(body.last_success.imported_recipes).toBe(2);

      // ' (Pure essence)' / ' (Rune essence)' are 15 units each: the base is
      // cut to 185 so the whole suffix survives inside the 200-unit ceiling.
      const variants = await variantsOf(longPage);
      expect(variants).toHaveLength(2);
      // Sorted so the whole pair is asserted at once — the diff shows both
      // stored names when the suffix is cut away.
      expect(variants.map((m) => m.name).sort()).toEqual([
        `${longPage.slice(0, 185)} (Pure essence)`,
        `${longPage.slice(0, 185)} (Rune essence)`
      ]);
    });

    it('still disambiguates near-cap names cut mid-suffix, without hanging', async () => {
      // Just under the cap the pre-fix slice kept only the suffix's first
      // letters (' (Pur' / ' (Run') — the suffix's tail cut away mid-word
      // (and at the exact cap every candidate collapses onto one string,
      // spinning the uniqueness loop forever: the harvest never finishes).
      // Either way the suffix must come out whole.
      const longPage = 'Baking the longest loaves in the wiki'.padEnd(195, 'x');
      expect(longPage).toHaveLength(195);
      setBuckets({ recipes: twoVariantRecipes(longPage) });
      const body = await harvestAndWait();
      expect(body.last_success.imported_recipes).toBe(2);

      const variants = await variantsOf(longPage);
      expect(variants).toHaveLength(2);
      expect(variants.map((m) => m.name).sort()).toEqual([
        `${longPage.slice(0, 185)} (Pure essence)`,
        `${longPage.slice(0, 185)} (Rune essence)`
      ]);
      const names = variants.map((m) => m.name);
      expect(new Set(names).size).toBe(names.length);
    });

    it('never splits a surrogate pair when cutting the base name', async () => {
      // An astral character straddles the cut boundary: the cut backs off one
      // unit and drops the whole character rather than storing a lone
      // surrogate half.
      const longPage = 'a'.repeat(184) + '\u{1F389}' + 'b'.repeat(17);
      expect(longPage).toHaveLength(203);
      setBuckets({ recipes: twoVariantRecipes(longPage) });
      const body = await harvestAndWait();
      expect(body.last_success.imported_recipes).toBe(2);

      const variants = await variantsOf(longPage);
      expect(variants).toHaveLength(2);
      expect(variants.map((m) => m.name).sort()).toEqual([
        `${'a'.repeat(184)} (Pure essence)`,
        `${'a'.repeat(184)} (Rune essence)`
      ]);
      for (const variant of variants) {
        expect(variant.name.length).toBeLessThanOrEqual(200);
        expect(hasLoneSurrogate(variant.name)).toBe(false);
        expect(variant.name.endsWith(' (Pure essence)') || variant.name.endsWith(' (Rune essence)')).toBe(true);
      }
    });
  });

  // Issue #1199: the wiki repeats a version label across a page's variant
  // rows (an "Alternative" setup, a second table row). Two same-labelled mmg
  // rows used to fold onto one (source, wiki_page, variant_key) — the first
  // variant inserted and the second updated over it — so one row stored the
  // second variant's figures while imported_mmg still counted two. These
  // tests run LAST: each harvest replaces the whole wiki set, and each seeds
  // its own buckets (#940).
  describe('two mmg rows sharing a version label (#1199)', () => {
    // One page, one label, two rows with different figures: the output
    // quantity (1 vs 3) tells the stored variants apart.
    const labelledRow = (pageName, version, outputQty) =>
      mmgRow(pageName, {
        activity: 'Two setups sharing one wiki label',
        version,
        inputs: [{ name: 'Wool', qty: 1, isph: false, pricetype: 'gemw' }],
        outputs: [{ name: 'Ball of wool', qty: outputQty, isph: false, pricetype: 'gemw' }],
        members: false,
        prices: { default_kph: 10 },
        xp: [],
        category: 'Processing',
        skill: '',
        quest: 'None'
      });

    function sameLabelRows(pageName, firstLabel, secondLabel) {
      return [labelledRow(pageName, firstLabel, 1), labelledRow(pageName, secondLabel, 3)];
    }

    const outputQty = (row) => JSON.parse(row.outputs)[0].quantity;

    async function storedRows(pageName) {
      return dbGetAll(
        `SELECT id, slug, name, variant_key, version_label, inputs, outputs
           FROM methods WHERE wiki_page = ? ORDER BY variant_key`,
        [pageName]
      );
    }

    it('stores both variants with distinct identities and figures, counted honestly', async () => {
      const page = 'Money making guide/Dual label page';
      setBuckets({ mmg: sameLabelRows(page, 'Alternative', 'Alternative') });
      const body = await harvestAndWait();

      const rows = await storedRows(page);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.variant_key)).size).toBe(2);
      // the raw wiki label stays on both rows — the suffix is identity-only
      expect(rows.map((r) => r.version_label)).toEqual(['Alternative', 'Alternative']);
      // both variants' figures survive — the first row's numbers are not
      // overwritten by the second's
      expect(rows.map(outputQty).sort()).toEqual([1, 3]);
      // the counter reports what is stored, not merely what arrived
      expect(body.last_success.imported_mmg).toBe(rows.length);

      // display names carry the label; the second carries the counter tail —
      // disambiguateVariantNames's uniqueness loop (`while (used.has(...))`),
      // which no fixture drove before (part 2 of the issue)
      expect(rows.map((r) => r.name).sort()).toEqual(
        ['Dual label page (Alternative)', 'Dual label page (Alternative 2)'].sort()
      );
    });

    it('keeps the rows\' ids, slugs and keys across a re-harvest', async () => {
      const page = 'Money making guide/Dual label page';
      setBuckets({ mmg: sameLabelRows(page, 'Alternative', 'Alternative') });
      await harvestAndWait();
      const before = await storedRows(page);
      expect(before).toHaveLength(2);

      await harvestAndWait();
      const after = await storedRows(page);
      expect(after).toHaveLength(2);
      expect(after.map((r) => [r.id, r.slug, r.variant_key])).toEqual(
        before.map((r) => [r.id, r.slug, r.variant_key])
      );
    });

    it('re-keys only the row whose label changes', async () => {
      const page = 'Money making guide/Dual label page';
      setBuckets({ mmg: sameLabelRows(page, 'Alternative', 'Alternative') });
      await harvestAndWait();
      const before = await storedRows(page);
      expect(before.map((r) => r.variant_key).sort()).toEqual(['Alternative', 'Alternative #2']);

      // the second variant is relabelled on the wiki; the first is untouched
      setBuckets({ mmg: sameLabelRows(page, 'Alternative', 'Relabelled') });
      const body = await harvestAndWait();
      const after = await storedRows(page);

      const kept = after.find((r) => r.variant_key === 'Alternative');
      const was = before.find((r) => r.variant_key === 'Alternative');
      expect(kept.id).toBe(was.id);
      expect(kept.slug).toBe(was.slug);
      expect(outputQty(kept)).toBe(1); // the untouched variant's own figures

      const moved = after.find((r) => r.variant_key === 'Relabelled');
      expect(moved).toBeDefined();
      expect(outputQty(moved)).toBe(3);
      // the old suffixed key is swept and the row re-keyed: a genuinely new row
      expect(moved.id).not.toBe(before.find((r) => r.variant_key === 'Alternative #2').id);
      expect(after.map((r) => r.variant_key).sort()).toEqual(['Alternative', 'Relabelled']);
      // and the count still matches the store
      expect(body.last_success.imported_mmg).toBe(after.length);
    });

    it('keeps the surviving row\'s identity when the FIRST of two same-labelled rows is relabelled (#1255)', async () => {
      const page = 'Money making guide/Dual label page';
      setBuckets({ mmg: sameLabelRows(page, 'Alternative', 'Alternative') });
      await harvestAndWait();
      const before = await storedRows(page);
      expect(before.map((r) => r.variant_key).sort()).toEqual(['Alternative', 'Alternative #2']);
      const bare = before.find((r) => r.variant_key === 'Alternative'); // first row's record (qty 1)
      const suffixed = before.find((r) => r.variant_key === 'Alternative #2'); // sibling's record (qty 3)
      expect(outputQty(bare)).toBe(1);
      expect(outputQty(suffixed)).toBe(3);

      // The FIRST row is relabelled on the wiki; the sibling keeps its label.
      // The duplicate has dissolved, so the sibling now computes the bare key
      // — which must not hand it the first row's record.
      setBuckets({ mmg: sameLabelRows(page, 'Renamed', 'Alternative') });
      const body = await harvestAndWait();
      const after = await storedRows(page);

      // The sibling keeps its own record: same id, slug, key and figures.
      const kept = after.find((r) => r.variant_key === 'Alternative #2');
      expect(kept).toBeDefined();
      expect(kept.id).toBe(suffixed.id);
      expect(kept.slug).toBe(suffixed.slug);
      expect(outputQty(kept)).toBe(3);
      // The bare key's record is gone with the relabelled row's old label (a
      // label edit re-keys that row), and it does not survive holding the
      // sibling's figures.
      const bareAfter = after.find((r) => r.variant_key === 'Alternative');
      expect(bareAfter).toBeUndefined();
      // The relabelled row re-keyed to its new label as a genuinely new row,
      // carrying its own figures.
      const moved = after.find((r) => r.variant_key === 'Renamed');
      expect(moved).toBeDefined();
      expect(outputQty(moved)).toBe(1);
      expect(moved.id).not.toBe(bare.id);
      expect(after).toHaveLength(2);
      expect(body.last_success.imported_mmg).toBe(after.length);
    });

    it('suffixes a relabel onto the sibling\'s suffixed key onward instead of stealing it (#1255)', async () => {
      const page = 'Money making guide/Dual label page';
      setBuckets({ mmg: sameLabelRows(page, 'Alternative', 'Alternative') });
      await harvestAndWait();
      const before = await storedRows(page);
      const bare = before.find((r) => r.variant_key === 'Alternative');

      // The first row's new label is exactly the sibling's suffixed key. The
      // sibling's stored key is sticky, so the relabelled row must suffix
      // onward rather than land in the sibling's record.
      setBuckets({ mmg: sameLabelRows(page, 'Alternative #2', 'Alternative') });
      await harvestAndWait();
      const after = await storedRows(page);

      const kept = after.find((r) => r.variant_key === 'Alternative #2');
      expect(kept).toBeDefined();
      expect(kept.id).toBe(before.find((r) => r.variant_key === 'Alternative #2').id);
      expect(outputQty(kept)).toBe(3); // the sibling's own figures, not the relabelled row's
      const moved = after.find((r) => r.variant_key === 'Alternative #2 #2');
      expect(moved).toBeDefined();
      expect(outputQty(moved)).toBe(1);
      expect(moved.id).not.toBe(bare.id);
      expect(after.map((r) => r.variant_key).sort()).toEqual(['Alternative #2', 'Alternative #2 #2']);
    });

    it('keeps both identities through a figure edit of one same-labelled row (#1255)', async () => {
      const page = 'Money making guide/Dual label page';
      setBuckets({ mmg: sameLabelRows(page, 'Alternative', 'Alternative') });
      await harvestAndWait();
      const before = await storedRows(page);
      const bare = before.find((r) => r.variant_key === 'Alternative');
      const suffixed = before.find((r) => r.variant_key === 'Alternative #2');

      // The sibling's figures change on the wiki; its label is unchanged.
      // A content edit updates the record in place — it must not re-key.
      setBuckets({ mmg: [labelledRow(page, 'Alternative', 1), labelledRow(page, 'Alternative', 9)] });
      await harvestAndWait();
      const after = await storedRows(page);

      expect(after).toHaveLength(2);
      const first = after.find((r) => r.variant_key === 'Alternative');
      expect(first.id).toBe(bare.id);
      expect(outputQty(first)).toBe(1);
      const second = after.find((r) => r.variant_key === 'Alternative #2');
      expect(second.id).toBe(suffixed.id);
      expect(outputQty(second)).toBe(9);
    });

    it('never lets a repeat steal a key another row owns bare', async () => {
      // The wiki's labels are free text: a page can genuinely ship a row
      // labelled 'Alternative #2' beside two rows labelled 'Alternative'. The
      // repeat must skip past it (' #3') — inheriting it would recreate the
      // collision with the genuine row.
      const page = 'Money making guide/Taken key page';
      setBuckets({
        mmg: [
          labelledRow(page, 'Alternative', 1),
          labelledRow(page, 'Alternative', 3),
          labelledRow(page, 'Alternative #2', 5)
        ]
      });
      const body = await harvestAndWait();

      const rows = await storedRows(page);
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((r) => r.variant_key)).size).toBe(3);
      expect(rows.map((r) => r.variant_key).sort()).toEqual([
        'Alternative',
        'Alternative #2',
        'Alternative #3'
      ]);
      // the genuine label keeps its bare key and its own figures
      const genuine = rows.find((r) => r.variant_key === 'Alternative #2');
      expect(outputQty(genuine)).toBe(5);
      // the repeated label's second row took the skipped slot
      expect(outputQty(rows.find((r) => r.variant_key === 'Alternative #3'))).toBe(3);
      expect(outputQty(rows.find((r) => r.variant_key === 'Alternative'))).toBe(1);
      expect(body.last_success.imported_mmg).toBe(rows.length);
    });

    it('carries the counter tail on an at-cap title, with no hang and no lone surrogate', async () => {
      const title = 'Brewing the same potion twice over'.padEnd(200, 'x');
      expect(title).toHaveLength(200);
      const page = `Money making guide/${title}`;
      setBuckets({ mmg: sameLabelRows(page, 'Alternative', 'Alternative') });
      const body = await harvestAndWait();
      expect(body.last_success.imported_mmg).toBe(2);

      const rows = await storedRows(page);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.variant_key)).size).toBe(2);
      // each base is cut to reserve its whole " (label)" tail — the counter's
      // digit included (#1166's rule at this end) — so both names sit inside
      // the ceiling and differ
      expect(rows.map((r) => r.name).sort()).toEqual(
        [`${title.slice(0, 186)} (Alternative)`, `${title.slice(0, 184)} (Alternative 2)`].sort()
      );
      for (const row of rows) {
        expect(row.name.length).toBeLessThanOrEqual(200);
        expect(hasLoneSurrogate(row.name)).toBe(false);
      }
    });
  });
});
