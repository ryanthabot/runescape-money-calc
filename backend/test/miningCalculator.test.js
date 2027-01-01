const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The Mining money-maker (GET /api/calculators/skill/mining) is pinned to the
// wiki calculator it transcribes: the recorded fixture
// (fixtures/mining-calculator.json) holds the calculator's own answers -
// Calculator:Mining/Rate/template (page 733056, revision 29781213) rendered
// through Module:Mining Rate Calculator Module (page 733057, revision
// 37179407) over Module:MS Data (page 733060, revision 37368565) at four
// recorded parameter states, with the record-instant prices and the rendered
// figures of seven sample rows (a plain ore, the Varrock armour's gated
// potency, the stone-spirit toggle on a standard rock and on a concentrated
// deposit, a multi-ore rock, a boosted runite row and an animica row). The
// suite primes the catalogue with the recorded prices and pins the route's
// arithmetic to the calculator's own rendered cells; changing any recorded
// price by one coin moves the profit and the pin goes red.

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const weirdgloop = require('../src/services/weirdgloop');
const miningProfit = require('../src/services/miningProfit');
const FIXTURE = require('./fixtures/mining-calculator.json');
const DATA = require('../src/data/mining-calculator.json');

// A catalogue that prices exactly the fixture's recorded names (plus any
// extra names a test passes). The mock's /latest answers no mining item, so
// every figure prices from the catalogue snapshot, kind 'dump'.
function catalogueFromFixture(extra = [], overrides = {}) {
  const items = Object.entries(FIXTURE.prices_at_record_time).map(([name, price], i) => ({
    id: 80000 + i,
    name,
    examine: 'A mining item.',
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
  weirdgloop.getLatestPrices.mockImplementation(async (ids) => {
    const out = {};
    for (const id of Array.isArray(ids) ? ids : []) {
      if (String(id) in weirdgloop.LATEST_PRICES) out[String(id)] = weirdgloop.LATEST_PRICES[String(id)];
    }
    return out;
  });
  weirdgloop.getLatestTimestamps.mockImplementation((ids) => {
    const out = {};
    for (const id of Array.isArray(ids) ? ids : []) {
      if (String(id) in weirdgloop.LATEST_TIMESTAMPS) out[String(id)] = weirdgloop.LATEST_TIMESTAMPS[String(id)];
    }
    return out;
  });
}

beforeEach(() => {
  primeCatalogue(catalogueFromFixture());
});

function seedProfile(name, miningLevel) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  run(
    `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
     VALUES (?, 'Mining', ?, 0, 0)`,
    [name, miningLevel]
  );
}

function findSampleRow(rows, sample) {
  return rows.find((row) => row.label === sample.label);
}

function parsePercent(text) {
  const m = /^(-?\d+(?:\.\d+)?)%$/.exec(String(text).trim());
  return m ? Number(m[1]) / 100 : null;
}

describe('the recorded fixture reproduces the wiki calculator (the cited revisions)', () => {
  it("carries the cited pages and revisions in the route's wiki block", async () => {
    const res = await request(app).get('/api/calculators/skill/mining').expect(200);
    expect(res.body.wiki.page).toBe('Calculator:Mining/Rate');
    expect(res.body.wiki.accessed).toBe(FIXTURE.source.accessed);
    const cited = res.body.wiki.pages.map((page) => page.page);
    // The transcribed calculator and module pages are cited with their
    // recorded identity; the fixture's further pages are cited for the
    // route's not_covered statements and name no served row.
    for (const page of FIXTURE.source.pages.filter((p) => !p.cited_for)) {
      expect(cited).toContain(page.page);
    }
    const template = res.body.wiki.pages.find((p) => p.page === 'Calculator:Mining/Rate/template');
    expect(template).toMatchObject({
      page_id: 733056,
      revision_id: 29781213,
      revision_timestamp: '2019-09-19T08:50:33Z'
    });
    const modulePage = res.body.wiki.pages.find((p) => p.page === 'Module:Mining Rate Calculator Module');
    expect(modulePage).toMatchObject({
      page_id: 733057,
      revision_id: FIXTURE.source.pages.find((p) => p.page === 'Module:Mining Rate Calculator Module').revision_id
    });
    const dataPage = res.body.wiki.pages.find((p) => p.page === 'Module:MS Data');
    expect(dataPage).toMatchObject({
      page_id: 733060,
      revision_id: FIXTURE.source.pages.find((p) => p.page === 'Module:MS Data').revision_id
    });
  });

  for (const sample of FIXTURE.sample_rows) {
    it(`reproduces the calculator's ${sample.rock} row (${sample.answer}) at the recorded prices`, async () => {
      const rendered = sample.rendered;
      const calculatorRow = sample.calculator_row;
      const res = await request(app)
        .get('/api/calculators/skill/mining')
        .query(sample.query)
        .expect(200);
      const row = findSampleRow(res.body.rows, sample);
      expect(row).toBeDefined();

      // The wiki-stated cells the calculator renders.
      expect(row.level).toBe(rendered.level);
      expect(row.crit_chance).toBeCloseTo(parsePercent(calculatorRow.crit_chance), 9);
      expect(row.double_ore_chance).toBeCloseTo(parsePercent(calculatorRow.double_ore_chance), 9);
      expect(row.double_ore_chance).toBeCloseTo(rendered.double_ore_chance, 9);

      // The calculator's damage-based XP: floor(xp per swing x 1500) is the
      // rendered XP/hour average, and the per-rock figure follows it through
      // the rock's swings.
      expect(Math.floor(row.xp_per_swing * 1500)).toBe(calculatorRow.xp_per_hour.avg);
      const swings = row.damage.swings_per_rock;
      const baseOre = (1 / swings) * 1500;
      expect(Math.floor(10 * baseOre * row.expected_ore_per_rock) / 10).toBe(calculatorRow.ore_per_hour);
      expect(row.xp_per_action.value).toBe(rendered.xp_per_action);
      expect(row.xp_per_action.kind).toBe('wiki-calculator at these inputs');
      expect(row.expected_ore_per_rock).toBe(rendered.expected_ore_per_rock);

      // The priced figures at the recorded prices: red when any moves one
      // coin.
      expect(row.output.price.value).toBe(rendered.output_price);
      expect(row.revenue_per_action.value).toBe(rendered.revenue_per_action);
      expect(row.cost.value).toBe(rendered.cost);
      expect(row.profit_per_action.value).toBe(rendered.profit_per_action);
      expect(row.profit_per_xp.value).toBe(rendered.profit_per_xp);
      expect(row.prices_known).toBe(rendered.prices_known);
    });
  }

  it('prices the stone-spirit input the toggle consumes, at the spirit count the data states', async () => {
    const sample = FIXTURE.sample_rows.find((s) => s.answer === 'spirits' && s.rock === 'Gold');
    const res = await request(app)
      .get('/api/calculators/skill/mining')
      .query(sample.query)
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.spirit_multiplier).toBe(2);
    expect(row.inputs).toHaveLength(1);
    expect(row.inputs[0]).toMatchObject({
      role: 'stone spirit',
      name: 'Gold stone spirit',
      quantity: 1
    });
    expect(row.inputs[0].price.value).toBe(FIXTURE.prices_at_record_time['Gold stone spirit']);
    expect(row.inputs[0].cost).toBe(row.inputs[0].price.value);
    expect(row.cost.value).toBe(row.inputs[0].cost);
    expect(row.profit_per_action.value).toBe(sample.rendered.revenue_per_action - row.inputs[0].cost);

    // The same rock without the toggle: no input, half the yield, no cost.
    const plain = await request(app).get('/api/calculators/skill/mining').expect(200);
    const plainRow = plain.body.rows.find((r) => r.label === 'Gold ore (Gold)');
    expect(plainRow.spirit_multiplier).toBe(1);
    expect(plainRow.inputs).toHaveLength(0);
    expect(plainRow.expected_ore_per_rock).toBe(sample.rendered.expected_ore_per_rock / 2);
    expect(plainRow.cost.value).toBe(0);
  });

  it('prices the concentrated deposit with its stated five spirits and five ores per rock', async () => {
    const sample = FIXTURE.sample_rows.find((s) => s.rock === 'Concentrated Gold');
    const res = await request(app)
      .get('/api/calculators/skill/mining')
      .query(sample.query)
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.rock.ores_per_rock).toBe(5);
    expect(row.inputs[0]).toMatchObject({ name: 'Gold stone spirit', quantity: 5 });
    expect(row.expected_ore_per_rock).toBe(sample.rendered.expected_ore_per_rock);
    expect(row.profit_per_action.value).toBe(sample.rendered.profit_per_action);
  });

  it('is red when an input price changes by one coin: the profit moves off the recorded figure', async () => {
    const sample = FIXTURE.sample_rows.find((s) => s.answer === 'spirits' && s.rock === 'Gold');
    const res = await request(app)
      .get('/api/calculators/skill/mining')
      .query(sample.query)
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.profit_per_action.value).toBe(sample.rendered.profit_per_action);

    primeCatalogue(
      catalogueFromFixture([], { 'Gold ore': { price: sample.rendered.output_price + 1, value: sample.rendered.output_price + 1 } })
    );
    const moved = await request(app)
      .get('/api/calculators/skill/mining')
      .query(sample.query)
      .expect(200);
    const movedRow = findSampleRow(moved.body.rows, sample);
    expect(movedRow.profit_per_action.value).toBe(sample.rendered.profit_per_action + sample.rendered.expected_ore_per_rock);
    expect(movedRow.profit_per_action.value).not.toBe(sample.rendered.profit_per_action);

    // And the spirit price moving moves it the other way.
    primeCatalogue(
      catalogueFromFixture([], {
        'Gold stone spirit': { price: FIXTURE.prices_at_record_time['Gold stone spirit'] + 1 }
      })
    );
    const spiritMoved = await request(app)
      .get('/api/calculators/skill/mining')
      .query(sample.query)
      .expect(200);
    const spiritRow = findSampleRow(spiritMoved.body.rows, sample);
    expect(spiritRow.profit_per_action.value).toBe(sample.rendered.profit_per_action - 1);
  });

  it('transcribes the sample rows exactly as the fixture records them (no transcription drift)', () => {
    for (const sample of FIXTURE.sample_rows) {
      const rock = DATA.rocks.find((r) => r.wiki_label === sample.rock);
      expect(rock).toBeDefined();
      expect(miningProfit.labelFor(rock)).toBe(sample.label);
      expect(rock.level).toBe(sample.calculator_row.level);
      if (rock.spirit_name) {
        expect(FIXTURE.prices_at_record_time[rock.spirit_name]).toBeDefined();
        expect(FIXTURE.prices_at_record_time[rock.output]).toBeDefined();
      }
      // Every sample's cited page is in the fixture's and the data file's
      // source lists with the same revision.
      const recorded = FIXTURE.source.pages.find((page) => page.page === 'Module:Mining Rate Calculator Module');
      expect(sample.revision_id).toBe(recorded.revision_id);
      const transcribed = DATA.source.pages.find((page) => page.page === 'Module:Mining Rate Calculator Module');
      expect(transcribed.revision_id).toBe(recorded.revision_id);
    }
  });

  it('cross-checks every recorded answer row against the served arithmetic', async () => {
    // Each recorded answer is the calculator's own table at one parameter
    // state; the route's rows for that state must reproduce every rendered
    // cell the route prices (level, crit and double-ore chances, the XP and
    // ore per hour the per-rock figures derive from).
    const stateByAnswer = {
      default: {},
      spirits: { stone_spirits: 'true' },
      varrock_1: { varrock_armour: '1' },
      varrock_3_spirits: { stone_spirits: 'true', varrock_armour: '3' }
    };
    for (const answer of FIXTURE.calculator_answers) {
      const res = await request(app)
        .get('/api/calculators/skill/mining')
        .query(stateByAnswer[answer.id])
        .expect(200);
      const byLabel = new Map(res.body.rows.map((row) => [row.label, row]));
      const byRock = new Map(
        miningProfit
          .rocks()
          .filter((rock) => rock.output && !miningProfit.METHOD_OUTPUTS.includes(rock.output))
          .map((rock) => [rock.wiki_label, rock])
      );
      for (const record of answer.records) {
        const rock = byRock.get(record.rock);
        if (!rock) continue; // a multi-output rock, or one Methods already prices: not served
        const row = byLabel.get(miningProfit.labelFor(rock));
        if (!row) throw new Error(`${answer.id}: no served row for ${record.rock}`);
        if (record.crit_chance !== '') {
          expect(row.crit_chance).toBeCloseTo(parsePercent(record.crit_chance), 9);
        }
        expect(row.double_ore_chance).toBeCloseTo(parsePercent(record.double_ore_chance) || 0, 9);
        expect(Math.floor(row.xp_per_swing * 1500)).toBe(record.xp_per_hour.avg);
        const baseOre = (1 / row.damage.swings_per_rock) * 1500;
        expect(Math.floor(10 * baseOre * row.expected_ore_per_rock) / 10).toBe(record.ore_per_hour);
      }
    }
  });
});

