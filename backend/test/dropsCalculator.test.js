const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const livePrices = require('../src/services/livePrices');
const dropHarvest = require('../src/services/dropHarvest');
const { getDatabase } = require('../src/models/database');

// Deterministic clock: the catalogue snapshot was fetched at 00:00, the
// request runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');
const CATALOGUE_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');
// A trade on the feed a minute before the request: fresh, inside the basis's
// 15-minute window.
const TRADE_AT = '2026-12-18T00:04:00.000Z';

// The live feed answers one item trading at `price` on both sides a minute
// ago (the recorded fixture's entry shape), so the basis prices that item
// from the trade; everything else falls back to the guide price.
function feedTrade(id, price) {
  livePrices.getLatest.mockResolvedValueOnce({
    fetchedAt: '2026-12-18T00:04:30.000Z',
    items: { [String(id)]: { buy: price, buyTime: TRADE_AT, sell: price, sellTime: TRADE_AT } }
  });
}

// The mocked catalogue. Bones and Raw chicken carry the issue's 15/36 prices;
// Feather has a plain price; Unpriced relic is catalogued but priced nowhere;
// Value only has no price but a value (the last-resort price); Coins is the
// recorded rs-mapping.json row (id 995, highalch 0) with its exchange price.
const CATALOGUE = [
  { id: 995, name: 'Coins', members: false, icon: null, highalch: 0, lowalch: 0, limit: 0, value: 1, price: 1, volume: null },
  { id: 526, name: 'Bones', members: false, icon: 'Bones.png', highalch: 1, lowalch: 0, limit: 10000, value: 1, price: 15, volume: 100 },
  { id: 2138, name: 'Raw chicken', members: false, icon: null, highalch: 1, lowalch: 0, limit: 10000, value: 1, price: 36, volume: 100 },
  { id: 314, name: 'Feather', members: false, icon: null, highalch: 1, lowalch: 0, limit: 8000, value: 2, price: 4, volume: 100 },
  { id: 901, name: 'Unpriced relic', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: null, price: null, volume: null },
  { id: 500, name: 'Value only', members: false, icon: null, highalch: 0, lowalch: 0, limit: null, value: 7, price: null, volume: null }
];

let lineSeq = 0;

function addMonster(overrides = {}) {
  const row = {
    page_name: 'Chicken',
    version_anchor: 'Brown',
    name: 'Chicken',
    combat_level: 1,
    life_points: 250,
    slayer_category: '["birds"]',
    slayer_level: 1,
    is_members_only: 0,
    ...overrides
  };
  getDatabase()
    .prepare(
      `INSERT INTO monsters
         (page_name, version_anchor, name, combat_level, life_points,
          slayer_category, slayer_level, is_members_only)
       VALUES (@page_name, @version_anchor, @name, @combat_level, @life_points,
               @slayer_category, @slayer_level, @is_members_only)`
    )
    .run(row);
}

function addDrop(overrides = {}) {
  lineSeq += 1;
  const row = {
    page_name: 'Chicken',
    dropped_from: 'Chicken',
    line_key: `line-${lineSeq}`,
    item_name: 'Bones',
    item_id: 526,
    quantity_low: 1,
    quantity_high: 1,
    rolls: 1,
    rarity_raw: 'Always',
    rarity_fraction: 1,
    rare_drop_table: 0,
    needs_exact_rarity: null,
    drop_value: 15,
    ...overrides
  };
  getDatabase()
    .prepare(
      `INSERT INTO monster_drops
         (page_name, dropped_from, line_key, item_name, item_id, quantity_low,
          quantity_high, rolls, rarity_raw, rarity_fraction, rare_drop_table,
          needs_exact_rarity, drop_value)
       VALUES (@page_name, @dropped_from, @line_key, @item_name, @item_id,
               @quantity_low, @quantity_high, @rolls, @rarity_raw,
               @rarity_fraction, @rare_drop_table, @needs_exact_rarity,
               @drop_value)`
    )
    .run(row);
}

