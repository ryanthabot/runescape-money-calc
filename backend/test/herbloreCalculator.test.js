const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const wikiHarvest = require('../src/services/wikiHarvest');
const herbloreProfit = require('../src/services/herbloreProfit');
const { run } = require('../src/models/database');

// The recorded source for every wiki-stated number below is the RuneScape
// Wiki's own Herblore calculator, recorded through the app's wiki client and
// kept in backend/test/fixtures/herblore-calculator-rows.json:
//
// - Calculator:Herblore/Potions, revision 36771106 (2025-06-30T17:21:53Z),
//   the "Making from clean herbs" table, whose rows its /t template feeds to
//   Module:Herb calc row (revision 36714215). The recorded sample row:
//
//     Energy potion (3) | 26 | 67.5 | Harralander 3,071 |
//       Harralander potion (unfinished) 3,428 | Chocolate dust 1,986 |
//       GE price 1,142 | Profit −3,930 | Profit/XP −58.22 |
//       Profit (SoC) −3,424.3 | Profit/XP (SoC) −50.73
//
//   The table displays no vial price, but the module subtracts one from every
//   row: the recorded 15 coins for the vial of water is the same render's
//   guide price, stated in words on the unfinished page ("A vial of water
//   costs 15 coins.").
//
// - Calculator:Herblore/Unfinished potions, revision 37292430
//   (2026-11-24T10:58:48Z), the "Clean herb to unfinished potion" tab
//   (Template:UnfPotLine, revision 37292431). The recorded sample row:
//
//     Tarromin potion (unfinished) | 5 | Clean tarromin 286 |
//       Unf. potion price 666 | Profit 365 | Profit 2 (SoC) 393.6 |
//       Profit 3 (SoC + modified botanist's mask) 426.9
//
// The route answers the catalogue's guide prices (the same kind of figure the
// wiki's {{GEP}} lookups rendered), so feeding the recorded prices in through
// the catalogue reproduces the wiki calculator's own displayed numbers; any
// one-coin change in an input's price makes the pins below red, which the
// "the recorded pin bites" block proves explicitly.

const FIXTURE = require('./fixtures/herblore-calculator-rows.json');

// Deterministic clock: the catalogue snapshot was fetched at 00:00, the
// request runs five minutes later.
const NOW = Date.parse('2026-12-29T00:05:00Z');
const CATALOGUE_FETCHED_AT = Date.parse('2026-12-29T00:00:00Z');
const LATEST_AT = Date.parse('2026-12-29T00:02:00Z');

// The recorded render's prices, keyed as the catalogue's own entries. The
// route resolves every row by name (the transcription stores names, never
// ids — the smithing precedent), so the ids here only key the /latest feed
// and stand for the catalogue entries.
const CATALOGUE = [
  { id: 229, name: 'Vial of water', members: false, limit: 28000, value: 2, price: 15 },
  { id: 255, name: 'Clean harralander', members: true, limit: 10000, value: 1, price: 3071 },
  { id: 227, name: 'Harralander potion (unfinished)', members: true, limit: 10000, value: 1, price: 3428 },
  { id: 22047, name: 'Chocolate dust', members: true, limit: 10000, value: 1, price: 1986 },
  { id: 3016, name: 'Energy potion (3)', members: true, limit: 20000, value: 1, price: 1142 },
  { id: 253, name: 'Clean tarromin', members: true, limit: 10000, value: 1, price: 286 },
  { id: 91, name: 'Tarromin potion (unfinished)', members: true, limit: 10000, value: 1, price: 666 }
];

function catalogueWithPrice(name, price, value) {
  return CATALOGUE.map((item) =>
    item.name === name ? { ...item, price, value: value === undefined ? item.value : value } : item
  );
}

function catalogueWithout(name) {
  return CATALOGUE.filter((item) => item.name !== name);
}

function calc(query = {}) {
  return request(app).get('/api/calculators/skill/herblore').query(query);
}

async function rowsFor(query = {}) {
  const res = await calc(query).expect(200);
  return res;
}

