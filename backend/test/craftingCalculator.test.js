const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The Crafting money-maker (GET /api/calculators/skill/crafting) is pinned to
// the wiki calculators it transcribes: the recorded fixture
// (fixtures/crafting-calculator.json) holds the six Calculator:Crafting/* pages
// with their revisions and the rendered figures of seven sample rows — one per
// family (gem cutting, jewellery plain and stringing, tanner-route hides,
// glass, pottery, battlestaves in two purchase variants). The suite primes the
// catalogue with the fixture's recorded prices and pins the route's arithmetic
// to the wiki's own numbers; changing any recorded price by one coin moves the
// profit and the pin goes red.

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const weirdgloop = require('../src/services/weirdgloop');
const craftingProfit = require('../src/services/craftingProfit');
const FIXTURE = require('./fixtures/crafting-calculator.json');
const DATA = require('../src/data/crafting-calculator.json');

const round2 = (value) => Math.round(value * 100) / 100;

function seedProfile(name, craftingLevel) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  run(
    `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
     VALUES (?, 'Crafting', ?, 0, 0)`,
    [name, craftingLevel]
  );
}

// A catalogue that prices exactly the fixture's recorded names (plus any
// extra names a test passes). The mock's /latest answers no crafting item,
// so every figure prices from the catalogue snapshot, kind 'dump'.
function catalogueFromFixture(extra = [], overrides = {}) {
  const items = Object.entries(FIXTURE.prices_at_record_time).map(([name, price], i) => ({
    id: 50000 + i,
    name,
    examine: 'A crafting item.',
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

describe('the recorded fixture reproduces the wiki calculators (the cited revisions)', () => {
  it('carries the cited pages and revisions in the route\'s wiki block', async () => {
    const res = await request(app).get('/api/calculators/skill/crafting').expect(200);
    expect(res.body.wiki.page).toBe('Calculator:Crafting');
    expect(res.body.wiki.accessed).toBe(FIXTURE.source.accessed);
    const cited = res.body.wiki.pages.map((page) => page.page);
    for (const page of FIXTURE.source.pages.filter((p) => !p.cited_for)) {
      expect(cited).toContain(page.page);
    }
    const gemCutting = res.body.wiki.pages.find((p) => p.page === 'Calculator:Crafting/Gem cutting');
    expect(gemCutting).toMatchObject({
      page_id: 74640,
      revision_id: FIXTURE.source.pages[0].revision_id,
      revision_timestamp: FIXTURE.source.pages[0].revision_timestamp
    });
  });

  it('reproduces the gem-cutting table\'s Sapphire row, plain and with the crystal chisel', async () => {
    const rendered = FIXTURE.sample_rows[0].rendered;
    const plain = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'gem_cutting' })
      .expect(200);
    const row = plain.body.rows.find((r) => r.output.name === 'Sapphire');
    expect(row).toBeDefined();
    expect(row.level).toBe(20);
    expect(row.xp_per_action.value).toBe(50);
    expect(row.inputs).toHaveLength(1);
    expect(row.inputs[0]).toMatchObject({ role: 'uncut gem', name: 'Uncut sapphire', quantity: 1 });
    expect(row.inputs[0].price.value).toBe(rendered.uncut_price);
    expect(row.output.price.value).toBe(rendered.cut_price);
    // Profit per gem: 229 - 205 = 24 — red when any recorded price moves one coin.
    expect(row.profit_per_action.value).toBe(rendered.profit_per_gem);
    // Coins/XP: 24 / 50 = 0.48 exactly; the calculator's own column rounds to
    // one decimal (0.5) — the fixture pins both.
    expect(row.profit_per_xp.value).toBe(rendered.profit_per_xp_exact);
    expect(rendered.profit_per_xp_exact).toBeCloseTo(rendered.profit_per_xp_displayed, 0);

    // The crystal chisel: the calculator's own second table (2% doubled gem,
    // 1500/56 recharge), transcribed term for term.
    const chisel = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'gem_cutting', crystal_chisel: 'true' })
      .expect(200);
    const chiselRow = chisel.body.rows.find((r) => r.output.name === 'Sapphire');
    expect(chiselRow.crystal_chisel_applied).toBe(true);
    const expected =
      0.98 * (rendered.cut_price - rendered.uncut_price) +
      0.02 * (2 * rendered.cut_price - rendered.uncut_price) -
      0.02 * (1500 / 56);
    expect(chiselRow.profit_per_action.value).toBe(round2(expected));
    expect(chiselRow.profit_per_action.value).toBe(rendered.profit_per_gem_chisel_exact);
    expect(chiselRow.profit_per_xp.value).toBe(rendered.profit_per_xp_chisel_exact);
    // The calculator's chisel table covers five gems only; an uncovered gem
    // keeps its plain figures and says so.
    const onyx = chisel.body.rows.find((r) => r.output.name === 'Onyx');
    expect(onyx.crystal_chisel_applied).toBe(false);
    expect(onyx.note).toBe("the calculator's crystal-chisel table does not cover this gem");
    expect(onyx.profit_per_action.value).toBe(
      plain.body.rows.find((r) => r.output.name === 'Onyx').profit_per_action.value
    );
    expect(chisel.body.boost_effects).toEqual([
      {
        boost: 'crystal_chisel',
        double_chance: 0.02,
        recharge_per_gem: 1500 / 56,
        gems: DATA.boosts.crystal_chisel.gems,
        kind: 'wiki-stated'
      }
    ]);
    expect(chisel.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('crystal-chisel table')])
    );
  });

  it('reproduces the Gold tab\'s Gold ring row at the recorded prices', async () => {
    const rendered = FIXTURE.sample_rows[1].rendered;
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'jewellery' })
      .expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Gold ring');
    expect(row.level).toBe(5);
    expect(row.xp_per_action.value).toBe(15);
    expect(row.inputs[0].price.value).toBe(rendered.material_cost);
    expect(row.output.price.value).toBe(rendered.item_price);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.coins_per_xp);
  });

  it('reproduces the Cut gems tab\'s strung Sapphire amulet row (the stringing family)', async () => {
    const rendered = FIXTURE.sample_rows[2].rendered;
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'jewellery' })
      .expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Sapphire amulet');
    expect(row.level).toBe(24);
    expect(row.xp_per_action.value).toBe(69);
    expect(row.inputs.map((input) => input.name)).toEqual(['Sapphire', 'Gold bar', 'Ball of wool']);
    expect(row.cost.value).toBe(rendered.material_cost);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.coins_per_xp);
  });

  it('reproduces the tanner route\'s Green dragonhide boots row with its wiki-stated tanning fee', async () => {
    const rendered = FIXTURE.sample_rows[3].rendered;
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'leather' })
      .expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Green dragonhide boots');
    expect(row.family).toBe('Green dragonhide');
    expect(row.inputs[0]).toMatchObject({ role: 'hide', name: 'Green dragonhide', quantity: 1 });
    expect(row.inputs[0].price.value).toBe(580);
    // The tanner's fee is the wiki's own coin constant (20 per hide), inside
    // the cost: 580 + 20 = 600.
    expect(row.tanning_fee).toEqual({ value: 20, kind: 'wiki-stated' });
    expect(row.fee_cost).toBe(20);
    expect(row.cost.value).toBe(rendered.material_cost);
    expect(row.output.price.value).toBe(rendered.item_price);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.coins_per_xp);
  });

  it('reproduces the Glass table\'s Beer glass row at the recorded prices', async () => {
    const rendered = FIXTURE.sample_rows[4].rendered;
    const res = await request(app).get('/api/calculators/skill/crafting').query({ table: 'glass' }).expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Beer glass');
    expect(row.inputs[0]).toMatchObject({ role: 'molten glass', name: 'Molten glass', quantity: 1 });
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.coins_per_xp);
  });

  it('reproduces the Clay tab\'s Bowl row at the recorded prices', async () => {
    const rendered = FIXTURE.sample_rows[5].rendered;
    const res = await request(app).get('/api/calculators/skill/crafting').query({ table: 'pottery' }).expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Bowl' && r.inputs[0].name === 'Clay');
    expect(row.level).toBe(8);
    expect(row.xp_per_action.value).toBe(33);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.coins_per_xp);
  });

  it('reproduces the Water battlestaff row in two of the calculator\'s four purchase variants', async () => {
    const rendered = FIXTURE.sample_rows[6].rendered;
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'battlestaves' })
      .expect(200);
    const row = res.body.rows.find(
      (r) => r.output.name === 'Water battlestaff' && r.variant === 'orb_and_staff'
    );
    expect(row.label).toBe('Water battlestaff (bought orb + battlestaff)');
    expect(row.xp_per_action.value).toBe(100);
    expect(row.inputs.map((input) => input.name)).toEqual([
      'Unpowered orb',
      'Cosmic rune',
      'Battlestaff'
    ]);
    expect(row.inputs.find((input) => input.name === 'Cosmic rune').quantity).toBe(3);
    expect(row.cost.value).toBe(rendered.material_cost);
    expect(row.profit_per_action.value).toBe(rendered.profit);
    expect(row.profit_per_xp.value).toBe(rendered.profit_per_xp);

    // The powered-orb variant prices the charged orb and no cosmic runes.
    const powered = res.body.rows.find(
      (r) => r.output.name === 'Water battlestaff' && r.variant === 'powered_orb_and_staff'
    );
    expect(powered.inputs.map((input) => input.name)).toEqual(['Water orb', 'Battlestaff']);
    expect(powered.cost.value).toBe(rendered.powered_orb_material_cost);
    expect(powered.profit_per_action.value).toBe(rendered.powered_orb_profit);

    // Naff's Knockoff Staves: the staff at the wiki's own 7,000-coin shop
    // price, a wiki-stated constant with no price age of its own.
    const naff = res.body.rows.find(
      (r) => r.output.name === 'Water battlestaff' && r.variant === 'orb_and_naff'
    );
    const staff = naff.inputs.find((input) => input.name === 'Battlestaff');
    expect(staff.price).toEqual({
      value: 7000,
      kind: 'wiki-stated (shop price)',
      fetched_at: null,
      age_seconds: null
    });
    expect(naff.cost.value).toBe(302 + 3 * 210 + 7000);
    expect(naff.profit_per_action.value).toBe(4794 - (302 + 3 * 210 + 7000));
  });

  it('is red when an input price changes by one coin: the profit moves off the recorded figure', async () => {
    const baseline = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'jewellery' })
      .expect(200);
    const baselineRow = baseline.body.rows.find((r) => r.output.name === 'Gold ring');
    expect(baselineRow.profit_per_action.value).toBe(-1624);

    primeCatalogue(
      catalogueFromFixture([], { 'Gold bar': { price: 2007, value: 2007 } })
    );
    const moved = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'jewellery' })
      .expect(200);
    const movedRow = moved.body.rows.find((r) => r.output.name === 'Gold ring');
    expect(movedRow.profit_per_action.value).toBe(-1625);
    expect(movedRow.profit_per_action.value).not.toBe(baselineRow.profit_per_action.value);
    expect(movedRow.profit_per_xp.value).not.toBe(-108.27);
  });

  it('transcribes the sample rows exactly as the fixture records them (no transcription drift)', () => {
    // Each sample's recorded page, level and XP are the transcription's own.
    const gem = craftingProfit.getRows('gem_cutting').find((r) => r.output === 'Sapphire');
    expect(gem.level).toBe(FIXTURE.sample_rows[0].level);
    expect(gem.xp).toBe(FIXTURE.sample_rows[0].xp);
    expect(gem.crystal_chisel_table).toBe(true);
    const goldRing = craftingProfit.getRows('jewellery').find((r) => r.output === 'Gold ring');
    expect(goldRing.level).toBe(FIXTURE.sample_rows[1].level);
    expect(goldRing.xp).toBe(FIXTURE.sample_rows[1].xp);
    const amulet = craftingProfit.getRows('jewellery').find((r) => r.output === 'Sapphire amulet');
    expect(amulet.level).toBe(FIXTURE.sample_rows[2].level);
    expect(amulet.xp).toBe(FIXTURE.sample_rows[2].xp);
    expect(amulet.inputs.map((input) => input.name)).toEqual(
      Object.keys(FIXTURE.sample_rows[2].inputs)
    );
    const boots = craftingProfit.getRows('leather').find((r) => r.output === 'Green dragonhide boots');
    expect(boots.level).toBe(FIXTURE.sample_rows[3].level);
    expect(boots.xp).toBe(FIXTURE.sample_rows[3].xp);
    expect(boots.tanning_fee).toBe(FIXTURE.sample_rows[3].tanning_fee);
    const beer = craftingProfit.getRows('glass').find((r) => r.output === 'Beer glass');
    expect(beer.level).toBe(FIXTURE.sample_rows[4].level);
    expect(beer.xp).toBe(FIXTURE.sample_rows[4].xp);
    const bowl = craftingProfit.getRows('pottery').find(
      (r) => r.output === 'Bowl' && r.inputs[0].name === 'Clay'
    );
    expect(bowl.level).toBe(FIXTURE.sample_rows[5].level);
    expect(bowl.xp).toBe(FIXTURE.sample_rows[5].xp);
    const water = craftingProfit.getRows('battlestaves').find(
      (r) => r.output === 'Water battlestaff' && r.variant === 'orb_and_staff'
    );
    expect(water.level).toBe(FIXTURE.sample_rows[6].level);
    expect(water.xp).toBe(FIXTURE.sample_rows[6].xp);
    // Every sample's cited page is in the fixture's and the data file's source
    // lists with the same revision.
    for (const sample of FIXTURE.sample_rows) {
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
  it('applies the scroll of dexterity\'s stated chances to rows crafted from three or more of the same material', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'leather', scroll_of_dexterity: 'true' })
      .expect(200);

    // Green dragonhide shield: 4 hides + 80 fee; the scroll saves one green
    // dragon leather at the scroll page's stated 25% chance.
    const shield = res.body.rows.find((r) => r.output.name === 'Green dragonhide shield');
    expect(shield.scroll_save).toMatchObject({ input_name: 'Green dragonhide', chance: 0.25, base_chance: 0.25 });
    expect(shield.inputs[0].saved_by_scroll).toBe(true);
    expect(shield.cost.value).toBe(round2((580 * 4 + 80) * 0.75));

    // Snakeskin body: 15 hides, the scroll page's stated 30% for Snakeskin.
    const snake = res.body.rows.find((r) => r.output.name === 'Snakeskin body');
    expect(snake.scroll_save.chance).toBe(0.3);
    expect(snake.cost.value).toBe(round2((804 * 15 + 300) * 0.7));

    // Rows needing fewer than three of the material keep their plain figures
    // and carry no save.
    const boots = res.body.rows.find((r) => r.output.name === 'Green dragonhide boots');
    expect(boots.scroll_save).toBeNull();
    expect(boots.cost.value).toBe(600);

    // Rows the scroll page states no chance for are unchanged too (the leather
    // body's cowhide carries no stated chance; 511 x 3 at the recorded price).
    const body = res.body.rows.find((r) => r.output.name === 'Leather body');
    expect(body.scroll_save).toBeNull();
    expect(body.cost.value).toBe(511 * 3);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('scroll page')])
    );
    expect(res.body.boost_effects).toEqual([{ boost: 'scroll_of_dexterity', kind: 'wiki-stated' }]);
  });

  it('adds the brooch of the gods\' +5% to the scroll\'s chance, and answers 422 without the scroll', async () => {
    const withoutScroll = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'leather', brooch_of_the_gods: 'true' })
      .expect(422);
    expect(withoutScroll.body.error.status).toBe(422);
    expect(withoutScroll.body.error.message).toMatch(/needs the scroll of dexterity/);

    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'leather', scroll_of_dexterity: 'true', brooch_of_the_gods: 'true' })
      .expect(200);
    const shield = res.body.rows.find((r) => r.output.name === 'Green dragonhide shield');
    expect(shield.scroll_save).toMatchObject({ chance: 0.3, base_chance: 0.25 });
    expect(shield.cost.value).toBe(round2((580 * 4 + 80) * 0.7));
    expect(res.body.boost_effects).toEqual([
      { boost: 'scroll_of_dexterity', brooch_extra_chance: 0.05, kind: 'wiki-stated' }
    ]);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining("brooch_of_the_gods=true adds 5%")])
    );
  });

  it('prices no removed or unpriced boost: the portable crafter and the Crafting cape are not_covered', async () => {
    const res = await request(app).get('/api/calculators/skill/crafting').expect(200);
    expect(res.body.boosts).toEqual({
      crystal_chisel: false,
      scroll_of_dexterity: false,
      brooch_of_the_gods: false
    });
    expect(res.body.boost_effects).toEqual([]);
    const text = res.body.not_covered.join(' ');
    expect(text).toContain('portable crafter');
    expect(text).toContain('23 November 2026');
    expect(text).toContain("Crafting cape's perk");
    expect(text).toContain('0.75% chance to cut all gems');
    expect(res.body.not_covered).toEqual(craftingProfit.NOT_COVERED);
  });
});

