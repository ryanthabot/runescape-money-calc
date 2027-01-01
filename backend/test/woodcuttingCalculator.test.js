const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The Woodcutting money-maker (GET /api/calculators/skill/woodcutting) is
// pinned to the wiki calculator it transcribes: the recorded fixture
// (fixtures/woodcutting-calculator.json) holds Calculator:Woodcutting/Chance
// with its backing module and data modules at their recorded revisions, and
// the calculator's own rendered default table (level 99, the Bronze hatchet,
// no boosts) as sample rows. The suite primes the catalogue with the fixture's
// recorded prices — the per-log prices the wiki's own GEPrices module
// answered the rendered GP/hr cells at the record instant — and pins the
// route's arithmetic to the wiki's own numbers; changing any recorded price
// by one coin moves the profit and the pin goes red.

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const weirdgloop = require('../src/services/weirdgloop');
const woodcuttingProfit = require('../src/services/woodcuttingProfit');
const FIXTURE = require('./fixtures/woodcutting-calculator.json');
const DATA = require('../src/data/woodcutting-calculator.json');

const round2 = (value) => Math.round(value * 100) / 100;

// A catalogue that prices exactly the fixture's recorded names (plus any
// extra names a test passes). The mock's /latest answers no log item, so
// every figure prices from the catalogue snapshot, kind 'dump'.
function catalogueFromFixture(extra = [], overrides = {}) {
  const items = Object.entries(FIXTURE.prices_at_record_time).map(([name, price], i) => ({
    id: 50000 + i,
    name,
    examine: 'A woodcutting log.',
    members: false,
    icon: null,
    highalch: 0,
    lowalch: 0,
    limit: null,
    value: price,
    price,
    volume: null
  }));
  const seen = new Set(items.map((item) => item.name));
  for (const item of extra) {
    if (!seen.has(item.name)) items.push(item);
  }
  return items.map((item) => (overrides[item.name] ? { ...item, ...overrides[item.name] } : item));
}

function primeCatalogue(items) {
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(items);
}

beforeEach(() => {
  primeCatalogue(catalogueFromFixture());
});

// The wiki's own display rounding, reproduced offline from the recorded
// module: the Chance column is round(x * 100, 1) (one decimal, half-up), the
// Logs/hr and GP/hr columns are fnum(x, 0) (floor(x + 0.5)), and the XP/hr
// column is round(x, 0, true) — Module:Round's r < 1 branch, which floors.
const wikiChancePercent = (value) => Math.floor(value * 100 * 10 + 0.5) / 10;
const wikiHalfUp = (value) => Math.floor(value + 0.5);
const wikiFloored = (value) => Math.floor(value);

// The recorded formula's exact answer for a tree at the render's inputs
// (level 99, the Bronze hatchet, no boosts), so a pin's expected value is
// derived in the open rather than copied.
function renderedChance(tree) {
  const { low, high } = woodcuttingProfit.woodcuttingLowHigh(tree.chance, 100, tree.ratio);
  return Math.min(
    woodcuttingProfit.statRoll(low, high, 99, woodcuttingProfit.WOODCUTTING_MULT),
    1
  );
}

function findRow(rows, treeName) {
  return rows.find((row) => row.tree === treeName);
}

function seedProfile(name, woodcuttingLevel) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  run(
    `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
     VALUES (?, 'Woodcutting', ?, 0, 0)`,
    [name, woodcuttingLevel]
  );
}

