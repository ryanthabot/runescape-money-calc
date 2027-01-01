const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The Firemaking money-maker (GET /api/calculators/skill/firemaking) is
// pinned to the wiki calculators it transcribes: the recorded fixture
// (fixtures/firemaking-calculator.json) holds Calculator:Firemaking/Burning
// logs as of revision 37206483, the pyre-log table its Pyre logs tab
// transcludes from Template:Pyre log cremation as of revision 36270000, and
// Calculator:Firemaking/Incense sticks as of revision 35589814 (whose coating
// and herb steps carry the XP the Incense sticks page states as of revision
// 37335258), with the rendered figures of eight sample rows — one per family
// the calculators price (a cost row burning a log, the level-dependent
// Maple logs range, both stated boosts stacked on an oak row, a cremation
// row with its remains, a cutting row, a coating row with its Prayer XP, and
// a clean and a grimy herbing row). The suite primes the catalogue with the
// fixture's recorded prices and pins the route's arithmetic to the wiki's own
// numbers; changing any recorded price by one coin moves the profit and the
// pin goes red.

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const weirdgloop = require('../src/services/weirdgloop');
const firemakingProfit = require('../src/services/firemakingProfit');
const FIXTURE = require('./fixtures/firemaking-calculator.json');
const DATA = require('../src/data/firemaking-calculator.json');

