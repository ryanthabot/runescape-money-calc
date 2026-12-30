const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.requireActual('../src/services/wikiBucket').buildQuery,
  API_URL: 'https://example.invalid'
}));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { fetchAllRows } = require('../src/services/wikiBucket');
const cookingHarvest = require('../src/services/cookingHarvest');
const { getDatabase } = require('../src/models/database');
const methodsSeed = require('../src/services/methodsSeed');
const BUCKET_FIXTURE = require('./fixtures/cooking-foods.json');
// The wiki calculator's own rendered rows, recorded 2026-12-29 — the pages
// and revisions the acceptance cites:
// - Calculator:Cooking/Fish profit, revision 37291372
// - Calculator:Cooking/Fish profit/template, revision 36531996
// - Cooking/Burn level, revision 37293073
// - Module:Cooking burn level table, revision 37284671
const FISH_PROFIT = require('./fixtures/cooking-fish-profit.json');

// The recorded fish-profit prices: the calculator's own row values at its
// access instant, replayed through the route.
const CATALOGUE = [
  { id: 321, name: 'Raw shrimps', price: 948, value: 5, icon: null, highalch: 0 },
  { id: 315, name: 'Shrimps', price: 698, value: 5, icon: null, highalch: 0 },
  { id: 322, name: 'Raw anchovies', price: 707, value: 10, icon: null, highalch: 0 },
  { id: 349, name: 'Anchovies', price: 605, value: 10, icon: null, highalch: 0 },
  { id: 323, name: 'Raw sardine', price: 485, value: 10, icon: null, highalch: 0 },
  { id: 325, name: 'Sardine', price: 12, value: 10, icon: null, highalch: 0 },
  { id: 339, name: 'Raw cod', price: 100, value: 25, icon: null, highalch: 0 },
  { id: 337, name: 'Cod', price: 200, value: 50, icon: null, highalch: 0 },
  { id: 359, name: 'Raw monkfish', price: 300, value: 200, icon: null, highalch: 0 },
  { id: 7944, name: 'Monkfish', price: 400, value: 300, icon: null, highalch: 0 },
  { id: 398, name: 'Raw manta ray', price: 500, value: 300, icon: null, highalch: 0 },
  { id: 391, name: 'Manta ray', price: 800, value: 500, icon: null, highalch: 0 },
  { id: 2132, name: 'Raw chicken', price: 70, value: 1, icon: null, highalch: 0 },
  { id: 2138, name: 'Cooked chicken', price: 90, value: 10, icon: null, highalch: 0 },
  { id: 2134, name: 'Raw rat meat', price: 55, value: 1, icon: null, highalch: 0 },
  { id: 2136, name: 'Cooked meat', price: 90, value: 10, icon: null, highalch: 0 }
];

// The fixture rows this suite serves: the recorded fish-profit foods, the
// burn-variant foods, the never-burn food, and the two seed-covered pairs.
const ROWS_UNDER_TEST = [
  'Shrimps', 'Anchovies', 'Sardine', 'Cod', 'Monkfish', 'Manta ray',
  'Cooked meat', 'Cooked chicken', 'Shark', 'Big shark', 'Swordfish'
];

function primeBucket() {
  const rows = BUCKET_FIXTURE.rows.filter((row) => ROWS_UNDER_TEST.includes(row.page_name));
  fetchAllRows.mockImplementation(async (bucket, select, options, onProgress) => {
    if (bucket !== 'recipe') return [];
    if (onProgress) onProgress(rows.length);
    return rows;
  });
  return rows.length;
}

function clearStore() {
  getDatabase().exec('DELETE FROM cooking_foods; DELETE FROM harvest_meta;');
}

beforeEach(async () => {
  clearStore();
  fetchAllRows.mockReset();
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  await methodsSeed.ensureSeeded();
  primeBucket();
  await cookingHarvest.runCookingHarvest();
});

function findRow(body, cookedName) {
  return body.rows.find((row) => row.cooked.name === cookedName);
}

