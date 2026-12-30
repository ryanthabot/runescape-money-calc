const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const xpCurve = require('../../shared/xpCurve');

// Deterministic clock: the catalogue mock was fetched at 00:00, the request
// runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');

// Mock prices (test/weirdgloopMock.js): steel bar 1324, iron ore 545, coal 167.
const STEEL_PROFIT_PER_HOUR = (1324 - (545 + 2 * 167)) * 2500;
const STEEL_XP_PER_HOUR = 17.5 * 2500;

// A row the way a harvest or a stale save leaves it - direct insert because the
// POST endpoint validates against the live catalogue and refuses unknown ids.
function insertMethodRow({
  slug,
  skill = 'Smithing',
  inputs = [],
  outputs = [],
  iterationsPerHour = 100,
  baseXp = 10,
  statedProfit = null,
  source = 'custom'
}) {
  run(
    `INSERT INTO methods (
       slug, name, skill, category, members, description, requirements,
       inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source,
       stated_profit
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      slug,
      slug,
      skill,
      'processing',
      1,
      null,
      '[]',
      JSON.stringify(inputs),
      JSON.stringify(outputs),
      baseXp,
      iterationsPerHour,
      'https://runescape.wiki/w/Example',
      'Low',
      source,
      statedProfit
    ]
  );
}

function xp(query) {
  return request(app).get('/api/calculators/xp').query(query);
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GET /api/calculators/xp', () => {
  it('requires a skill', async () => {
    for (const query of [{}, { skill: '' }, { skill: '   ' }]) {
      const res = await xp(query).expect(400);
      expect(res.body.error.status).toBe(400);
      expect(res.body.error.message).toMatch(/skill/);
    }
  });

  it('rejects malformed levels and a reversed range with 400', async () => {
    for (const query of [
      { skill: 'Smithing', from: 'abc' },
      { skill: 'Smithing', to: '1.5' },
      { skill: 'Smithing', from: '-1' },
      { skill: 'Smithing', from: 50, to: 40 }
    ]) {
      const res = await xp(query).expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('clamps out-of-range levels into the curve’s range and defaults 1..MAX', async () => {
    const clamped = await xp({ skill: 'Smithing', from: 0, to: 9999 }).expect(200);
    expect(clamped.body.from).toBe(1);
    expect(clamped.body.to).toBe(xpCurve.MAX_LEVEL);
    expect(clamped.body.xp_needed).toBe(xpCurve.xpForLevel(xpCurve.MAX_LEVEL));

    const defaulted = await xp({ skill: 'Smithing' }).expect(200);
    expect(defaulted.body.from).toBe(1);
    expect(defaulted.body.to).toBe(xpCurve.MAX_LEVEL);
  });

  it('ranks a seeded skill’s methods with cost per XP, hours and total cost', async () => {
    const res = await xp({ skill: 'Smithing', from: 1, to: 99 }).expect(200);

    expect(res.body.skill).toBe('Smithing');
    expect(res.body.xp_needed).toBe(xpCurve.xpForLevel(99));
    expect(res.body.price_kind).toBe('guide price (daily)');
    expect(res.body.price_age_seconds).toBe(300);

    const steel = res.body.methods.find((m) => m.name === 'Smelting steel bars');
    expect(steel).toMatchObject({
      skill: 'Smithing',
      source: 'seed',
      xp_per_hour: STEEL_XP_PER_HOUR,
      xp_rate_kind: 'wiki-stated',
      profit_per_hour: STEEL_PROFIT_PER_HOUR,
      profit_kind: 'live-computed',
      price_age_seconds: 300,
      cost_per_xp: -STEEL_PROFIT_PER_HOUR / STEEL_XP_PER_HOUR,
      hours_to_target: xpCurve.xpForLevel(99) / STEEL_XP_PER_HOUR,
      estimated_total_cost:
        (-STEEL_PROFIT_PER_HOUR / STEEL_XP_PER_HOUR) * xpCurve.xpForLevel(99)
    });

    const costs = res.body.methods.map((m) => m.cost_per_xp);
    expect(costs).toEqual([...costs].sort((a, b) => a - b));
    expect(res.body.not_covered.length).toBeGreaterThan(0);
  });

  it('answers an empty plan for a skill with no methods', async () => {
    const res = await xp({ skill: 'Not a skill', from: 1, to: 99 }).expect(200);
    expect(res.body.methods).toEqual([]);
    expect(res.body.excluded).toEqual([]);
    expect(res.body.xp_needed).toBe(xpCurve.xpForLevel(99));
  });

  it('excludes unknown prices and a missing XP rate with their reason', async () => {
    insertMethodRow({
      slug: 'xp-unknown-price',
      inputs: [{ id: 999999, name: 'Not in catalogue', quantity: 1 }],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }]
    });
    insertMethodRow({
      slug: 'xp-no-rate',
      inputs: [{ id: 453, name: 'Coal', quantity: 1 }],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }],
      iterationsPerHour: null
    });

    const res = await xp({ skill: 'Smithing' }).expect(200);
    expect(res.body.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'xp-unknown-price', reason: 'prices_unknown' }),
        expect.objectContaining({ name: 'xp-no-rate', reason: 'no_xp_rate' })
      ])
    );
    expect(res.body.methods.map((m) => m.name)).not.toContain('xp-unknown-price');
    expect(res.body.methods.map((m) => m.name)).not.toContain('xp-no-rate');
  });

  it('reproduces a wiki page’s stated XP and profit for a wiki method', async () => {
    // A wiki money-making page with 1 coal in for 1 steel bar out at the mock
    // prices: 1157 gp per action, 100 actions/hour = 115,700 gp/hour stated,
    // and 50 XP per action = 5,000 XP/hour stated.
    const statedProfit = (1324 - 167) * 100;
    insertMethodRow({
      slug: 'xp-wiki-page',
      inputs: [{ id: 453, name: 'Coal', quantity: 1 }],
      outputs: [{ id: 2353, name: 'Steel bar', quantity: 1 }],
      iterationsPerHour: 100,
      baseXp: 50,
      statedProfit,
      source: 'wiki-mmg'
    });

    const res = await xp({ skill: 'Smithing' }).expect(200);
    const entry = res.body.methods.find((m) => m.name === 'xp-wiki-page');
    expect(entry.xp_per_hour).toBe(5000);
    expect(entry.profit_per_hour).toBe(statedProfit);
    expect(entry.wiki_stated).toEqual({
      kind: 'wiki-stated',
      profit_per_hour: statedProfit,
      xp_per_hour: 5000,
      cost_per_xp: -statedProfit / 5000
    });
    // The live cost per XP and the wiki's cross-check agree when live prices
    // reproduce the wiki's snapshot.
    expect(entry.cost_per_xp).toBeCloseTo(entry.wiki_stated.cost_per_xp, 10);
  });
});
