const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The Fishing money-maker (GET /api/calculators/skill/fishing) is pinned to
// the wiki calculator it transcribes: the recorded fixture
// (fixtures/fishing-calculator.json) holds Calculator:Fishing/Chance as of
// revision 37011171 (its module at 37011173, its data page at 37333686) with
// the rendered figures of three sample spots — a single-fish cage spot, a
// two-fish harpoon spot (the rolling chance across its fish) and a bait spot
// — plus the Frogspawn spot where the wiki's own GP/hr cell prices a fish
// missing from its price module as 0. The suite primes the catalogue with
// the fixture's recorded prices (the calculator's own price source,
// Module:GEPrices/data.json, at its recorded revision) and pins the route's
// arithmetic to the wiki's own numbers; changing any recorded price by one
// coin moves the figure and the pin goes red.

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const fishingProfit = require('../src/services/fishingProfit');
const FIXTURE = require('./fixtures/fishing-calculator.json');
const DATA = require('../src/data/fishing-calculator.json');

const round2 = (value) => Math.round(value * 100) / 100;
const round6 = (value) => Math.round(value * 1000000) / 1000000;
// The wiki module's own fnum rounding: floor(10^dp * n + 0.5) / 10^dp, the
// half-up rounding every rendered cell of the recorded answer went through.
const fnum = (value, dp) => Math.floor(Math.pow(10, dp) * value + 0.5) / Math.pow(10, dp);
const parseCell = (text) => Number(String(text).replace(/,/g, ''));

// The route's default attempt rate for a delay, exactly as the module
// computes it (3600 / (delay * 0.6) in IEEE doubles).
const attemptsFor = (delay) => 3600 / ((delay || 4) * 0.6);

// A catalogue that prices exactly the fixture's recorded names (null-priced
// names included, as the wiki's own price module holds them: absent from the
// Grand Exchange). The mock's /latest answers none of these ids, so every
// figure prices from the catalogue snapshot, kind 'dump'.
function catalogueFromFixture({ extra = [], overrides = {}, drop = [] } = {}) {
  const items = Object.entries(FIXTURE.prices_at_record_time).map(([name, price], i) => ({
    id: 50000 + i,
    name,
    examine: 'A fishing item.',
    members: false,
    icon: null,
    highalch: 0,
    lowalch: 0,
    limit: null,
    value: price,
    price,
    volume: null
  }));
  const kept = items
    .filter((item) => !drop.includes(item.name))
    .map((item) => (overrides[item.name] ? { ...item, ...overrides[item.name] } : item));
  const seen = new Set(kept.map((item) => item.name));
  for (const item of extra) {
    if (!seen.has(item.name)) kept.push(item);
  }
  return kept;
}

function primeCatalogue(items) {
  weirdgloop.getItemMapping.mockReset();
  weirdgloop.getItemMapping.mockResolvedValue(items);
}

beforeEach(() => {
  primeCatalogue(catalogueFromFixture());
});

// One fixture sample spot's served row, by the spot label.
async function getSpotRow(query, spot) {
  const res = await request(app).get('/api/calculators/skill/fishing').query(query).expect(200);
  const row = res.body.rows.find((r) => r.spot === spot);
  expect(row).toBeDefined();
  return { body: res.body, row };
}