// A catalogue that prices exactly the fixture's recorded names (plus any
// extra names a test passes). The mock's /latest answers no firemaking item,
// so every figure prices from the catalogue snapshot, kind 'dump'.
function catalogueFromFixture(extra = [], overrides = {}) {
  const items = Object.entries(FIXTURE.prices_at_record_time).map(([name, price], i) => ({
    id: 70000 + i,
    name,
    examine: 'A firemaking item.',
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

function seedProfile(name, firemakingLevel) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  run(
    `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
     VALUES (?, 'Firemaking', ?, 0, 0)`,
    [name, firemakingLevel]
  );
}

// The served row a fixture sample describes, by the sample's own identity
// keys (the log burned, the stick cut, the remain coated, the herb added).
function findSampleRow(rows, sample) {
  return rows.find((r) => {
    if (r.table !== sample.table) return false;
    if (sample.table === 'logs' || sample.table === 'pyre_logs') {
      return r.inputs[0].name === sample.log;
    }
    if (sample.table === 'incense_sticks') return r.output.name === sample.stick;
    if (sample.table === 'incense_ashing') return r.output.name === sample.ashed_stick;
    return r.inputs.find((input) => input.role === 'herb').name === sample.herb;
  });
}

describe('the recorded fixture reproduces the wiki calculator (the cited revisions)', () => {
  it("carries the cited pages and revisions in the route's wiki block", async () => {
    const res = await request(app).get('/api/calculators/skill/firemaking').expect(200);
    expect(res.body.wiki.page).toBe('Calculator:Firemaking');
    expect(res.body.wiki.accessed).toBe(FIXTURE.source.accessed);
    // The pages the served rows cite are exactly the fixture's non-cited_for
    // recordings, in order; each cites its recorded identity.
    const cited = res.body.wiki.pages;
    expect(cited.map((page) => page.page)).toEqual(
      FIXTURE.source.pages.filter((page) => !page.cited_for).map((page) => page.page)
    );
    for (const page of cited) {
      const recorded = FIXTURE.source.pages.find((p) => p.page === page.page);
      expect(recorded).toBeDefined();
      expect(page.revision_id).toBe(recorded.revision_id);
      expect(page.revision_timestamp).toBe(recorded.revision_timestamp);
      expect(page.page_id).toBe(recorded.page_id);
      // And the transcription carries the same revision beside the same page.
      const transcribed = DATA.source.pages.find((p) => p.page === page.page);
      expect(transcribed.revision_id).toBe(recorded.revision_id);
    }
    // The boost pages the toggles lean on are cited for, not served from:
    // they name no served row.
    const citedFor = FIXTURE.source.pages.filter((page) => page.cited_for).map((page) => page.page);
    for (const page of citedFor) {
      expect(cited.some((p) => p.page === page)).toBe(false);
    }
    expect(citedFor).toEqual(
      expect.arrayContaining(['Calculator:Firemaking', 'Fired up set', 'Firemaking', "The Firemaker's Curse"])
    );
  });

  it('reproduces the Normal logs table with its cost-per-XP arithmetic (Elder logs)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs' })
      .expect(200);
    const row = findSampleRow(res.body.rows, FIXTURE.sample_rows[0]);
    expect(row).toBeDefined();
    expect(row.economics).toBe('cost');
    expect(row.level).toBe(90);
    expect(row.output).toBeNull();
    expect(row.inputs).toHaveLength(1);
    expect(row.inputs[0]).toMatchObject({ role: 'log', name: 'Elder logs', quantity: 1 });
    expect(row.inputs[0].price.value).toBe(5989);
    expect(row.xp_per_action).toEqual({ value: 450, kind: 'wiki-stated' });
    expect(row.prayer_xp).toBeNull();
    // A cost row: the negative profit per XP and the positive cost per XP are
    // the calculator's own Coins per XP cell read both ways.
    expect(row.cost.value).toBe(5989);
    expect(row.profit_per_action.value).toBe(-5989);
    expect(row.cost_per_xp.value).toBe(13.31);
    expect(row.profit_per_xp.value).toBe(-13.31);
    // Burning a log leaves no item: a profit row answers a revenue, this one
    // answers none.
    expect(row.revenue_per_action).toBeNull();
  });

  it('prices the level-dependent Maple logs row at its range\'s low end, like the calculator cell', async () => {
    const sample = FIXTURE.sample_rows[1];
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs' })
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.level).toBe(45);
    expect(row.xp_per_action.value).toBe(135);
    expect(row.note).toContain('135 to 175');
    expect(row.cost_per_xp.value).toBe(sample.rendered.cost_per_xp);
    expect(row.profit_per_action.value).toBe(sample.rendered.profit);
  });

  it('applies both stated boosts to a logs row: the set multiplier and the Pyrelord flat', async () => {
    const sample = FIXTURE.sample_rows[2];
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs', fired_up_pieces: '2', pyrelord: 'true' })
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    // 88 x 1.05 + 10 = 102.4 — the Firemaking page's own column prices the
    // flat after the percentage.
    expect(row.xp_per_action).toEqual({
      value: 102.4,
      base_xp: 88,
      kind: 'live-computed (wiki-stated × fired-up + pyrelord)'
    });
    expect(row.cost.value).toBe(sample.rendered.cost);
    expect(row.cost_per_xp.value).toBe(sample.rendered.cost_per_xp);
    expect(row.profit_per_action.value).toBe(sample.rendered.profit);
    expect(res.body.boost_effects).toEqual([
      { boost: 'fired_up_pieces', pieces: 2, xp_factor: 1.05, kind: 'wiki-stated' },
      { boost: 'pyrelord', bonus_xp: 10, tables: ['logs'], kind: 'wiki-stated' }
    ]);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining("fired_up_pieces=1|2 applies"),
        expect.stringContaining('pyrelord=true applies')
      ])
    );

    // The Pyrelord's flat reaches the burning-logs rows only: the cremation
    // table's own footnote names only the All Fired Up set pieces, so an
    // Elder pyre logs row takes the set multiplier without the +10.
    const cremation = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'pyre_logs', fired_up_pieces: '2', pyrelord: 'true' })
      .expect(200);
    const pyre = cremation.body.rows.find((r) => r.inputs[0].name === 'Elder pyre logs');
    expect(pyre.xp_per_action).toEqual({
      value: 472.5,
      base_xp: 450,
      kind: 'live-computed (wiki-stated × fired-up)'
    });
  });

  it('reproduces the cremation table with its remains (Elder pyre logs)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'pyre_logs' })
      .expect(200);
    const row = findSampleRow(res.body.rows, FIXTURE.sample_rows[3]);
    expect(row.economics).toBe('cost');
    expect(row.level).toBe(95);
    expect(row.output).toBeNull();
    expect(row.inputs[0]).toMatchObject({ role: 'pyre log', name: 'Elder pyre logs', quantity: 1 });
    expect(row.remains).toEqual([
      'Loar remains',
      'Phrin remains',
      'Riyl remains',
      'Vyre corpse',
      'Asyn remains',
      'Fiyr remains',
      'Tortured soul'
    ]);
    // The template states no per-remain Prayer XP: the row answers none.
    expect(row.prayer_xp).toBeNull();
    expect(row.cost.value).toBe(FIXTURE.sample_rows[3].rendered.cost);
    expect(row.cost_per_xp.value).toBe(FIXTURE.sample_rows[3].rendered.cost_per_xp);
    expect(row.profit_per_action.value).toBe(FIXTURE.sample_rows[3].rendered.profit);
  });

  it('reproduces the cutting table (two Magic logs into Magic incense sticks)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'incense_sticks' })
      .expect(200);
    const row = findSampleRow(res.body.rows, FIXTURE.sample_rows[4]);
    expect(row.economics).toBe('profit');
    expect(row.level).toBe(75);
    expect(row.inputs.map((input) => input.name)).toEqual(['Magic logs']);
    expect(row.inputs[0].quantity).toBe(2);
    expect(row.inputs[0].cost).toBe(1560);
    expect(row.output.name).toBe('Magic incense sticks');
    expect(row.output.price.value).toBe(3157);
    expect(row.xp_per_action).toEqual({ value: 121, kind: 'wiki-stated' });
    expect(row.revenue_per_action.value).toBe(FIXTURE.sample_rows[4].rendered.revenue);
    expect(row.profit_per_action.value).toBe(FIXTURE.sample_rows[4].rendered.profit);
    expect(row.profit_per_xp.value).toBe(FIXTURE.sample_rows[4].rendered.profit_per_xp);
    // A profit row answers no cost per XP — the question is the cost rows'.
    expect(row.cost_per_xp).toBeNull();
  });

  it('reproduces the coating row with the Incense sticks page\'s stated XP (Infernal yew)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'incense_ashing' })
      .expect(200);
    const row = findSampleRow(res.body.rows, FIXTURE.sample_rows[5]);
    expect(row.economics).toBe('profit');
    expect(row.level).toBe(65);
    expect(row.inputs.map((input) => input.name)).toEqual(['Yew incense sticks', 'Infernal ashes']);
    expect(row.inputs[1].quantity).toBe(2);
    expect(row.output.name).toBe('Infernal yew incense sticks');
    // The calculator states no XP for the coating step; the row carries the
    // Firemaking XP (and the Prayer XP) the Incense sticks page states.
    expect(row.xp_per_action).toEqual({
      value: 81,
      kind: 'wiki-stated (the Incense sticks page)'
    });
    expect(row.prayer_xp).toEqual({
      value: 100,
      kind: 'wiki-stated (the Incense sticks page)'
    });
    expect(row.profit_per_action.value).toBe(FIXTURE.sample_rows[5].rendered.profit);
    expect(row.profit_per_xp.value).toBe(FIXTURE.sample_rows[5].rendered.profit_per_xp);
  });

  it('reproduces the herbing rows, clean and grimy', async () => {
    const cleanSample = FIXTURE.sample_rows[6];
    const grimySample = FIXTURE.sample_rows[7];
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'incense_herbing' })
      .expect(200);
    const clean = findSampleRow(res.body.rows, cleanSample);
    expect(clean.level).toBe(75);
    expect(clean.inputs.map((input) => input.name)).toEqual([
      'Infernal magic incense sticks',
      'Clean torstol'
    ]);
    expect(clean.output.name).toBe('Torstol incense sticks');
    expect(clean.xp_per_action).toEqual({
      value: 182.2,
      kind: 'wiki-stated (the Incense sticks page)'
    });
    expect(clean.profit_per_action.value).toBe(cleanSample.rendered.profit);
    expect(clean.profit_per_xp.value).toBe(cleanSample.rendered.profit_per_xp);

    const grimy = findSampleRow(res.body.rows, grimySample);
    expect(grimy.level).toBe(1);
    expect(grimy.inputs.map((input) => input.name)).toEqual([
      'Impious incense sticks',
      'Grimy guam'
    ]);
    expect(grimy.output.name).toBe('Guam incense sticks');
    expect(grimy.profit_per_action.value).toBe(grimySample.rendered.profit);
    expect(grimy.profit_per_xp.value).toBe(grimySample.rendered.profit_per_xp);
  });

  it('is red when an input price changes by one coin: the profit moves off the recorded figure', async () => {
    const baseline = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'incense_herbing' })
      .expect(200);
    const baselineRow = findSampleRow(baseline.body.rows, FIXTURE.sample_rows[6]);
    expect(baselineRow.profit_per_action.value).toBe(3339);
    expect(baselineRow.profit_per_xp.value).toBe(18.33);

    primeCatalogue(catalogueFromFixture([], { 'Clean torstol': { price: 2673, value: 2673 } }));
    const moved = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'incense_herbing' })
      .expect(200);
    const movedRow = findSampleRow(moved.body.rows, FIXTURE.sample_rows[6]);
    expect(movedRow.profit_per_action.value).toBe(3338);
    expect(movedRow.profit_per_action.value).not.toBe(baselineRow.profit_per_action.value);
    expect(movedRow.profit_per_xp.value).not.toBe(18.33);

    // And the cost rows move by the same rule: a coin on Willow logs moves
    // its cost per XP off the recorded figure (1274/105 = 12.13,
    // 1275/105 = 12.14 — the rounding keeps the coin).
    const logsCost = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs' })
      .expect(200);
    const willowRow = logsCost.body.rows.find((r) => r.inputs[0].name === 'Willow logs');
    expect(willowRow.cost_per_xp.value).toBe(12.13);
    primeCatalogue(catalogueFromFixture([], { 'Willow logs': { price: 1275, value: 1275 } }));
    const movedCost = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs' })
      .expect(200);
    const movedWillow = movedCost.body.rows.find((r) => r.inputs[0].name === 'Willow logs');
    expect(movedWillow.cost_per_xp.value).toBe(12.14);
    expect(movedWillow.cost_per_xp.value).not.toBe(willowRow.cost_per_xp.value);
    expect(movedWillow.profit_per_action.value).toBe(-1275);
  });

  it('transcribes the sample rows exactly as the fixture records them (no transcription drift)', () => {
    for (const sample of FIXTURE.sample_rows) {
      const rows = firemakingProfit.getRows(sample.table);
      const row = rows.find((r) => {
        if (sample.table === 'logs' || sample.table === 'pyre_logs') return r.log === sample.log;
        if (sample.table === 'incense_sticks') return r.stick === sample.stick;
        if (sample.table === 'incense_ashing') return r.ashed_stick === sample.ashed_stick;
        return r.herb === sample.herb && r.herb_form === sample.herb_form;
      });
      expect(row).toBeDefined();
      expect(row.level).toBe(sample.level);
      expect(row.xp).toBe(sample.xp);
      // The sample's inputs are exactly the row's priced names and quantities.
      const serviceInputs = firemakingProfit.computeRow({ ...row, table: sample.table }, {})
        .inputs;
      expect(Object.keys(sample.inputs)).toEqual(serviceInputs.map((input) => input.name));
      expect(Object.values(sample.inputs)).toEqual(serviceInputs.map((input) => input.quantity));
      // Every sample's cited page is in the fixture's and the data file's
      // source lists with the same revision.
      const recorded = FIXTURE.source.pages.find((page) => page.page === sample.page);
      expect(recorded).toBeDefined();
      expect(sample.revision_id).toBe(recorded.revision_id);
      const transcribed = DATA.source.pages.find((page) => page.page === sample.page);
      expect(transcribed).toBeDefined();
      expect(transcribed.revision_id).toBe(recorded.revision_id);
    }
  });
});