describe('GET /api/calculators/skill/cooking', () => {
  it('reproduces the recorded fish-profit sample row exactly (Cooking level 1, Raw shrimps → Shrimps, profit −250)', async () => {
    // Calculator:Cooking/Fish profit (revision 37291372) renders through its
    // template (revision 36531996): level 1, Raw shrimps 948, Shrimps 698,
    // Profit/Loss −250 — the fixture's recorded instant. The route's
    // arithmetic is the same column: cooked value minus raw value.
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    const shrimps = findRow(res.body, 'Shrimps');
    expect(shrimps).toBeDefined();
    expect(shrimps.level).toBe(1);
    expect(shrimps.raw.price).toBe(948);
    expect(shrimps.cooked.price).toBe(698);
    expect(shrimps.xp_per_action).toEqual({ value: 30, kind: 'wiki-stated' });
    expect(shrimps.profit_per_action.value).toBe(-250);
    // The recorded fixture states the same row; keep the two recordings
    // beside each other so a drift fails here.
    const recorded = FISH_PROFIT.rows.find((row) => row.cooked_name === 'Shrimps');
    expect(recorded).toEqual({ level: 1, raw_name: 'Raw shrimps', raw_value: 948, cooked_name: 'Shrimps', cooked_value: 698, profit: -250 });
    expect(res.body.wiki.calculator_page).toBe('Calculator:Cooking/Fish profit');
    expect(FISH_PROFIT.wiki.revision_id).toBe(37291372);
  });

  it('is red when an input price moves by one coin: the profit is the exact recorded figure', async () => {
    // The exact-equality pins above (948/698 → −250, 707/605 → −102,
    // 485/12 → −473) fail on a one-coin move of either side: each recorded
    // row's profit is cooked minus raw, asserted exactly.
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    for (const name of ['Anchovies', 'Sardine']) {
      const row = findRow(res.body, name);
      const recorded = FISH_PROFIT.rows.find((r) => r.cooked_name === name);
      expect(row.raw.price).toBe(recorded.raw_value);
      expect(row.cooked.price).toBe(recorded.cooked_value);
      expect(row.profit_per_action.value).toBe(recorded.profit);
    }
  });

  it('is red when a burn rate moves by one point: the served stop-burn levels are the recorded ones', async () => {
    // The bucket answer (recorded in cooking-foods.json, the data Module
    // Cooking burn level table renders at revision 37284671) states Cod:
    // range 49, fire 51, Cook-o-matic 46, Monkfish: range 90, fire 92,
    // gauntlets 87/90. One point anywhere fails these exact pins.
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    const cod = findRow(res.body, 'Cod');
    expect(cod.stop_burning.level).toBe(49); // the fixture's noburnlevel
    expect(cod.stop_burning.variant).toBe('range');

    const codFire = (await request(app).get('/api/calculators/skill/cooking').query({ facility: 'fire' }).expect(200));
    expect(findRow(codFire.body, 'Cod').stop_burning.level).toBe(51); // the fixture's fireburn

    const monk = findRow(res.body, 'Monkfish');
    expect(monk.stop_burning.level).toBe(90);
    const monkGaunt = (await request(app).get('/api/calculators/skill/cooking').query({ gauntlets: '1' }).expect(200));
    expect(findRow(monkGaunt.body, 'Monkfish').stop_burning.level).toBe(87); // the fixture's gauntlets
  });

  it('gates the figures on the player\'s level: below the stop-burn level answers nulls with the reason', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/cooking')
      .query({ level: '89' })
      .expect(200);
    const monk = findRow(res.body, 'Monkfish');
    // Monkfish stops burning on a range at 90 (the wiki states no numeric
    // burn chance below it, so no invented expected profit).
    expect(monk.burning_stopped).toBe(false);
    expect(monk.burning_reason).toContain('Cooking 90');
    expect(monk.profit_per_action).toBeNull();
    expect(monk.profit_per_hour).toBeNull();
    expect(monk.xp_per_action).toBeNull();
    expect(monk.stop_burning.level).toBe(90);
    // A level above it answers the row.
    const above = await request(app).get('/api/calculators/skill/cooking').query({ level: '90' }).expect(200);
    const monkAbove = findRow(above.body, 'Monkfish');
    expect(monkAbove.burning_stopped).toBe(true);
    expect(monkAbove.burning_reason).toBeNull();
    expect(monkAbove.profit_per_action.value).toBe(100);
    expect(monkAbove.xp_per_action).toEqual({ value: 150, kind: 'wiki-stated' });
  });

  it('the gauntlets toggle lifts the stop-burn level where the wiki states one', async () => {
    // Monkfish with cooking gauntlets stops burning on a range at 87, so
    // level 88 — burning plain — is burn-free with them.
    const res = await request(app)
      .get('/api/calculators/skill/cooking')
      .query({ level: '88', gauntlets: '1' })
      .expect(200);
    const monk = findRow(res.body, 'Monkfish');
    expect(monk.stop_burning.level).toBe(87);
    expect(monk.stop_burning.variant).toBe('cooking gauntlets');
    expect(monk.burning_stopped).toBe(true);
    expect(monk.profit_per_action.value).toBe(100);
    // On a fire the gauntlets' stated level is 90.
    const fire = await request(app)
      .get('/api/calculators/skill/cooking')
      .query({ level: '91', gauntlets: '1', facility: 'fire' })
      .expect(200);
    expect(findRow(fire.body, 'Monkfish').stop_burning.level).toBe(90);
    expect(findRow(fire.body, 'Monkfish').burning_stopped).toBe(true);
    // Where the wiki states no gauntlets level for the food, the gauntlets
    // change nothing: the plain level governs (Cooked meat states none).
    const meat = findRow(res.body, 'Cooked meat');
    expect(meat.stop_burning.variant).toBe('range');
    expect(meat.stop_burning.level).toBe(34);
    expect(meat.burning_stopped).toBe(true); // level 88 ≥ 34
  });

  it('a food that never stops burning on the variant answers nulls at any level', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/cooking')
      .query({ level: '99' })
      .expect(200);
    const manta = findRow(res.body, 'Manta ray');
    expect(manta.stop_burning.never_burns).toBe(true);
    expect(manta.stop_burning.level).toBeNull();
    expect(manta.burning_stopped).toBe(false);
    expect(manta.burning_reason).toContain('never stops burning');
    expect(manta.profit_per_action).toBeNull();
    expect(manta.xp_per_action).toBeNull();
    // The figures return once the level gate is left off (the wiki
    // calculator's own no-burn assumption, labelled in assumptions).
    const ungated = await request(app).get('/api/calculators/skill/cooking').expect(200);
    const mantaUngated = findRow(ungated.body, 'Manta ray');
    expect(mantaUngated.burning_stopped).toBeNull();
    expect(mantaUngated.profit_per_action.value).toBe(300);
  });

  it('the Cook-o-matic toggle uses the wiki\'s stated level where it has one', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/cooking')
      .query({ cook_o_matic: '1', level: '47' })
      .expect(200);
    const cod = findRow(res.body, 'Cod');
    // The recorded cookmatic level for Cod is 46.
    expect(cod.stop_burning.level).toBe(46);
    expect(cod.stop_burning.variant).toBe('Cook-o-matic 25');
    expect(cod.burning_stopped).toBe(true);
    // Where the machine's level is unknown ("Unknown" in the bucket), the
    // plain level governs and the machine's reduction is not applied.
    const meat = findRow(res.body, 'Cooked meat');
    expect(meat.stop_burning.variant).toBe('range');
    expect(meat.stop_burning.level).toBe(34);
  });

  it("the toque multiplier is the fish-profit calculator's 5% on the cooked value", async () => {
    const res = await request(app)
      .get('/api/calculators/skill/cooking')
      .query({ toque: '1' })
      .expect(200);
    const shrimps = findRow(res.body, 'Shrimps');
    // 698 × 1.05 − 948 (Module:Exchange multiplies the price, unrounded).
    expect(shrimps.value_multiplier).toBe(1.05);
    // 698 × 1.05 − 948, rounded to the served two decimals.
    expect(shrimps.profit_per_action.value).toBeCloseTo(698 * 1.05 - 948, 10);
  });

  it('defaults actions per hour from the wiki ticks and honours the override', async () => {
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    const cod = findRow(res.body, 'Cod');
    // Cod cooks in 4 stated ticks: 3600 / (4 × 0.6 s) = 1500 back-to-back.
    expect(cod.actions_per_hour).toEqual({ value: 1500, kind: 'wiki ticks assumed back-to-back' });
    expect(cod.profit_per_hour.value).toBe(100 * 1500);
    const overridden = await request(app)
      .get('/api/calculators/skill/cooking')
      .query({ actions_per_hour: '1000' })
      .expect(200);
    const codOverridden = findRow(overridden.body, 'Cod');
    expect(codOverridden.actions_per_hour).toEqual({ value: 1000, kind: 'user-entered' });
    expect(codOverridden.profit_per_hour.value).toBe(100 * 1000);
    expect(codOverridden.profit_per_hour.kind).toBe('live-computed (assumed actions per hour)');
  });

  it('ranks priced rows best-first by profit per action, unpriced and burning rows last', async () => {
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    const values = res.body.rows.map((row) => row.profit_per_action);
    const priced = res.body.rows.filter((row) => row.profit_per_action !== null);
    expect(priced.length).toBeGreaterThan(1);
    // Descending among the priced rows.
    for (let i = 1; i < priced.length; i++) {
      expect(priced[i - 1].profit_per_action.value).toBeGreaterThanOrEqual(priced[i].profit_per_action.value);
    }
    // The unpriced rows sit after the priced ones.
    const firstUnpriced = res.body.rows.findIndex((row) => row.profit_per_action === null);
    const lastPriced = priced.length - 1;
    expect(firstUnpriced).toBeGreaterThan(lastPriced);
    expect(values).toBeDefined();
  });

  it('an unknown price answers prices_known:false and nulls every dependent figure, never 0', async () => {
    // A cooked food the catalogue cannot price: a 0 price is the catalogue's
    // own "no price" encoding, and with no store value either there is no
    // priced answer anywhere.
    const catalog = CATALOGUE.map((item) => (
      item.name === 'Cod' ? { ...item, price: 0, value: null } : item
    ));
    weirdgloop.getItemMapping.mockResolvedValue(catalog);
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    const cod = findRow(res.body, 'Cod');
    expect(cod.prices_known).toBe(false);
    expect(cod.cooked.price).toBeNull();
    expect(cod.unpriced_reason).toBe('cooked food price unknown');
    expect(cod.profit_per_action).toBeNull();
    expect(cod.profit_per_hour).toBeNull();
    // The priced rows still answer.
    expect(findRow(res.body, 'Shrimps').profit_per_action.value).toBe(-250);
    expect(res.body.prices_known).toBe(false);
  });

  it('lists the seed-covered pairs as covered by Methods instead of pricing them again', async () => {
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    const covered = res.body.in_methods.map((row) => row.cooked_name).sort();
    // The curated seed methods' own rows: cooking swordfish and cooking
    // sharks (seed-methods.json), plus the bucket's big-shark and
    // big-swordfish rows that cook into the same cooked items.
    expect(covered).toEqual(['Shark', 'Shark', 'Swordfish', 'Swordfish']);
    for (const row of res.body.in_methods) {
      expect(row.covered_by).toContain('Methods');
    }
    // And no served row duplicates them.
    for (const row of res.body.rows) {
      expect(['Swordfish', 'Shark']).not.toContain(row.cooked.name);
    }
  });

  it('serves assumptions and not_covered, with the store-empty note when nothing is harvested yet', async () => {
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    expect(Array.isArray(res.body.assumptions)).toBe(true);
    expect(res.body.assumptions.length).toBeGreaterThan(3);
    const assumptions = res.body.assumptions.join(' ');
    expect(assumptions).toContain('Grand Exchange');
    expect(assumptions).toContain('No food is burned');
    expect(Array.isArray(res.body.not_covered)).toBe(true);
    const notCovered = res.body.not_covered.join(' ');
    expect(notCovered).toContain('no numeric burn chance');
    expect(notCovered).toContain('sale tax');
    expect(notCovered).toContain('Methods');

    const empty = await request(app).get('/api/calculators/skill/cooking').expect(200);
    getDatabase().exec('DELETE FROM cooking_foods');
    const afterClear = await request(app).get('/api/calculators/skill/cooking').expect(200);
    expect(afterClear.body.rows).toEqual([]);
    expect(afterClear.body.count).toBe(0);
    expect(afterClear.body.prices_known).toBe(false);
    expect(afterClear.body.note).toContain('run the harvest first');
    expect(afterClear.body.assumptions).toEqual(empty.body.assumptions);
    expect(afterClear.body.not_covered).toEqual(empty.body.not_covered);
  });

  it('carries the wiki attribution block with the cited pages', async () => {
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    expect(res.body.wiki.page).toBe('Cooking/Burn level');
    expect(res.body.wiki.url).toContain('Cooking');
    expect(res.body.wiki.module).toBe('Module:Cooking burn level table');
    expect(res.body.wiki.calculator_page).toBe('Calculator:Cooking/Fish profit');
    expect(res.body.wiki.accessed).toBe('2026-12-29');
  });

  it('rejects malformed parameters with 400', async () => {
    await request(app).get('/api/calculators/skill/cooking').query({ level: '0' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ level: 'abc' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ level: '121' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ facility: 'mud' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ gauntlets: 'maybe' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ cook_o_matic: 'x' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ toque: '2' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ actions_per_hour: '0' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ actions_per_hour: '-5' }).expect(400);
    await request(app).get('/api/calculators/skill/cooking').query({ actions_per_hour: 'abc' }).expect(400);
  });

  it('the wiki-stated levels and XP ride beside the live figures', async () => {
    const res = await request(app).get('/api/calculators/skill/cooking').expect(200);
    const cod = findRow(res.body, 'Cod');
    // The recipe bucket's stated pair for Cod (cooking-foods.json).
    expect(cod.level).toBe(18);
    expect(cod.xp_per_action).toEqual({ value: 75, kind: 'wiki-stated' });
    // Prices ride their own kinds and ages (the catalogue snapshot here).
    expect(cod.cooked.kind).toBe('dump');
    expect(cod.cooked.fetched_at).toBe('2026-12-18T00:00:00.000Z');
    expect(typeof cod.cooked.age_seconds).toBe('number');
    // Each profit ages by the stalest priced input that entered it.
    expect(cod.profit_per_action.fetched_at).toBe('2026-12-18T00:00:00.000Z');
    expect(typeof cod.profit_per_action.age_seconds).toBe('number');
  });
});