describe('the boost toggles the wiki states an effect for', () => {
  it('serves the plain state with no boost effects and no boost assumptions', async () => {
    const res = await request(app).get('/api/calculators/skill/mining').expect(200);
    expect(res.body.inputs).toMatchObject({
      mining_level: 99,
      pickaxe: 'Earth and Song',
      stone_spirits: false,
      varrock_armour: 'none'
    });
    expect(res.body.boost_effects).toEqual([]);
    expect(res.body.assumptions.some((line) => line.includes('stone_spirits=true'))).toBe(false);
    expect(res.body.assumptions.some((line) => line.includes('varrock_armour='))).toBe(false);
    expect(res.body.not_covered).toEqual(miningProfit.NOT_COVERED);
  });

  it('applies the stone-spirit rule the module states, with the spirit priced as the input', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ stone_spirits: 'true' })
      .expect(200);
    expect(res.body.boost_effects).toEqual([
      { boost: 'stone_spirits', multiplier: 2, kind: 'wiki-stated' }
    ]);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('stone_spirits=true applies')])
    );
    // Every spirit-bearing rock doubles its yield and carries the priced
    // spirit; the spirit-less rocks gain nothing.
    const withSpirit = res.body.rows.filter((row) => row.spirit_multiplier === 2);
    for (const row of withSpirit) {
      expect(row.inputs).toHaveLength(1);
      expect(row.inputs[0].role).toBe('stone spirit');
      expect(row.inputs[0].quantity).toBeGreaterThan(0);
      const dataRock = DATA.rocks.find((r) => r.output === row.output.name && r.wiki_label === row.rock.name);
      expect(dataRock.spirit_name).toBe(row.inputs[0].name);
    }
    expect(withSpirit.length).toBeGreaterThan(0);
    const withoutSpirit = res.body.rows.filter((row) => row.spirit_multiplier === 1);
    for (const row of withoutSpirit) {
      expect(row.inputs).toHaveLength(0);
    }
  });

  it('applies the Varrock armour through the calculator\'s own gate and potency', async () => {
    // The Iron rock is a core rock whose data marks tier 1 and takes its
    // potency from Varrock armour 1: +4% double ore.
    const iron = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ varrock_armour: '1' })
      .expect(200);
    const ironRow = iron.body.rows.find((r) => r.label === 'Iron ore (Iron)');
    expect(ironRow.double_ore_chance).toBeCloseTo(0.09, 9);
    expect(iron.body.boost_effects).toEqual([
      { boost: 'varrock_armour', tier: '1', double_ore_chance: 0.04, kind: 'wiki-stated' }
    ]);

    // The Runite rock marks tiers 3 and 4 only: tier 1 does not reach it.
    const runite = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ varrock_armour: '1' })
      .expect(200);
    const runiteRow = runite.body.rows.find((r) => r.label === 'Runite ore (Runite)');
    expect(runiteRow.double_ore_chance).toBeCloseTo(0.05, 9);

    // At tier 3 it does, at the rock's own tier-3 potency (+2%).
    const runite3 = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ varrock_armour: '3' })
      .expect(200);
    const runite3Row = runite3.body.rows.find((r) => r.label === 'Runite ore (Runite)');
    expect(runite3Row.double_ore_chance).toBeCloseTo(0.07, 9);

    // The potency is the rock's own weakest-working tier: the animica rocks
    // take their potency from Varrock armour 4 (+1%) even at tier 3.
    const animica = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ varrock_armour: '3' })
      .expect(200);
    const animicaRow = animica.body.rows.find((r) => r.label === 'Light animica (Light animica)');
    expect(animicaRow.double_ore_chance).toBeCloseTo(0.1, 9);
    const animica4 = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ varrock_armour: '4' })
      .expect(200);
    const animica4Row = animica4.body.rows.find((r) => r.label === 'Light animica (Light animica)');
    expect(animica4Row.double_ore_chance).toBeCloseTo(0.11, 9);

    expect((await request(app).get('/api/calculators/skill/mining').query({ varrock_armour: 'none' }).expect(200)).body.boost_effects).toEqual([]);
  });

  it('prices no boost the recorded pages state no per-rock quantity for', async () => {
    const res = await request(app).get('/api/calculators/skill/mining').expect(200);
    const text = res.body.not_covered.join(' ');
    expect(text).toContain('Magic golem outfit');
    expect(text).toContain('Starfury');
    expect(text).toContain('golden mining suit');
    expect(text).toContain('obsidian golem');
    expect(text).toContain('lava titan');
    expect(text).toContain('geodes');
    expect(text).toContain('urn');
    expect(text).toContain('honed');
    expect(text).toContain('Mining skillcape');
    expect(text).toContain('Waterfiend');
    expect(text).toContain('Coal');
    expect(text).toContain('Smithing calculator');
    expect(text).toContain('sale tax');
    expect(res.body.assumptions.some((line) => line.includes('actions_per_hour'))).toBe(true);
  });

  it('lets the pickaxe tier enter the damage arithmetic and refuses a tier above the level', async () => {
    const ironDefault = await request(app).get('/api/calculators/skill/mining').expect(200);
    const defaultRow = ironDefault.body.rows.find((r) => r.label === 'Iron ore (Iron)');
    expect(defaultRow.rock.hardness_penalty).toBe(0);
    expect(defaultRow.pickaxe.name).toBe('Earth and Song');

    // A Bronze pickaxe (pen 0) pays the rock's full hardness penalty: its
    // damage and its damage-based XP drop.
    const ironPick = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ pickaxe: 'Bronze' })
      .expect(200);
    const pickRow = ironPick.body.rows.find((r) => r.label === 'Iron ore (Iron)');
    expect(pickRow.rock.hardness_penalty).toBe(-5);
    expect(pickRow.xp_per_action.value).toBeLessThan(defaultRow.xp_per_action.value);
    expect(ironPick.body.inputs.pickaxe).toBe('Bronze');

    // A tier above the level asked for is a 422 (the wiki calculator would
    // substitute silently).
    const tooHigh = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ pickaxe: 'Primal', mining_level: '90' })
      .expect(422);
    expect(tooHigh.body.error.status).toBe(422);
    expect(tooHigh.body.error.message).toContain('Primal');
    expect(tooHigh.body.error.message).toContain('Mining 100');

    // The defaulted tier above the level is substituted, the calculator's
    // own rule: at level 50 the best usable pickaxe is the Rune +3.
    const substituted = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ mining_level: '50' })
      .expect(200);
    expect(substituted.body.inputs.pickaxe).toBe('Rune+3');
    expect(substituted.body.inputs.pickaxe_kind).toContain('substituted');
    expect(substituted.body.rows[0].pickaxe.name).toBe('Rune+3');
  });
});