describe('the boost toggles the wiki states an effect for', () => {
  it('serves the plain state with no boost effects and no boost assumptions', async () => {
    const res = await request(app).get('/api/calculators/skill/firemaking').expect(200);
    expect(res.body.boosts).toBeUndefined();
    expect(res.body.fired_up_pieces).toBe(0);
    expect(res.body.pyrelord).toBe(false);
    expect(res.body.boost_effects).toEqual([]);
    expect(res.body.assumptions.some((line) => line.includes('fired_up_pieces=1|2'))).toBe(false);
    expect(res.body.assumptions.some((line) => line.includes('pyrelord=true'))).toBe(false);
    expect(res.body.not_covered).toEqual(firemakingProfit.NOT_COVERED);
    // No row carries a boosted XP shape.
    expect(res.body.rows.every((row) => row.xp_per_action.base_xp === undefined)).toBe(true);
  });

  it('prices no boost the pages state no quantity for', async () => {
    const res = await request(app).get('/api/calculators/skill/firemaking').expect(200);
    const text = res.body.not_covered.join(' ');
    expect(text).toContain('Prifddinas fire pit');
    expect(text).toContain("The Firemaker's Curse");
    expect(text).toContain('Reborn phoenix');
    expect(text).toContain('bonus-XP pool');
    expect(text).toContain('book of char');
    expect(text).toContain('other-players bonus');
    expect(text).toContain('dwarven army axe');
    expect(text).toContain('Infernal magic incense sticks');
    expect(text).toContain('Prayer experience');
    expect(text).toContain('sale tax');
  });

  it('validates the boost choices (400 on junk)', async () => {
    await request(app).get('/api/calculators/skill/firemaking').query({ fired_up_pieces: '3' }).expect(400);
    await request(app).get('/api/calculators/skill/firemaking').query({ fired_up_pieces: 'yes' }).expect(400);
    await request(app).get('/api/calculators/skill/firemaking').query({ fired_up_pieces: '' }).expect(400);
    await request(app).get('/api/calculators/skill/firemaking').query({ pyrelord: 'yes' }).expect(400);
    await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ fired_up_pieces: '1', pyrelord: 'false' })
      .expect(200);
  });
});

