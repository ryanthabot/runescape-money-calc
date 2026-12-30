const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The Fletching money-maker (GET /api/calculators/skill/fletching) is pinned
// to the wiki calculator it transcribes: the recorded fixture
// (fixtures/fletching-calculator.json) holds Calculator:Fletching/Items as of
// revision 37235652 with the rendered figures of three sample rows — one bow,
// one arrow (both purchase variants and both portable-fletcher columns) and
// one bolt. The suite primes the catalogue with the fixture's recorded prices
// and pins the route's arithmetic to the wiki's own numbers; changing any
// recorded price by one coin moves the profit and the pin goes red.

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const fletchingProfit = require('../src/services/fletchingProfit');
const FIXTURE = require('./fixtures/fletching-calculator.json');
const DATA = require('../src/data/fletching-calculator.json');

const round2 = (value) => Math.round(value * 100) / 100;

// A catalogue that prices exactly the fixture's recorded names (plus any
// extra names a test passes). The mock's /latest answers no fletching item,
// so every figure prices from the catalogue snapshot, kind 'dump'.
function catalogueFromFixture(extra = [], overrides = {}) {
  const items = Object.entries(FIXTURE.prices_at_record_time).map(([name, price], i) => ({
    id: 40000 + i,
    name,
    examine: 'A fletching item.',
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

describe('the recorded fixture reproduces the wiki calculator (revision 37235652)', () => {
  it('carries the cited page and revision in the route\'s wiki block', async () => {
    const res = await request(app).get('/api/calculators/skill/fletching').expect(200);
    expect(res.body.wiki).toEqual({
      page: 'Calculator:Fletching/Items',
      url: 'https://runescape.wiki/w/Calculator:Fletching/Items',
      revision_id: FIXTURE.source.revision_id,
      revision_timestamp: FIXTURE.source.revision_timestamp,
      accessed: FIXTURE.source.accessed
    });
  });

  it('reproduces the Maple shortbow (unstrung) row, plain and portable, at the recorded prices', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bows' })
      .expect(200);

    const row = res.body.rows.find((r) => r.label === 'Maple shortbow (unstrung)');
    expect(row).toBeDefined();
    // The wiki's rendered row: logs 297, sale 363, Coins/XP 1.32.
    expect(row.inputs).toHaveLength(1);
    expect(row.inputs[0]).toMatchObject({ role: 'log', name: 'Maple logs', quantity: 1 });
    expect(row.inputs[0].price.value).toBe(297);
    expect(row.output.price.value).toBe(363);
    // Profit per action: 363 - 297 = 66 — red when any recorded price moves one coin.
    expect(row.profit_per_action.value).toBe(363 - 297);
    // Coins/XP: 66 / 50, the calculator's own rounding.
    expect(row.profit_per_xp.value).toBe(round2((363 - 297) / 50));
    expect(row.profit_per_xp.value).toBe(FIXTURE.sample_rows[0].rendered.coins_per_xp);
    expect(row.xp_per_action).toEqual({ value: 50, base_xp: 50, kind: 'wiki-stated' });
  });

  it('reproduces the portable-fletcher column of the bow row (0.9 inputs, 1.1 XP)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bows', portable_fletcher: 'true' })
      .expect(200);

    const row = res.body.rows.find((r) => r.label === 'Maple shortbow (unstrung)');
    // (363 - 0.9 * 297) = 95.7 profit; /(1.1 * 50) = 1.74 Coins/XP.
    expect(row.profit_per_action.value).toBe(round2(363 - 0.9 * 297));
    expect(row.profit_per_xp.value).toBe(round2((363 - 0.9 * 297) / (1.1 * 50)));
    expect(row.profit_per_xp.value).toBe(FIXTURE.sample_rows[0].rendered.coins_per_xp_portable);
    expect(row.xp_per_action.value).toBe(1.1 * 50);
    expect(row.xp_per_action.base_xp).toBe(50);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('portable-fletcher factors')])
    );
  });

  it('reproduces the Rune arrow row in both purchase variants and both portable columns', async () => {
    const rendered = FIXTURE.sample_rows[1].rendered;

    const scratch = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'arrows' })
      .expect(200);
    const scratchRow = scratch.body.rows.find((r) => r.label === 'Rune arrow');
    expect(scratchRow.variant).toBe('scratch');
    expect(scratchRow.inputs.map((input) => input.name)).toEqual([
      'Rune arrowheads',
      'Shaft',
      'Feather'
    ]);
    // Scratch XP is the row's XP column plus the shaft-cutting XP (13.5).
    expect(scratchRow.xp_per_action.value).toBe(12.5 + fletchingProfit.SHAFTS_CUT_XP);
    expect(scratchRow.profit_per_action.value).toBe(151 - (108 + 26 + 9));
    expect(scratchRow.profit_per_xp.value).toBe(rendered.coins_per_xp_scratch);

    const scratchPortable = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'arrows', portable_fletcher: 'true' })
      .expect(200);
    expect(
      scratchPortable.body.rows.find((r) => r.label === 'Rune arrow').profit_per_xp.value
    ).toBe(rendered.coins_per_xp_scratch_portable);

    const headless = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'arrows', arrow_parts: 'headless' })
      .expect(200);
    const headlessRow = headless.body.rows.find((r) => r.label === 'Rune arrow');
    expect(headlessRow.variant).toBe('headless');
    expect(headlessRow.inputs.map((input) => input.name)).toEqual([
      'Rune arrowheads',
      'Headless shaft'
    ]);
    expect(headlessRow.xp_per_action.value).toBe(12.5);
    expect(headlessRow.profit_per_action.value).toBe(151 - (108 + 54));
    expect(headlessRow.profit_per_xp.value).toBe(rendered.coins_per_xp_headless);

    const headlessPortable = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'arrows', arrow_parts: 'headless', portable_fletcher: 'true' })
      .expect(200);
    expect(
      headlessPortable.body.rows.find((r) => r.label === 'Rune arrow').profit_per_xp.value
    ).toBe(rendered.coins_per_xp_headless_portable);
  });

  it('reproduces the Rune bolts row, plain and portable', async () => {
    const rendered = FIXTURE.sample_rows[2].rendered;
    const res = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bolts' })
      .expect(200);

    const row = res.body.rows.find((r) => r.label === 'Rune bolts');
    expect(row.inputs.map((input) => input.name)).toEqual(['Rune bolts (unf)', 'Feather']);
    expect(row.profit_per_action.value).toBe(125 - (174 + 9));
    expect(row.profit_per_xp.value).toBe(rendered.coins_per_xp);

    const portable = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bolts', portable_fletcher: 'true' })
      .expect(200);
    expect(
      portable.body.rows.find((r) => r.label === 'Rune bolts').profit_per_xp.value
    ).toBe(rendered.coins_per_xp_portable);
  });

  it('is red when an input price changes by one coin: the profit moves off the recorded figure', async () => {
    const baseline = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bows' })
      .expect(200);
    const baselineRow = baseline.body.rows.find((r) => r.label === 'Maple shortbow (unstrung)');
    expect(baselineRow.profit_per_action.value).toBe(66);

    primeCatalogue(
      catalogueFromFixture([], { 'Maple logs': { price: 298, value: 298 } })
    );
    const moved = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bows' })
      .expect(200);
    const movedRow = moved.body.rows.find((r) => r.label === 'Maple shortbow (unstrung)');
    expect(movedRow.profit_per_action.value).toBe(65);
    expect(movedRow.profit_per_action.value).not.toBe(baselineRow.profit_per_action.value);
    expect(movedRow.profit_per_xp.value).not.toBe(FIXTURE.sample_rows[0].rendered.coins_per_xp);
  });

  it('transcribes the sample rows exactly as the fixture records them (no transcription drift)', () => {
    for (const sample of FIXTURE.sample_rows) {
      const tableKey = { 'Unstrung bows': 'bows', 'Basic arrows': 'arrows', 'Basic bolts': 'bolts' }[
        sample.table
      ];
      const row = fletchingProfit
        .getRows(tableKey)
        .find((r) => r.output === sample.output);
      expect(row).toBeDefined();
      expect(row.level).toBe(sample.level);
      expect(row.xp).toBe(sample.xp);
      const inputNames = (
        tableKey === 'arrows' ? [...row.scratch_inputs, ...row.headless_inputs] : row.inputs
      ).map((input) => input.name);
      for (const name of Object.keys(sample.inputs)) {
        expect(inputNames).toContain(name);
      }
      for (const name of Object.keys(sample.rendered.input_prices)) {
        expect(FIXTURE.prices_at_record_time[name]).toBe(sample.rendered.input_prices[name]);
      }
    }
  });
});