describe('GET /api/calculators/skill/crafting', () => {
  it('serves every transcribed row minus Methods\' own outputs, ranked by profit per XP', async () => {
    const res = await request(app).get('/api/calculators/skill/crafting').expect(200);
    expect(res.body.count).toBe(craftingProfit.listRows().length);
    expect(res.body.ranked_by).toBe('profit_per_xp');
    expect(res.body.rows.every((row) =>
      ['gem_cutting', 'jewellery', 'leather', 'glass', 'pottery', 'battlestaves'].includes(row.table)
    )).toBe(true);
    // The served data is the whole transcription minus only the Methods-
    // featured rows (the green body and hard body once each, the air
    // battlestaff in the battlestaves table's four variants).
    const servedOutputs = res.body.rows.map((row) => row.output.name);
    expect(servedOutputs).not.toContain('Green dragonhide body');
    expect(servedOutputs).not.toContain('Hard leather body');
    expect(servedOutputs).not.toContain('Air battlestaff');
    const dataRows = craftingProfit
      .tables()
      .flatMap((table) => craftingProfit.getRows(table));
    const dropped = dataRows.filter((row) =>
      craftingProfit.METHOD_OUTPUTS.includes(row.output)
    ).length;
    expect(dropped).toBe(6);
    expect(res.body.count).toBe(dataRows.length - dropped);
    // Priced rows before unpriced ones; best profit per XP first among priced.
    const firstUnpriced = res.body.rows.findIndex((row) => !row.prices_known);
    const lastPriced = res.body.rows
      .map((r, i) => (r.prices_known ? i : -1))
      .filter((i) => i >= 0)
      .pop();
    if (firstUnpriced !== -1) expect(lastPriced).toBeLessThan(firstUnpriced);
    // The catalogue prices every fixture name, and the other rows' inputs are
    // unpriced in this catalogue only where the fixture has no price for them.
    expect(res.body.prices_known).toBe(false);
  });

  it('serves one table when asked and answers 400 for an unknown one', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'glass' })
      .expect(200);
    expect(res.body.table).toBe('glass');
    expect(res.body.count).toBe(DATA.tables.glass.length);
    expect(res.body.rows.every((row) => row.table === 'glass')).toBe(true);

    const all = await request(app).get('/api/calculators/skill/crafting').expect(200);
    expect(all.body.table).toBe('all');

    await request(app).get('/api/calculators/skill/crafting').query({ table: 'urns' }).expect(400);
    await request(app).get('/api/calculators/skill/crafting').query({ table: '' }).expect(400);
  });

  it('prices a row from the catalogue snapshot with kind and age (no /latest needed)', async () => {
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'gem_cutting' })
      .expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Sapphire');
    expect(row.output.price).toMatchObject({
      value: 229,
      kind: 'dump',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    // The profit ages by the stalest instant among the priced inputs that
    // entered it — here the catalogue snapshot's own instant.
    expect(row.profit_per_action).toMatchObject({
      value: 24,
      kind: 'live-computed',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
  });

  it('answers nulls with prices_known:false, naming the unknown price, never 0', async () => {
    // Drop Sapphire from the catalogue: every figure that needs it is null.
    primeCatalogue(catalogueFromFixture().filter((item) => item.name !== 'Sapphire'));
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'jewellery' })
      .expect(200);

    const row = res.body.rows.find((r) => r.output.name === 'Sapphire ring');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced).toEqual([{ name: 'Sapphire', reason: 'not in the item catalogue' }]);
    expect(row.inputs[0].price.value).toBeNull();
    expect(row.inputs[0].price.kind).toBe('unknown');
    expect(row.inputs[0].cost).toBeNull();
    expect(row.cost.value).toBeNull();
    expect(row.profit_per_action.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    expect(row.profit_per_hour).toBeNull();
    expect(res.body.prices_known).toBe(false);

    // The gold rows, whose inputs the catalogue still prices, stay priced.
    const goldRing = res.body.rows.find((r) => r.output.name === 'Gold ring');
    expect(goldRing.prices_known).toBe(true);
  });

  it('prices a catalogue 0 as the no-price encoding, never a free input', async () => {
    primeCatalogue(catalogueFromFixture([], { 'Gold bar': { price: 0, value: 0 } }));
    const res = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'jewellery' })
      .expect(200);
    const row = res.body.rows.find((r) => r.output.name === 'Gold ring');
    expect(row.inputs[0].price.value).toBeNull();
    expect(row.unpriced).toEqual([{ name: 'Gold bar', reason: 'no Grand Exchange price' }]);
    expect(row.prices_known).toBe(false);
    expect(row.profit_per_action.value).toBeNull();
  });

  it('answers the untradeable items honestly (the wiki\'s own N/A cells)', async () => {
    const res = await request(app).get('/api/calculators/skill/crafting').expect(200);
    // Lapis lazuli gems are untradeable: the ring row prices its silver bar
    // but answers null figures for the gem it cannot price.
    const lapis = res.body.rows.find((r) => r.output.name === 'Lapis lazuli ring');
    expect(lapis).toBeDefined();
    expect(lapis.prices_known).toBe(false);
    expect(lapis.unpriced.map((u) => u.name)).toEqual(['Lapis lazuli gem']);
    expect(lapis.profit_per_action.value).toBeNull();

    // The Empty light orb: an untradeable output, no figures at all.
    const orb = res.body.rows.find((r) => r.output.name === 'Empty light orb');
    expect(orb.prices_known).toBe(false);
    expect(orb.unpriced.map((u) => u.name)).toEqual(['Empty light orb']);
    expect(orb.profit_per_action.value).toBeNull();
    expect(orb.output.price.value).toBeNull();
  });

  it('states profit per hour only against the actions-per-hour assumption', async () => {
    const without = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'gem_cutting' })
      .expect(200);
    expect(without.body.actions_per_hour).toBeNull();
    expect(without.body.rows.every((row) => row.profit_per_hour === null)).toBe(true);

    const withRate = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'gem_cutting', actions_per_hour: '1000' })
      .expect(200);
    const row = withRate.body.rows.find((r) => r.output.name === 'Sapphire');
    expect(withRate.body.actions_per_hour).toBe(1000);
    expect(row.profit_per_hour).toEqual({
      value: 24 * 1000,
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
      { table: 'urns' },
      { table: '' },
      { crystal_chisel: 'yes' },
      { crystal_chisel: '2' },
      { scroll_of_dexterity: 'maybe' },
      { brooch_of_the_gods: '1.5' },
      { actions_per_hour: 'abc' },
      { actions_per_hour: '0' },
      { actions_per_hour: '-1' },
      { actions_per_hour: '1000001' }
    ];
    for (const query of bad) {
      const res = await request(app)
        .get('/api/calculators/skill/crafting')
        .query(query)
        .expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('serves assumptions and not_covered, and the boost assumptions only when the toggles are on', async () => {
    const plain = await request(app).get('/api/calculators/skill/crafting').expect(200);
    expect(plain.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Grand Exchange sale tax'),
        expect.stringContaining('actions_per_hour'),
        expect.stringContaining('one action'),
        expect.stringContaining("Naff's Knockoff Staves")
      ])
    );
    expect(plain.body.assumptions.some((line) => line.includes('crystal-chisel table'))).toBe(false);
    expect(plain.body.assumptions.some((line) => line.includes('scroll page'))).toBe(false);

    const text = plain.body.not_covered.join(' ');
    expect(text).toContain('Uncut gems tab');
    expect(text).toContain('Make Leather');
    expect(text).toContain('Urns');
    expect(text).toContain('Green dragonhide body');
    expect(text).toContain('Air battlestaff');
    expect(text).toContain('lapis lazuli gem');
    expect(text).toContain('Thread costs are not included');
    expect(plain.body.not_covered).toEqual(craftingProfit.NOT_COVERED);
  });

  it('verdicts rows from the profile and filters can_do=1', async () => {
    // No profile: no verdict fields anywhere.
    const plain = await request(app).get('/api/calculators/skill/crafting').expect(200);
    expect(plain.body.rows.every((row) => row.can_do === undefined)).toBe(true);

    // A profile below the gem-cutting levels: the low rows stay can-do.
    seedProfile('tester', 30);
    const verdicted = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'gem_cutting', profile: 'tester' })
      .expect(200);
    const opal = verdicted.body.rows.find((r) => r.output.name === 'Opal');
    expect(opal.can_do).toBe(true);
    const diamond = verdicted.body.rows.find((r) => r.output.name === 'Diamond');
    expect(diamond.can_do).toBe(false);
    expect(diamond.missing_requirements).toEqual([
      expect.objectContaining({ type: 'skill', label: 'Crafting 43' })
    ]);
    expect(verdicted.body.profile).toEqual({ name: 'tester' });

    // can_do=1 keeps only what the character can craft.
    const canDo = await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ table: 'gem_cutting', profile: 'tester', can_do: '1' })
      .expect(200);
    expect(canDo.body.rows.every((row) => row.can_do)).toBe(true);
    expect(canDo.body.count).toBe(canDo.body.rows.length);

    // An unknown profile answers 404 before the catalogue is read.
    await request(app)
      .get('/api/calculators/skill/crafting')
      .query({ profile: 'nobody' })
      .expect(404);
  });

  it('starts no harvest or sync, only the cached pricing path', async () => {
    weirdgloop.getItemMapping.mockClear();
    weirdgloop.getLatestPrices.mockClear();
    weirdgloop.getLatestTimestamps.mockClear();

    await request(app).get('/api/calculators/skill/crafting').expect(200);

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestTimestamps).toHaveBeenCalledTimes(1);
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloop.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/skill/crafting').expect(502);
  });
});

