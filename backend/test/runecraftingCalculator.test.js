const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The Runecrafting money-maker (GET /api/calculators/skill/runecrafting) is
// pinned to the wiki calculators it transcribes: the recorded fixture
// (fixtures/runecrafting-calculator.json) holds
// Calculator:Runecrafting/Multiple runes as of revision 37207183 and
// Calculator:Runecrafting/Combination runes as of revision 36690198, with the
// rendered figures of seven sample rows — one per family the two calculators
// price (a plain elemental row, the Explorer's ring's stated bonus rune, the
// Arcane apoterrasaur totem perk stacked with it, the Soul rune's own 3/5
// formula, the Armadyl rune's Dust of Armadyl secondary, a combination
// method, and an impure-essence row the page states no XP for). The suite
// primes the catalogue with the fixture's recorded prices and pins the route's
// arithmetic to the wiki's own numbers; changing any recorded price by one
// coin moves the profit and the pin goes red.

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const weirdgloop = require('../src/services/weirdgloop');
const runecraftingProfit = require('../src/services/runecraftingProfit');
const FIXTURE = require('./fixtures/runecrafting-calculator.json');
const DATA = require('../src/data/runecrafting-calculator.json');

// A catalogue that prices exactly the fixture's recorded names (plus any
// extra names a test passes). The mock's /latest answers no runecrafting
// item, so every figure prices from the catalogue snapshot, kind 'dump'.
function catalogueFromFixture(extra = [], overrides = {}) {
  const items = Object.entries(FIXTURE.prices_at_record_time).map(([name, price], i) => ({
    id: 60000 + i,
    name,
    examine: 'A runecrafting item.',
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

function seedProfile(name, runecraftingLevel) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  run(
    `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
     VALUES (?, 'Runecrafting', ?, 0, 0)`,
    [name, runecraftingLevel]
  );
}

// The served row a fixture sample describes: the output rune at its
// multiplier and essence type, or the combination method at its element.
function findSampleRow(rows, sample) {
  return rows.find((r) => {
    if (r.output.name !== sample.output) return false;
    if (sample.table === 'combination') return r.element === sample.element;
    return r.multiplier === sample.multiplier && r.essence_type === sample.essence_type;
  });
}

describe('the recorded fixture reproduces the wiki calculators (the cited revisions)', () => {
  it("carries the cited pages and revisions in the route's wiki block", async () => {
    const res = await request(app).get('/api/calculators/skill/runecrafting').expect(200);
    expect(res.body.wiki.page).toBe('Calculator:Runecrafting');
    expect(res.body.wiki.accessed).toBe(FIXTURE.source.accessed);
    const cited = res.body.wiki.pages.map((page) => page.page);
    // The two transcribed calculator pages are cited with their recorded
    // identity; the fixture's further pages are cited for the route's
    // not_covered statements and name no served row.
    for (const page of FIXTURE.source.pages.filter((p) => !p.cited_for)) {
      expect(cited).toContain(page.page);
    }
    const multipleRunes = res.body.wiki.pages.find(
      (p) => p.page === 'Calculator:Runecrafting/Multiple runes'
    );
    expect(multipleRunes).toMatchObject({
      page_id: 70297,
      revision_id: FIXTURE.source.pages[0].revision_id,
      revision_timestamp: FIXTURE.source.pages[0].revision_timestamp
    });
    const combination = res.body.wiki.pages.find(
      (p) => p.page === 'Calculator:Runecrafting/Combination runes'
    );
    expect(combination).toMatchObject({
      page_id: 244807,
      revision_id: FIXTURE.source.pages[1].revision_id,
      revision_timestamp: FIXTURE.source.pages[1].revision_timestamp
    });
  });

  it("reproduces the Multiple runes table's Water rune cell (rune essence, 1x, level 5)", async () => {
    const rendered = FIXTURE.sample_rows[0].rendered;
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes' })
      .expect(200);
    const row = findSampleRow(res.body.rows, FIXTURE.sample_rows[0]);
    expect(row).toBeDefined();
    expect(row.level).toBe(5);
    expect(row.xp_per_action).toEqual({ value: 6, kind: 'wiki-stated' });
    expect(row.inputs).toHaveLength(1);
    expect(row.inputs[0]).toMatchObject({ role: 'essence', name: 'Rune essence', quantity: 1 });
    expect(row.inputs[0].price.value).toBe(279);
    expect(row.output.price.value).toBe(rendered.revenue);
    expect(row.expected_quantity).toBe(rendered.expected_quantity);
    // Profit per essence: 23 - 279 = -256 — red when any recorded price moves
    // one coin.
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.profit_per_xp);
  });

  it("applies the Explorer's ring's stated bonus rune to an elemental row (the page's own 10%)", async () => {
    const sample = FIXTURE.sample_rows[1];
    const rendered = sample.rendered;
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes', explorers_ring: 'true' })
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.expected_quantity).toBe(rendered.expected_quantity);
    expect(row.expected_quantity).toBe(sample.multiplier + 0.1);
    expect(row.revenue_per_action.value).toBe(rendered.revenue);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.profit_per_xp);
    expect(row.boost_applied).toBe(true);
    // The stated effect rides with the boost's own assumption line.
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining("explorers_ring=true applies")])
    );
    // The same row without the toggle keeps the calculator's own quantity.
    const plain = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes' })
      .expect(200);
    const plainRow = findSampleRow(plain.body.rows, sample);
    expect(plainRow.expected_quantity).toBe(sample.multiplier);
    expect(plainRow.boost_applied).toBe(false);
  });

  it('applies the Arcane apoterrasaur totem perk, stacked with the ring, to elemental rows only', async () => {
    const sample = FIXTURE.sample_rows[2];
    const rendered = sample.rendered;
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes', explorers_ring: 'true', arcane_totem: 'tier_2' })
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    // 4 x fire rune + the ring's 0.1 + the totem's stated +2 = 6.1.
    expect(row.expected_quantity).toBe(rendered.expected_quantity);
    expect(row.expected_quantity).toBe(6.1);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.profit_per_xp);
    expect(res.body.boost_effects).toEqual([
      {
        boost: 'explorers_ring',
        bonus_quantity: 0.1,
        runes: DATA.boosts.explorers_ring.runes,
        kind: 'wiki-stated'
      },
      {
        boost: 'arcane_totem',
        tier: 'tier_2',
        multiplier_bonus: 2,
        runes: DATA.boosts.explorers_ring.runes,
        kind: 'wiki-stated'
      }
    ]);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('arcane_totem=tier_1|tier_2 applies')])
    );

    // A cosmic row is not an elemental rune: its quantity is untouched.
    const cosmic = res.body.rows.find((r) => r.output.name === 'Cosmic rune' && r.multiplier === 1);
    expect(cosmic.expected_quantity).toBe(1);
    expect(cosmic.boost_applied).toBe(false);
  });

  it("reproduces the Soul rune cell's own 3/5 formula", async () => {
    const sample = FIXTURE.sample_rows[3];
    const rendered = sample.rendered;
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes' })
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.level).toBe(90);
    expect(row.xp_per_action.value).toBe(275);
    expect(row.output.quantity).toBe(0.6);
    expect(row.expected_quantity).toBe(0.6);
    expect(row.revenue_per_action.value).toBe(rendered.revenue);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.profit_per_xp);
  });

  it("reproduces the Armadyl rune cell with its Dust of Armadyl secondary", async () => {
    const sample = FIXTURE.sample_rows[4];
    const rendered = sample.rendered;
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes' })
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.level).toBe(72);
    expect(row.inputs.map((input) => input.name)).toEqual(['Pure essence', 'Dust of Armadyl']);
    expect(row.inputs.find((input) => input.name === 'Dust of Armadyl').price.value).toBe(10248);
    // Cost 14 + 10248 = 10262; revenue 7 x 2467 = 17269; profit 7007.
    expect(row.cost.value).toBe(rendered.cost);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    // The page states no XP for the Armadyl rune: the profit per XP is a
    // null, never a guessed figure.
    expect(row.xp_per_action).toEqual({ value: null, kind: null });
    expect(row.profit_per_xp.value).toBeNull();
  });

  it("reproduces the Combination runes table's Mist rune method 1 (Air rune at Water altar)", async () => {
    const sample = FIXTURE.sample_rows[5];
    const rendered = sample.rendered;
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination' })
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.altar).toBe('Water altar');
    expect(row.element).toBe('Air rune');
    expect(row.inputs.map((input) => input.name)).toEqual(['Air rune', 'Pure essence']);
    expect(row.xp_per_action.value).toBe(8);
    expect(row.cost.value).toBe(rendered.cost);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.profit_per_xp);
    // The ring does not reach a combination row.
    const boosted = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination', explorers_ring: 'true' })
      .expect(200);
    const boostedRow = findSampleRow(boosted.body.rows, sample);
    expect(boostedRow.expected_quantity).toBe(1);
    expect(boostedRow.profit_per_action.value).toBe(rendered.profit);
  });

  it('answers the impure-essence row whose XP the page states nothing for', async () => {
    const sample = FIXTURE.sample_rows[6];
    const rendered = sample.rendered;
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes' })
      .expect(200);
    const row = findSampleRow(res.body.rows, sample);
    expect(row.level).toBe(1);
    expect(row.essence_type).toBe('Impure essence');
    expect(row.xp_per_action).toEqual({ value: null, kind: null });
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBeNull();
  });

  it('is red when an input price changes by one coin: the profit moves off the recorded figure', async () => {
    const baseline = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination' })
      .expect(200);
    const baselineRow = findSampleRow(baseline.body.rows, FIXTURE.sample_rows[5]);
    expect(baselineRow.profit_per_action.value).toBe(980);
    expect(baselineRow.profit_per_xp.value).toBe(122.5);

    primeCatalogue(catalogueFromFixture([], { 'Air rune': { price: 18, value: 18 } }));
    const moved = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination' })
      .expect(200);
    const movedRow = findSampleRow(moved.body.rows, FIXTURE.sample_rows[5]);
    expect(movedRow.profit_per_action.value).toBe(979);
    expect(movedRow.profit_per_action.value).not.toBe(baselineRow.profit_per_action.value);
    expect(movedRow.profit_per_xp.value).not.toBe(122.5);
  });

  it('transcribes the sample rows exactly as the fixture records them (no transcription drift)', () => {
    for (const sample of FIXTURE.sample_rows) {
      const rows = runecraftingProfit.getRows(sample.table);
      const row = rows.find((r) =>
        sample.table === 'combination'
          ? r.output === sample.output && r.element === sample.element
          : r.output === sample.output &&
            r.multiplier === sample.multiplier &&
            r.essence_type === sample.essence_type
      );
      expect(row).toBeDefined();
      if (sample.level !== undefined) expect(row.level).toBe(sample.level);
      expect(row.xp).toBe(sample.xp);
      expect(Object.keys(sample.inputs)).toEqual(row.inputs.map((input) => input.name));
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
    const res = await request(app).get('/api/calculators/skill/runecrafting').expect(200);
    expect(res.body.boosts).toEqual({ explorers_ring: false, arcane_totem: 'none' });
    expect(res.body.boost_effects).toEqual([]);
    expect(res.body.assumptions.some((line) => line.includes('explorers_ring=true'))).toBe(false);
    expect(res.body.assumptions.some((line) => line.includes('arcane_totem='))).toBe(false);
    expect(res.body.not_covered).toEqual(runecraftingProfit.NOT_COVERED);
  });

  it('prices no boost the pages state no quantity for', async () => {
    const res = await request(app).get('/api/calculators/skill/runecrafting').expect(200);
    const text = res.body.not_covered.join(' ');
    expect(text).toContain('Morytania legs');
    expect(text).toContain('runic attuner');
    expect(text).toContain('energy-dependent');
    expect(text).toContain('nightmare outfit');
    expect(text).toContain('mobile altar');
    expect(text).toContain('The abyss and the Runecrafting pouches');
    expect(text).toContain("binding-necklace charges and Magic Imbue");
    expect(text).toContain('Air rune');
    expect(text).toContain('Nature rune');
    expect(text).toContain('sale tax');
  });

  it('validates the totem choice (400 on an unknown tier)', async () => {
    await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ arcane_totem: 'tier_3' })
      .expect(400);
    await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ arcane_totem: 'none' })
      .expect(200);
  });
});

