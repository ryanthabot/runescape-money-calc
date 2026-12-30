// Issue #1448: one unpriced input drops the whole wiki variant.
//
// Live case (bucket r249, reconfirmed 2026-12-28): "Money making guide/Mining
// runite ore" variant [Members low intensity] carries Sign of the porter V
// (value=0, pricetype=value). The sign is untradeable — no Grand Exchange
// catalogue entry — and resolveEntries's valued fallback guards on
// value > 0, so it returns null and harvestMmg drops the WHOLE row into
// skipped: no stored method, no note, only the aggregate methods_skipped
// counter moves. The same page's [Members high intensity] and
// [Free to play] variants have only priced inputs and store fine, so the app
// shows the runite-ore page with some wiki variants and silently misses one.
//
// The fix keeps the row when the only failure is a missing price: the
// variant stores with the unpriced entry carried as price-unknown (the
// decoration path already answers prices_known: false and null profit for
// it). Structurally unusable entries (no name, quantity ≤ 0) keep skipping,
// and the recipes path — which shares resolveEntries — keeps skipping a row
// whose entries cannot all be priced: pinned below, unchanged by this fix.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => {
  const base = require('./weirdgloopMock');
  return {
    ...base,
    getItemMapping: jest.fn().mockResolvedValue(base.FIXTURE_ITEMS)
  };
});
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
// Harvest completions trigger a background pending-titles pass through the
// real wiki client — answer it from this stub instead of the network.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const { fetchAllRows } = require('../src/services/wikiBucket');
const wikiHarvest = require('../src/services/wikiHarvest');
const wikiTitles = require('../src/services/wikiTitles');
const weirdgloop = require('../src/services/weirdgloop');
const { decorateMethod } = require('../src/services/methodView');
const { getAll } = require('../src/models/database');

// The catalogue: Runite ore and Coins price from it; Sign of the porter V is
// deliberately ABSENT — it is the untradeable consumable whose wiki value is 0.
const CATALOGUE = [
  {
    id: 451,
    name: 'Runite ore',
    examine: 'This needs refining.',
    members: true,
    highalch: 2400,
    lowalch: 1600,
    limit: 25000,
    value: 4800,
    price: 12000,
    volume: 42000
  },
  {
    id: 995,
    name: 'Coins',
    examine: 'Lovely money!',
    members: false,
    highalch: 0,
    lowalch: 0,
    limit: null,
    value: 1,
    price: 1,
    volume: null
  }
];

// Serve the test's own catalogue: Runite ore and Coins price from it; Sign
// of the porter V is absent (the untradeable consumable the wiki values at 0).
weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const PAGE = 'Money making guide/Mining runite ore';

// production_json / json arrive from the Bucket as JSON STRINGS.
function mmgRow(pageName, data, extra = {}) {
  return { page_name: pageName, json: JSON.stringify(data), ...extra };
}

// The live page's three {{Mmgtable}} blocks, modelled on the recorded shapes:
// per-kill ore outputs, an hourly per-ore kph rate, and the wiki's stated
// profit at its last snapshot.
function runiteRow(version, inputs, members = true) {
  return mmgRow(PAGE, {
    activity: 'Mining [[runite ore]]',
    version,
    inputs,
    outputs: [
      { name: 'Runite ore', value: 12000, qty: 150, isph: true, pricetype: 'gemw' },
      { name: 'Coins', value: 1, qty: 180, isph: false, pricetype: 'value' }
    ],
    members,
    prices: { default_kph: 150, default_value: 1780000 },
    xp: [{ isph: false, skill: 'Mining', xp: 380 }],
    category: 'Gathering',
    intensity: version === 'Members high intensity' ? 'High' : 'Low',
    skill: '',
    quest: 'None'
  });
}

// The low-intensity setup: the sign is consumed per hour (qty/isph as the
// wiki carries them) and prices at value 0 with pricetype=value — the exact
// shape the issue reports. Nothing else on the row is unpriced.
const LOW_INTENSITY = runiteRow('Members low intensity', [
  { name: 'Sign of the porter V', value: 0, qty: 6, isph: true, pricetype: 'value' }
]);
// Siblings: only catalogue-priced inputs — these store fine today.
const HIGH_INTENSITY = runiteRow('Members high intensity', [
  { name: 'Coins', value: 350, qty: 1, isph: false, pricetype: 'value' }
]);
const FREE_TO_PLAY = runiteRow('Free to play', [], 'No');

async function harvestWith(mmgRows, recipeRows = []) {
  fetchAllRows.mockImplementation((bucket) =>
    bucket === 'money_making_guide' ? mmgRows : recipeRows
  );
  await wikiHarvest.runMethodsHarvest();
  const status = wikiHarvest.getMethodsHarvestStatus();
  if (status.status !== 'done') {
    throw new Error(`harvest did not succeed: ${JSON.stringify(status)}`);
  }
  return status;
}

function storedPageRows() {
  return getAll(
    `SELECT slug, name, version_label, variant_key, inputs, outputs, stated_profit FROM methods
      WHERE source = 'wiki-mmg' AND wiki_page = ?`,
    [PAGE]
  );
}