function calc(query = {}) {
  return request(app).get('/api/calculators/drops').query(query);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  weirdgloop.getLatestPrices.mockResolvedValue({});
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(CATALOGUE_FETCHED_AT);
  const db = getDatabase();
  db.exec('DELETE FROM monsters; DELETE FROM monster_drops;');
  // An upgraded database gains this on its next harvest; the route tolerates
  // its absence, the tests write the cross-check values directly.
  dropHarvest.ensureDropValueColumn(db);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GET /api/calculators/drops validation', () => {
  it('requires a monster and answers 404 for one it does not know', async () => {
    const missing = await calc().expect(400);
    expect(missing.body.error).toMatchObject({ message: 'monster is required', status: 400 });

    const blank = await calc({ monster: '   ' }).expect(400);
    expect(blank.body.error.message).toBe('monster is required');

    const unknown = await calc({ monster: 'No such monster' }).expect(404);
    expect(unknown.body.error).toMatchObject({ status: 404 });
    expect(unknown.body.error.message).toContain('No such monster');
  });

  it.each(['0', '-5', 'abc', '1e3'])('rejects kills_per_hour=%s', async (bad) => {
    addMonster();
    addDrop();
    const res = await calc({ monster: 'Chicken', kills_per_hour: bad }).expect(400);
    expect(res.body.error.status).toBe(400);
  });
});