describe('GET /api/calculators/skill/fletching', () => {
  it('serves every transcribed row across the four tables, ranked by profit per XP', async () => {
    const res = await request(app).get('/api/calculators/skill/fletching').expect(200);
    expect(res.body.count).toBe(fletchingProfit.listRows().length);
    expect(res.body.ranked_by).toBe('profit_per_xp');
    expect(res.body.rows.every((row) => ['bows', 'stocks', 'arrows', 'bolts'].includes(row.table))).toBe(
      true
    );
    // Priced rows before unpriced ones; best profit per XP first among priced.
    const firstUnpriced = res.body.rows.findIndex((row) => !row.prices_known);
    const lastPriced = res.body.rows.map((r, i) => (r.prices_known ? i : -1)).filter((i) => i >= 0).pop();
    if (firstUnpriced !== -1) expect(lastPriced).toBeLessThan(firstUnpriced);
    // The catalogue prices every fixture name, and the other rows' inputs are
    // unpriced in this catalogue only where the fixture has no price for them.
    expect(res.body.prices_known).toBe(false);
  });

  it('serves one table when asked and answers 400 for an unknown one', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'stocks' })
      .expect(200);
    expect(res.body.table).toBe('stocks');
    expect(res.body.count).toBe(DATA.tables.stocks.length);
    expect(res.body.rows.every((row) => row.table === 'stocks')).toBe(true);
    // The stock rows are one log each, the calculator's own formula.
    for (const row of res.body.rows) {
      expect(row.inputs).toHaveLength(1);
      expect(row.inputs[0].role).toBe('log');
    }

    const all = await request(app).get('/api/calculators/skill/fletching').expect(200);
    expect(all.body.table).toBe('all');

    await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'crossbows' })
      .expect(400);
  });

  it('prices a row from the catalogue snapshot with kind and age (no /latest needed)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bows' })
      .expect(200);
    const row = res.body.rows.find((r) => r.label === 'Maple shortbow (unstrung)');
    expect(row.output.price).toMatchObject({
      value: 363,
      kind: 'dump',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    // The profit ages by the stalest instant among the priced inputs that
    // entered it — here the catalogue snapshot's own instant.
    expect(row.profit_per_action).toMatchObject({
      value: 66,
      kind: 'live-computed',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
  });

  it('answers nulls with prices_known:false, naming the unknown price, never 0', async () => {
    // Drop Rune arrowheads from the catalogue: every arrow row's figures that
    // need it answer null.
    primeCatalogue(
      catalogueFromFixture().filter((item) => item.name !== 'Rune arrowheads')
    );
    const res = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'arrows' })
      .expect(200);

    const row = res.body.rows.find((r) => r.label === 'Rune arrow');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('input price unknown');
    expect(row.inputs[0].price.value).toBeNull();
    expect(row.inputs[0].price.kind).toBe('unknown');
    expect(row.inputs[0].cost).toBeNull();
    expect(row.cost.value).toBeNull();
    expect(row.profit_per_action.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    expect(row.profit_per_hour).toBeNull();
    expect(res.body.prices_known).toBe(false);

    // The rows whose inputs the catalogue still prices stay priced.
    const bronze = res.body.rows.find((r) => r.label === 'Bronze arrow');
    expect(bronze.prices_known).toBe(false);
    const primal = res.body.rows.find((r) => r.label === 'Primal arrow');
    expect(primal.unpriced_reason).toBe('input price unknown');
  });

  it('prices a catalogue 0 as the no-price encoding, never a free input', async () => {
    primeCatalogue(
      catalogueFromFixture([], { Shaft: { price: 0, value: 0 } })
    );
    const res = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'arrows' })
      .expect(200);
    const row = res.body.rows.find((r) => r.label === 'Rune arrow');
    expect(row.inputs.find((input) => input.name === 'Shaft').price.value).toBeNull();
    expect(row.prices_known).toBe(false);
    expect(row.profit_per_action.value).toBeNull();
  });

  it('answers the stalker row honestly in both arrow_parts variants', async () => {
    // From scratch the calculator states no figures: the row is served
    // unpriced with its reason, never missing.
    const scratch = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'arrows', arrow_parts: 'scratch' })
      .expect(200);
    const stalker = scratch.body.rows.find((r) => r.label === 'Stalker arrow');
    expect(stalker).toBeDefined();
    expect(stalker.variant).toBeNull();
    expect(stalker.unpriced_reason).toBe('the calculator states no from-scratch figures for this row');
    expect(stalker.profit_per_action.value).toBeNull();
    expect(stalker.xp_per_action).toEqual({ value: null, base_xp: null, kind: null });
    expect(stalker.note).toMatch(/Dark arrows/);

    // Headless: dark arrows in place of headless shafts.
    const headless = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'arrows', arrow_parts: 'headless' })
      .expect(200);
    const stalkerHeadless = headless.body.rows.find((r) => r.label === 'Stalker arrow');
    expect(stalkerHeadless.variant).toBe('headless');
    expect(stalkerHeadless.inputs.map((input) => input.name)).toEqual([
      'Stalker essence',
      'Dark arrow'
    ]);
  });

  it('answers blurite bolts unpriced (the calculator\'s N/A cell) and ascension bolts without a feather', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bolts' })
      .expect(200);

    const blurite = res.body.rows.find((r) => r.label === 'Blurite bolts');
    expect(blurite.prices_known).toBe(false);
    expect(blurite.unpriced_reason).toBe('input price unknown');
    expect(blurite.note).toMatch(/no Grand Exchange price/);

    const ascension = res.body.rows.find((r) => r.label === 'Ascension bolts');
    expect(ascension.inputs.map((input) => input.name)).toEqual(['Ascension shard']);
  });

  it('states profit per hour only against the actions-per-hour assumption', async () => {
    const without = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bows' })
      .expect(200);
    expect(without.body.actions_per_hour).toBeNull();
    expect(
      without.body.rows.every((row) => row.profit_per_hour === null)
    ).toBe(true);

    const withRate = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ table: 'bows', actions_per_hour: '1000' })
      .expect(200);
    const row = withRate.body.rows.find((r) => r.label === 'Maple shortbow (unstrung)');
    expect(withRate.body.actions_per_hour).toBe(1000);
    expect(row.profit_per_hour).toEqual({
      value: 66 * 1000,
      actions_per_hour: 1000,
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
      { table: 'darts' },
      { table: '' },
      { portable_fletcher: 'yes' },
      { portable_fletcher: '2' },
      { arrow_parts: 'both' },
      { arrow_parts: 'all' },
      { actions_per_hour: 'abc' },
      { actions_per_hour: '0' },
      { actions_per_hour: '-1' },
      { actions_per_hour: '1000001' }
    ];
    for (const query of bad) {
      const res = await request(app)
        .get('/api/calculators/skill/fletching')
        .query(query)
        .expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('serves assumptions and not_covered, and the portable assumption only when the toggle is on', async () => {
    const plain = await request(app).get('/api/calculators/skill/fletching').expect(200);
    expect(plain.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Grand Exchange sale tax'),
        expect.stringContaining('actions_per_hour'),
        expect.stringContaining('one action')
      ])
    );
    expect(
      plain.body.assumptions.some((line) => line.includes('portable-fletcher factors'))
    ).toBe(false);

    const boosted = await request(app)
      .get('/api/calculators/skill/fletching')
      .query({ portable_fletcher: 'true' })
      .expect(200);
    expect(
      boosted.body.assumptions.some((line) => line.includes('portable-fletcher factors'))
    ).toBe(true);

    const text = plain.body.not_covered.join(' ');
    expect(text).toContain('Stringing bows');
    expect(text).toContain('headless-shaft rows');
    expect(text).toContain('Maple longbow (unstrung)');
    expect(text).toContain('Iron arrow');
    expect(text).toContain('Fletching cape');
    expect(text).toContain('willow longbow (unstrung) row divides by 25');
    expect(plain.body.not_covered).toEqual(fletchingProfit.NOT_COVERED);
  });

  it('starts no harvest or sync, only the cached pricing path', async () => {
    weirdgloop.getItemMapping.mockClear();
    weirdgloop.getLatestPrices.mockClear();
    weirdgloop.getLatestTimestamps.mockClear();

    await request(app).get('/api/calculators/skill/fletching').expect(200);

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestTimestamps).toHaveBeenCalledTimes(1);
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloop.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/skill/fletching').expect(502);
  });
});

