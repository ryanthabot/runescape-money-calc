const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePrices = require('../src/services/livePrices');
const { fetchAllRows } = require('../src/services/wikiBucket');
const farmingSeedHarvest = require('../src/services/farmingSeedHarvest');
const farmingYield = require('../src/services/farmingYield');
const { getDatabase } = require('../src/models/database');
const FIXTURE = require('./fixtures/farming-seeds.json');

// The live feed answers one item trading at `price` on both sides a minute
// ago against the real clock this suite runs (the recorded fixture's entry
// shape), so the basis prices that item from the trade; everything else
// falls back to the guide price.
function feedTrade(id, price) {
  const at = new Date(Date.now() - 60 * 1000).toISOString();
  livePrices.getLatest.mockResolvedValueOnce({
    fetchedAt: new Date().toISOString(),
    items: { [String(id)]: { buy: price, buyTime: at, sell: price, sellTime: at } }
  });
}

// The live-sampled Potato seed row recorded for #298, and a catalogue that can
// price its seed, crop and one payment. The flower protections are planted,
// not bought, so they are not costed.
const POTATO_ROW = FIXTURE.rows.find((row) => row.page_name === 'Potato seed');
const ACORN_ROW = FIXTURE.rows.find((row) => row.page_name === 'Acorn');
const CATALOGUE = [
  { id: 5309, name: 'Potato seed', price: 200, value: 5, icon: null, highalch: 0 },
  { id: 1942, name: 'Raw potato', price: 1000, value: 1, icon: null, highalch: 0 },
  { id: 6032, name: 'Compost', price: 50, value: 1, icon: null, highalch: 0 }
];

const round2 = (value) => Math.round(value * 100) / 100;

function clearStore() {
  getDatabase().exec('DELETE FROM farming_seeds; DELETE FROM harvest_meta;');
}

function primeBucket(rows) {
  fetchAllRows.mockImplementation(async (table, select, options, onProgress) => {
    if (table !== 'infobox_seed') return [];
    if (onProgress) onProgress(rows.length);
    return rows;
  });
}

beforeEach(async () => {
  clearStore();
  fetchAllRows.mockReset();
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  primeBucket([POTATO_ROW]);
  // Compose the store through the real harvest, from the recorded row.
  await farmingSeedHarvest.runFarmingSeedHarvest();
});