describe('GET /api/calculators/skill/firemaking', () => {
  it('serves every served row minus Methods\' own output, ranked by profit per XP', async () => {
    const res = await request(app).get('/api/calculators/skill/firemaking').expect(200);
    expect(res.body.count).toBe(firemakingProfit.listRows().length);
    expect(res.body.ranked_by).toBe('profit_per_xp');
    expect(res.body.rows.every((row) => firemakingProfit.tables().includes(row.table))).toBe(true);
    // The served data is the whole transcription minus only the row whose
    // output Methods already features.
    const servedOutputs = res.body.rows.flatMap((row) =>
      row.output ? [row.output.name] : []
    );
    expect(servedOutputs).not.toContain('Infernal magic incense sticks');
    const dataRows = firemakingProfit
      .tables()
      .flatMap((table) => firemakingProfit.getRows(table));
    const dropped = dataRows.filter(
      (row) =>
        (row.ashed_stick && firemakingProfit.METHOD_OUTPUTS.includes(row.ashed_stick)) ||
        (row.herbed_stick && firemakingProfit.METHOD_OUTPUTS.includes(row.herbed_stick))
    ).length;
    expect(dropped).toBe(1);
    expect(res.body.count).toBe(dataRows.length - dropped);
    // The recorded catalogue prices every fixture name, so the whole list is
    // priced: priced rows first, best profit per XP first (the cost rows'
    // negative keys after the profitable ones — the cheapest XP first), every
    // key behind it no greater.
    expect(res.body.prices_known).toBe(true);
    const keys = res.body.rows.map((row) => row.profit_per_xp.value);
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i - 1]).toBeGreaterThanOrEqual(keys[i]);
    }
    // The profitable rows all rank above the cost rows.
    const firstCost = keys.findIndex((key) => key < 0);
    expect(keys.slice(0, firstCost).every((key) => key >= 0)).toBe(true);
  });

  it('serves one table when asked and answers 400 for an unknown one', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'pyre_logs' })
      .expect(200);
    expect(res.body.table).toBe('pyre_logs');
    expect(res.body.count).toBe(DATA.tables.pyre_logs.length);
    expect(res.body.rows.every((row) => row.table === 'pyre_logs')).toBe(true);

    const all = await request(app).get('/api/calculators/skill/firemaking').expect(200);
    expect(all.body.table).toBe('all');

    await request(app).get('/api/calculators/skill/firemaking').query({ table: 'bonfires' }).expect(400);
    await request(app).get('/api/calculators/skill/firemaking').query({ table: '' }).expect(400);
  });

  it('prices a row from the catalogue snapshot with kind and age (no /latest needed)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs' })
      .expect(200);
    const row = res.body.rows.find((r) => r.inputs[0].name === 'Elder logs');
    expect(row.inputs[0].price).toMatchObject({
      value: 5989,
      kind: 'dump',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    // The row's figures age by the stalest instant among the priced inputs
    // that entered them — here the catalogue snapshot's own instant.
    expect(row.profit_per_action).toMatchObject({
      value: -5989,
      kind: 'live-computed',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    expect(row.cost_per_xp).toMatchObject({
      value: 13.31,
      kind: "live-computed (the row's cost over its XP)",
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
  });

  it('answers nulls with prices_known:false, naming the unknown price, never 0', async () => {
    // Drop Infernal ashes from the catalogue: every figure that needs it is
    // null, and the priced rows stay priced.
    primeCatalogue(catalogueFromFixture().filter((item) => item.name !== 'Infernal ashes'));
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'incense_ashing' })
      .expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Infernal yew incense sticks');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced).toEqual([{ name: 'Infernal ashes', reason: 'not in the item catalogue' }]);
    expect(row.inputs.find((input) => input.name === 'Infernal ashes').price.value).toBeNull();
    expect(row.inputs.find((input) => input.name === 'Infernal ashes').price.kind).toBe('unknown');
    expect(row.cost.value).toBeNull();
    expect(row.profit_per_action.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    expect(row.profit_per_hour).toBeNull();
    expect(res.body.prices_known).toBe(false);

    // The cost rows follow the same rule: an unknown log price answers a
    // null cost per XP, never a 0.
    primeCatalogue(catalogueFromFixture().filter((item) => item.name !== 'Elder logs'));
    const logs = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs' })
      .expect(200);
    const costRow = logs.body.rows.find((r) => r.inputs[0].name === 'Elder logs');
    expect(costRow.prices_known).toBe(false);
    expect(costRow.cost_per_xp.value).toBeNull();
    expect(costRow.profit_per_xp.value).toBeNull();
    expect(costRow.unpriced).toEqual([{ name: 'Elder logs', reason: 'not in the item catalogue' }]);

    // A name the catalogue does not know at all reads as its own reason.
    primeCatalogue(catalogueFromFixture().filter((item) => item.name !== 'Torstol incense sticks'));
    const missing = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'incense_herbing' })
      .expect(200);
    const missingRow = missing.body.rows.find((r) => r.output.name === 'Torstol incense sticks');
    expect(missingRow.unpriced).toEqual([
      { name: 'Torstol incense sticks', reason: 'not in the item catalogue' }
    ]);
    expect(missingRow.output.price.value).toBeNull();
    expect(missingRow.output.price.kind).toBe('unknown');
  });

  it('prices a catalogue 0 as the no-price encoding, never a free input', async () => {
    primeCatalogue(catalogueFromFixture([], { 'Elder logs': { price: 0, value: 0 } }));
    const res = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs' })
      .expect(200);
    const row = res.body.rows.find((r) => r.inputs[0].name === 'Elder logs');
    expect(row.inputs[0].price.value).toBeNull();
    expect(row.unpriced).toEqual([{ name: 'Elder logs', reason: 'no Grand Exchange price' }]);
    expect(row.prices_known).toBe(false);
    expect(row.profit_per_action.value).toBeNull();
    expect(row.cost_per_xp.value).toBeNull();
  });

  it('states profit per hour only against the actions-per-hour assumption', async () => {
    const without = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs' })
      .expect(200);
    expect(without.body.actions_per_hour).toBeNull();
    expect(without.body.rows.every((row) => row.profit_per_hour === null)).toBe(true);

    const withRate = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs', actions_per_hour: '1200' })
      .expect(200);
    const row = withRate.body.rows.find((r) => r.inputs[0].name === 'Elder logs');
    expect(withRate.body.actions_per_hour).toBe(1200);
    expect(row.profit_per_hour).toEqual({
      value: -7186800,
      actions_per_hour: 1200,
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
      { table: 'bonfires' },
      { table: '' },
      { fired_up_pieces: '3' },
      { fired_up_pieces: 'yes' },
      { pyrelord: 'yes' },
      { actions_per_hour: 'abc' },
      { actions_per_hour: '0' },
      { actions_per_hour: '-1' },
      { actions_per_hour: '1000001' }
    ];
    for (const query of bad) {
      const res = await request(app)
        .get('/api/calculators/skill/firemaking')
        .query(query)
        .expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('serves assumptions and not_covered, pinned to the module\'s lists', async () => {
    const res = await request(app).get('/api/calculators/skill/firemaking').expect(200);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining('one action'),
        expect.stringContaining('actions_per_hour'),
        expect.stringContaining('Grand Exchange sale tax'),
        expect.stringContaining('cost per XP')
      ])
    );
    expect(res.body.assumptions).toContain('The Grand Exchange sale tax is not subtracted.');
    expect(res.body.not_covered).toEqual(firemakingProfit.NOT_COVERED);
    expect(res.body.wiki.pages.map((page) => page.page)).toEqual(
      FIXTURE.source.pages.filter((page) => !page.cited_for).map((page) => page.page)
    );
  });

  it('verdicts rows from the profile and filters can_do=1', async () => {
    // No profile: no verdict fields anywhere.
    const plain = await request(app).get('/api/calculators/skill/firemaking').expect(200);
    expect(plain.body.rows.every((row) => row.can_do === undefined)).toBe(true);

    // A profile below the higher levels: the low rows stay can-do, the
    // higher ones carry their missing Firemaking level.
    seedProfile('tester', 40);
    const verdicted = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs', profile: 'tester' })
      .expect(200);
    const willow = verdicted.body.rows.find((r) => r.inputs[0].name === 'Willow logs');
    expect(willow.can_do).toBe(true);
    const maple = verdicted.body.rows.find((r) => r.inputs[0].name === 'Maple logs');
    expect(maple.can_do).toBe(false);
    expect(maple.missing_requirements).toEqual([
      expect.objectContaining({ type: 'skill', label: 'Firemaking 45' })
    ]);
    const elder = verdicted.body.rows.find((r) => r.inputs[0].name === 'Elder logs');
    expect(elder.can_do).toBe(false);
    expect(elder.missing_requirements).toEqual([
      expect.objectContaining({ type: 'skill', label: 'Firemaking 90' })
    ]);
    expect(verdicted.body.profile).toEqual({ name: 'tester' });

    // can_do=1 keeps only what the character can burn.
    const canDo = await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ table: 'logs', profile: 'tester', can_do: '1' })
      .expect(200);
    expect(canDo.body.rows.every((row) => row.can_do)).toBe(true);
    expect(canDo.body.count).toBe(canDo.body.rows.length);

    // An unknown profile answers 404 before the catalogue is read.
    await request(app)
      .get('/api/calculators/skill/firemaking')
      .query({ profile: 'nobody' })
      .expect(404);
  });

  it('starts no harvest or sync, only the cached pricing path', async () => {
    weirdgloop.getItemMapping.mockClear();
    weirdgloop.getLatestPrices.mockClear();
    weirdgloop.getLatestTimestamps.mockClear();

    await request(app).get('/api/calculators/skill/firemaking').expect(200);

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestTimestamps).toHaveBeenCalledTimes(1);
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloop.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/skill/firemaking').expect(502);
  });
});