describe('GET /api/calculators/skill/runecrafting', () => {
  it('serves every transcribed row minus Methods\' own outputs, ranked by profit per XP', async () => {
    const res = await request(app).get('/api/calculators/skill/runecrafting').expect(200);
    expect(res.body.count).toBe(runecraftingProfit.listRows().length);
    expect(res.body.ranked_by).toBe('profit_per_xp');
    expect(res.body.rows.every((row) => ['runes', 'combination'].includes(row.table))).toBe(true);
    // The served data is the whole transcription minus only the Methods-
    // featured rows (the air rune in both essence types at every multiplier,
    // and the nature rune's two).
    const servedOutputs = res.body.rows.map((row) => row.output.name);
    expect(servedOutputs).not.toContain('Air rune');
    expect(servedOutputs).not.toContain('Nature rune');
    const dataRows = runecraftingProfit
      .tables()
      .flatMap((table) => runecraftingProfit.getRows(table));
    const dropped = dataRows.filter((row) =>
      runecraftingProfit.METHOD_OUTPUTS.includes(row.output)
    ).length;
    expect(dropped).toBe(26);
    expect(res.body.count).toBe(dataRows.length - dropped);
    // The recorded catalogue prices every fixture name, so the whole list is
    // priced. The rows with no stated XP rank last among the priced ones
    // (their profit per XP is a null), the rest best-first.
    expect(res.body.prices_known).toBe(true);
    const keys = res.body.rows.map((row) => row.profit_per_xp.value);
    const numberKeys = keys.filter((key) => key !== null);
    for (let i = 1; i < numberKeys.length; i++) {
      expect(numberKeys[i - 1]).toBeGreaterThanOrEqual(numberKeys[i]);
    }
    // Every null sits behind every number.
    const firstNull = keys.indexOf(null);
    if (firstNull !== -1) {
      expect(keys.slice(firstNull).every((key) => key === null)).toBe(true);
    }
  });

  it('serves one table when asked and answers 400 for an unknown one', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination' })
      .expect(200);
    expect(res.body.table).toBe('combination');
    expect(res.body.count).toBe(DATA.tables.combination.length);
    expect(res.body.rows.every((row) => row.table === 'combination')).toBe(true);

    const all = await request(app).get('/api/calculators/skill/runecrafting').expect(200);
    expect(all.body.table).toBe('all');

    await request(app).get('/api/calculators/skill/runecrafting').query({ table: 'ourania' }).expect(400);
    await request(app).get('/api/calculators/skill/runecrafting').query({ table: '' }).expect(400);
  });

  it('prices a row from the catalogue snapshot with kind and age (no /latest needed)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes' })
      .expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Law rune' && r.multiplier === 1);
    expect(row.output.price).toMatchObject({
      value: 390,
      kind: 'dump',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    // The profit ages by the stalest instant among the priced inputs that
    // entered it — here the catalogue snapshot's own instant.
    expect(row.profit_per_action).toMatchObject({
      value: 376,
      kind: 'live-computed',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
  });

  it('answers nulls with prices_known:false, naming the unknown price, never 0', async () => {
    // Drop Pure essence from the catalogue: every figure that needs it is
    // null, and the priced rune-essence rows stay priced.
    primeCatalogue(
      catalogueFromFixture().filter((item) => item.name !== 'Pure essence')
    );
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination' })
      .expect(200);

    const row = res.body.rows.find((r) => r.output.name === 'Mist rune' && r.element === 'Air rune');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced).toEqual([{ name: 'Pure essence', reason: 'not in the item catalogue' }]);
    expect(row.inputs.find((input) => input.name === 'Pure essence').price.value).toBeNull();
    expect(row.inputs.find((input) => input.name === 'Pure essence').price.kind).toBe('unknown');
    expect(row.inputs.find((input) => input.name === 'Pure essence').cost).toBeNull();
    expect(row.cost.value).toBeNull();
    expect(row.profit_per_action.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    expect(row.profit_per_hour).toBeNull();
    expect(res.body.prices_known).toBe(false);

    // A name the catalogue does not know at all reads as its own reason.
    primeCatalogue(
      catalogueFromFixture().filter((item) => item.name !== 'Mist rune')
    );
    const missing = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination' })
      .expect(200);
    const missingRow = missing.body.rows.find(
      (r) => r.output.name === 'Mist rune' && r.element === 'Air rune'
    );
    expect(missingRow.unpriced).toEqual([
      { name: 'Mist rune', reason: 'not in the item catalogue' }
    ]);
    expect(missingRow.output.price.value).toBeNull();
    expect(missingRow.output.price.kind).toBe('unknown');
  });

  it('prices a catalogue 0 as the no-price encoding, never a free input', async () => {
    primeCatalogue(catalogueFromFixture([], { 'Rune essence': { price: 0, value: 0 } }));
    const res = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes' })
      .expect(200);
    const row = res.body.rows.find(
      (r) => r.output.name === 'Mind rune' && r.multiplier === 1 && r.essence_type === 'Rune essence'
    );
    expect(row.inputs[0].price.value).toBeNull();
    expect(row.unpriced).toEqual([{ name: 'Rune essence', reason: 'no Grand Exchange price' }]);
    expect(row.prices_known).toBe(false);
    expect(row.profit_per_action.value).toBeNull();
  });

  it('states profit per hour only against the actions-per-hour assumption', async () => {
    const without = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination' })
      .expect(200);
    expect(without.body.actions_per_hour).toBeNull();
    expect(without.body.rows.every((row) => row.profit_per_hour === null)).toBe(true);

    const withRate = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination', actions_per_hour: '1000' })
      .expect(200);
    const row = withRate.body.rows.find(
      (r) => r.output.name === 'Mist rune' && r.element === 'Air rune'
    );
    expect(withRate.body.actions_per_hour).toBe(1000);
    expect(row.profit_per_hour).toEqual({
      value: 980000,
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
      { table: 'ourania' },
      { table: '' },
      { explorers_ring: 'yes' },
      { explorers_ring: '2' },
      { arcane_totem: 'tier_3' },
      { arcane_totem: '' },
      { actions_per_hour: 'abc' },
      { actions_per_hour: '0' },
      { actions_per_hour: '-1' },
      { actions_per_hour: '1000001' }
    ];
    for (const query of bad) {
      const res = await request(app)
        .get('/api/calculators/skill/runecrafting')
        .query(query)
        .expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('serves assumptions and not_covered, pinned to the module\'s lists', async () => {
    const res = await request(app).get('/api/calculators/skill/runecrafting').expect(200);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining('one action'),
        expect.stringContaining('actions_per_hour'),
        expect.stringContaining('Grand Exchange sale tax'),
        expect.stringContaining('multiplier the row states')
      ])
    );
    expect(res.body.assumptions).toContain('The Grand Exchange sale tax is not subtracted.');
    expect(res.body.not_covered).toEqual(runecraftingProfit.NOT_COVERED);
    expect(res.body.wiki.pages.map((page) => page.page)).toEqual(
      FIXTURE.source.pages.filter((page) => !page.cited_for).map((page) => page.page)
    );
  });

  it('verdicts rows from the profile and filters can_do=1', async () => {
    // No profile: no verdict fields anywhere.
    const plain = await request(app).get('/api/calculators/skill/runecrafting').expect(200);
    expect(plain.body.rows.every((row) => row.can_do === undefined)).toBe(true);

    // A profile below most multiplier levels: the low rows stay can-do.
    seedProfile('tester', 30);
    const verdicted = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes', profile: 'tester' })
      .expect(200);
    const water = verdicted.body.rows.find(
      (r) => r.output.name === 'Water rune' && r.multiplier === 1 && r.essence_type === 'Rune essence'
    );
    expect(water.can_do).toBe(true);
    const astral = verdicted.body.rows.find(
      (r) => r.output.name === 'Astral rune' && r.multiplier === 2
    );
    expect(astral.can_do).toBe(false);
    expect(astral.missing_requirements).toEqual([
      expect.objectContaining({ type: 'skill', label: 'Runecrafting 82' })
    ]);
    expect(verdicted.body.profile).toEqual({ name: 'tester' });

    // can_do=1 keeps only what the character can craft.
    const canDo = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'runes', profile: 'tester', can_do: '1' })
      .expect(200);
    expect(canDo.body.rows.every((row) => row.can_do)).toBe(true);
    expect(canDo.body.count).toBe(canDo.body.rows.length);

    // The combination rows state no level: nothing to check, always can-do.
    const combinations = await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ table: 'combination', profile: 'tester' })
      .expect(200);
    expect(combinations.body.rows.every((row) => row.can_do)).toBe(true);

    // An unknown profile answers 404 before the catalogue is read.
    await request(app)
      .get('/api/calculators/skill/runecrafting')
      .query({ profile: 'nobody' })
      .expect(404);
  });

  it('starts no harvest or sync, only the cached pricing path', async () => {
    weirdgloop.getItemMapping.mockClear();
    weirdgloop.getLatestPrices.mockClear();
    weirdgloop.getLatestTimestamps.mockClear();

    await request(app).get('/api/calculators/skill/runecrafting').expect(200);

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestTimestamps).toHaveBeenCalledTimes(1);
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloop.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/skill/runecrafting').expect(502);
  });
});