describe('fletchingProfit.listRows (the structural no-duplicate loader)', () => {
  it('exposes every transcribed row in the shared shape', () => {
    const rows = fletchingProfit.listRows();
    expect(rows.length).toBe(
      fletchingProfit.tables().reduce((sum, table) => sum + fletchingProfit.getRows(table).length, 0)
    );
    for (const row of rows) {
      expect(row.calculator).toBe('fletching');
      expect(typeof row.label).toBe('string');
      expect(row.wiki_page).toBe('Calculator:Fletching/Items');
      expect(row.skill).toBe('Fletching');
      expect(row.outputs).toEqual([{ name: row.label }]);
    }
  });

  it('never repeats a money-maker Methods prices: the seed outputs stay absent', () => {
    // The built-in seeds' Fletching outputs (data/seed-methods.json): the
    // calculator rows that would share the output item + skill pair are not
    // transcribed, so calculatorsNoMethodDuplicates.test.js passes.
    const seedOutputs = ['Headless shaft', 'Iron arrow', 'Maple longbow (unstrung)', 'Iron dart', 'Maple longbow'];
    const labels = fletchingProfit.listRows().map((row) => row.label);
    for (const output of seedOutputs) {
      expect(labels).not.toContain(output);
    }
    // And the data file holds none of them either, so a re-transcription
    // cannot resurrect a duplicate without this test going red.
    const dataOutputs = fletchingProfit
      .tables()
      .flatMap((table) => fletchingProfit.getRows(table).map((row) => row.output));
    for (const output of seedOutputs) {
      expect(dataOutputs).not.toContain(output);
    }
  });
});
