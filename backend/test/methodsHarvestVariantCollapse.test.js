// Issue #1419: harvestMmg deduped bucket rows on figures alone
// (JSON.stringify([page_name, inputs, outputs])), so two Version-labelled
// variants of one page whose resolved figures are identical collapsed — the
// second row was skipped as a cache duplicate even though its Version label
// (and so the stored identity, variant_key) differs.
//
// Live case (verified 2026-12-28): "Money making guide/Killing abyssal
// beasts" carries FOUR {{Mmgtable}} blocks — Necromancy, Magic, Melee, Low
// requirements. Necromancy and Melee share kph 550 and identical Input1–7 and
// Output1–17 figures (they differ only in the Version label and gear/action
// bar, which the harvest does not read), so only THREE were stored and Melee
// was missing. Because the bucket query carries no order clause
// (wikiBucket.js:81), which member of a same-figure pair survived — and so
// the stored variant_key — followed whatever row order the API returned that
// harvest, silently renaming a stored method between harvests.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => {
  const base = require('./weirdgloopMock');
  return {
    ...base,
    getItemMapping: jest.fn().mockResolvedValue(base.FIXTURE_ITEMS)
  };
});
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
const { getAll } = require('../src/models/database');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const PAGE = 'Money making guide/Killing abyssal beasts';

// production_json / json arrive from the Bucket as JSON STRINGS.
function mmgRow(pageName, data, extra = {}) {
  return { page_name: pageName, json: JSON.stringify(data), ...extra };
}

// One {{Mmgtable}} row of the abyssal-beasts page. Necromancy and Melee are
// identical FIGURES with different Version labels; the wiki page carries
// seven inputs and seventeen outputs per block, and the identical-figures
// property — not the count — is what collapsed the dedupe tuple.
function beastsRow(version, extra = {}) {
  return mmgRow(
    PAGE,
    {
      activity: 'Killing [[abyssal beast]]s',
      version,
      inputs: [
        { name: 'Fire rune', qty: 2, isph: false, pricetype: 'gemw' },
        { name: 'Coins', qty: 5000, isph: false, pricetype: 'gemw' }
      ],
      outputs: [
        { name: 'Coins', qty: 550000, isph: false, pricetype: 'gemw' },
        { name: 'Vial of water', qty: 550, isph: false, pricetype: 'gemw' }
      ],
      members: true,
      prices: { default_kph: 550, default_value: 2750000 },
      xp: [],
      category: 'Combat/High',
      intensity: 'High',
      skill: '',
      quest: 'None'
    },
    extra
  );
}

// The Magic block: the same fight with two extra consumable inputs
// (Incite Fear, Animate Dead on the live page), so its figures differ.
function beastsMagicRow() {
  const row = beastsRow('Magic');
  const data = JSON.parse(row.json);
  data.inputs.push(
    { name: 'Vial of water', qty: 300, isph: false, pricetype: 'gemw' },
    { name: 'Clean ranarr', qty: 100, isph: false, pricetype: 'gemw' }
  );
  row.json = JSON.stringify(data);
  return row;
}

// The Low requirements block: kph 300 instead of 550 and the smaller
// per-kill quantities the wiki states for it, so its figures differ.
function beastsLowRequirementsRow() {
  const row = beastsRow('Low requirements');
  const data = JSON.parse(row.json);
  data.prices.default_kph = 300;
  data.prices.default_value = 1500000;
  data.inputs = data.inputs.map((entry) => ({ ...entry, qty: entry.qty / 2 }));
  data.outputs = data.outputs.map((entry) => ({ ...entry, qty: entry.qty / 2 }));
  row.json = JSON.stringify(data);
  return row;
}

// The bucket's row order (no order clause in the query — wikiBucket.js:81):
// the wiki page lists Necromancy, Magic, Melee, Low requirements; the Cargo
// cache then repeats the Necromancy row verbatim (the identical row the
// dedupe exists for).
const BUCKET_ROWS = [
  beastsRow('Necromancy'),
  beastsMagicRow(),
  beastsRow('Melee'),
  beastsLowRequirementsRow(),
  beastsRow('Necromancy') // cache repeat of the first row
];

function storedPageRows() {
  return getAll(
    `SELECT slug, name, version_label, variant_key FROM methods
      WHERE source = 'wiki-mmg' AND wiki_page = ?`,
    [PAGE]
  );
}

