const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => {
  const base = require('./weirdgloopMock');
  // The shared fixture has no bond; this suite needs one to prove the
  // exemption travels through decoration.
  const BOND = {
    id: 900001,
    name: 'Bond',
    examine: 'A bond.',
    members: false,
    icon: null,
    highalch: 0,
    lowalch: 0,
    limit: null,
    value: 10000000,
    price: 10000000,
    volume: 1000
  };
  return {
    ...base,
    getItemMapping: jest.fn().mockResolvedValue([...base.FIXTURE_ITEMS, BOND])
  };
});
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// Keep the suite offline: no test here may reach the wiki.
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

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// Mock catalogue (test/weirdgloopMock.js): Rune sword 18,724 gp -> 374 tax per
// item; Coins 1 gp; the bond above 10,000,000 gp.
const RUNE_SWORD = 18724;
const RUNE_SWORD_TAX = 374;

// Rows carrying fixed costs cannot be created through POST (it validates and
// normalizes the entry list against the live catalogue), so the test inserts
// them the way a stale harvest leaves them.
function insertMethodRow({ slug, inputs, outputs, iterationsPerHour = 100 }) {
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
      0,
      iterationsPerHour,
      null,
      null
    ]
  );
  return Number(result.lastInsertRowid);
}

async function create(body) {
  const res = await request(app).post('/api/methods').send(body);
  expect(res.status).toBe(201);
  return res.body.method;
}

describe('after-tax decoration of methods', () => {
  it('lowers a taxable output by exactly the per-item tax times the quantity', async () => {
    const method = await create({
      name: 'Rune sword sale',
      outputs: [{ id: 1342, quantity: 2 }],
      iterations_per_hour: 100
    });

    expect(method.profitPerIteration).toBe(RUNE_SWORD * 2);
    expect(method.profitPerHour).toBe(RUNE_SWORD * 2 * 100);
    expect(method.outputs[0].tax).toBe(RUNE_SWORD_TAX);
    expect(method.outputs[0].totalAfterTax).toBe(RUNE_SWORD * 2 - RUNE_SWORD_TAX * 2);
    expect(method.taxPerIteration).toBe(RUNE_SWORD_TAX * 2);
    expect(method.profitPerIterationAfterTax).toBe(RUNE_SWORD * 2 - RUNE_SWORD_TAX * 2);
    expect(method.profitPerHourAfterTax).toBe((RUNE_SWORD * 2 - RUNE_SWORD_TAX * 2) * 100);
    expect(method.profitPerIteration - method.profitPerIterationAfterTax).toBe(
      method.outputs[0].tax * method.outputs[0].quantity
    );
  });

  it('carries no tax on a Coins output', async () => {
    const method = await create({
      name: 'Coin sale',
      outputs: [{ id: 995, quantity: 1000 }],
      iterations_per_hour: 10
    });

    expect(method.outputs[0]).toMatchObject({ tax: 0, totalAfterTax: 1000 });
    expect(method.taxPerIteration).toBe(0);
    expect(method.profitPerIterationAfterTax).toBe(1000);
    expect(method.profitPerHourAfterTax).toBe(10000);
  });

  it('carries no tax on a bond output', async () => {
    const method = await create({
      name: 'Bond sale',
      outputs: [{ id: 900001, quantity: 1 }],
      iterations_per_hour: 1
    });

    expect(method.outputs[0]).toMatchObject({ tax: 0, totalAfterTax: 10000000 });
    expect(method.taxPerIteration).toBe(0);
    expect(method.profitPerIterationAfterTax).toBe(10000000);
  });

  it('carries no tax on an output priced by a wiki fixed cost', async () => {
    const id = insertMethodRow({
      slug: 'fixed-cost-output',
      inputs: [],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1, fixed_cost: 500 }]
    });

    const res = await request(app).get(`/api/methods/${id}`);
    expect(res.status).toBe(200);
    const method = res.body.method;
    expect(method.outputs[0]).not.toHaveProperty('tax');
    expect(method.outputs[0]).not.toHaveProperty('totalAfterTax');
    expect(method.taxPerIteration).toBe(0);
    expect(method.profitPerIteration).toBe(500);
    expect(method.profitPerIterationAfterTax).toBe(500);
    expect(method.profitPerHourAfterTax).toBe(500 * 100);
  });

  it('keeps profitPerHourAfterTax null without a rate', async () => {
    const method = await create({
      name: 'Unrated sale',
      outputs: [{ id: 1342, quantity: 1 }],
      iterations_per_hour: null
    });

    expect(method.profitPerHour).toBeNull();
    expect(method.profitPerHourAfterTax).toBeNull();
    expect(method.profitPerIterationAfterTax).toBe(RUNE_SWORD - RUNE_SWORD_TAX);
  });

  it('keeps the after-tax fields null when an entry price is unknown', async () => {
    const method = await create({
      name: 'Unknown price sale',
      inputs: [{ id: 901, quantity: 1 }],
      outputs: [{ id: 1342, quantity: 1 }],
      iterations_per_hour: 10
    });

    expect(method.prices_known).toBe(false);
    expect(method.profitPerIteration).toBeNull();
    expect(method.profitPerHour).toBeNull();
    expect(method.taxPerIteration).toBeNull();
    expect(method.profitPerIterationAfterTax).toBeNull();
    expect(method.profitPerHourAfterTax).toBeNull();
  });

  it('keeps an unknown-priced output tax and after-tax total null', async () => {
    // 901 is catalogued but priced nowhere (weirdgloopMock), so the output's
    // price is unknown: the tax must not be presented as 0 gp.
    const method = await create({
      name: 'Unknown output price',
      outputs: [{ id: 901, quantity: 1 }],
      iterations_per_hour: 10
    });

    expect(method.prices_known).toBe(false);
    expect(method.outputs[0]).toMatchObject({
      price: null,
      total: null,
      tax: null,
      totalAfterTax: null
    });
    expect(method.profitPerIteration).toBeNull();
    expect(method.profitPerHour).toBeNull();
    expect(method.taxPerIteration).toBeNull();
    expect(method.profitPerIterationAfterTax).toBeNull();
    expect(method.profitPerHourAfterTax).toBeNull();
  });

  it('decorates update and duplicate responses too', async () => {
    const created = await create({ name: 'Retaxed method', iterations_per_hour: 10 });

    const updated = await request(app)
      .put(`/api/methods/${created.id}`)
      .send({ outputs: [{ id: 1342, quantity: 1 }] });
    expect(updated.status).toBe(200);
    expect(updated.body.method.outputs[0].tax).toBe(RUNE_SWORD_TAX);
    expect(updated.body.method.taxPerIteration).toBe(RUNE_SWORD_TAX);

    const duplicated = await request(app).post(`/api/methods/${created.id}/duplicate`);
    expect(duplicated.status).toBe(201);
    expect(duplicated.body.method.outputs[0].tax).toBe(RUNE_SWORD_TAX);
    expect(duplicated.body.method.profitPerIterationAfterTax).toBe(RUNE_SWORD - RUNE_SWORD_TAX);
  });
});