function decorateRow(row) {
  const itemsById = new Map(CATALOGUE.map((item) => [Number(item.id), item]));
  return decorateMethod({ ...row, source: 'wiki-mmg' }, itemsById, null);
}

describe('harvestMmg keeps a variant whose only defect is an unpriced input (#1448)', () => {
  it('stores all three runite-ore variants; the low-intensity setup carries the sign as price-unknown', async () => {
    const status = await harvestWith([LOW_INTENSITY, HIGH_INTENSITY, FREE_TO_PLAY]);

    // The bug: the low-intensity row never stores — 2 of 3 variants import
    // and the dropped row only moves the aggregate skipped counter.
    expect(status.last_success.imported_mmg).toBe(3);

    const rows = storedPageRows();
    expect(rows.map((r) => r.version_label).sort()).toEqual([
      'Free to play',
      'Members high intensity',
      'Members low intensity'
    ]);

    const low = rows.find((r) => r.version_label === 'Members low intensity');
    expect(low).toBeDefined();
    const lowInputs = JSON.parse(low.inputs);
    // The unpriced input is kept on the stored row: named, quantified — and
    // with no price of any kind, never a folded-in 0.
    const sign = lowInputs.find((e) => e.name === 'Sign of the porter V');
    expect(sign).toBeDefined();
    expect(sign.quantity).toBeCloseTo(6 / 150); // hourly qty normalised by kph
    expect(sign.fixed_cost).toBeUndefined();

    // Decoration answers the gap honestly: the sign prices unknown, so the
    // variant's live economics are null with prices_known: false — while the
    // wiki's own stated profit stays as the cross-check.
    const decorated = decorateRow(low);
    expect(decorated.prices_known).toBe(false);
    expect(decorated.inputs.find((e) => e.name === 'Sign of the porter V').price).toBeNull();
    expect(decorated.profitPerIteration).toBeNull();
    expect(decorated.profitPerHour).toBeNull();
    expect(decorated.stated_profit).toBe(1780000);

    // The priced siblings are untouched: fully priced, exact economics.
    for (const label of ['Members high intensity', 'Free to play']) {
      const row = rows.find((r) => r.version_label === label);
      expect(row).toBeDefined();
      const variant = decorateRow(row);
      expect(variant.prices_known).toBe(true);
      expect(variant.profitPerIteration).not.toBeNull();
    }

    // Nothing was skipped on this page: every bucket row is either stored or
    // a genuine wiki-data defect (none here).
    expect(status.last_success.skipped).toBe(0);
  });

  it('keeps identity stable across a re-harvest for the row with the unpriced input', async () => {
    await harvestWith([LOW_INTENSITY, HIGH_INTENSITY, FREE_TO_PLAY]);
    const before = storedPageRows().find(
      (r) => r.version_label === 'Members low intensity'
    );
    expect(before).toBeDefined();

    await harvestWith([LOW_INTENSITY, HIGH_INTENSITY, FREE_TO_PLAY]);
    const after = storedPageRows().find(
      (r) => r.version_label === 'Members low intensity'
    );
    expect(after.slug).toBe(before.slug);
    expect(after.variant_key).toBe(before.variant_key);
    expect(JSON.parse(after.inputs)).toEqual(JSON.parse(before.inputs));
  });
});

describe('structurally unusable entries keep skipping (#1448 guard)', () => {
  it('still skips a row whose entry has no name, or a quantity of 0', async () => {
    const noName = runiteRow('Broken A', [{ qty: 6, isph: true, pricetype: 'value' }]);
    const zeroQty = runiteRow('Broken B', [
      { name: 'Coins', value: 1, qty: 0, isph: false, pricetype: 'value' }
    ]);
    const status = await harvestWith([noName, zeroQty, HIGH_INTENSITY]);

    expect(status.last_success.imported_mmg).toBe(1);
    expect(status.last_success.skipped).toBe(2);
    expect(storedPageRows().map((r) => r.version_label)).toEqual([
      'Members high intensity'
    ]);
  });
});

describe('recipes path pins (shares resolveEntries)', () => {
  it('still skips a recipe whose output cannot be priced', async () => {
    // Blue charm is untradeable (no catalogue entry, wiki value 0): the
    // recipes path keeps skipping the whole row, as today — the #1448 fix is
    // scoped to the money-making-guide path and this pin makes that explicit.
    const unpricedOutput = {
      page_name: 'Blue charm',
      production_json: JSON.stringify({
        outputs: [{ name: 'Blue charm', quantity: 1 }],
        materials: [{ name: 'Coins', quantity: 1 }],
        skills: [{ name: 'Summoning', level: 4, experience: 4.4 }],
        members: 'Yes'
      })
    };
    const priced = {
      page_name: 'Natural magic logs',
      production_json: JSON.stringify({
        outputs: [{ name: 'Coins', quantity: 1 }],
        materials: [{ name: 'Coins', quantity: 2 }],
        skills: [],
        members: 'No'
      })
    };
    const status = await harvestWith([], [unpricedOutput, priced]);
    expect(status.last_success.imported_recipes).toBe(1);
    expect(status.last_success.skipped).toBe(1);
  });
});
