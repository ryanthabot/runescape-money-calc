const { useThrowawayDataDir } = require('./setup');

useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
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
const smithingProfit = require('../src/services/smithingProfit');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// production_json arrives from the Bucket as a JSON STRING (methodsHarvest's
// recipe shape): the harvest stores it as a wiki-recipe method whose outputs
// are the bar and whose materials are the ores.
function recipeRow(pageName, production) {
  return { page_name: pageName, production_json: JSON.stringify(production) };
}

// Two recorded ore → bar smelting rows, the wiki recipe bucket's shape: the
// Steel bar row is the one the arithmetic pin below reads (1 Iron ore + 2 Coal
// → 1 Steel bar, 17.5 XP at Smithing 30).
const SMELTING_RECIPES = [
  recipeRow('Steel bar', {
    skill: true,
    facility: 'Furnace',
    members: 'No',
    outputs: [{ name: 'Steel bar', quantity: '1', cost_method: 'gemw' }],
    materials: [
      { name: 'Iron ore', quantity: '1' },
      { name: 'Coal', quantity: '2' }
    ],
    skills: [{ name: 'Smithing', level: '30', experience: '17.5', boostable: true }],
    ticks: '4'
  }),
  recipeRow('Gold bar', {
    skill: true,
    facility: 'Furnace',
    members: 'No',
    outputs: [{ name: 'Gold bar', quantity: '1', cost_method: 'gemw' }],
    materials: [{ name: 'Gold ore', quantity: '1' }],
    skills: [{ name: 'Smithing', level: '34', experience: '22.5', boostable: true }],
    ticks: '4'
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
  const deadline = Date.now() + 5000;
  for (;;) {
    const body = await getStatus();
    if (body.status === 'done' && body.last_success?.harvested_at !== before) return body;
    if (Date.now() > deadline) throw new Error(`harvest did not finish: ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeAll(async () => {
  setBuckets({ recipes: SMELTING_RECIPES });
  await harvestAndWait();
});

// The fixture catalogue's steel figures (weirdgloopMock): the from-scratch
// arithmetic reads the SAME live catalogue the buy-bars rows read, never the
// harvest-time snapshot.
const IRON_ORE_PRICE = 545;
const COAL_PRICE = 167;
const STEEL_BAR_PRICE = 1324;
const STEEL_ORE_COST = IRON_ORE_PRICE * 1 + COAL_PRICE * 2; // 879

describe('GET /api/calculators/smithing from_scratch (smelting the bars yourself)', () => {
  it('prices the recorded ore → bar row for steel: profit_per_bar = bar_price − ore_cost', async () => {
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'steel' })
      .expect(200);

    expect(res.body.from_scratch).toBeDefined();
    expect(res.body.from_scratch.ranked_by).toBe('profit_per_xp');
    expect(res.body.from_scratch.count).toBe(1);

    const row = res.body.from_scratch.rows.find((r) => r.bar === 'Steel bar');
    expect(row).toBeDefined();
    // The recorded wiki row is pinned to the fixture: its exact ore inputs
    // (1 Iron ore + 2 Coal), each bought at the catalogue's guide price (the
    // recorded feed has no trade of them, so the basis falls back, saying so)
    // with its price view riding beside the figures.
    expect(row.inputs).toEqual([
      {
        name: 'Iron ore',
        quantity: 1,
        unit_price: IRON_ORE_PRICE,
        cost: IRON_ORE_PRICE,
        price: {
          value: IRON_ORE_PRICE,
          kind: 'guide',
          guide_price: IRON_ORE_PRICE,
          fetched_at: expect.any(String),
          age_seconds: expect.any(Number)
        }
      },
      {
        name: 'Coal',
        quantity: 2,
        unit_price: COAL_PRICE,
        cost: COAL_PRICE * 2,
        price: {
          value: COAL_PRICE,
          kind: 'guide',
          guide_price: COAL_PRICE,
          fetched_at: expect.any(String),
          age_seconds: expect.any(Number)
        }
      }
    ]);
    expect(row.ore_cost).toBe(STEEL_ORE_COST);
    expect(row.bar_price).toBe(STEEL_BAR_PRICE);
    expect(row.bar_price_view).toMatchObject({ value: STEEL_BAR_PRICE, kind: 'guide' });
    // The pin: one bar's profit is the bar's price less the ore cost.
    expect(row.profit_per_bar).toBe(STEEL_BAR_PRICE - STEEL_ORE_COST);
    expect(row.profit_per_xp).toBeCloseTo((STEEL_BAR_PRICE - STEEL_ORE_COST) / 17.5);
    expect(row.prices_known).toBe(true);
    expect(row.unpriced_reason).toBeNull();
    expect(row.profit_kind).toBe('live-computed');
  });

  it('carries the recipe’s wiki-stated level and XP beside the live profit', async () => {
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'steel' })
      .expect(200);

    const row = res.body.from_scratch.rows.find((r) => r.bar === 'Steel bar');
    expect(row.level).toBe(30);
    expect(row.xp).toBe(17.5);
    expect(row.members).toBe(false);
    // The recipe's own wiki page, attributed and linkable.
    expect(row.wiki_page).toBe('Steel bar');
    expect(row.wiki_url).toContain('https://runescape.wiki/w/');
  });

  it('serves both views side by side: buying bars and smelting from ore in one answer', async () => {
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'steel' })
      .expect(200);

    expect(Array.isArray(res.body.rows)).toBe(true);
    expect(res.body.rows.length).toBeGreaterThan(0);
    expect(Array.isArray(res.body.from_scratch.rows)).toBe(true);
    expect(res.body.from_scratch.rows.length).toBeGreaterThan(0);
    // The from-scratch block states its own furnace assumption.
    const assumptions = res.body.from_scratch.assumptions.join(' ');
    expect(assumptions).toMatch(/furnace/i);
    expect(assumptions).toMatch(/never fails/i);
  });

  it('answers an empty from_scratch for a metal whose bar the harvest holds no recipe for', async () => {
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'bronze' })
      .expect(200);

    expect(res.body.from_scratch.rows).toEqual([]);
    expect(res.body.from_scratch.count).toBe(0);
  });

  it('drops the smelting line from not_covered and keeps the rest', async () => {
    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'steel' })
      .expect(200);

    const text = res.body.not_covered.join(' ').toLowerCase();
    expect(text).not.toContain('smelt');
    // The remaining lines stay: what the calculator still does not cover.
    expect(text).toContain('per-hour');
    expect(text).toContain('boost');
    expect(text).toContain('blast');
    expect(text).toContain('elder rune');
  });

  it('annotates from_scratch rows with the stored profile’s verdict and can_do filters them', async () => {
    const { run } = require('../src/models/database');
    run('INSERT INTO player_profiles (name) VALUES (?)', ['smelter']);
    run(
      `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
       VALUES (?, 'Smithing', ?, 0, 0)`,
      ['smelter', 30]
    );

    const res = await request(app)
      .get('/api/calculators/smithing')
      .query({ metal: 'steel', profile: 'smelter' })
      .expect(200);

    const row = res.body.from_scratch.rows.find((r) => r.bar === 'Steel bar');
    expect(row.can_do).toBe(true);
  });
});

describe('smithingProfit.computeFromScratch (unit)', () => {
  const methodRow = {
    id: 7,
    name: 'Steel bar',
    skill: 'Smithing',
    members: 0,
    requirements: JSON.stringify([{ type: 'skill', label: 'Smithing 30' }]),
    inputs: JSON.stringify([
      { id: 440, name: 'Iron ore', quantity: 1 },
      { id: 453, name: 'Coal', quantity: 2 }
    ]),
    outputs: JSON.stringify([{ id: 2353, name: 'Steel bar', quantity: 1 }]),
    base_xp: 17.5,
    wiki_page: 'Steel bar',
    wiki_url: 'https://runescape.wiki/w/Steel_bar'
  };

  it('treats an ore price of 0 as the unknown sentinel, never a free ore', () => {
    const result = smithingProfit.computeFromScratch('steel', [methodRow], (name) => {
      if (name === 'Iron ore') return { price: 0 };
      if (name === 'Coal') return { price: COAL_PRICE };
      if (name === 'Steel bar') return { price: STEEL_BAR_PRICE };
      return null;
    });
    const row = result.rows[0];
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('ore price unknown');
    expect(row.ore_cost).toBeNull();
    expect(row.profit_per_bar).toBeNull();
    expect(row.profit_per_xp).toBeNull();
    // The priced input still carries its figures; the unpriced one is null.
    expect(row.inputs[0].unit_price).toBeNull();
    expect(row.inputs[0].cost).toBeNull();
    expect(row.inputs[1].unit_price).toBe(COAL_PRICE);
  });

  it('treats a bar price of 0 as the unknown sentinel and takes the profit with it', () => {
    const result = smithingProfit.computeFromScratch('steel', [methodRow], (name) => {
      if (name === 'Iron ore') return { price: IRON_ORE_PRICE };
      if (name === 'Coal') return { price: COAL_PRICE };
      if (name === 'Steel bar') return { price: 0 };
      return null;
    });
    const row = result.rows[0];
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('bar price unknown');
    expect(row.bar_price).toBeNull();
    expect(row.profit_per_bar).toBeNull();
  });

  it('matches recipe rows by the metal’s own bar only, never another metal’s', () => {
    const goldRow = {
      ...methodRow,
      id: 8,
      name: 'Gold bar',
      outputs: JSON.stringify([{ id: 2357, name: 'Gold bar', quantity: 1 }])
    };
    const result = smithingProfit.computeFromScratch(
      'steel',
      [methodRow, goldRow],
      () => null
    );
    expect(result.count).toBe(1);
    expect(result.rows[0].bar).toBe('Steel bar');
  });

  it('ranks priced rows best-first by profit_per_xp with unpriced rows last', () => {
    const cheaperRow = {
      ...methodRow,
      id: 9,
      name: 'Steel bar (cheaper ore)',
      inputs: JSON.stringify([{ id: 440, name: 'Iron ore', quantity: 1 }])
    };
    const unpricedRow = {
      ...methodRow,
      id: 10,
      name: 'Steel bar (unpriced ore)',
      inputs: JSON.stringify([{ id: 440, name: 'Mithril ore', quantity: 1 }])
    };
    const result = smithingProfit.computeFromScratch('steel', [unpricedRow, methodRow, cheaperRow], (name) => {
      if (name === 'Coal') return { price: COAL_PRICE };
      if (name === 'Steel bar') return { price: STEEL_BAR_PRICE };
      if (name === 'Iron ore') return { price: IRON_ORE_PRICE };
      return null; // Mithril ore: unpriced the ordinary way
    });
    expect(result.rows.map((r) => r.name)).toEqual([
      'Steel bar (cheaper ore)', // one ore: cost 545, profit 779/17.5 beats 445/17.5
      'Steel bar',
      'Steel bar (unpriced ore)'
    ]);
  });

  it('answers the level from the stored requirements and null when it is unstated', () => {
    const levelLess = {
      ...methodRow,
      id: 11,
      requirements: JSON.stringify([{ type: 'skill', label: 'Smithing' }])
    };
    const result = smithingProfit.computeFromScratch('steel', [levelLess], () => null);
    expect(result.rows[0].level).toBeNull();
  });

  it('answers an empty view for a metal whose bar no recipe row produces', () => {
    const result = smithingProfit.computeFromScratch('bronze', [methodRow], () => null);
    expect(result.rows).toEqual([]);
    expect(result.count).toBe(0);
    expect(result.ranked_by).toBe('profit_per_xp');
  });
});
