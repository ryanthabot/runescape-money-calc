const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => {
  const mock = require('./weirdgloopMock');
  // An item the catalogue knows but no price source prices: decoration must
  // treat it as unknown, never fold it in as 0 gp (issue 243).
  const UNPRICED = {
    id: 7777,
    name: 'Unpriced relic',
    examine: 'No live price.',
    members: false,
    icon: null,
    highalch: 1,
    lowalch: 0,
    limit: null,
    value: 1,
    price: null,
    volume: null
  };
  const getItemMapping = jest.fn().mockResolvedValue([...mock.FIXTURE_ITEMS, UNPRICED]);
  return { ...mock, getItemMapping };
});
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// Keep the suite offline: no test here may reach the wiki, so the bucket
// client is stubbed to empty result sets.
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn().mockResolvedValue([]),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// Saving a method triggers a background pending-titles pass through the real
// wiki client — answer it from this stub instead of the network.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const wikiTitles = require('../src/services/wikiTitles');

// Method writes schedule the debounced pending-titles pass; cancel it so no
// pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// Mock prices (test/weirdgloopMock.js): steel bar 1324, iron ore 545, coal 167.
const STEEL = 1324;
const IRON_ORE = 545;
const COAL = 167;

async function listMethods(query = '') {
  const res = await request(app).get(`/api/methods${query}`);
  expect(res.status).toBe(200);
  return res.body;
}

async function findMethodBySlug(slug) {
  const body = await listMethods('?limit=200');
  return body.methods.find((m) => m.slug === slug);
}

// Rows that reference items missing from the catalogue or carrying wiki
// fixed costs cannot be created through POST (it validates against the live
// catalogue), so the test inserts them the way a stale harvest leaves them.
function insertMethodRow({ slug, inputs, outputs, iterationsPerHour = 100, baseXp = 17.5 }) {
  const result = run(
    `INSERT INTO methods (
       slug, name, skill, category, members, description, requirements,
       inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom')`,
    [
      slug,
      slug,
      null,
      null,
      1,
      null,
      '[]',
      JSON.stringify(inputs),
      JSON.stringify(outputs),
      baseXp,
      iterationsPerHour,
      null,
      null
    ]
  );
  return Number(result.lastInsertRowid);
}