describe('GET /api/calculators/drops expected value', () => {
  it("answers exactly 51 gp per kill for a chicken at mocked 15/36 prices", async () => {
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: 15 });
    addDrop({ item_name: 'Raw chicken', item_id: 2138, drop_value: 36 });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.value_per_kill).toMatchObject({ value: 51, kind: 'live-computed' });
    expect(res.body.value_per_kill.coverage).toEqual({
      lines: 2,
      included: 2,
      excluded: 0,
      excluded_by_reason: {}
    });
    expect(res.body.drops).toHaveLength(2);
    expect(res.body.drops.every((drop) => drop.included)).toBe(true);
    expect(res.body.value_per_hour).toEqual({
      value: null,
      kills_per_hour: null,
      kind: 'user-entered assumption',
      // No figure stands (no kills per hour given), so no instant describes it.
      fetched_at: null,
      age_seconds: null
    });
  });

  it('returns the monster stats and matches the page name case-insensitively', async () => {
    addMonster();
    addMonster({ version_anchor: 'Blooming Burrow', is_members_only: 1 });
    addDrop();

    const res = await calc({ monster: '  chicken  ' }).expect(200);

    expect(res.body.monster.page_name).toBe('Chicken');
    expect(res.body.monster.wiki_url).toBe('https://runescape.wiki/w/Chicken');
    expect(res.body.monster.versions).toEqual([
      expect.objectContaining({
        version_anchor: 'Blooming Burrow',
        combat_level: 1,
        life_points: 250,
        slayer_category: ['birds'],
        slayer_level: 1,
        members_only: true
      }),
      expect.objectContaining({ version_anchor: 'Brown', members_only: false })
    ]);
  });

  it('lists a word-rarity line with its reason and never folds it in as 0', async () => {
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526 });
    addDrop({ item_name: 'Feather', item_id: 314, rarity_raw: 'Rare', rarity_fraction: null });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.value_per_kill.value).toBe(15);
    const rare = res.body.drops.find((drop) => drop.rarity.raw === 'Rare');
    expect(rare).toMatchObject({
      included: false,
      excluded_reason: 'rarity not exact',
      expected_value: null
    });
    expect(res.body.value_per_kill.coverage).toMatchObject({
      lines: 2,
      included: 1,
      excluded: 1,
      excluded_by_reason: { 'rarity not exact': 1 }
    });
  });

  it('gives an unresolved item and an unpriced item distinct reasons', async () => {
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526 });
    addDrop({ item_name: 'Mystery item', item_id: null });
    addDrop({ item_name: 'Unpriced relic', item_id: 901 });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.value_per_kill.value).toBe(15);
    expect(res.body.drops.find((drop) => drop.item_name === 'Mystery item')).toMatchObject({
      included: false,
      excluded_reason: 'item not in catalogue'
    });
    expect(res.body.drops.find((drop) => drop.item_name === 'Unpriced relic')).toMatchObject({
      included: false,
      excluded_reason: 'no price',
      price: { value: null, kind: 'unknown' }
    });
  });

  it('uses the quantity midpoint and treats a missing rolls value as one roll, labelled', async () => {
    addMonster();
    addDrop({ quantity_low: 1, quantity_high: 3, rolls: null });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    // 1 roll x Always x midpoint 2 x 15 gp.
    expect(res.body.value_per_kill.value).toBe(30);
    expect(res.body.drops[0]).toMatchObject({
      rolls: 1,
      rolls_assumed: true,
      quantity: { low: 1, high: 3, expected: 2 }
    });
    expect(res.body.drops[0].quantity.assumption).toBeTruthy();
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('midpoint'), expect.stringContaining('one roll')])
    );
  });

  it('turns the player\'s kills per hour into a labelled value per hour', async () => {
    addMonster();
    addDrop();
    addDrop({ item_name: 'Raw chicken', item_id: 2138 });

    const res = await calc({ monster: 'Chicken', kills_per_hour: 120 }).expect(200);

    expect(res.body.value_per_kill.value).toBe(51);
    expect(res.body.value_per_hour).toEqual({
      value: 6120,
      kills_per_hour: 120,
      kind: 'user-entered assumption',
      // As fresh as the stalest priced line that entered the sum: both are
      // catalogue-priced, so the catalogue snapshot's instant and age.
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: 300
    });
    expect(res.body.assumptions).toEqual(
      expect.arrayContaining([expect.stringContaining('Kills per hour')])
    );
  });

  it('prices a drop at its instant-sell price where it traded, else the guide price, else its value, else unknown - with kind and age', async () => {
    feedTrade(526, 20);
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526 });
    addDrop({ item_name: 'Feather', item_id: 314 });
    addDrop({ item_name: 'Value only', item_id: 500 });
    addDrop({ item_name: 'Unpriced relic', item_id: 901 });

    const res = await calc({ monster: 'Chicken' }).expect(200);
    const byName = Object.fromEntries(res.body.drops.map((drop) => [drop.item_name, drop]));

    // Bones sold a minute ago: the instant-sell price with the trade's own
    // instant, the guide price beside it.
    expect(byName.Bones.price).toMatchObject({
      value: 20,
      kind: 'instant-sell',
      guide_price: 15,
      fetched_at: TRADE_AT,
      age_seconds: 60
    });
    // Feather did not trade: the guide price, saying so, aged by the
    // catalogue snapshot's fetch.
    expect(byName.Feather.price).toMatchObject({ value: 4, kind: 'guide', age_seconds: 300 });
    expect(byName['Value only'].price).toMatchObject({ value: 7, kind: 'guide', guide_price: 7 });
    expect(byName['Unpriced relic'].price).toMatchObject({ value: null, kind: 'unknown' });
    // 20 + 4 + 7, the unpriced line excluded.
    expect(res.body.value_per_kill.value).toBe(31);
    expect(res.body.prices_known).toBe(false);
    expect(res.body.price_basis).toMatchObject({
      basis: 'realtime',
      counts: { 'instant-buy': 0, 'instant-sell': 1, guide: 2, 'fixed-cost': 0, unknown: 1 }
    });
  });

  it('serves the wiki Drop Value as a wiki-stated cross-check independent of live prices', async () => {
    feedTrade(526, 100);
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: 15 });
    addDrop({ item_name: 'Raw chicken', item_id: 2138, drop_value: 36 });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.value_per_kill.value).toBe(136); // 100 live + 36 guide
    expect(res.body.wiki_stated_value_per_kill).toEqual({
      value: 51,
      kind: 'wiki-stated',
      coverage: { lines: 2, included: 2, excluded: 0, excluded_by_reason: {} }
    });
    expect(res.body.drops[0]).toMatchObject({ drop_value: 15, drop_value_kind: 'wiki-stated' });
  });

  it('answers a null cross-check when no line carries a Drop Value', async () => {
    addMonster();
    addDrop({ drop_value: null });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.wiki_stated_value_per_kill).toBeNull();
    expect(res.body.drops[0]).toMatchObject({ drop_value: null, drop_value_kind: null, wiki_stated_value: null });
  });

  it('treats a stored drop_value of 0 as no wiki-stated value', async () => {
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: 0 });
    addDrop({ item_name: 'Raw chicken', item_id: 2138, drop_value: 36 });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    const bones = res.body.drops.find((drop) => drop.item_name === 'Bones');
    expect(bones).toMatchObject({
      drop_value: null,
      drop_value_kind: 'not stated (wiki sentinel)',
      wiki_stated_value: null,
      included: true
    });
    expect(res.body.wiki_stated_value_per_kill).toEqual({
      value: 36,
      kind: 'wiki-stated',
      coverage: {
        lines: 2,
        included: 1,
        excluded: 1,
        excluded_by_reason: { 'not stated (wiki sentinel)': 1 }
      }
    });
  });

  it('treats a stored drop_value of -1 as no wiki-stated value', async () => {
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: -1 });
    addDrop({ item_name: 'Raw chicken', item_id: 2138, drop_value: 36 });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    const bones = res.body.drops.find((drop) => drop.item_name === 'Bones');
    expect(bones).toMatchObject({
      drop_value: null,
      drop_value_kind: 'not stated (wiki sentinel)',
      wiki_stated_value: null,
      included: true
    });
    expect(res.body.wiki_stated_value_per_kill).toEqual({
      value: 36,
      kind: 'wiki-stated',
      coverage: {
        lines: 2,
        included: 1,
        excluded: 1,
        excluded_by_reason: { 'not stated (wiki sentinel)': 1 }
      }
    });
  });

  it('prices a line storing only one quantity bound using that bound', async () => {
    addMonster();
    addDrop({ quantity_low: 2, quantity_high: null });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.drops[0]).toMatchObject({
      included: true,
      quantity: { low: 2, high: null, expected: 2 }
    });
    expect(res.body.drops[0].quantity.assumption).toBe('Quantity uses the only bound the wiki states.');
    expect(res.body.value_per_kill.value).toBe(30);
    expect(res.body.wiki_stated_value_per_kill).toEqual({
      value: 30,
      kind: 'wiki-stated',
      coverage: { lines: 1, included: 1, excluded: 0, excluded_by_reason: {} }
    });
  });

  it('excludes a line with no quantity bounds and never folds it in as 0', async () => {
    addMonster();
    addDrop({ quantity_low: null, quantity_high: null, drop_value: 15 });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.drops[0]).toMatchObject({
      included: false,
      excluded_reason: 'quantity unknown',
      expected_value: null,
      wiki_stated_value: null
    });
    expect(res.body.value_per_kill.value).toBeNull();
    expect(res.body.wiki_stated_value_per_kill).toBeNull();
  });

  it('answers a null value per kill when no line can be priced exactly', async () => {
    addMonster();
    addDrop({ item_id: null });
    addDrop({ rarity_raw: 'Rare', rarity_fraction: null });

    const res = await calc({ monster: 'Chicken', kills_per_hour: 100 }).expect(200);

    expect(res.body.value_per_kill.value).toBeNull();
    expect(res.body.value_per_kill.coverage).toMatchObject({ lines: 2, included: 0, excluded: 2 });
    expect(res.body.value_per_hour.value).toBeNull();
  });

  it('still answers drops for a page with no stored monster stats', async () => {
    addDrop();

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.monster).toMatchObject({ page_name: 'Chicken', versions: [] });
    expect(res.body.value_per_kill.value).toBe(15);
  });
});


