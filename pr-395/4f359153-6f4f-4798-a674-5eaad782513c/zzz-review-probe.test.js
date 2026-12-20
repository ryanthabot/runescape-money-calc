const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const dropHarvest = require('../src/services/dropHarvest');
const { getDatabase } = require('../src/models/database');

// Review probe for PR #395: the exact regression test acceptance
// criterion 4 asks for. An altvalue-shaped row (positive drop_value,
// item without highalch) must stay out of the gp-summed wiki-stated
// cross-check; a genuine gp row must still count; the total must equal
// the sum of counted lines. Fails on master's calculators.js, passes on
// the PR head.
const NOW = Date.parse('2026-12-18T00:05:00Z');
const CATALOGUE_FETCHED_AT = Date.parse('2026-12-18T00:00:00Z');

const CATALOGUE = [
  { id: 526, name: 'Bones', members: false, icon: 'Bones.png', highalch: 1, lowalch: 0, limit: 10000, value: 1, price: 15, volume: 100 },
  { id: 901, name: 'Unpriced relic', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: null, price: null, volume: null }
];

let lineSeq = 0;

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

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
  weirdgloop.getLatestPrices.mockResolvedValue({});
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(CATALOGUE_FETCHED_AT);
  const db = getDatabase();
  db.exec('DELETE FROM monsters; DELETE FROM monster_drops;');
  dropHarvest.ensureDropValueColumn(db);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('review probe: alt-currency Drop Values stay out of the gp cross-check', () => {
  it('excludes an altvalue-shaped row, keeps the genuine gp row, and sums only counted lines', async () => {
    addDrop({ item_name: 'Bones', item_id: 526, drop_value: 15 });
    // Unpriced relic has no positive catalogue highalch (highalch 0): the
    // exact population Module:DropsLine's altvalue substitution applies to.
    // 100 is an alt-currency amount (e.g. tokkul), not gp.
    addDrop({ item_name: 'Unpriced relic', item_id: 901, drop_value: 100 });

    const res = await request(app).get('/api/calculators/drops').query({ monster: 'Chicken' }).expect(200);

    const relic = res.body.drops.find((drop) => drop.item_name === 'Unpriced relic');
    const bones = res.body.drops.find((drop) => drop.item_name === 'Bones');

    // The information is not silently lost: the line stays with its value
    // and an honest kind; its wiki_stated_value is null.
    expect(relic).toMatchObject({
      drop_value: 100,
      drop_value_kind: 'wiki-stated (non-coin currency)',
      wiki_stated_value: null
    });

    // The genuine gp line counts exactly as before.
    expect(bones).toMatchObject({
      drop_value: 15,
      drop_value_kind: 'wiki-stated',
      wiki_stated_value: 15
    });

    // The total excludes the alt-currency row and equals the sum of the
    // counted lines (15, not 115).
    expect(res.body.wiki_stated_value_per_kill).toEqual({
      value: 15,
      kind: 'wiki-stated',
      coverage: { lines: 1 }
    });
    const counted = res.body.drops
      .filter((drop) => drop.wiki_stated_value !== null)
      .reduce((sum, drop) => sum + drop.wiki_stated_value, 0);
    expect(res.body.wiki_stated_value_per_kill.value).toBe(counted);
  });
});