describe('methods with unknown prices (issue 243)', () => {
  it('a POSTed method with an unpriced catalogue item gets null economics and prices_known: false', async () => {
    const res = await request(app)
      .post('/api/methods')
      .send({
        name: 'Relic barrow',
        inputs: [{ id: 7777, quantity: 1 }],
        outputs: [{ id: 2353, quantity: 1 }],
        iterations_per_hour: 100
      });
    expect(res.status).toBe(201);
    const method = res.body.method;
    expect(method.inputs[0].price).toBeNull();
    expect(method.inputs[0].total).toBeNull();
    expect(method.outputs[0].total).toBe(STEEL);
    // Master folds the unknown input in as 0 and answers 1324 here.
    expect(method.profitPerIteration).toBeNull();
    expect(method.profitPerHour).toBeNull();
    expect(method.prices_known).toBe(false);
  });

  it('a stored method whose item left the catalogue gets null economics in list and detail', async () => {
    const id = insertMethodRow({
      slug: 'gone-item',
      inputs: [{ id: 31337, name: 'Vanished item', quantity: 2 }],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }]
    });

    const listed = await findMethodBySlug('gone-item');
    expect(listed).toBeDefined();
    expect(listed.inputs[0].price).toBeNull();
    expect(listed.inputs[0].total).toBeNull();
    // Master folds the unknown input in as 0 and answers 1324 here.
    expect(listed.profitPerIteration).toBeNull();
    expect(listed.profitPerHour).toBeNull();
    expect(listed.prices_known).toBe(false);

    const detail = await request(app).get(`/api/methods/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.method.prices_known).toBe(false);
    expect(detail.body.method.profitPerIteration).toBeNull();
    expect(detail.body.method.profitPerHour).toBeNull();
    // XP economics never depended on prices: they stay exact.
    expect(detail.body.method.xpPerHour).toBe(17.5 * 100);
    expect(detail.body.method.iterations_per_hour).toBe(100);
  });

  it('complete prices keep the exact economics and report prices_known: true', async () => {
    const res = await request(app)
      .post('/api/methods')
      .send({
        name: 'Steel bars custom',
        inputs: [
          { id: 440, quantity: 1 },
          { id: 453, quantity: 2 }
        ],
        outputs: [{ id: 2353, quantity: 1 }],
        iterations_per_hour: 100
      });
    expect(res.status).toBe(201);
    const method = res.body.method;
    expect(method.prices_known).toBe(true);
    expect(method.profitPerIteration).toBe(STEEL - (IRON_ORE + 2 * COAL));
    expect(method.profitPerHour).toBe((STEEL - (IRON_ORE + 2 * COAL)) * 100);
  });

  it('wiki fixed_cost entries count as known prices', async () => {
    insertMethodRow({
      slug: 'fixed-cost-known',
      inputs: [{ id: 440, name: 'Iron ore', quantity: 1, fixed_cost: 100 }],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }]
    });
    const listed = await findMethodBySlug('fixed-cost-known');
    expect(listed.inputs[0].price).toBe(100);
    expect(listed.inputs[0].total).toBe(100);
    expect(listed.prices_known).toBe(true);
    expect(listed.profitPerIteration).toBe(STEEL - 100);
  });

  it('a zero price is a known price, not a missing one', async () => {
    insertMethodRow({
      slug: 'zero-fixed-cost',
      inputs: [{ id: 440, name: 'Iron ore', quantity: 5, fixed_cost: 0 }],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }]
    });
    const listed = await findMethodBySlug('zero-fixed-cost');
    expect(listed.inputs[0].price).toBe(0);
    expect(listed.inputs[0].total).toBe(0);
    expect(listed.prices_known).toBe(true);
    expect(listed.profitPerIteration).toBe(STEEL);
  });

  it('one known entry is not enough: a single unknown price still nulls the economics', async () => {
    insertMethodRow({
      slug: 'mixed-known-unknown',
      inputs: [
        { id: 440, name: 'Iron ore', quantity: 1, fixed_cost: 100 },
        { id: 7777, name: 'Unpriced relic', quantity: 1 }
      ],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }]
    });
    const listed = await findMethodBySlug('mixed-known-unknown');
    expect(listed.inputs[0].price).toBe(100);
    expect(listed.inputs[0].total).toBe(100);
    expect(listed.inputs[1].price).toBeNull();
    expect(listed.inputs[1].total).toBeNull();
    expect(listed.profitPerIteration).toBeNull();
    expect(listed.profitPerHour).toBeNull();
    expect(listed.prices_known).toBe(false);
  });

  it('methods with unknown prices sort last on profit_hr in both directions', async () => {
    // A folded unknown price would look like 1324 * 100000 gp/hr on the old
    // code — near the top in descending order, never last.
    insertMethodRow({
      slug: 'unpriced-sort',
      inputs: [{ id: 7777, name: 'Unpriced relic', quantity: 1 }],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }],
      iterationsPerHour: 100000
    });

    for (const query of [
      '?sort=profit_hr&direction=desc&limit=200',
      '?sort=profit_hr&direction=asc&limit=200',
      '?limit=200'
    ]) {
      const body = await listMethods(query);
      const unpriced = body.methods.filter((m) => m.prices_known === false);
      expect(unpriced.length).toBeGreaterThan(0);
      // Whatever the direction, the unknown-price methods occupy exactly the
      // trailing positions: every priced method ranks above them.
      const trailing = body.methods.slice(-unpriced.length).map((m) => m.slug).sort();
      expect(trailing).toEqual(unpriced.map((m) => m.slug).sort());
      expect(body.methods[0].prices_known).toBe(true);
    }
  });
});