describe('the recorded fixture reproduces the wiki calculator (revision 37206536)', () => {
  it('carries the cited pages and revisions in the route\'s wiki block', async () => {
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    expect(res.body.wiki.pages.map((page) => page.page)).toEqual(
      FIXTURE.source.pages.filter((page) => !page.cited_for).map((page) => page.page)
    );
    for (const page of res.body.wiki.pages) {
      const recorded = FIXTURE.source.pages.find((entry) => entry.page === page.page);
      expect(recorded).toBeDefined();
      expect(page.revision_id).toBe(recorded.revision_id);
      expect(page.revision_timestamp).toBe(recorded.revision_timestamp);
      expect(page.accessed).toBe(FIXTURE.source.accessed);
    }
  });

  it('reproduces the wiki\'s first row (Tree) at the recorded prices', async () => {
    const rendered = FIXTURE.sample_rows[0].rendered;
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const row = findRow(res.body.rows, 'Tree');
    expect(row).toBeDefined();

    // The row's shape: the log sold, no purchased inputs (the tree is free).
    expect(row.output.name).toBe('Logs');
    expect(row.output.price).toMatchObject({
      value: 937,
      kind: 'dump',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    expect(row.inputs).toEqual([]);

    // The calculator's own columns, reproduced offline: the Chance column
    // (one decimal, half-up), Logs/hr and GP/hr (half-up), XP/hr (floored).
    const chance = renderedChance(DATA.trees.find((tree) => tree.name === 'Tree'));
    expect(row.success_chance.value).toBe(chance);
    expect(wikiChancePercent(row.success_chance.value)).toBe(rendered.chance_percent);
    expect(wikiHalfUp(row.logs_per_hour.value)).toBe(rendered.logs_per_hour);
    expect(wikiFloored(row.xp_per_hour.value)).toBe(rendered.xp_per_hour);
    expect(wikiHalfUp(row.profit_per_hour.value)).toBe(rendered.gp_per_hour);

    // One action is one chop attempt: the chance-weighted figures — red when
    // any recorded price moves by one coin.
    expect(row.profit_per_action.value).toBe(round2(chance * 937));
    expect(row.profit_per_hour.value).toBe(round2(renderedChance(DATA.trees[0]) * 1500 * 937));
    expect(row.xp_per_action).toMatchObject({
      value: round2(chance * 25),
      base_xp: 25,
      kind: 'live-computed (chance-weighted wiki-stated XP)'
    });
    expect(row.level).toBe(1);
  });

  it('reproduces the Hollow tree row (the Bark output) at the recorded prices', async () => {
    const rendered = FIXTURE.sample_rows[1].rendered;
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const row = findRow(res.body.rows, 'Hollow tree');
    expect(row.output.name).toBe('Bark');
    expect(row.output.price.value).toBe(4385);
    expect(wikiChancePercent(row.success_chance.value)).toBe(rendered.chance_percent);
    expect(wikiHalfUp(row.logs_per_hour.value)).toBe(rendered.logs_per_hour);
    expect(wikiFloored(row.xp_per_hour.value)).toBe(rendered.xp_per_hour);
    expect(wikiHalfUp(row.profit_per_hour.value)).toBe(rendered.gp_per_hour);
  });

  it('reproduces the Elder tree row at the recorded prices', async () => {
    const rendered = FIXTURE.sample_rows[2].rendered;
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const row = findRow(res.body.rows, 'Elder tree');
    expect(row.output.price.value).toBe(5989);
    expect(wikiChancePercent(row.success_chance.value)).toBe(rendered.chance_percent);
    expect(wikiHalfUp(row.logs_per_hour.value)).toBe(rendered.logs_per_hour);
    expect(wikiFloored(row.xp_per_hour.value)).toBe(rendered.xp_per_hour);
    expect(wikiHalfUp(row.profit_per_hour.value)).toBe(rendered.gp_per_hour);
  });

  it('answers the Blisterwood row unpriced: the wiki\'s own 0 GP/hr is its no-price encoding, never a figure', async () => {
    const rendered = FIXTURE.sample_rows[3].rendered;
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const row = findRow(res.body.rows, 'Blisterwood Tree');
    // The chance-based columns still compute, and reproduce the recorded
    // render.
    expect(wikiChancePercent(row.success_chance.value)).toBe(rendered.chance_percent);
    expect(wikiHalfUp(row.logs_per_hour.value)).toBe(rendered.logs_per_hour);
    expect(wikiFloored(row.xp_per_hour.value)).toBe(rendered.xp_per_hour);
    // The wiki's rendered GP/hr of 0 is its own no-price encoding: the route
    // answers the honest unknown instead — null figures, never 0.
    expect(rendered.gp_per_hour).toBe(0);
    expect(row.output.price).toMatchObject({ value: null, kind: 'unknown', fetched_at: null });
    expect(row.profit_per_action.value).toBeNull();
    expect(row.profit_per_action.fetched_at).toBeNull();
    expect(row.profit_per_hour.value).toBeNull();
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('output price unknown');
  });

  it('is red when an input price changes by one coin: the profit moves off the recorded figure', async () => {
    const baseline = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const baselineRow = findRow(baseline.body.rows, 'Tree');
    const chance = renderedChance(DATA.trees.find((tree) => tree.name === 'Tree'));
    expect(baselineRow.profit_per_action.value).toBe(round2(chance * 937));
    expect(wikiHalfUp(baselineRow.profit_per_hour.value)).toBe(
      FIXTURE.sample_rows[0].rendered.gp_per_hour
    );

    primeCatalogue(catalogueFromFixture([], { Logs: { price: 938, value: 938 } }));
    const moved = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const movedRow = findRow(moved.body.rows, 'Tree');
    expect(movedRow.profit_per_action.value).toBe(round2(chance * 938));
    expect(movedRow.profit_per_action.value).not.toBe(baselineRow.profit_per_action.value);
    expect(wikiHalfUp(movedRow.profit_per_hour.value)).not.toBe(
      FIXTURE.sample_rows[0].rendered.gp_per_hour
    );
  });

  it('transcribes the sample rows exactly as the fixture records them (no transcription drift)', () => {
    for (const sample of FIXTURE.sample_rows) {
      const tree = DATA.trees.find((entry) => entry.name === sample.tree);
      expect(tree).toBeDefined();
      expect(tree.logs).toBe(sample.logs);
      expect(tree.level).toBe(sample.level);
      expect(tree.xp).toBe(sample.xp);
      expect(tree.chance).toBe(sample.chance);
      expect(tree.ratio).toBe(sample.ratio);
    }
    // Every page the fixture cites is in the data file's source list with the
    // same revision (the two recordings agree).
    for (const page of FIXTURE.source.pages) {
      const transcribed = DATA.source.pages.find((entry) => entry.page === page.page);
      expect(transcribed).toBeDefined();
      expect(transcribed.page_id).toBe(page.page_id);
      expect(transcribed.revision_id).toBe(page.revision_id);
      expect(transcribed.revision_timestamp).toBe(page.revision_timestamp);
    }
  });
});

describe('the boost toggles the wiki states an effect for', () => {
  it('serves the calculator\'s own default state: Bronze, no boosts, no boost assumptions', async () => {
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    expect(res.body.hatchet).toMatchObject({ short: 'bronze', label: 'Bronze', power: 100 });
    expect(res.body.outfit).toBe('none');
    expect(res.body.beaver).toBe(false);
    expect(res.body.crystallise).toBe('none');
    expect(res.body.level).toBe(99);
    expect(res.body.actions_per_hour).toBe(1500);
    expect(res.body.boost_effects).toEqual([]);
    expect(res.body.assumptions.some((line) => line.includes('outfit=sentinel'))).toBe(false);
    expect(res.body.assumptions.some((line) => line.includes('beaver=true'))).toBe(false);
    expect(res.body.assumptions.some((line) => line.includes('crystallise='))).toBe(false);
    expect(res.body.not_covered).toEqual(woodcuttingProfit.NOT_COVERED);
  });

  it('applies the chosen hatchet\'s power through the recorded formula (the Crystal hatchet caps the Oak row at 100%)', async () => {
    // Oak at the Crystal hatchet (power 910), level 99:
    //   low  = 320000 + floor(160000 * 810 / 100) = 1616000
    //   high = floor(1616000 * 31250 / 10000)     = 5050000
    //   roll = (floor(5050000 * 98 / 98) + 1) / (256 * 10000) = 1.97... -> capped at 1.
    const res = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ hatchet: 'crystal' })
      .expect(200);
    expect(res.body.hatchet).toMatchObject({ short: 'crystal', label: 'Crystal', power: 910 });
    const oak = findRow(res.body.rows, 'Oak');
    expect(oak.success_chance.value).toBe(1);
    expect(oak.logs_per_hour.value).toBe(1500);
    expect(oak.profit_per_hour.value).toBe(round2(1500 * 1040));

    // An unknown hatchet is a 400, not the module's silent fallback.
    await request(app).get('/api/calculators/skill/woodcutting').query({ hatchet: 'gold' }).expect(400);
  });

  it('applies the proficiency hatchets\' +20 from level 106 through the recorded formula', async () => {
    // Elder tree (chance 2.5), Primal hatchet:
    //   at level 106 the proficiency bonus joins: power 1265 + 20 = 1285 ->
    //     low = 25000 + floor(12500 * 1185 / 100) = 173125
    //     high = floor(173125 * 31250 / 10000) = 541015
    //     roll = (floor(173125 * (-7) / 98) + floor(541015 * 105 / 98) + 1) / 2560000
    //          = (-12367 + 579658 + 1) / 2560000
    //   at level 105 the bonus has not joined: power 1265 ->
    //     low = 25000 + floor(12500 * 1165 / 100) = 170625
    //     high = floor(170625 * 31250 / 10000) = 533203
    //     roll = (-12188 + 567589 + 1) / 2560000
    expect(Number.isFinite(woodcuttingProfit.data.hatchets.find((h) => h.short === 'primal').proficiency.level)).toBe(true);
    const at106 = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ hatchet: 'primal', level: '106' })
      .expect(200);
    const elder106 = findRow(at106.body.rows, 'Elder tree');
    expect(elder106.success_chance.value).toBe((-12367 + 579658 + 1) / 2560000);

    const at105 = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ hatchet: 'primal', level: '105' })
      .expect(200);
    const elder105 = findRow(at105.body.rows, 'Elder tree');
    expect(elder105.success_chance.value).toBe((-12188 + 567589 + 1) / 2560000);
    expect(elder105.success_chance.value).not.toBe(elder106.success_chance.value);
  });

  it("applies the Nature's sentinel outfit's stated high-roll multiplier (floored, the module's own application)", async () => {
    // Oak at the defaults (Bronze, level 99): low 320000, high 1000000;
    // the outfit floors the high roll before the interpolation:
    //   sentinel:          floor(1000000 * 1.05) -> (1050000 + 1) / 2560000
    //   nature's sentinel: floor(1000000 * 1.07) -> (1070000 + 1) / 2560000
    const plain = await request(app).get('/api/calculators/skill/woodcutting').query({ hatchet: 'bronze' }).expect(200);
    const plainOak = findRow(plain.body.rows, 'Oak');
    expect(plainOak.success_chance.value).toBe((1000000 + 1) / 2560000);

    const sentinel = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ outfit: 'sentinel' })
      .expect(200);
    const sentinelOak = findRow(sentinel.body.rows, 'Oak');
    expect(sentinelOak.success_chance.value).toBe((1050000 + 1) / 2560000);
    expect(sentinel.body.boost_effects).toEqual([
      { boost: 'outfit', choice: 'sentinel', multiplier: 1.05, kind: 'wiki-stated' }
    ]);
    expect(sentinel.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('outfit=sentinel|natures_sentinel')])
    );

    const elite = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ outfit: 'natures_sentinel' })
      .expect(200);
    const eliteOak = findRow(elite.body.rows, 'Oak');
    expect(eliteOak.success_chance.value).toBe((1070000 + 1) / 2560000);
    expect(elite.body.boost_effects[0]).toMatchObject({ choice: 'natures_sentinel', multiplier: 1.07 });
  });

  it("applies the beaver's additive chance bonus, the module's own formula", async () => {
    // Oak at the defaults: low 320000, high 1000000 -> the beaver's bonus is
    // floor(2 * floor(10 * (1000000 - 320000) / 98) / 10) = 13877, added to
    // both rolls: (floor(1013877 * 98 / 98) + 1) / 2560000.
    const res = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ beaver: 'true' })
      .expect(200);
    const oak = findRow(res.body.rows, 'Oak');
    expect(oak.success_chance.value).toBe((1013877 + 1) / 2560000);
    expect(res.body.boost_effects).toEqual([
      { boost: 'beaver', kind: 'wiki-stated (the module\'s additive formula)' }
    ]);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining("beaver=true applies the calculator's own beaver formula")])
    );
  });

  it('applies the crystallise XP multiplier to the trees it reaches, and nothing else', async () => {
    const plain = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const plainOak = findRow(plain.body.rows, 'Oak');

    const res = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ crystallise: 'crystallise' })
      .expect(200);
    expect(res.body.crystallise).toBe('crystallise');
    expect(res.body.boost_effects).toEqual([
      { boost: 'crystallise', choice: 'crystallise', multiplier: 1.2, kind: 'wiki-stated' }
    ]);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('crystallise=crystallise|crystallise_and_light_form')])
    );

    // Oak's XP moves by the stated 1.2; the profit figures are unchanged —
    // the recorded module changes XP only.
    const oak = findRow(res.body.rows, 'Oak');
    expect(oak.xp_per_action.base_xp).toBe(37.5);
    expect(oak.xp_per_action.value).toBe(round2(plainOak.success_chance.value * 37.5 * 1.2));
    expect(oak.xp_per_hour.value).toBe(round2(plainOak.success_chance.value * 1500 * 37.5 * 1.2));
    expect(oak.profit_per_hour.value).toBe(plainOak.profit_per_hour.value);
    expect(oak.profit_per_action.value).toBe(plainOak.profit_per_action.value);
    expect(oak.crystallised).toBe(true);

    // Light Form is the stated 1.4.
    const light = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ crystallise: 'crystallise_and_light_form' })
      .expect(200);
    const lightOak = findRow(light.body.rows, 'Oak');
    expect(lightOak.xp_per_action.value).toBe(round2(plainOak.success_chance.value * 37.5 * 1.4));

    // A tree Crystallise cannot reach (Blisterwood) keeps its XP.
    const blisterPlain = findRow(plain.body.rows, 'Blisterwood Tree');
    const blister = findRow(res.body.rows, 'Blisterwood Tree');
    expect(blister.crystallisable).toBe(false);
    expect(blister.crystallised).toBe(false);
    expect(blister.xp_per_hour.value).toBe(blisterPlain.xp_per_hour.value);
  });
});