describe('GET /api/calculators/skill/mining', () => {
  it('serves every documented single-output rock minus Methods\' own outputs, ranked by profit per XP', async () => {
    const res = await request(app).get('/api/calculators/skill/mining').expect(200);
    expect(res.body.count).toBe(miningProfit.listRows().length);
    expect(res.body.ranked_by).toBe('profit_per_xp');
    // The served data is the whole transcription's single-output rocks minus
    // only the rows whose output Methods already features (the Mining coal
    // seed's Coal, at the coal rock and the concentrated deposit).
    const servedOutputs = res.body.rows.map((row) => row.output.name);
    expect(servedOutputs).not.toContain('Coal');
    const dataOutputs = miningProfit.rocks().map((rock) => rock.output).filter(Boolean);
    expect(dataOutputs).toContain('Coal');
    const dropped = miningProfit.servedRocks().length - res.body.count;
    expect(dropped).toBe(0);
    // The recorded catalogue prices every fixture name, so the whole list is
    // priced, best profit per XP first.
    expect(res.body.prices_known).toBe(true);
    const keys = res.body.rows.map((row) => row.profit_per_xp.value);
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i - 1]).toBeGreaterThanOrEqual(keys[i]);
    }
  });

  it('prices a row from the catalogue snapshot with kind and age (no /latest needed)', async () => {
    const res = await request(app).get('/api/calculators/skill/mining').expect(200);
    const row = res.body.rows.find((r) => r.label === 'Runite ore (Runite)');
    expect(row.output.price).toMatchObject({
      value: FIXTURE.prices_at_record_time['Runite ore'],
      kind: 'dump',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    // The profit ages by the stalest instant among the priced inputs that
    // entered it - here the catalogue snapshot's own instant.
    expect(row.profit_per_action).toMatchObject({
      value: row.revenue_per_action.value,
      kind: 'live-computed',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
  });

  it('prices a /latest entry with its own instant when the feed answers', async () => {
    const catalogue = catalogueFromFixture();
    const copper = catalogue.find((item) => item.name === 'Copper ore');
    primeCatalogue(catalogue);
    weirdgloop.getLatestPrices.mockImplementation(async (ids) => {
      const out = {};
      for (const id of Array.isArray(ids) ? ids : []) {
        if (String(id) === String(copper.id)) out[String(id)] = 999;
      }
      return out;
    });
    weirdgloop.getLatestTimestamps.mockImplementation((ids) => {
      const out = {};
      for (const id of Array.isArray(ids) ? ids : []) {
        if (String(id) === String(copper.id)) out[String(id)] = '2026-12-19T12:00:00.000Z';
      }
      return out;
    });
    const res = await request(app).get('/api/calculators/skill/mining').expect(200);
    const row = res.body.rows.find((r) => r.label === 'Copper ore (Copper)');
    expect(row.output.price).toMatchObject({
      value: 999,
      kind: 'latest',
      fetched_at: '2026-12-19T12:00:00.000Z'
    });
    // The /latest instant is later than the catalogue snapshot: the profit
    // ages by it, not by the catalogue's.
    expect(row.profit_per_action.fetched_at).toBe('2026-12-19T12:00:00.000Z');
  });

  it('answers nulls with prices_known:false, naming the unknown price, never 0', async () => {
    // Drop the Gold stone spirit from the catalogue: the spirit rows' cost
    // and profit are null, the rest of the list stays priced.
    primeCatalogue(catalogueFromFixture().filter((item) => item.name !== 'Gold stone spirit'));
    const res = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ stone_spirits: 'true' })
      .expect(200);
    const row = res.body.rows.find((r) => r.label === 'Gold ore (Gold)');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced).toEqual([{ name: 'Gold stone spirit', reason: 'not in the item catalogue' }]);
    expect(row.inputs[0].price.value).toBeNull();
    expect(row.inputs[0].price.kind).toBe('unknown');
    expect(row.inputs[0].cost).toBeNull();
    expect(row.cost.value).toBeNull();
    expect(row.profit_per_action.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    expect(row.profit_per_hour).toBeNull();
    expect(res.body.prices_known).toBe(false);
    // The output price itself still priced: the revenue stands, the profit
    // does not.
    expect(row.revenue_per_action.value).not.toBeNull();

    // A name the catalogue does not know at all reads as its own reason.
    primeCatalogue(catalogueFromFixture().filter((item) => item.name !== 'Runite ore'));
    const missing = await request(app).get('/api/calculators/skill/mining').expect(200);
    const missingRow = missing.body.rows.find((r) => r.label === 'Runite ore (Runite)');
    expect(missingRow.unpriced).toEqual([{ name: 'Runite ore', reason: 'not in the item catalogue' }]);
    expect(missingRow.output.price.value).toBeNull();
    expect(missingRow.output.price.kind).toBe('unknown');
    expect(missingRow.prices_known).toBe(false);
    expect(missing.body.prices_known).toBe(false);
  });

  it('prices a catalogue 0 as the no-price encoding, never a free ore', async () => {
    primeCatalogue(catalogueFromFixture([], { 'Copper ore': { price: 0, value: 0 } }));
    const res = await request(app).get('/api/calculators/skill/mining').expect(200);
    const row = res.body.rows.find((r) => r.label === 'Copper ore (Copper)');
    expect(row.output.price.value).toBeNull();
    expect(row.unpriced).toEqual([{ name: 'Copper ore', reason: 'no Grand Exchange price' }]);
    expect(row.revenue_per_action.value).toBeNull();
    expect(row.profit_per_action.value).toBeNull();
    expect(row.prices_known).toBe(false);
  });

  it('applies the level input to the level-threshold chances and states its kind', async () => {
    // At level 1 the copper rock's double-ore and crit thresholds are not
    // met: base chances, and the damage-based XP drops with the level.
    const low = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ mining_level: '1' })
      .expect(200);
    expect(low.body.inputs.mining_level).toBe(1);
    expect(low.body.inputs.mining_level_kind).toBe('user-entered');
    const lowRow = low.body.rows.find((r) => r.label === 'Copper ore (Copper)');
    expect(lowRow.crit_chance).toBeCloseTo(0.1, 9);
    expect(lowRow.double_ore_chance).toBeCloseTo(0, 9);
    expect(lowRow.xp_per_action.value).toBeLessThan(58.8);

    // The default level is the calculator form's own default.
    const plain = await request(app).get('/api/calculators/skill/mining').expect(200);
    expect(plain.body.inputs.mining_level).toBe(99);
    expect(plain.body.inputs.mining_level_kind).toBe("the calculator form's default");

    // Junk levels are 400s.
    await request(app).get('/api/calculators/skill/mining').query({ mining_level: 'abc' }).expect(400);
    await request(app).get('/api/calculators/skill/mining').query({ mining_level: '0' }).expect(400);
    await request(app).get('/api/calculators/skill/mining').query({ mining_level: '151' }).expect(400);
  });

  it('states profit per hour only against the actions-per-hour assumption', async () => {
    const without = await request(app).get('/api/calculators/skill/mining').expect(200);
    expect(without.body.actions_per_hour).toBeNull();
    expect(without.body.rows.every((row) => row.profit_per_hour === null)).toBe(true);

    const withRate = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ actions_per_hour: '500' })
      .expect(200);
    const row = withRate.body.rows.find((r) => r.label === 'Copper ore (Copper)');
    expect(withRate.body.actions_per_hour).toBe(500);
    expect(row.profit_per_hour).toEqual({
      value: row.profit_per_action.value * 500,
      actions_per_hour: 500,
      kind: 'live-computed (assumed actions per hour)',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    expect(withRate.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('actions_per_hour')])
    );
  });

  it('validates every parameter (400 on junk)', async () => {
    const bad = [
      { mining_level: '0' },
      { mining_level: '151' },
      { mining_level: 'x' },
      { pickaxe: 'Wooden spoon' },
      { pickaxe: '' },
      { stone_spirits: 'yes' },
      { varrock_armour: '5' },
      { varrock_armour: 'armour' },
      { varrock_armour: '' },
      { actions_per_hour: 'abc' },
      { actions_per_hour: '0' },
      { actions_per_hour: '-1' },
      { actions_per_hour: '1000001' }
    ];
    for (const query of bad) {
      const res = await request(app).get('/api/calculators/skill/mining').query(query).expect(400);
      expect(res.body.error.status).toBe(400);
    }
    // The valid spellings pass.
    await request(app)
      .get('/api/calculators/skill/mining')
      .query({ pickaxe: 'Dragon', varrock_armour: '2', stone_spirits: 'false', actions_per_hour: '1.5' })
      .expect(200);
  });

  it('serves assumptions and not_covered, pinned to the module\'s lists', async () => {
    const res = await request(app).get('/api/calculators/skill/mining').expect(200);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining('one rock mined'),
        expect.stringContaining('actions_per_hour'),
        expect.stringContaining('Grand Exchange sale tax'),
        expect.stringContaining('damage-based arithmetic')
      ])
    );
    expect(res.body.assumptions).toContain('The Grand Exchange sale tax is not subtracted.');
    expect(res.body.not_covered).toEqual(miningProfit.NOT_COVERED);
    expect(res.body.wiki.pages.map((page) => page.page)).toEqual(
      FIXTURE.source.pages.filter((page) => !page.cited_for).map((page) => page.page)
    );
  });

  it('verdicts rows from the profile and filters can_do=1', async () => {
    // No profile: no verdict fields anywhere.
    const plain = await request(app).get('/api/calculators/skill/mining').expect(200);
    expect(plain.body.rows.every((row) => row.can_do === undefined)).toBe(true);

    // A profile with Mining 50: the copper rock stays can-do, animica does
    // not; the profile's level also drives the arithmetic (the pickaxe
    // substitutes to the best usable one).
    seedProfile('miner', 50);
    const verdicted = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ profile: 'miner' })
      .expect(200);
    expect(verdicted.body.profile).toEqual({ name: 'miner' });
    expect(verdicted.body.inputs.mining_level).toBe(50);
    expect(verdicted.body.inputs.mining_level_kind).toBe('profile');
    const copper = verdicted.body.rows.find((r) => r.label === 'Copper ore (Copper)');
    expect(copper.can_do).toBe(true);
    const animica = verdicted.body.rows.find((r) => r.label === 'Light animica (Light animica)');
    expect(animica.can_do).toBe(false);
    expect(animica.missing_requirements).toEqual([
      expect.objectContaining({ type: 'skill', label: 'Mining 90' })
    ]);

    // can_do=1 keeps only what the character can mine.
    const canDo = await request(app)
      .get('/api/calculators/skill/mining')
      .query({ profile: 'miner', can_do: '1' })
      .expect(200);
    expect(canDo.body.rows.every((row) => row.can_do)).toBe(true);
    expect(canDo.body.count).toBe(canDo.body.rows.length);

    // An unknown profile answers 404 before the catalogue is read.
    await request(app)
      .get('/api/calculators/skill/mining')
      .query({ profile: 'nobody' })
      .expect(404);
  });

  it('starts no harvest or sync, only the cached pricing path', async () => {
    weirdgloop.getItemMapping.mockClear();
    weirdgloop.getLatestPrices.mockClear();
    weirdgloop.getLatestTimestamps.mockClear();

    await request(app).get('/api/calculators/skill/mining').expect(200);

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestTimestamps).toHaveBeenCalledTimes(1);
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloop.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/skill/mining').expect(502);
  });
});