describe('GET /api/calculators/drops wiki-stated alt-currency exclusion', () => {
  it('excludes an altvalue-shaped row (positive Drop Value, item without highalch) from the gp cross-check', async () => {
    addMonster();
    // Genuine gp line: Bones has a positive catalogue highalch.
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: 15 });
    // Alt-currency-shaped line: Unpriced relic has no positive highalch.
    addDrop({ item_name: 'Unpriced relic', item_id: 901, drop_value: 50 });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    const bones = res.body.drops.find((d) => d.item_name === 'Bones');
    const relic = res.body.drops.find((d) => d.item_name === 'Unpriced relic');

    expect(bones).toMatchObject({ drop_value: 15, drop_value_kind: 'wiki-stated', wiki_stated_value: 15 });
    expect(relic).toMatchObject({ drop_value: 50, drop_value_kind: 'wiki-stated (non-coin currency)', wiki_stated_value: null });

    // Only the genuine gp line counts into the cross-check.
    expect(res.body.wiki_stated_value_per_kill).toEqual({
      value: 15,
      kind: 'wiki-stated',
      coverage: {
        lines: 2,
        included: 1,
        excluded: 1,
        excluded_by_reason: { 'unverifiable (non-coin currency)': 1 }
      }
    });
  });

  it('counts a Coins line despite its zero highalch (the wiki pins its Drop Value at 1 gp)', async () => {
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: 15 });
    addDrop({ item_name: 'Coins', item_id: 995, quantity_low: 25, quantity_high: 25, drop_value: 1 });

    const res = await calc({ monster: 'Chicken' }).expect(200);

    const coins = res.body.drops.find((d) => d.item_name === 'Coins');
    expect(coins).toMatchObject({ drop_value: 1, drop_value_kind: 'wiki-stated', wiki_stated_value: 25 });
    expect(res.body.wiki_stated_value_per_kill).toEqual({
      value: 40,
      kind: 'wiki-stated',
      coverage: { lines: 2, included: 2, excluded: 0, excluded_by_reason: {} }
    });
  });

  it('keeps the total equal to the sum of counted lines', async () => {
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: 15 });
    addDrop({ item_name: 'Feather', item_id: 314, drop_value: 4 });

    const res = await calc({ monster: 'Chicken' }).expect(200);
    const counted = res.body.drops.filter((d) => d.wiki_stated_value !== null);
    const sum = counted.reduce((acc, d) => acc + d.wiki_stated_value, 0);
    expect(res.body.wiki_stated_value_per_kill.value).toBeCloseTo(sum, 5);
    expect(res.body.wiki_stated_value_per_kill.coverage.included).toBe(counted.length);
  });
});