describe('the recorded fixture reproduces the wiki calculator (revision 37011171)', () => {
  it('carries the cited pages and revisions in the route\'s wiki block', async () => {
    const res = await request(app).get('/api/calculators/skill/fishing').expect(200);
    expect(res.body.wiki).toEqual({
      page: 'Calculator:Fishing/Chance',
      url: 'https://runescape.wiki/w/Calculator:Fishing%2FChance',
      module: 'Module:Fishing chance calculator',
      module_url: 'https://runescape.wiki/w/Module:Fishing%20chance%20calculator',
      data: 'Module:Fishing chance calculator/data',
      data_url: 'https://runescape.wiki/w/Module:Fishing_chance_calculator/data',
      revision_id: FIXTURE.source.revision_id,
      revision_timestamp: FIXTURE.source.revision_timestamp,
      module_revision_id: FIXTURE.source.module_revision_id,
      data_revision_id: FIXTURE.source.data_revision_id,
      accessed: FIXTURE.source.accessed
    });
  });

  it('reproduces the Lobster row — one fish, no bait — at the recorded prices', async () => {
    const { row } = await getSpotRow({}, 'Lobster');
    const sample = FIXTURE.sample_rows[0];
    expect(row.tool).toBe(sample.tool);
    expect(row.bait).toBeNull();

    // The wiki's rendered row: chance 37.11% (95/256), 557 fish/hr,
    // 50,097.7 XP/hr, 116,338 GP/hr — at the recorded Raw lobster price 209.
    const share = 95 / 256;
    const attempts = attemptsFor(4);
    const fph = attempts * share;
    const revenue = fph * 209;

    expect(row.level).toBe(40);
    expect(row.fish).toHaveLength(1);
    const fish = row.fish[0];
    expect(fish.name).toBe('Lobster');
    expect(fish.item.name).toBe('Raw lobster');
    expect(fish.xp_per_catch).toEqual({ value: 90, kind: 'wiki-stated' });
    expect(fish.price.value).toBe(209);
    expect(fish.chance_per_attempt.value).toBe(round6(share));
    expect(fish.catches_per_hour).toBe(round2(fph));
    expect(fish.catches_per_hour).toBe(
      round2(3600 / (4 * 0.6) * (95 / 256))
    );
    // The rendered cells, through the module's own half-up rounding: red
    // when any recorded price moves by one coin.
    expect(fnum(fish.catches_per_hour, 0)).toBe(parseCell(sample.rendered.fish_per_hour[0]));
    expect(fnum(row.xp_per_hour.value, 1)).toBe(parseCell(sample.rendered.overall_xp_per_hour));
    expect(fnum(row.revenue_per_hour.value, 0)).toBe(parseCell(sample.rendered.overall_gp_per_hour));

    // No bait: the route's profit is the calculator's own GP/hr figure.
    expect(row.bait_cost_per_hour).toBeNull();
    expect(row.profit_per_hour.value).toBe(round2(revenue));
    expect(row.profit_per_action.value).toBe(round2(revenue / attempts));
    expect(row.prices_known).toBe(true);
    expect(row.unpriced_reason).toBeNull();
    expect(row.nothing.chance_per_attempt).toBe(round6(1 - share));
    expect(row.nothing.catches_per_hour).toBe(round2(attempts * (1 - share)));
    // The Nothing cell: the wiki's 943.
    expect(fnum(row.nothing.catches_per_hour, 0)).toBe(parseCell(sample.rendered.fish_per_hour[1]));
  });

  it('reproduces the Cage/harpoon row — the rolling chance across two fish', async () => {
    const { row } = await getSpotRow({}, 'Cage/harpoon: harpoon');
    const sample = FIXTURE.sample_rows[1];

    // Swordfish takes 48/256 of the attempt; tuna takes 64/256 of what the
    // swordfish leaves; the Nothing remainder is the rest — the module's
    // own rolling chance, at the spot's 5-tick rate.
    const attempts = attemptsFor(5);
    const swordShare = 48 / 256;
    const tunaShare = (1 - swordShare) * (64 / 256);
    const swordFph = attempts * swordShare;
    const tunaFph = attempts * tunaShare;
    const revenue = swordFph * 217 + tunaFph * 232;
    const xp = swordFph * 100 + tunaFph * 80;

    expect(row.fish.map((fish) => fish.name)).toEqual(['Swordfish', 'Tuna']);
    expect(row.fish.map((fish) => fish.chance_per_attempt.value)).toEqual([
      round6(swordShare),
      round6(tunaShare)
    ]);
    expect(row.fish[0].xp_per_catch.value).toBe(100);
    expect(row.fish[1].xp_per_catch.value).toBe(80);
    expect(row.nothing.chance_per_attempt).toBe(round6(1 - swordShare - tunaShare));

    // The rendered cells: 225 / 244 / 731 fish an hour, 42,000 XP/hr,
    // 105,375 GP/hr.
    expect(fnum(row.fish[0].catches_per_hour, 0)).toBe(parseCell(sample.rendered.fish_per_hour[0]));
    expect(fnum(row.fish[1].catches_per_hour, 0)).toBe(parseCell(sample.rendered.fish_per_hour[1]));
    expect(fnum(row.nothing.catches_per_hour, 0)).toBe(parseCell(sample.rendered.fish_per_hour[2]));
    expect(fnum(row.xp_per_hour.value, 1)).toBe(parseCell(sample.rendered.overall_xp_per_hour));
    expect(fnum(row.revenue_per_hour.value, 0)).toBe(parseCell(sample.rendered.overall_gp_per_hour));

    expect(row.profit_per_hour.value).toBe(round2(revenue));
    expect(row.xp_per_hour.value).toBe(round2(xp));
    // XP per attempt: each fish's stated XP weighted by its chance.
    expect(row.xp_per_action.value).toBe(round2(swordShare * 100 + tunaShare * 80));
  });

  it('reproduces the Net/bait: bait row and subtracts the stated bait from profit', async () => {
    const { row } = await getSpotRow({}, 'Net/bait: bait');
    const sample = FIXTURE.sample_rows[2];

    const attempts = attemptsFor(4);
    const herringShare = 128 / 256;
    const sardineShare = (1 - herringShare) * (192 / 256);
    const herringFph = attempts * herringShare;
    const sardineFph = attempts * sardineShare;
    const revenue = herringFph * 534 + sardineFph * 537;

    // The wiki's own GP/hr cell is gross of bait; the route serves it as
    // revenue_per_hour and subtracts the bait the Fishing page states (one
    // Fishing bait per caught fish, 19 gp at the recorded prices).
    expect(fnum(row.revenue_per_hour.value, 0)).toBe(parseCell(sample.rendered.overall_gp_per_hour));
    expect(row.revenue_per_hour.value).toBe(round2(revenue));
    expect(row.bait).toMatchObject({
      role: 'bait',
      name: 'Fishing bait',
      quantity_per_catch: 1
    });
    expect(row.bait.price.value).toBe(19);
    expect(row.bait.cost_per_hour.value).toBe(round2((herringFph + sardineFph) * 19));
    expect(row.profit_per_hour.value).toBe(round2(revenue - (herringFph + sardineFph) * 19));
    expect(row.prices_known).toBe(true);
  });

  it('is red when a fish price changes by one coin', async () => {
    const baseline = await getSpotRow({}, 'Lobster');
    expect(baseline.row.revenue_per_hour.value).toBe(
      round2(attemptsFor(4) * (95 / 256) * 209)
    );

    primeCatalogue(
      catalogueFromFixture({ overrides: { 'Raw lobster': { price: 210, value: 210 } } })
    );
    const moved = await getSpotRow({}, 'Lobster');
    expect(moved.row.revenue_per_hour.value).toBe(
      round2(attemptsFor(4) * (95 / 256) * 210)
    );
    expect(moved.row.revenue_per_hour.value).not.toBe(baseline.row.revenue_per_hour.value);
    // The rendered cell moves off the recorded figure with it.
    expect(fnum(moved.row.revenue_per_hour.value, 0)).not.toBe(
      parseCell(FIXTURE.sample_rows[0].rendered.overall_gp_per_hour)
    );
    expect(moved.row.profit_per_hour.value).not.toBe(baseline.row.profit_per_hour.value);
  });

  it('is red when a bait price changes by one coin: profit moves, revenue does not', async () => {
    const attempts = attemptsFor(4);
    const herringShare = 128 / 256;
    const sardineShare = (1 - herringShare) * (192 / 256);
    const baseline = await getSpotRow({}, 'Net/bait: bait');
    expect(baseline.row.profit_per_hour.value).toBe(
      round2(
        attempts * (herringShare * 534 + sardineShare * 537) -
          attempts * (herringShare + sardineShare) * 19
      )
    );

    primeCatalogue(
      catalogueFromFixture({ overrides: { 'Fishing bait': { price: 20, value: 20 } } })
    );
    const moved = await getSpotRow({}, 'Net/bait: bait');
    expect(moved.row.bait.price.value).toBe(20);
    // The revenue figure is the calculator's own gross GP/hr: unmoved.
    expect(moved.row.revenue_per_hour.value).toBe(baseline.row.revenue_per_hour.value);
    expect(moved.row.bait.cost_per_hour.value).not.toBe(baseline.row.bait.cost_per_hour.value);
    expect(moved.row.profit_per_hour.value).not.toBe(baseline.row.profit_per_hour.value);
  });

  it('transcribes the sample spots exactly as the fixture records them (no transcription drift)', () => {
    for (const sample of FIXTURE.sample_rows) {
      const spot = fishingProfit.getSpot(sample.spot);
      expect(spot).toBeDefined();
      expect(spot.tool).toBe(sample.tool);
      expect(spot.fish.map((fish) => fish.text)).toEqual(
        sample.fish.filter((name) => name !== 'Nothing')
      );
      expect(spot.fish.map((fish) => fish.xp)).toEqual(
        sample.xp.slice(0, spot.fish.length)
      );
      for (const fish of spot.fish) {
        expect(FIXTURE.prices_at_record_time).toHaveProperty(fish.item);
      }
    }
  });

  it('records the price snapshot the calculator itself priced with', () => {
    // The fixture's prices are the module's own gep() source
    // (Module:GEPrices/data.json) at its recorded revision, and the names
    // with no price there stay null — the wiki's own GP/hr cell prices
    // those as 0, which is exactly the fold the route refuses.
    expect(FIXTURE.source.prices_page).toBe('Module:GEPrices/data.json');
    expect(FIXTURE.prices_at_record_time['Raw lobster']).toBe(209);
    expect(FIXTURE.prices_at_record_time['Frog spawn']).toBeNull();
    expect(FIXTURE.prices_at_record_time['Fishing bait']).toBe(19);
    expect(FIXTURE.prices_at_record_time['Feather']).toBe(9);
  });
});