describe('miningProfit.listRows (the structural no-duplicate loader)', () => {
  it('exposes every served row in the shared shape', () => {
    const rows = miningProfit.listRows();
    expect(rows.length).toBe(miningProfit.servedRocks().length);
    for (const row of rows) {
      expect(row.calculator).toBe('mining');
      expect(typeof row.label).toBe('string');
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.skill).toBe('Mining');
      expect(row.outputs).toHaveLength(1);
      expect(typeof row.outputs[0].name).toBe('string');
      expect(row.wiki_page).toBe(miningProfit.WIKI_PAGE);
    }
    // The labels distinguish every served row: the two Potion flask rocks
    // and the two Crystal flask rocks name their calculator Rock cell, so a
    // failure message names exactly one row.
    const labels = rows.map((row) => row.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('never repeats a money-maker Methods prices: the seed output stays absent', () => {
    // The built-in seed's Mining output (data/seed-methods.json): the
    // calculator rows that would share the output item + skill pair are
    // dropped from the served list, so calculatorsNoMethodDuplicates.test.js
    // passes.
    const seedOutputs = ['Coal'];
    const loaderOutputs = miningProfit
      .listRows()
      .flatMap((row) => row.outputs.map((o) => o.name));
    for (const output of seedOutputs) {
      expect(loaderOutputs).not.toContain(output);
    }
    // And the transcription still mirrors the calculator's data (the filter
    // is the app's own complement rule, not an omission).
    const dataOutputs = miningProfit.rocks().map((rock) => rock.output).filter(Boolean);
    for (const output of seedOutputs) {
      expect(dataOutputs).toContain(output);
    }
  });
});