async function harvestWith(rows) {
  fetchAllRows.mockImplementation((bucket) => (bucket === 'money_making_guide' ? rows : []));
  await wikiHarvest.runMethodsHarvest();
  const status = wikiHarvest.getMethodsHarvestStatus();
  if (status.status !== 'done') {
    throw new Error(`harvest did not succeed: ${JSON.stringify(status)}`);
  }
  return status;
}

describe('harvestMmg keeps same-figure variants of one page (#1419)', () => {
  it('stores every distinct Version label of one page, cache duplicates aside', async () => {
    const status = await harvestWith(BUCKET_ROWS);

    // The true cache repeat (identical figures AND identical Version label)
    // is still skipped: 4 of the 5 bucket rows are distinct variants.
    expect(status.last_success.imported_mmg).toBe(4);
    expect(status.last_success.skipped).toBe(1);

    const rows = storedPageRows();
    expect(rows.map((r) => r.version_label).sort()).toEqual([
      'Low requirements',
      'Magic',
      'Melee',
      'Necromancy'
    ]);
    // Distinct versions are distinct stored identities.
    expect(new Set(rows.map((r) => r.variant_key)).size).toBe(4);
    // The surviving display names carry their labels, not one shared name.
    const names = rows.map((r) => r.name);
    expect(new Set(names).size).toBe(4);
    expect(names).toContain('Killing abyssal beasts (Melee)');
    expect(names).toContain('Killing abyssal beasts (Necromancy)');
  });

  it('keeps every row and its identity stable when the bucket order flips', async () => {
    await harvestWith(BUCKET_ROWS);
    const before = storedPageRows();

    // Same page content, the bucket returning Melee before Necromancy this
    // time (unpinned Cargo row order). The stored set — labels, keys, slugs —
    // must not move: no silent rename, no swept row.
    const flipped = [...BUCKET_ROWS];
    [flipped[0], flipped[2]] = [flipped[2], flipped[0]];
    await harvestWith(flipped);
    const after = storedPageRows();

    expect(after.map((r) => r.version_label).sort()).toEqual(
      before.map((r) => r.version_label).sort()
    );
    const byLabel = new Map(before.map((r) => [r.version_label, r]));
    expect(byLabel.size).toBe(after.length);
    for (const row of after) {
      const beforeRow = byLabel.get(row.version_label);
      expect(beforeRow).toBeDefined();
      expect(row.slug).toBe(beforeRow.slug);
      expect(row.variant_key).toBe(beforeRow.variant_key);
    }
  });

  // The recorded four {{Mmgtable}} rows of the live page (issue #1419,
  // recorded 2026-12-28 from the money_making_guide bucket — fixtures/
  // mmg-abyssal-beasts.json). Every entry carries the wiki's cached value,
  // so the whole page resolves through the harvest's valued fallback against
  // an empty catalogue: the replay stays offline (the guard fails any real
  // outbound call).
  it('replays the recorded live page: all four labelled setups store', async () => {
    weirdgloop.getItemMapping.mockResolvedValue([]);
    const status = await harvestWith(
      require('./fixtures/mmg-abyssal-beasts.json')
    );
    expect(status.last_success.imported_mmg).toBe(4);

    const rows = storedPageRows();
    expect(rows.map((r) => r.version_label).sort()).toEqual([
      'Low requirements',
      'Magic',
      'Melee',
      'Necromancy'
    ]);

    // The live collapse condition itself: Necromancy's and Melee's resolved
    // figures are identical, and only the Version label (their stored
    // identity) tells them apart.
    const stored = getAll(
      `SELECT version_label, inputs, outputs, variant_key FROM methods
        WHERE source = 'wiki-mmg' AND wiki_page = ?`,
      [PAGE]
    );
    const necromancy = stored.find((r) => r.version_label === 'Necromancy');
    const melee = stored.find((r) => r.version_label === 'Melee');
    expect(JSON.parse(melee.inputs)).toEqual(JSON.parse(necromancy.inputs));
    expect(JSON.parse(melee.outputs)).toEqual(JSON.parse(necromancy.outputs));
    expect(melee.variant_key).not.toBe(necromancy.variant_key);
  });
});