describe('GET /api/calculators/skill/woodcutting', () => {
  it('serves every transcribed row minus Methods\' own outputs, ranked by profit per hour', async () => {
    // The loader is the whole served set: every log-yielding tree the level
    // input can reach. At level 110 the Eternal magic tree joins too.
    const res = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ level: '110' })
      .expect(200);
    expect(res.body.count).toBe(woodcuttingProfit.listRows().length);
    expect(res.body.ranked_by).toBe('profit_per_hour');

    // Priced rows before unpriced ones; best profit per hour first among
    // priced.
    const firstUnpriced = res.body.rows.findIndex((row) => !row.prices_known);
    const lastPriced = res.body.rows
      .map((row, i) => (row.prices_known ? i : -1))
      .filter((i) => i >= 0)
      .pop();
    if (firstUnpriced !== -1) expect(lastPriced).toBeLessThan(firstUnpriced);
    const keys = res.body.rows.filter((row) => row.prices_known).map((row) => row.profit_per_hour.value);
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i - 1]).toBeGreaterThanOrEqual(keys[i]);
    }

    // The unpriced rows are exactly the trees the recorded prices do not
    // cover: the trees the wiki's own render priced 0 at the record instant
    // (its no-price encoding — the wiki's price module had no entry for
    // them), plus the Eternal magic tree, which the calculator's default
    // level-99 render never showed and whose record instant price the
    // fixture therefore does not carry. The route prices them all as the
    // honest unknown.
    expect(res.body.prices_known).toBe(false);
    expect(res.body.rows.filter((row) => !row.prices_known).map((row) => row.tree).sort()).toEqual([
      'Bamboo (tree)',
      'Blisterwood Tree',
      'Bloodwood tree',
      'Branching crystal',
      'Eternal magic tree',
      'Golden Bamboo (tree)',
      'Jade root (curly)',
      'Jade root (straight)',
      'Jungle vines',
      'Tree (Big Game Hunter)'
    ]);
  });

  it('never serves the row Methods already prices, and keeps it in the transcription', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ level: '110' })
      .expect(200);
    const servedOutputs = res.body.rows.map((row) => row.output.name);
    expect(servedOutputs).not.toContain('Magic logs');

    // The loader never carries it either, while the transcription still
    // mirrors the wiki table's rows (the filter is the app's own complement
    // rule, not an omission).
    const loaderOutputs = woodcuttingProfit
      .listRows()
      .flatMap((row) => row.outputs.map((output) => output.name));
    expect(loaderOutputs).not.toContain('Magic logs');
    const dataOutputs = woodcuttingProfit.trees().map((tree) => tree.logs).filter(Boolean);
    expect(dataOutputs).toContain('Magic logs');
  });

  it('filters the rows by the level input like the calculator does (the default is its own 99)', async () => {
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    expect(res.body.level).toBe(99);
    expect(findRow(res.body.rows, 'Eternal magic tree')).toBeUndefined();

    const at100 = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ level: '100' })
      .expect(200);
    expect(findRow(at100.body.rows, 'Eternal magic tree')).toBeDefined();
    expect(at100.body.count).toBe(woodcuttingProfit.listRows().length);

    const at1 = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ level: '1' })
      .expect(200);
    expect(at1.body.rows.map((row) => row.tree).sort()).toEqual([
      'Achey Tree',
      'Jungle vines',
      'Tree',
      'Tree (Big Game Hunter)'
    ]);

    // Outside the calculator's own 1-110 range is a 400.
    await request(app).get('/api/calculators/skill/woodcutting').query({ level: '0' }).expect(400);
    await request(app).get('/api/calculators/skill/woodcutting').query({ level: '111' }).expect(400);
    await request(app).get('/api/calculators/skill/woodcutting').query({ level: 'abc' }).expect(400);
  });

  it('prices a row from the catalogue snapshot with kind and age (no /latest needed)', async () => {
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const row = findRow(res.body.rows, 'Tree');
    expect(row.output.price).toMatchObject({
      value: 937,
      kind: 'dump',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    // The profit ages by the stalest instant among the priced inputs that
    // entered it — here the catalogue snapshot's own instant.
    expect(row.profit_per_hour).toMatchObject({
      value: round2(renderedChance(DATA.trees[0]) * 1500 * 937),
      kind: 'live-computed',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    expect(row.profit_per_action).toMatchObject({
      value: round2(renderedChance(DATA.trees[0]) * 937),
      kind: 'live-computed (chance-weighted log sale)',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
  });

  it('answers nulls with prices_known:false, naming the unknown price, never 0', async () => {
    // Drop Oak logs from the catalogue: the Oak row's priced figures are
    // null and the row ranks last; the others stay priced.
    primeCatalogue(catalogueFromFixture().filter((item) => item.name !== 'Oak logs'));
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const row = findRow(res.body.rows, 'Oak');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('output price unknown');
    expect(row.output.price.value).toBeNull();
    expect(row.output.price.kind).toBe('unknown');
    expect(row.profit_per_action.value).toBeNull();
    expect(row.profit_per_hour.value).toBeNull();
    // The chance-based columns still compute.
    expect(row.success_chance.value).toBeGreaterThan(0);
    expect(row.logs_per_hour.value).toBeGreaterThan(0);
    expect(res.body.prices_known).toBe(false);
    // Unpriced rows rank last.
    expect(res.body.rows[res.body.rows.length - 1].prices_known).toBe(false);
  });

  it('prices a catalogue 0 as the no-price encoding, never a free log', async () => {
    primeCatalogue(catalogueFromFixture([], { 'Elder logs': { price: 0, value: 0 } }));
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    const row = findRow(res.body.rows, 'Elder tree');
    expect(row.output.price.value).toBeNull();
    expect(row.prices_known).toBe(false);
    expect(row.profit_per_hour.value).toBeNull();
  });

  it('states the per-hour figures at the calculator\'s own rate, and ?actions_per_hour= replaces it', async () => {
    const chance = renderedChance(DATA.trees[0]);
    const without = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    expect(without.body.actions_per_hour).toBe(1500);
    const row = findRow(without.body.rows, 'Tree');
    expect(row.logs_per_hour.value).toBe(round2(1500 * chance));
    expect(without.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining("The calculator's own rate")])
    );

    const withRate = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ actions_per_hour: '1000' })
      .expect(200);
    expect(withRate.body.actions_per_hour).toBe(1000);
    const rateRow = findRow(withRate.body.rows, 'Tree');
    expect(rateRow.logs_per_hour.value).toBe(round2(1000 * chance));
    expect(rateRow.profit_per_hour.value).toBe(round2(1000 * chance * 937));
    expect(rateRow.profit_per_action.value).toBe(row.profit_per_action.value);

    for (const junk of ['abc', '0', '-1', '1000001']) {
      await request(app)
        .get('/api/calculators/skill/woodcutting')
        .query({ actions_per_hour: junk })
        .expect(400);
    }
  });

  it('validates every parameter (400 on junk)', async () => {
    const bad = [
      { hatchet: 'gold' },
      { hatchet: '' },
      { outfit: 'lumberjack' },
      { outfit: '' },
      { beaver: 'yes' },
      { beaver: '2' },
      { crystallise: 'light_form' },
      { crystallise: '' },
      { level: 'abc' },
      { level: '0' },
      { level: '111' },
      { actions_per_hour: 'abc' },
      { actions_per_hour: '0' },
      { actions_per_hour: '-1' },
      { actions_per_hour: '1000001' }
    ];
    for (const query of bad) {
      const res = await request(app)
        .get('/api/calculators/skill/woodcutting')
        .query(query)
        .expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('serves assumptions and not_covered, pinned to the module\'s lists', async () => {
    const res = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining('chop attempt'),
        expect.stringContaining('actions_per_hour'),
        expect.stringContaining('Grand Exchange sale tax')
      ])
    );
    expect(res.body.assumptions).toContain('The Grand Exchange sale tax is not subtracted.');
    expect(res.body.not_covered).toEqual(woodcuttingProfit.NOT_COVERED);
    const text = res.body.not_covered.join(' ');
    expect(text).toContain('Calculator:Woodcutting/Special logs');
    expect(text).toContain('missingtitle');
    expect(text).toContain('sawmill');
    expect(text).toContain('Fletching');
    expect(text).toContain('Ivy');
    expect(text).toContain('Magic tree');
    expect(text).toContain('Honed');
    expect(text).toContain('felling trees');
    expect(text).toContain('crystallised tree yields no logs');
    expect(text).toContain('never 0');
  });

  it('verdicts rows from the profile and filters can_do=1', async () => {
    // No profile: no verdict fields anywhere.
    const plain = await request(app).get('/api/calculators/skill/woodcutting').expect(200);
    expect(plain.body.rows.every((row) => row.can_do === undefined)).toBe(true);

    // A Woodcutting 50 character: the low trees stay can-do, the Yew tree
    // (level 70) does not.
    seedProfile('chopper', 50);
    const verdicted = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ profile: 'chopper' })
      .expect(200);
    const tree = findRow(verdicted.body.rows, 'Tree');
    expect(tree.can_do).toBe(true);
    const yew = findRow(verdicted.body.rows, 'Yew');
    expect(yew.can_do).toBe(false);
    expect(yew.missing_requirements).toEqual([
      expect.objectContaining({ type: 'skill', label: 'Woodcutting 70' })
    ]);
    expect(verdicted.body.profile).toEqual({ name: 'chopper' });

    // can_do=1 keeps only what the character can chop.
    const canDo = await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ profile: 'chopper', can_do: '1' })
      .expect(200);
    expect(canDo.body.rows.every((row) => row.can_do)).toBe(true);
    expect(canDo.body.count).toBe(canDo.body.rows.length);
    expect(findRow(canDo.body.rows, 'Yew')).toBeUndefined();

    // An unknown profile answers 404 before the catalogue is read.
    weirdgloop.getItemMapping.mockClear();
    await request(app)
      .get('/api/calculators/skill/woodcutting')
      .query({ profile: 'nobody' })
      .expect(404);
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  it('starts no harvest or sync, only the cached pricing path', async () => {
    weirdgloop.getItemMapping.mockClear();
    weirdgloop.getLatestPrices.mockClear();
    weirdgloop.getLatestTimestamps.mockClear();

    await request(app).get('/api/calculators/skill/woodcutting').expect(200);

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestTimestamps).toHaveBeenCalledTimes(1);
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloop.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/skill/woodcutting').expect(502);
  });
});

