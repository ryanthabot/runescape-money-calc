const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators read the feed's block averages for each output's volume (#1515).
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const farmingSeedHarvest = require('../src/services/farmingSeedHarvest');
const farmingYield = require('../src/services/farmingYield');
const { getDatabase } = require('../src/models/database');
const FIXTURE = require('./fixtures/farming-seeds.json');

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

  it('prices from /latest first, then the catalogue, with kind and age', async () => {
    weirdgloop.getLatestPrices.mockResolvedValueOnce({ '5309': 300 });
    const res = await request(app)
      .get('/api/calculators/farming')
      .query({ seed: 'Potato seed' })
      .expect(200);

    expect(res.body.prices.seed).toMatchObject({
      id: 5309,
      name: 'Potato seed',
      price: 300,
      kind: 'latest',
      // The feed entry carries no timestamp, so the price has no instant -
      // never the catalogue's, which describes the guide prices.
      fetched_at: null,
      age_seconds: null
    });
    expect(res.body.prices.crop).toMatchObject({ id: 1942, price: 1000, kind: 'dump' });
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
    weirdgloop.getLatestPrices.mockClear();

    await request(app).get('/api/calculators/farming').query({ seed: 'Potato seed' }).expect(200);

    expect(fetchAllRows).not.toHaveBeenCalled();
    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
  });

  it('guards a positional null options object (never throws on null.x)', () => {
    expect(farmingYield.expectedYieldFor(null)).toBeNull();
  });
});