function rowByLabel(body, label) {
  return body.rows.find((row) => row.label === label);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  weirdgloop.getLatestPrices.mockResolvedValue({});
  weirdgloop.getLatestTimestamps.mockReturnValue({});
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(CATALOGUE_FETCHED_AT);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the recorded wiki calculator row reproduces', () => {
  it('pins the Energy potion row against the recorded render (plain)', async () => {
    const res = await rowsFor();
    const row = rowByLabel(res.body, 'Energy potion');
    expect(row).toBeDefined();

    // The inputs, priced exactly as the wiki's table displays them.
    expect(row.inputs.find((input) => input.slot === 'vial')).toMatchObject({
      name: 'Vial of water',
      quantity: 1,
      price: { value: 15, kind: 'dump' }
    });
    expect(row.inputs.find((input) => input.slot === 'herb')).toMatchObject({
      name: 'Clean harralander',
      quantity: 1,
      price: { value: 3071, kind: 'dump' }
    });
    expect(row.inputs.find((input) => input.slot === 'secondary')).toMatchObject({
      name: 'Chocolate dust',
      quantity: 1,
      price: { value: 1986, kind: 'dump' }
    });
    expect(row.output).toMatchObject({
      name: 'Energy potion (3)',
      quantity: 1,
      price: { value: 1142, kind: 'dump' }
    });

    // The wiki module's own arithmetic: revenue − (vial + herb + secondary).
    expect(row.revenue_per_action.value).toBe(1142);
    expect(row.cost_per_action.value).toBe(5072);
    expect(row.profit_per_action).toMatchObject({
      value: -3930,
      kind: 'live-computed'
    });
    expect(row.profit_per_xp).toMatchObject({ value: -58.22, kind: 'live-computed' });

    // The row's own wiki-stated datum and the page the calculator cites.
    expect(row.level).toBe(26);
    expect(row.xp_per_action).toEqual({ value: 67.5, kind: 'wiki-stated' });
    expect(row.scroll_mode).toEqual({
      value: 0,
      label: 'The scroll may save both the herb and the secondary for this potion.'
    });
    expect(row.prices_known).toBe(true);
    expect(row.unpriced).toEqual([]);
    expect(row.wiki_page).toBe('Calculator:Herblore/Potions');
  });

  it('pins the scroll-of-cleansing column (the table\'s SoC profit)', async () => {
    const res = await rowsFor({ scroll_of_cleansing: '1' });
    const row = rowByLabel(res.body, 'Energy potion');
    expect(res.body.boosts).toEqual({
      scroll_of_cleansing: true,
      brooch_of_the_gods: false,
      botanist_outfit: false
    });
    expect(res.body.boost_effects).toEqual([
      { boost: 'scroll_of_cleansing', save_multiplier: 0.9, kind: 'wiki-stated' }
    ]);
    expect(row.profit_per_action.value).toBe(-3424.3);
    expect(row.profit_per_xp.value).toBe(-50.73);
    // The saving rides the wiki's own per-row mode: both ingredients saveable
    // at x0.9, the vial never.
    const bySlot = Object.fromEntries(row.inputs.map((input) => [input.slot, input]));
    expect(bySlot.vial.save_multiplier).toBe(1);
    expect(bySlot.herb.save_multiplier).toBe(0.9);
    expect(bySlot.secondary.save_multiplier).toBe(0.9);
    expect(bySlot.herb.cost).toBeCloseTo(2763.9, 6);
  });

  it('pins the unfinished tab\'s Tarromin row: plain, SoC, and the SoC + mask column', async () => {
    const plain = await rowsFor();
    const tarromin = rowByLabel(plain.body, 'Tarromin potion (unfinished)');
    expect(tarromin).toBeDefined();
    expect(tarromin.kind).toBe('unfinished');
    expect(tarromin.wiki_page).toBe('Calculator:Herblore/Unfinished potions');
    expect(tarromin.level).toBe(5);
    // The combining XP is the tab's own stated +1 per mix.
    expect(tarromin.xp_per_action).toEqual({ value: 1, kind: 'wiki-stated' });
    expect(tarromin.profit_per_action.value).toBe(365);

    const scroll = await rowsFor({ scroll_of_cleansing: '1' });
    expect(rowByLabel(scroll.body, 'Tarromin potion (unfinished)').profit_per_action.value).toBe(
      393.6
    );

    // The tab's third column: the scroll's saving stacked with the modified
    // botanist's mask (x1.05 on the sale).
    const both = await rowsFor({ scroll_of_cleansing: '1', botanist_outfit: '1' });
    const boosted = rowByLabel(both.body, 'Tarromin potion (unfinished)');
    expect(boosted.profit_per_action.value).toBe(426.9);
    expect(boosted.revenue_per_action.value).toBe(699.3);
    // The outfit's XP boost divides the rate: 426.9 / (1 × 1.06).
    expect(boosted.profit_per_xp.value).toBe(402.74);
  });

  it('prices each recorded row with its own age, as fresh as the stalest input', async () => {
    const res = await rowsFor();
    const row = rowByLabel(res.body, 'Energy potion');
    expect(row.profit_per_action.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
    expect(row.profit_per_action.age_seconds).toBe(300);
    expect(row.profit_per_hour.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
    expect(row.inputs[0].price.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
  });

  it('serves the catalogue\'s /latest price when the feed answers the item', async () => {
    weirdgloop.getLatestPrices.mockResolvedValue({ '3016': 1200 });
    weirdgloop.getLatestTimestamps.mockReturnValue({
      '3016': new Date(LATEST_AT).toISOString()
    });
    const res = await rowsFor();
    const row = rowByLabel(res.body, 'Energy potion');
    expect(row.output.price).toMatchObject({ value: 1200, kind: 'latest' });
    expect(row.output.price.fetched_at).toBe(new Date(LATEST_AT).toISOString());
    // 1200 − 5072. The profit's own age is the stalest instant among the
    // prices that entered it (the catalogue's snapshot, older than this
    // /latest answer); the item's price view carries the /latest instant.
    expect(row.profit_per_action.value).toBe(-3872);
    expect(row.profit_per_action.fetched_at).toBe(new Date(CATALOGUE_FETCHED_AT).toISOString());
  });
});

describe('the recorded pin bites', () => {
  // The acceptance's redness condition: any one-coin change in an input's
  // (or the output's) price moves the pinned profit. Each case below mutates
  // exactly one recorded price and answers with the mutated catalogue.
  const mutations = [
    ['the herb', 'Clean harralander', 3072],
    ['the secondary', 'Chocolate dust', 1987],
    ['the vial', 'Vial of water', 16],
    ['the potion', 'Energy potion (3)', 1143]
  ];

  for (const [what, name, price] of mutations) {
    it(`moves the profit when ${what}'s price changes by one coin`, async () => {
      weirdgloop.getItemMapping.mockResolvedValue(catalogueWithPrice(name, price));
      const res = await rowsFor();
      const row = rowByLabel(res.body, 'Energy potion');
      expect(row.profit_per_action.value).not.toBe(
        FIXTURE.potions.row.profit
      );
    });
  }
});

describe('the boost toggles', () => {
  it('answers 422 when the brooch is asked for without the scroll', async () => {
    const res = await calc({ brooch_of_the_gods: '1' }).expect(422);
    expect(res.body.error).toEqual({
      message:
        "brooch_of_the_gods needs the scroll of cleansing: the brooch only raises the scroll's own saving chance",
      status: 422
    });
  });

  it('raises the scroll\'s saving to x0.85 with the brooch (the 15% chance)', async () => {
    const res = await rowsFor({ scroll_of_cleansing: '1', brooch_of_the_gods: '1' });
    const row = rowByLabel(res.body, 'Energy potion');
    expect(res.body.boost_effects).toEqual([
      { boost: 'scroll_of_cleansing', save_multiplier: 0.85, kind: 'wiki-stated' }
    ]);
    expect(row.profit_per_action.value).toBe(-3171.45);
    const bySlot = Object.fromEntries(row.inputs.map((input) => [input.slot, input]));
    expect(bySlot.herb.save_multiplier).toBe(0.85);
    expect(bySlot.secondary.save_multiplier).toBe(0.85);
    expect(bySlot.vial.save_multiplier).toBe(1);
  });

  it('keeps a mode-1 row (the tars) and a mode-3 row untouched where the wiki says so', async () => {
    const res = await rowsFor({ scroll_of_cleansing: '1' });
    // Guam tar: soc 1 — the scroll has no effect on this item.
    const tar = rowByLabel(res.body, 'Guam tar');
    expect(tar.scroll_mode.value).toBe(1);
    for (const input of tar.inputs) expect(input.save_multiplier).toBe(1);
    // Blamish oil: soc 3 — the secondary does not save, the herb does.
    const oil = rowByLabel(res.body, 'Blamish oil');
    expect(oil.scroll_mode.value).toBe(3);
    const bySlot = Object.fromEntries(oil.inputs.map((input) => [input.slot, input]));
    expect(bySlot.herb.save_multiplier).toBe(0.9);
    expect(bySlot.secondary.save_multiplier).toBe(1);
  });

  it('applies the botanist\'s outfit to a potions row: x1.05 sale, x1.06 XP', async () => {
    const res = await rowsFor({ botanist_outfit: '1' });
    const row = rowByLabel(res.body, 'Energy potion');
    expect(res.body.boosts.botanist_outfit).toBe(true);
    expect(res.body.boost_effects).toEqual([
      {
        boost: 'botanist_outfit',
        sale_multiplier: 1.05,
        xp_multiplier: 1.06,
        kind: 'wiki-stated'
      }
    ]);
    // 1142 × 1.05 − 5072, over 67.5 × 1.06.
    expect(row.revenue_per_action.value).toBe(1199.1);
    expect(row.profit_per_action.value).toBe(-3872.9);
    expect(row.profit_per_xp.value).toBe(-54.13);
  });
});

describe('an unknown price answers null, never 0', () => {
  it('answers prices_known: false with null figures and the reason when the catalogue lacks the item', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(catalogueWithout('Chocolate dust'));
    const res = await rowsFor();
    const row = rowByLabel(res.body, 'Energy potion');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced).toEqual([
      { name: 'Chocolate dust', reason: 'not in the item catalogue' }
    ]);
    expect(row.profit_per_action.value).toBeNull();
    expect(row.profit_per_xp.value).toBeNull();
    expect(row.profit_per_hour.value).toBeNull();
    // The priced inputs and the revenue stay priced; only the figures that
    // need the missing price fold to null.
    expect(row.inputs.find((input) => input.slot === 'herb').price.value).toBe(3071);
    expect(row.revenue_per_action.value).toBe(1142);
    // Unpriced rows rank last.
    expect(res.body.rows[res.body.rows.length - 1].prices_known).toBe(false);
  });

  it('answers "no Grand Exchange price" for an item the catalogue prices at its 0 sentinel', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(catalogueWithPrice('Chocolate dust', 0, 0));
    const res = await rowsFor();
    const row = rowByLabel(res.body, 'Energy potion');
    expect(row.prices_known).toBe(false);
    expect(row.unpriced).toEqual([
      { name: 'Chocolate dust', reason: 'no Grand Exchange price' }
    ]);
    expect(row.profit_per_action.value).toBeNull();
  });

  it('keeps the output\'s unpriced answer honest too (the wiki\'s N/A potions)', async () => {
    // Shrink-me-quick is one of the wiki table's own potnv rows: the potion
    // has no Grand Exchange price, so the row prices nothing.
    const res = await rowsFor();
    const row = rowByLabel(res.body, 'Shrink-me-quick');
    expect(row).toBeDefined();
    expect(row.prices_known).toBe(false);
    expect(row.unpriced).toEqual([
      { name: 'Shrunk ogleroot', reason: 'not in the item catalogue' },
      { name: 'Shrink-me-quick', reason: 'not in the item catalogue' }
    ]);
    expect(row.profit_per_action.value).toBeNull();
  });
});