describe('woodcuttingProfit.listRows (the structural no-duplicate loader)', () => {
  it('exposes every served row in the shared shape', () => {
    const rows = woodcuttingProfit.listRows();
    // Every log-yielding tree but Methods': 28 transcribed trees, 3 without
    // a logs item, 1 Methods' own.
    expect(rows.length).toBe(24);
    for (const row of rows) {
      expect(row.calculator).toBe('woodcutting');
      expect(typeof row.label).toBe('string');
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.wiki_page).toBe('Calculator:Woodcutting/Chance');
      expect(row.skill).toBe('Woodcutting');
      expect(row.outputs).toHaveLength(1);
      expect(typeof row.outputs[0].name).toBe('string');
    }
    // The labels distinguish every served row: one label per tree, so a
    // failure message names exactly one row.
    const labels = rows.map((row) => row.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('never repeats a money-maker Methods prices: the seed output stays absent', () => {
    // The built-in seeds' Woodcutting output (data/seed-methods.json): the
    // calculator row that would share the output item + skill pair is
    // dropped from the served list, so calculatorsNoMethodDuplicates.test.js
    // passes.
    const labels = woodcuttingProfit.listRows().map((row) => row.label);
    expect(labels).not.toContain('Magic tree');
    const loaderOutputs = woodcuttingProfit
      .listRows()
      .flatMap((row) => row.outputs.map((output) => output.name));
    expect(loaderOutputs).not.toContain('Magic logs');
    // And the transcription still mirrors the wiki table's rows, so a
    // re-transcription cannot silently drop the wiki's own row either.
    const dataOutputs = woodcuttingProfit.trees().map((tree) => tree.logs).filter(Boolean);
    expect(dataOutputs).toContain('Magic logs');
  });
});