describe('firemakingProfit.listRows (the structural no-duplicate loader)', () => {
  it('exposes every served row in the shared shape', () => {
    const rows = firemakingProfit.listRows();
    expect(rows.length).toBe(firemakingProfit.servedRows().length);
    for (const row of rows) {
      expect(row.calculator).toBe('firemaking');
      expect(typeof row.label).toBe('string');
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.skill).toBe('Firemaking');
      expect(Array.isArray(row.outputs)).toBe(true);
      for (const output of row.outputs) {
        expect(typeof output.name).toBe('string');
      }
      // Every row's wiki page is one of the transcribed calculator pages.
      expect(Object.values(firemakingProfit.TABLE_PAGES)).toContain(row.wiki_page);
    }
    // The cost rows produce no item: their outputs list is empty, so no
    // output + skill pair can collide.
    const costRows = rows.filter((row) => row.outputs.length === 0);
    expect(costRows.length).toBe(
      DATA.tables.logs.length + DATA.tables.pyre_logs.length
    );
    for (const row of costRows) {
      expect(['Burn ', 'Cremate on '].some((prefix) => row.label.startsWith(prefix))).toBe(true);
    }
    // The labels distinguish every served row: a failure message names
    // exactly one row.
    const labels = rows.map((row) => row.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('never repeats a money-maker Methods prices: the seed output stays absent', () => {
    // The built-in seeds' Firemaking output (data/seed-methods.json): the
    // ashing row that would share the output item + skill pair is dropped
    // from the served list, so calculatorsNoMethodDuplicates.test.js passes.
    const seedOutput = 'Infernal magic incense sticks';
    const labels = firemakingProfit.listRows().map((row) => row.label);
    expect(labels).not.toContain('Coat Magic incense sticks with Infernal ashes');
    // And the loader's outputs never carry it, while the transcription still
    // mirrors the wiki table's row (the filter is the app's own complement
    // rule, not an omission).
    const loaderOutputs = firemakingProfit
      .listRows()
      .flatMap((row) => row.outputs.map((o) => o.name));
    expect(loaderOutputs).not.toContain(seedOutput);
    const dataOutputs = firemakingProfit
      .tables()
      .flatMap((table) =>
        firemakingProfit.getRows(table).map((row) => row.ashed_stick || row.herbed_stick || row.stick)
      );
    expect(dataOutputs).toContain(seedOutput);
  });
});