describe('the served answer', () => {
  it('serves the boost state, the ranked rows and the counts', async () => {
    const res = await rowsFor();
    expect(res.body.boosts).toEqual({
      scroll_of_cleansing: false,
      brooch_of_the_gods: false,
      botanist_outfit: false
    });
    expect(res.body.boost_effects).toEqual([]);
    expect(res.body.ranked_by).toBe('profit_per_xp');
    expect(res.body.count).toBe(herbloreProfit.listRows().length);
    expect(res.body.rows).toHaveLength(res.body.count);
    // Every transcribed row is the checked row: the route serves exactly
    // what listRows() exposes to the structural no-duplicate check.
    expect(res.body.unpriced_rows).toBe(res.body.rows.filter((row) => !row.prices_known).length);
    const keys = res.body.rows.map((row) => row.prices_known);
    expect(keys.slice().sort().reverse()).toEqual(keys);
  });

  it('ranks priced rows best-first by profit per XP', async () => {
    const res = await rowsFor();
    const priced = res.body.rows.filter((row) => row.prices_known);
    for (let i = 1; i < priced.length; i++) {
      expect(priced[i - 1].profit_per_xp.value).toBeGreaterThanOrEqual(
        priced[i].profit_per_xp.value
      );
    }
    // The recorded Energy potion's own rate sits where the ranking put it.
    expect(priced.find((row) => row.label === 'Energy potion').profit_per_xp.value).toBe(-58.22);
  });

  it('serves assumptions and not_covered, and pins them', async () => {
    const res = await rowsFor();
    expect(Array.isArray(res.body.assumptions)).toBe(true);
    expect(res.body.assumptions).toContain(
      "A price's age is its own source's: the /latest feed's instant for a latest reported trade, the item catalogue snapshot's for a catalogue price."
    );
    expect(res.body.assumptions).toContain(
      'Actions per hour defaults to 3000: the wiki\'s own 2-tick mix at 0.6 s per tick; it is the player\'s assumption to change.'
    );
    expect(res.body.assumptions).toContain(
      "Scroll of cleansing: the wiki prices the save as a 10% expected saving, x0.9 of the saved ingredient's cost (x0.85 with the brooch of the gods, the 15% chance). Whether an ingredient saves at all is the wiki table's own per-row scroll mode."
    );
    expect(Array.isArray(res.body.not_covered)).toBe(true);
    expect(res.body.not_covered).toEqual(herbloreProfit.NOT_COVERED);
    expect(res.body.not_covered).toContain(
      'Potions Methods already shows as money-making methods are not re-priced here (Attack potion (3), Prayer potion (3), Super attack (3), Guam potion (unfinished)); their wiki rows are dropped from this list.'
    );
    expect(res.body.not_covered).toContain(
      'The portable well is not covered: the wiki removed the item from the game (23 November 2026) and from its own Herblore calculator, so no boost is priced for it.'
    );
    expect(res.body.wiki).toEqual({
      page: 'Calculator:Herblore/Potions',
      url: 'https://runescape.wiki/w/Calculator:Herblore/Potions',
      module: 'Module:Herb calc row',
      module_url: 'https://runescape.wiki/w/Module:Herb_calc_row',
      unfinished_page: 'Calculator:Herblore/Unfinished potions',
      unfinished_url: 'https://runescape.wiki/w/Calculator:Herblore/Unfinished_potions',
      accessed: '2026-12-29'
    });
  });

  it('prices the per-hour figure at the editable actions-per-hour assumption', async () => {
    const res = await rowsFor();
    const row = rowByLabel(res.body, 'Energy potion');
    expect(res.body.actions_per_hour).toBe(3000);
    expect(res.body.actions_per_hour_kind).toBe(
      "default (the wiki's own 2-tick mix at 0.6 s per tick)"
    );
    expect(row.profit_per_hour).toMatchObject({
      value: -11790000,
      kind: 'live-computed (assumed actions per hour)',
      actions_per_hour: 3000
    });

    const tuned = await rowsFor({ actions_per_hour: '100' });
    expect(tuned.body.actions_per_hour).toBe(100);
    expect(tuned.body.actions_per_hour_kind).toBe('user-entered assumption');
    expect(rowByLabel(tuned.body, 'Energy potion').profit_per_hour.value).toBe(-393000);

    for (const bad of ['0', '-5', 'abc', '1000001']) {
      await calc({ actions_per_hour: bad }).expect(400);
    }
  });

  it('drops the potions Methods already features and says so', async () => {
    const res = await rowsFor();
    const outputs = new Set(res.body.rows.map((row) => row.output.name));
    for (const name of herbloreProfit.METHOD_OUTPUTS) {
      expect(outputs.has(name)).toBe(false);
    }
    // The four dropped rows are the wiki table's own: the transcription
    // keeps them, the route filters them (73 potions rows − 3, 19 − 1).
    expect(herbloreProfit.data.potions).toHaveLength(73);
    expect(herbloreProfit.data.unfinished).toHaveLength(19);
    expect(res.body.count).toBe(88);
  });

  it('starts no wiki work of its own', async () => {
    const harvestSpy = jest.spyOn(wikiHarvest, 'runMethodsHarvest');
    try {
      await rowsFor();
      expect(harvestSpy).not.toHaveBeenCalled();
    } finally {
      harvestSpy.mockRestore();
    }
  });

  it('rejects malformed toggles', async () => {
    await calc({ scroll_of_cleansing: 'yes' }).expect(400);
    await calc({ brooch_of_the_gods: 'maybe' }).expect(400);
    await calc({ botanist_outfit: '2' }).expect(400);
  });
});