describe('runecraftingProfit.listRows (the structural no-duplicate loader)', () => {
  it('exposes every served row in the shared shape', () => {
    const rows = runecraftingProfit.listRows();
    expect(rows.length).toBe(runecraftingProfit.rows().length);
    for (const row of rows) {
      expect(row.calculator).toBe('runecrafting');
      expect(typeof row.label).toBe('string');
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.skill).toBe('Runecrafting');
      expect(row.outputs).toHaveLength(1);
      expect(typeof row.outputs[0].name).toBe('string');
      // Every row's wiki page is one of the transcribed calculator pages.
      expect(Object.values(runecraftingProfit.TABLE_PAGES)).toContain(row.wiki_page);
    }
    // The labels distinguish every served row: one rune's rows name their
    // multiplier and essence type, and a combination's two methods name their
    // element and altar — so a failure message names exactly one row.
    const labels = rows.map((row) => row.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('never repeats a money-maker Methods prices: the seed outputs stay absent', () => {
    // The built-in seeds' Runecrafting outputs (data/seed-methods.json): the
    // calculator rows that would share the output item + skill pair are
    // dropped from the served list, so calculatorsNoMethodDuplicates.test.js
    // passes.
    const seedOutputs = ['Air rune', 'Nature rune'];
    const labels = runecraftingProfit.listRows().map((row) => row.label);
    for (const output of seedOutputs) {
      expect(labels.some((label) => label.startsWith(output))).toBe(false);
    }
    // And the loader's outputs never carry them, while the transcription
    // still mirrors the wiki table's rows (the filter is the app's own
    // complement rule, not an omission).
    const loaderOutputs = runecraftingProfit
      .listRows()
      .flatMap((row) => row.outputs.map((o) => o.name));
    for (const output of seedOutputs) {
      expect(loaderOutputs).not.toContain(output);
    }
    const dataOutputs = runecraftingProfit
      .tables()
      .flatMap((table) => runecraftingProfit.getRows(table).map((row) => row.output));
    for (const output of seedOutputs) {
      expect(dataOutputs).toContain(output);
    }
  });
});