describe('GET /api/calculators/skill/fishing', () => {
  it('serves every transcribed spot, ranked priced-best-first by profit per hour', async () => {
    const res = await request(app).get('/api/calculators/skill/fishing').expect(200);
    expect(res.body.count).toBe(fishingProfit.listRows().length);
    expect(res.body.count).toBe(DATA.spots.length);
    expect(res.body.ranked_by).toBe('profit_per_hour');
    expect(res.body.skill).toBe('Fishing');

    // Priced rows before unpriced ones; best profit per hour first among
    // the priced.
    const firstUnpriced = res.body.rows.findIndex((row) => !row.prices_known);
    const lastPriced = res.body.rows
      .map((row, i) => (row.prices_known ? i : -1))
      .filter((i) => i >= 0)
      .pop();
    if (firstUnpriced !== -1) {
      expect(lastPriced).toBeLessThan(firstUnpriced);
      const priced = res.body.rows.slice(0, lastPriced + 1);
      for (let i = 1; i < priced.length; i++) {
        expect(priced[i - 1].profit_per_hour.value).toBeGreaterThanOrEqual(
          priced[i].profit_per_hour.value
        );
      }
    }
    // The Arc's fish and the crystal urchins have no price in the wiki's own
    // price module: those spots stay, unpriced, with their reason.
    const arcRod = res.body.rows.find((row) => row.spot === 'Arc rod');
    expect(arcRod.prices_known).toBe(false);
    expect(arcRod.unpriced_reason).toBe('fish prices unknown');
    expect(res.body.prices_known).toBe(false);
  });

  it('prices at the recorded defaults with kind and age from the catalogue snapshot', async () => {
    const { row } = await getSpotRow({}, 'Lobster');
    expect(row.fish[0].price).toMatchObject({
      value: 209,
      kind: 'dump',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    expect(row.revenue_per_hour).toMatchObject({
      value: round2(attemptsFor(4) * (95 / 256) * 209),
      kind: 'live-computed',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: expect.any(Number)
    });
    // The expected XP carries no price source and no borrowed age.
    expect(row.xp_per_hour).toEqual({
      value: round2(attemptsFor(4) * (95 / 256) * 90),
      kind: 'live-computed'
    });
    expect(row.xp_per_action.kind).toBe('live-computed (expected Fishing XP per attempt)');
    expect(row.actions_per_hour).toEqual({
      value: attemptsFor(4),
      kind: 'wiki ticks assumed back-to-back'
    });
  });

  it('answers the level param through the calculator\'s interpolation', async () => {
    // At level 1 each fish sits at its low chance: herring 24/256, sardine
    // 48/256.
    const { row } = await getSpotRow({ level: '1' }, 'Net/bait: bait');
    expect(row.fish[0].chance_per_attempt.value).toBe(round6(24 / 256));
    expect(row.fish[1].chance_per_attempt.value).toBe(round6((1 - 24 / 256) * (48 / 256)));
    // The spot's level is its lowest fish's (the sardine's).
    expect(row.level).toBe(5);

    // Level 99 is the form's default: the high chance.
    const at99 = await getSpotRow({}, 'Net/bait: bait');
    expect(at99.row.fish[0].chance_per_attempt.value).toBe(round6(128 / 256));
    expect(at99.body.level).toBe(99);
  });

  it('serves the boost toggles the calculator\'s formula distinguishes', async () => {
    // The fury shark outfit multiplies the high chance (floor after the
    // multiplier, the module's own arithmetic): 95 -> floor(95 * 1.07) = 101.
    const fury = await getSpotRow({ outfit: 'fury_shark' }, 'Lobster');
    expect(fury.body.outfit).toBe('fury_shark');
    expect(fury.row.fish[0].chance_per_attempt.value).toBe(round6(Math.floor(95 * 1.07) / 256));

    // Honed is the only both-chance multiplier; item level 20 raises the
    // rank first: 1 + 0.02 * (6 * 1.1) applied to high AND low.
    const honed = await getSpotRow({ honed: '6', item_level_20: 'true' }, 'Lobster');
    expect(honed.body.honed).toBe(6);
    expect(honed.body.item_level_20).toBe(true);
    expect(honed.row.fish[0].chance_per_attempt.value).toBe(
      round6(Math.floor(95 * (1 + 0.02 * (6 * 1.1))) / 256)
    );
    // At level 1 the low chance shows the same multiplier's effect.
    const honedLow = await getSpotRow({ level: '1', honed: '6', item_level_20: 'true' }, 'Lobster');
    expect(honedLow.row.fish[0].chance_per_attempt.value).toBe(
      round6(Math.floor(6 * (1 + 0.02 * (6 * 1.1))) / 256)
    );

    // The dragon harpoon's multiplier reaches the harpoon spots only.
    const dragon = await getSpotRow({ harpoon: 'dragon_harpoon' }, 'Cage/harpoon: harpoon');
    expect(dragon.body.harpoon).toBe('dragon_harpoon');
    expect(dragon.row.fish[0].chance_per_attempt.value).toBe(
      round6(Math.floor(48 * 1.09) / 256)
    );
    const untouched = await getSpotRow({ harpoon: 'dragon_harpoon' }, 'Lobster');
    expect(untouched.row.fish[0].chance_per_attempt.value).toBe(round6(95 / 256));

    // The rod select reaches every rod-family tool (the fly rod's lure spot
    // included); the Menaphos reputation reaches its flagged spots only —
    // each fish's share taking what the spot's earlier fish leave it.
    const crystal = await getSpotRow({ rod: 'crystal_rod' }, 'Lure/bait: lure');
    expect(crystal.row.fish[0].chance_per_attempt.value).toBe(
      round6(Math.floor(96 * 1.08) / 256)
    );
    const menaphos = await getSpotRow({ menaphos: 'true' }, 'Menaphos bait');
    const beltfishShare = Math.floor(62 * 1.1) / 256;
    const catfishShare = (1 - beltfishShare) * (Math.floor(80 * 1.1) / 256);
    const desertSole = menaphos.row.fish.find((fish) => fish.name === 'Desert sole');
    expect(desertSole.chance_per_attempt.value).toBe(
      round6(
        (1 - beltfishShare - catfishShare) * (Math.floor(170 * 1.1) / 256)
      )
    );
    const menaphosOff = await getSpotRow({}, 'Menaphos bait');
    const offBeltfish = 62 / 256;
    const offCatfish = (1 - offBeltfish) * (80 / 256);
    expect(menaphosOff.row.fish.find((fish) => fish.name === 'Desert sole').chance_per_attempt.value).toBe(
      round6((1 - offBeltfish - offCatfish) * (170 / 256))
    );

    // The companion toggles echo, and the familiar boosts and virtual
    // levels ride the same fields.
    const everything = await request(app)
      .get('/api/calculators/skill/fishing')
      .query({
        rod: 'tavias_rod',
        cage: 'enhanced_rod_o_matic',
        net: 'rod_o_matic',
        skillchompa: 'crystal',
        familiar: 'granite_lobster',
        ring: 'true',
        juju: 'true',
        deep_sea_buff: 'true'
      })
      .expect(200);
    expect(everything.body).toMatchObject({
      rod: 'tavias_rod',
      cage: 'enhanced_rod_o_matic',
      net: 'rod_o_matic',
      skillchompa: 'crystal',
      familiar: 'granite_lobster',
      ring: true,
      juju: true,
      deep_sea_buff: true,
      honed: 0
    });
  });

  it('hides the shark spot\'s great white fish until the gws toggle, and never the DSF spot', async () => {
    const off = await getSpotRow({}, 'Net/harpoon: harpoon');
    expect(off.row.fish.map((fish) => fish.name)).toEqual(['Shark']);

    const on = await getSpotRow({ gws: 'true' }, 'Net/harpoon: harpoon');
    expect(on.row.fish.map((fish) => fish.name)).toEqual(['Shark', 'Great white shark (shark spot)']);
    expect(on.body.gws).toBe(true);

    // The Deep Sea Fishing great white spot is its own row, ungated.
    const dsf = await getSpotRow({}, 'Great white shark (dsf)');
    expect(dsf.row.fish[0].item.name).toBe('Raw great white shark');
  });

  it('answers nulls with prices_known:false where a fish has no price, never 0', async () => {
    // Drop Raw lobster from the catalogue entirely.
    primeCatalogue(catalogueFromFixture({ drop: ['Raw lobster'] }));
    const { row, body } = await getSpotRow({}, 'Lobster');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('fish price unknown');
    expect(row.fish[0].price).toMatchObject({ value: null, kind: 'unknown' });
    expect(row.fish[0].revenue_per_hour).toBeNull();
    expect(row.revenue_per_hour).toBeNull();
    expect(row.profit_per_hour).toBeNull();
    expect(row.profit_per_action).toBeNull();
    // The XP figures stand: they need no price.
    expect(row.xp_per_hour.value).not.toBeNull();
    expect(body.prices_known).toBe(false);
  });

  it('prices a catalogue 0 as the no-price encoding, never a free fish', async () => {
    primeCatalogue(
      catalogueFromFixture({ overrides: { 'Raw lobster': { price: 0, value: 0 } } })
    );
    const { row } = await getSpotRow({}, 'Lobster');
    expect(row.fish[0].price.value).toBeNull();
    expect(row.revenue_per_hour).toBeNull();
    expect(row.prices_known).toBe(false);
  });

  it('refuses the wiki\'s own fold-a-missing-price-as-0 cell on the Frogspawn spot', async () => {
    // The wiki's GP/hr cell for Frogspawn is 28,052 — the swamp weed's
    // contribution alone, its price module holding no price for Frog spawn.
    // The route serves the spot with null totals and the reason instead.
    const sample = FIXTURE.sample_rows.find((row) => row.spot === 'Frogspawn');
    expect(parseCell(sample.rendered.overall_gp_per_hour)).toBe(28052);
    expect(sample.rendered.note).toMatch(/as 0/);

    const { row } = await getSpotRow({}, 'Frogspawn');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced_reason).toBe('fish price unknown');
    expect(row.fish.find((fish) => fish.name === 'Frog spawn').price.value).toBeNull();
    expect(row.revenue_per_hour).toBeNull();
    expect(row.profit_per_hour).toBeNull();
    // The priced fish beside the unpriced one keeps its own figures.
    const weed = row.fish.find((fish) => fish.name === 'Swamp weed');
    expect(weed.price.value).toBe(766);
    expect(weed.revenue_per_hour).not.toBeNull();
  });

  it('subtracts bait only where the wiki states one, and answers bait-price unknowns', async () => {
    const withBait = await getSpotRow({}, 'Karambwan');
    expect(withBait.row.bait).toMatchObject({ name: 'Raw karambwanji', quantity_per_catch: 1 });
    // Raw karambwanji has no price in the wiki's own module either.
    expect(withBait.row.prices_known).toBe(false);
    expect(withBait.row.unpriced_reason).toBe('bait price unknown');
    expect(withBait.row.profit_per_hour).toBeNull();

    const netSpot = await getSpotRow({}, 'Net/bait: net');
    expect(netSpot.row.bait).toBeNull();

    // Drop Fishing bait: every bait spot's profit answers null with the
    // reason, the fish prices untouched.
    primeCatalogue(catalogueFromFixture({ drop: ['Fishing bait'] }));
    const baitGone = await getSpotRow({}, 'Net/bait: bait');
    expect(baitGone.row.prices_known).toBe(false);
    expect(baitGone.row.unpriced_reason).toBe('bait price unknown');
    expect(baitGone.row.bait.price.value).toBeNull();
    expect(baitGone.row.revenue_per_hour).toBeNull();
    expect(baitGone.row.fish[0].price.value).toBe(534);
  });

  it('scales the spot to the actions-per-hour assumption when given', async () => {
    const withRate = await request(app)
      .get('/api/calculators/skill/fishing')
      .query({ actions_per_hour: '1000' })
      .expect(200);
    expect(withRate.body.actions_per_hour).toBe(1000);
    const lobster = withRate.body.rows.find((row) => row.spot === 'Lobster');
    expect(lobster.actions_per_hour).toEqual({ value: 1000, kind: 'user-entered' });
    expect(lobster.revenue_per_hour.value).toBe(round2(1000 * (95 / 256) * 209));
    expect(lobster.profit_per_action.value).toBe(round2((95 / 256) * 209));
    expect(lobster.profit_per_hour).toMatchObject({
      value: round2(1000 * (95 / 256) * 209),
      kind: 'live-computed (assumed actions per hour)'
    });

    const without = await request(app).get('/api/calculators/skill/fishing').expect(200);
    expect(without.body.actions_per_hour).toBeNull();
  });

  it('validates every parameter (400 on junk)', async () => {
    const bad = [
      { level: 'abc' },
      { level: '0' },
      { level: '105' },
      { rod: 'dragon_harpoon' },
      { harpoon: 'crystal_rod' },
      { cage: 'dragon_harpoon' },
      { net: 'crystal_rod' },
      { skillchompa: 'none-but-shiny' },
      { outfit: 'fishy' },
      { familiar: 'granite_lobster_x' },
      { honed: '7' },
      { honed: '-1' },
      { item_level_20: 'yes' },
      { ring: '2' },
      { juju: 'perhaps' },
      { deep_sea_buff: '1.5' },
      { menaphos: 'true-ish' },
      { gws: 'falsey' },
      { actions_per_hour: 'abc' },
      { actions_per_hour: '0' },
      { actions_per_hour: '-1' },
      { actions_per_hour: '1000001' }
    ];
    for (const query of bad) {
      const res = await request(app)
        .get('/api/calculators/skill/fishing')
        .query(query)
        .expect(400);
      expect(res.body.error.status).toBe(400);
    }
  });

  it('serves assumptions and not_covered, pinned to the service\'s own lists', async () => {
    const res = await request(app).get('/api/calculators/skill/fishing').expect(200);
    expect(res.body.assumptions.length).toBe(fishingProfit.ASSUMPTIONS.length + 1);
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([
        expect.stringContaining('one catch attempt'),
        expect.stringContaining('actions_per_hour'),
        expect.stringContaining('Grand Exchange sale tax'),
        expect.stringContaining('gross of bait')
      ])
    );

    const text = res.body.not_covered.join(' ');
    expect(text).toContain('tackle box');
    expect(text).toContain('spirit flakes');
    expect(text).toContain('Prifddinas');
    expect(text).toContain('cooking');
    expect(res.body.not_covered).toEqual(fishingProfit.NOT_COVERED);
  });

  it('starts no harvest or sync, only the cached pricing path', async () => {
    weirdgloop.getItemMapping.mockClear();
    weirdgloop.getLatestPrices.mockClear();
    weirdgloop.getLatestTimestamps.mockClear();

    await request(app).get('/api/calculators/skill/fishing').expect(200);

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestTimestamps).toHaveBeenCalledTimes(1);
  });

  it('answers 404 for an unknown profile before the catalogue is read', async () => {
    weirdgloop.getItemMapping.mockClear();
    await request(app)
      .get('/api/calculators/skill/fishing')
      .query({ profile: 'no-such-character' })
      .expect(404);
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  it('maps an upstream failure to 502', async () => {
    const upstreamError = Object.assign(new Error('upstream down'), { request: {} });
    weirdgloop.getItemMapping.mockRejectedValueOnce(upstreamError);
    await request(app).get('/api/calculators/skill/fishing').expect(502);
  });
});

describe('fishingProfit (the pure arithmetic)', () => {
  it('implements the module\'s interpolation at its boundary levels', () => {
    // The low chance at level 1, the high chance at level 99.
    expect(fishingProfit.chanceRaw(48, 4, 1)).toBe(4);
    expect(fishingProfit.chanceRaw(48, 4, 99)).toBe(48);
    // Interpolated halfway and extrapolated past 99 by the same formula.
    expect(fishingProfit.chanceRaw(48, 4, 50)).toBe(Math.floor((49 * 4 + 49 * 48) / 98));
    expect(fishingProfit.chanceRaw(48, 4, 104)).toBe(Math.floor(((99 - 104) * 4 + 103 * 48) / 98));
    // Negative low chances (the Deep Sea Fishing rows) floor and clamp out.
    expect(fishingProfit.chanceRaw(59, -11, 1)).toBe(-11);
  });

  it('applies multipliers floor-after-each, the module\'s multifloor', () => {
    expect(fishingProfit.applyMultipliers(10, [1.5, 1.5])).toBe(Math.floor(Math.floor(10 * 1.5) * 1.5));
    // Order matters to the floors: (10 x 1.3) floored then x 1.07 floored.
    expect(fishingProfit.applyMultipliers(10, [1.3, 1.07])).toBe(13);
    expect(fishingProfit.applyMultipliers(10, [1.07, 1.3])).toBe(13);
    expect(fishingProfit.applyMultipliers(95, [1.07])).toBe(Math.floor(95 * 1.07));
    // An empty list leaves the chance alone.
    expect(fishingProfit.applyMultipliers(95, [])).toBe(95);
  });

  it('covers every served spot\'s fish and bait, the gws-gated fish included via its DSF row', () => {
    const names = fishingProfit.pricedNames({});
    expect(names).toContain('Raw shark');
    expect(names).toContain('Raw great white shark');
    expect(names).toContain('Fishing bait');
    expect(names).toContain('Feather');
    expect(names).toContain('Raw karambwanji');
    // Every fish of every spot and every stated bait is in the one set the
    // route's /latest call prices.
    for (const spot of DATA.spots) {
      for (const fish of spot.fish) {
        expect(names).toContain(fish.item);
      }
      const bait = fishingProfit.baitFor(spot);
      if (bait) expect(names).toContain(bait.name);
    }
  });
});

describe('fishingProfit.listRows (the structural no-duplicate loader)', () => {
  it('exposes every transcribed spot in the shared shape', () => {
    const rows = fishingProfit.listRows();
    expect(rows.length).toBe(DATA.spots.length);
    for (const row of rows) {
      expect(row.calculator).toBe('fishing');
      expect(typeof row.label).toBe('string');
      expect(row.wiki_page).toBe('Calculator:Fishing/Chance');
      expect(row.skill).toBe('Fishing');
      expect(row.outputs.length).toBeGreaterThan(0);
      for (const output of row.outputs) {
        expect(typeof output.name).toBe('string');
      }
    }
  });

  it('never repeats a money-maker Methods prices: no seed trains Fishing', () => {
    // The no-duplicate rule pairs an output item with its skill. The built-in
    // seeds (data/seed-methods.json) train eleven skills, Fishing among
    // none of them, and the recorded fixture set holds no Fishing method —
    // so no fishing spot's raw fish can share a pair with a method row.
    const seeds = require('../src/data/seed-methods.json');
    expect(Array.isArray(seeds)).toBe(true);
    expect(seeds.filter((seed) => seed.skill === 'Fishing')).toEqual([]);
    // The loader cites the calculator page, not any method's page.
    const pages = new Set(fishingProfit.listRows().map((row) => row.wiki_page));
    expect(pages).toEqual(new Set(['Calculator:Fishing/Chance']));
  });
});