describe('a player profile', () => {
  const PROFILE = 'Fixture Herblore profile';

  beforeAll(() => {
    run('INSERT INTO player_profiles (name) VALUES (?)', [PROFILE]);
    run(
      'INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank) VALUES (?, ?, ?, ?, ?)',
      [PROFILE, 'Herblore', 26, 66092, 100000]
    );
  });

  it('annotates every row with its verdict from the wiki-stated level', async () => {
    const res = await rowsFor({ profile: PROFILE });
    const row = rowByLabel(res.body, 'Energy potion');
    expect(row.can_do).toBe(true);
    expect(row.missing_requirements).toEqual([]);
    const gated = rowByLabel(res.body, 'Prayer renewal');
    expect(gated.can_do).toBe(false);
    expect(gated.missing_requirements).toEqual([
      {
        type: 'skill',
        skill: 'Herblore',
        needed: 94,
        have: 26,
        label: 'Herblore 94',
        recommended: false
      }
    ]);
    expect(res.body.profile).toEqual({ name: PROFILE });
  });

  it('keeps only the rows the character can mix with can_do=1', async () => {
    const res = await rowsFor({ profile: PROFILE, can_do: '1' });
    expect(res.body.count).toBe(res.body.rows.length);
    for (const row of res.body.rows) {
      expect(row.level).toBeLessThanOrEqual(26);
    }
    expect(rowByLabel(res.body, 'Energy potion')).toBeDefined();
    expect(rowByLabel(res.body, 'Prayer renewal')).toBeUndefined();
  });

  it('answers 404 for an unknown profile before the catalogue is read', async () => {
    const res = await calc({ profile: 'Nobody' }).expect(404);
    expect(res.body.error).toEqual({ message: 'Profile not found', status: 404 });
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });
});