describe('GET /api/calculators/drops wiki-stated kinds and coverage', () => {
  it('labels a Drop Value on an item absent from the catalogue as unverifiable, never a non-coin currency', async () => {
    addMonster();
    // One line with no item id at all, one with an id no catalogue row matches.
    addDrop({ item_name: 'Mystery item', item_id: null, drop_value: 50 });
    addDrop({ item_name: 'Unknown relic', item_id: 424242, drop_value: 70 });

    const res = await calc({ monster: 'Chicken' }).expect(200);
    const byName = Object.fromEntries(res.body.drops.map((drop) => [drop.item_name, drop]));

    for (const name of ['Mystery item', 'Unknown relic']) {
      expect(byName[name].drop_value_kind).toBe('unverifiable (item absent from catalogue)');
      expect(byName[name].drop_value_kind).not.toBe('wiki-stated (non-coin currency)');
      expect(byName[name].wiki_stated_value).toBeNull();
    }
  });

  it('keeps the non-coin-currency kind for a catalogued item with no positive highalch (tokkul-style)', async () => {
    addMonster();
    // Unpriced relic is in the catalogue with highalch 0 and is not Coins.
    addDrop({ item_name: 'Unpriced relic', item_id: 901, drop_value: 50 });

    const res = await calc({ monster: 'Chicken' }).expect(200);
    const relic = res.body.drops.find((drop) => drop.item_name === 'Unpriced relic');

    expect(relic).toMatchObject({
      drop_value: 50,
      drop_value_kind: 'wiki-stated (non-coin currency)',
      wiki_stated_value: null
    });
  });

  it('reports the wiki-stated coverage with an honest included count and every exclusion reason', async () => {
    addMonster();
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: 15 }); // included
    addDrop({ item_name: 'Feather', item_id: 314, drop_value: 4 }); // included
    addDrop({ item_name: 'Raw chicken', item_id: 2138, drop_value: 0 }); // sentinel
    addDrop({ item_name: 'Mystery item', item_id: null, drop_value: 50 }); // absent
    addDrop({ item_name: 'Unpriced relic', item_id: 901, drop_value: 50 }); // non-coin

    const res = await calc({ monster: 'Chicken' }).expect(200);

    expect(res.body.wiki_stated_value_per_kill).toEqual({
      value: 19,
      kind: 'wiki-stated',
      coverage: {
        lines: 5,
        included: 2,
        excluded: 3,
        excluded_by_reason: {
          'not stated (wiki sentinel)': 1,
          'unverifiable (item absent from catalogue)': 1,
          'unverifiable (non-coin currency)': 1
        }
      }
    });
    // `lines` is the number of drop lines considered, never the included count.
    expect(res.body.wiki_stated_value_per_kill.coverage.lines).not.toBe(
      res.body.wiki_stated_value_per_kill.coverage.included
    );
  });
});