describe('GET /api/calculators/farming', () => {
  it('pins the recorded Potato seed arithmetic end to end (yield, per run, per hour)', async () => {
    const res = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed', level: 50, compost: 'supercompost' })
      .expect(200);

    // The wiki's worked example: 5 lives (3 base + 2 supercompost), level 50,
    // pair 101/180 -> stat roll 140 -> 1280/115.
    expect(res.body.yield.covered).toBe(true);
    expect(res.body.yield.lives).toBe(5);
    expect(res.body.yield.stat_roll).toBe(140);
    expect(res.body.yield.expected).toBeCloseTo(1280 / 115, 10);
    expect(res.body.yield.exact).toEqual({ numerator: 256, denominator: 23 });

    // expected yield x crop price - seed amount x seed price - payments.
    const expectedYield = 1280 / 115;
    const expectedRun = expectedYield * 1000 - 3 * 200 - 2 * 50;
    expect(res.body.costs.seed).toBe(600);
    expect(res.body.costs.protection).toBe(100);
    // The profit is as fresh as the stalest priced input that entered it:
    // seed, crop and payment are all catalogue-priced, so the catalogue
    // snapshot's instant (this suite runs the real clock, so the age is only
    // pinned as a number).
    expect(res.body.profit_per_run).toEqual({
      value: round2(expectedRun),
      kind: 'live-computed',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });

    // cycle_length 10 minutes -> 6 runs per hour, the labelled assumption.
    expect(res.body.profit_per_hour.runs_per_hour).toBe(6);
    expect(res.body.profit_per_hour.value).toBe(round2(expectedRun * 6));
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringMatching(/minutes/), expect.stringMatching(/back-to-back/)])
    );
    expect(res.body.prices_known).toBe(true);
  });

  it('changes the answer when the secateurs toggle changes (on and off)', async () => {
    const without = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed', level: 50, compost: 'supercompost' })
      .expect(200);
    const withSecateurs = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed', level: 50, compost: 'supercompost', secateurs: 'true' })
      .expect(200);

    expect(without.body.yield.expected).toBeCloseTo(1280 / 115, 10);
    expect(withSecateurs.body.yield.expected).toBeCloseTo(1280 / 101, 10);
    expect(withSecateurs.body.yield.stat_roll).toBe(154);
    expect(withSecateurs.body.profit_per_run.value).not.toBe(without.body.profit_per_run.value);
  });

  it('prices a seed that traded at instant-buy, else at the guide price - with kind and age', async () => {
    feedTrade(5309, 300);
    const res = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed' })
      .expect(200);

    // The seed is bought: a fresh trade prices it at the instant-buy price
    // with the trade's own instant, the guide price beside it.
    expect(res.body.prices.seed).toMatchObject({
      id: 5309,
      name: 'Potato seed',
      price: 300,
      kind: 'instant-buy',
      guide_price: 200,
      age_seconds: 60
    });
    expect(res.body.prices.seed.fetched_at).not.toBeNull();
    // The crop did not trade: sold at the guide price, saying so, aged by
    // the catalogue snapshot's fetch.
    expect(res.body.prices.crop).toMatchObject({ id: 1942, price: 1000, kind: 'guide' });
    expect(res.body.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 1, 'instant-sell': 0, guide: 2, 'fixed-cost': 0, unknown: 0 }
    });
  });

  it('answers prices_known: false and null figures, naming the unknown price', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(
      CATALOGUE.map((item) => (item.id === 1942 ? { ...item, price: null, value: null } : item))
    );
    const res = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed' })
      .expect(200);

    expect(res.body.prices_known).toBe(false);
    expect(res.body.prices.unknown).toEqual(['crop "Raw potato"']);
    expect(res.body.prices.crop.price).toBeNull();
    expect(res.body.profit_per_run.value).toBeNull();
    expect(res.body.profit_per_hour.value).toBeNull();
  });

  it('answers a predetermined-yield crop as not covered, with the store yield labelled wiki-stated', async () => {
    primeBucket([POTATO_ROW, ACORN_ROW]);
    await farmingSeedHarvest.runFarmingSeedHarvest();
    getDatabase()
      .prepare("UPDATE farming_seeds SET yield_per_harvest_raw = '3' WHERE page_name = 'Acorn'")
      .run();

    const res = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Acorn' })
      .expect(200);

    expect(res.body.yield.covered).toBe(false);
    expect(res.body.yield.expected).toBeNull();
    expect(res.body.not_covered[0]).toMatch(/Predetermined-yield/);
    expect(res.body.profit_per_run.value).toBeNull();
    expect(res.body.wiki_stated_yield).toEqual({ value: 3, raw: '3', kind: 'wiki-stated' });
  });

  it('validates every parameter and answers 404 for an unknown seed', async () => {
    for (const query of [{}, { seed: '' }, { seed: '   ' }, { seed: 'x'.repeat(201) }]) {
      const res = await request(app).get('/api/calculators/farming').query(query).expect(400);
      expect(res.body.error.status).toBe(400);
    }

    const bad = [
      { seed: 'Potato seed', level: 'abc' },
      { seed: 'Potato seed', level: '0' },
      { seed: 'Potato seed', level: '121' },
      { seed: 'Potato seed', compost: 'magic' },
      { seed: 'Potato seed', seeds_planted: '3' },
      { seed: 'Potato seed', secateurs: 'yes' },
      { seed: 'Potato seed', amulet: '2' },
      { seed: 'Potato seed', ring_of_whispers: 'maybe' },
      { seed: 'Potato seed', outfit: 'tree' }
    ];
    for (const query of bad) {
      const res = await request(app).get('/api/calculators/farming').query(query).expect(400);
      expect(res.body.error.status).toBe(400);
    }

    const missing = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'No such seed' })
      .expect(404);
    expect(missing.body.error.status).toBe(404);
  });

  it('starts no harvest or sync, only the cached pricing path', async () => {
    fetchAllRows.mockClear();
    weirdgloop.getItemMapping.mockClear();
    livePrices.getLatest.mockClear();

    await request(app).get('/api/calculators/farming').query({ seed: 'Potato seed' }).expect(200);

    expect(fetchAllRows).not.toHaveBeenCalled();
    // The catalogue, and the live feed's one cached bulk read — never per item.
    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(livePrices.getLatest).toHaveBeenCalledTimes(1);
  });

  it('guards a positional null options object (never throws on null.x)', () => {
    expect(farmingYield.expectedYieldFor(null)).toBeNull();
  });
});