describe('the structural no-duplicate loader', () => {
  it('exposes every served row in the shared listRows() shape', () => {
    const rows = herbloreProfit.listRows();
    expect(rows).toHaveLength(88);
    for (const row of rows) {
      expect(row.calculator).toBe('herblore');
      expect(typeof row.label).toBe('string');
      expect(row.skill).toBe('Herblore');
      expect(Array.isArray(row.outputs)).toBe(true);
      for (const output of row.outputs) {
        expect(typeof output.name).toBe('string');
      }
      expect(
        row.wiki_page === 'Calculator:Herblore/Potions' ||
          row.wiki_page === 'Calculator:Herblore/Unfinished potions'
      ).toBe(true);
    }
    // The wiki table's own rows the route drops never reach the check.
    const outputs = new Set(rows.flatMap((row) => row.outputs.map((output) => output.name)));
    for (const name of herbloreProfit.METHOD_OUTPUTS) {
      expect(outputs.has(name)).toBe(false);
    }
    // Both families ride the check: the potion rows cite the potions page,
    // the unfinished rows the unfinished page.
    expect(rows.filter((row) => row.wiki_page === 'Calculator:Herblore/Potions')).toHaveLength(70);
    expect(rows.filter((row) => row.wiki_page === 'Calculator:Herblore/Unfinished potions')).toHaveLength(18);
  });
});