describe('craftingProfit.listRows (the structural no-duplicate loader)', () => {
  it('exposes every served row in the shared shape', () => {
    const rows = craftingProfit.listRows();
    expect(rows.length).toBe(craftingProfit.rows().length);
    for (const row of rows) {
      expect(row.calculator).toBe('crafting');
      expect(typeof row.label).toBe('string');
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.skill).toBe('Crafting');
      expect(row.outputs).toHaveLength(1);
      expect(typeof row.outputs[0].name).toBe('string');
      // Every row's wiki page is one of the transcribed calculator pages.
      expect(Object.values(craftingProfit.TABLE_PAGES)).toContain(row.wiki_page);
    }
    // The battlestaves labels carry their purchase variant's words, so the
    // four variants of one staff are distinguishable in a failure message.
    const water = rows.filter((row) => row.outputs[0].name === 'Water battlestaff');
    expect(water).toHaveLength(4);
    expect(new Set(water.map((row) => row.label)).size).toBe(4);
  });

  it('never repeats a money-maker Methods prices: the seed outputs stay absent', () => {
    // The built-in seeds' Crafting outputs (data/seed-methods.json): the
    // calculator rows that would share the output item + skill pair are
    // dropped from the served list, so calculatorsNoMethodDuplicates.test.js
    // passes.
    const seedOutputs = ['Green dragonhide body', 'Hard leather body', 'Air battlestaff'];
    const labels = craftingProfit.listRows().map((row) => row.label);
    for (const output of seedOutputs) {
      expect(labels).not.toContain(output);
    }
    // And the loader's outputs never carry them, while the transcription
    // still mirrors the wiki table's rows (the filter is the app's own
    // complement rule, not an omission).
    const loaderOutputs = craftingProfit.listRows().flatMap((row) => row.outputs.map((o) => o.name));
    for (const output of seedOutputs) {
      expect(loaderOutputs).not.toContain(output);
    }
    const dataOutputs = craftingProfit
      .tables()
      .flatMap((table) => craftingProfit.getRows(table).map((row) => row.output));
    for (const output of seedOutputs) {
      expect(dataOutputs).toContain(output);
    }
  });
});
