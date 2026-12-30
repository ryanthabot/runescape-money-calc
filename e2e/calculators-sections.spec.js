const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { setPreference, settle, scan } = require('./axe');

// Screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'calculators-sections');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Every transition collapses to 0.01ms under reduced motion, so the scans
// below read settled colours (see table-row-links.spec.js).
test.use({ reducedMotion: 'reduce' });

// The e2e harness seeds no monsters, seeds, collections or disassembly items
// (the wiki bucket answers empty), so the six route-only calculators'
// endpoints are answered here with the routes' own response shapes — the
// same recorded shapes the component suite reads. The prices are made up;
// every figure carries the kind and age the routes write.
const FETCHED_AT = '2026-12-29T00:00:00.000Z';

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

const MACHINES = {
  machine: 'plank-maker',
  name: 'Plank maker (machine)',
  invention_level: 99,
  items_per_hour: 13,
  machine_charges_per_hour: 225,
  charges_per_item: 17.3,
  default_charge_cost_gp: 20,
  wiki_stated_charge_cost_per_item_gp: 344.8,
  secondary_input: null,
  secondary_input_per_item: 0,
  conversions: [
    {
      input: { id: 1521, name: 'Oak logs', icon: null, price: 100, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 30 },
      output: { id: 8778, name: 'Oak plank', icon: null, price: 400, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 30 },
      secondary_input: null,
      charges: { per_item: 17.3, per_hour: 225, items_per_hour: 13, cost: 346, cost_default: 20, cost_kind: 'wiki-stated', wiki_stated_cost_per_item: 344.8 },
      costs: { input: 100, secondary: null, charges: 346, tax: 8, total: 454 },
      prices_known: true,
      profit_per_item: -54,
      profit_per_hour: -702,
      profit_kind: 'live-computed',
      // The output's market (issue #1515): 12,000 Oak planks traded in the
      // hour against the 13 the machine makes - liquid.
      volume: { one_hour: 12000, five_minute: 1100, fetched_at: FETCHED_AT },
      volume_reason: null,
      volume_item: { id: 8778, name: 'Oak plank' },
      output_per_hour: 13,
      sell_through_minutes: 0.07,
      liquidity: 'liquid',
      liquidity_reason: null
    },
    {
      // The best profit per hour, on an output that did not trade in the
      // hour: the route ranks it after the liquid conversion.
      input: { id: 29557, name: 'Elder logs', icon: null, price: 5000, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 30 },
      output: { id: 32623, name: 'Elder plank', icon: null, price: 7000, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 30 },
      secondary_input: null,
      charges: { per_item: 17.3, per_hour: 225, items_per_hour: 13, cost: 346, cost_default: 20, cost_kind: 'wiki-stated', wiki_stated_cost_per_item: 344.8 },
      costs: { input: 5000, secondary: null, charges: 346, tax: 140, total: 5486 },
      prices_known: true,
      profit_per_item: 1514,
      profit_per_hour: 19682,
      profit_kind: 'live-computed',
      volume: null,
      volume_reason: 'not traded in the last hour',
      volume_item: { id: 32623, name: 'Elder plank' },
      output_per_hour: 13,
      sell_through_minutes: null,
      liquidity: 'thin',
      liquidity_reason: null
    }
  ],
  prices_known: true,
  charge_cost: 20,
  warnings: [],
  assumptions: {
    items_per_hour: 13,
    machine_charges_per_hour: 225,
    secondary_input_per_item: 0,
    charge_cost_gp: 20,
    tax: 'Profit is after the Grand Exchange sale tax (2% of each sale, rounded down per item; under 50 gp and bonds exempt).'
  },
  not_covered: [
    'Only the mk. I machine is priced; the wiki\u2019s upgraded variants (the alchemiser mk. II, the high capacity plank maker, the optimised hide tanner and the partial potion producer DX) are not covered.',
    'Charge-drain variance is not covered: the wiki documents an hourly charge budget, not an exact per-item drain.',
    'Perk, gizmo and boost effects on machine output are not covered.',
    'The charge cost is the player\u2019s assumption; the wiki\u2019s own per-item figure is shown beside it as a cross-check.'
  ],
  wiki: { page: 'Plank maker (machine)', url: 'https://runescape.wiki/w/Plank%20maker%20(machine)', accessed: '2026-12-19' }
};

const DROPS = {
  monster: {
    page_name: 'Chicken',
    name: 'Chicken',
    wiki_url: 'https://runescape.wiki/w/Chicken',
    versions: [
      {
        version_anchor: '',
        name: 'Chicken',
        combat_level: 2,
        life_points: 50,
        slayer_category: ['birds'],
        slayer_level: 1,
        members_only: false
      }
    ]
  },
  drops: [
    {
      item_name: 'Raw chicken',
      item_id: 2138,
      icon: null,
      wiki_url: 'https://runescape.wiki/w/Raw_chicken',
      dropped_from: 'Chicken',
      rarity: { raw: 'Always', fraction: 1 },
      rolls: 1,
      rolls_assumed: false,
      quantity: { low: 1, high: 1, expected: 1, assumption: null },
      price: { value: 210, kind: 'latest', fetched_at: FETCHED_AT, age_seconds: 30 },
      drop_value: 60,
      drop_value_kind: 'wiki-stated',
      wiki_stated_value: 60,
      expected_value: 210,
      included: true,
      excluded_reason: null,
      // The owner's case (issue #1515): a volume of 5 against the 300 an
      // hour the kill rate drops of it.
      volume: { one_hour: 5, five_minute: null, fetched_at: FETCHED_AT },
      volume_reason: null,
      volume_item: { id: 2138, name: 'Raw chicken' },
      output_per_hour: 300,
      sell_through_minutes: 3600,
      liquidity: 'thin',
      liquidity_reason: null
    },
    {
      item_name: 'Feather',
      item_id: 314,
      icon: null,
      wiki_url: 'https://runescape.wiki/w/Feather',
      dropped_from: 'Chicken',
      rarity: { raw: 'Unknown', fraction: null },
      rolls: 1,
      rolls_assumed: true,
      quantity: { low: 5, high: 5, expected: 5, assumption: null },
      price: { value: 91, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
      drop_value: null,
      drop_value_kind: null,
      wiki_stated_value: null,
      expected_value: null,
      included: false,
      excluded_reason: 'rarity not exact'
    }
  ],
  value_per_kill: {
    value: 210,
    kind: 'live-computed',
    fetched_at: FETCHED_AT,
    age_seconds: 30,
    coverage: { lines: 2, included: 1, excluded: 1, excluded_by_reason: { 'rarity not exact': 1 } }
  },
  value_per_hour: {
    value: 63000,
    kills_per_hour: 300,
    kind: 'user-entered assumption',
    fetched_at: FETCHED_AT,
    age_seconds: 30
  },
  wiki_stated_value_per_kill: {
    value: 60,
    kind: 'wiki-stated',
    coverage: { lines: 2, included: 1, excluded: 1, excluded_by_reason: { 'rarity not exact': 1 } }
  },
  assumptions: ['A drop line with no rolls is treated as one roll.'],
  not_covered: ['Supply and death costs are not subtracted.']
};

const XP = {
  skill: 'Smithing',
  from: 1,
  to: 99,
  xp_needed: 13034432,
  xp_curve: { kind: 'wiki-stated', source: 'RuneScape XP curve', max_level: 304 },
  price_kind: 'guide price (daily)',
  price_fetched_at: FETCHED_AT,
  price_age_seconds: 3600,
  as_of: FETCHED_AT,
  methods: [
    {
      id: 2,
      name: 'Smithing iron plates',
      skill: 'Smithing',
      source: 'seed',
      members: false,
      wiki_url: 'https://runescape.wiki/w/Smithing',
      base_xp: 250,
      iterations_per_hour: 1500,
      xp_per_hour: 375000,
      xp_rate_kind: 'wiki-stated',
      profit_per_hour: 250000,
      profit_kind: 'live-computed',
      price_kind: 'guide price (daily)',
      price_fetched_at: FETCHED_AT,
      price_age_seconds: 3600,
      cost_per_xp: -2,
      hours_to_target: 34.76,
      estimated_total_cost: -26068864,
      wiki_stated: { kind: 'wiki-stated', profit_per_hour: 240000, xp_per_hour: 360000, cost_per_xp: -2 }
    }
  ],
  excluded: [],
  not_covered: ['Level boosts and bonus XP: a boosted or doubled XP hour earns more than the base rate.']
};

const DISASSEMBLY = {
  component: 'Simple components',
  invention_level: 1,
  count: 1,
  prices_known: true,
  results: [
    {
      item: { id: 11069, name: 'Iron platelegs', members: false },
      profile: { name: 'Iron platelegs', level: 12, category: 'heavy', augmented: false },
      kind: 'normal',
      raw_chance: 0.5,
      master_modified_chance: null,
      quantity: 6,
      junk: 8,
      price: { value: 200, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 600 },
      buy_limit: 10000,
      expected_materials_per_disassembly: 2.8,
      cost_per_material: 61.2,
      materials_per_hour: 8333.3,
      prices_known: true
    }
  ],
  not_covered: ['Disassembly XP is not computed.', 'Machine specials are not covered.']
};

const FARMING = {
  seed: {
    page_name: 'Potato seed',
    seed_name: 'Potato seed',
    level_requirement: 1,
    patches: ['Allotment'],
    seed_amount: 3,
    growth_cycles: 4,
    cycle_length: { value: 10, unit: 'minutes', kind: 'wiki-stated' },
    crop_names: ['Potato']
  },
  inputs: {
    level: 1,
    level_kind: 'wiki-stated (seed requirement)',
    compost: 'none',
    seeds_planted: 1,
    secateurs: false,
    amulet: false,
    ring_of_whispers: false,
    outfit: 'none'
  },
  yield: {
    covered: true,
    kind: 'wiki-formula',
    expected: 10.4,
    exact: 10.43,
    lives: 4,
    stat_roll: 2.2,
    chance_to_save: 0.5,
    unbounded: false,
    low: 2,
    high: 8,
    base_lives: 3
  },
  wiki_stated_yield: null,
  prices: {
    known: true,
    unknown: [],
    seed: { role: 'seed', id: 5318, name: 'Potato seed', price: 10, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
    crop: { role: 'crop', id: 1942, name: 'Potato', price: 200, kind: 'latest', fetched_at: FETCHED_AT, age_seconds: 30 },
    protections: []
  },
  costs: { seed: 30, protection: 0, total: 30 },
  profit_per_run: { value: 1750, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 30 },
  profit_per_hour: {
    value: 10500,
    kind: 'live-computed (assumed runs per hour)',
    fetched_at: FETCHED_AT,
    age_seconds: 30,
    runs_per_hour: 6
  },
  prices_known: true,
  assumptions: ['Runs per hour = 60 / cycle_length, assuming back-to-back replanting with no planting or digging time.'],
  not_covered: ['Disease, death and junk chance are not modelled.'],
  wiki: { page: 'Farming', url: 'https://runescape.wiki/w/Farming', seed_bucket: 'https://runescape.wiki/w/Bucket:Infobox_seed', accessed: '2026-12-20' }
};

const ARCHAEOLOGY = {
  collections: [
    {
      collection: {
        page_name: 'Zarosian IV',
        name: 'Zarosian IV',
        level: 96,
        collector: 'Qutrub the Bandit',
        chronotes: 300,
        wiki_url: 'https://runescape.wiki/w/Zarosian_IV'
      },
      recurring: [],
      materials_cost: { value: 100000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      total_chronotes: { value: 1234, kind: 'wiki-stated' },
      chronotes_value: { value: 61700, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      profit: { value: -38300, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      xp_with_outfit: { value: 5000, kind: 'live-computed (wiki formula)' },
      cost_per_xp: { value: 20, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      profit_per_xp: { value: -7.66, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      prices_known: true,
      xp_known: true,
      xp_note: null,
      unpriced: [],
      xp_missing_artefacts: [],
      chronotes_price: { item_id: 48763, name: 'Chronotes', value: 50, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
      artefacts: [],
      materials: []
    }
  ],
  ranked_by: 'profit_per_xp',
  count: 1,
  prices_known: true,
  assumptions: ['One complete hand-in of every artefact in the collection.'],
  not_covered: ['The Grand Exchange sale tax is not subtracted.'],
  wiki: { page: 'Chronotes', url: 'https://runescape.wiki/w/Chronotes', accessed: '2026-12-20' }
};

const ARCHAEOLOGY_DISASSEMBLY = {
  collections: [
    {
      collection: {
        page_name: 'Zarosian IV',
        name: 'Zarosian IV',
        level: 96,
        chronotes: 300,
        wiki_url: 'https://runescape.wiki/w/Zarosian_IV'
      },
      artefacts: [
        {
          name: 'Zarosian artefact',
          item_id: 49801,
          wiki_url: 'https://runescape.wiki/w/Zarosian_artefact',
          archaeology_level: 96,
          xp_per_artefact: { value: 2000, kind: 'wiki-stated' },
          disassembly_profile: {
            category: 'archaeology',
            invention_level: null,
            augmented: false,
            rolls: 8,
            junk: 0,
            master_modifier: null
          },
          special_components: [
            {
              short_name: 'Ancient spartan',
              name: 'Ancient spartan components',
              quantity: 2,
              price: { value: 40000, basis: 'small crate', kind: 'live-computed (material crate)', fetched_at: FETCHED_AT, age_seconds: 120 },
              value: { value: 80000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 120 }
            }
          ],
          normal_components: [],
          crate_pricing: {
            padded_parts: { value: 1200, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
            protective_components: { value: 300, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 }
          },
          ancient_components_value: {
            small_crates: { value: 80000, kind: 'live-computed (wiki basis)', fetched_at: FETCHED_AT, age_seconds: 120 },
            large_crates: { value: 70000, kind: 'live-computed (wiki basis)', fetched_at: FETCHED_AT, age_seconds: 120 },
            best: { value: 80000, kind: 'live-computed (wiki basis)', fetched_at: FETCHED_AT, age_seconds: 120 }
          },
          normal_components_value: { value: 0, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 120 },
          components_value: { value: 80000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 120 },
          materials_cost: { value: 10000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 120 },
          wiki_stated_materials_cost: { value: 9500, kind: 'wiki-stated' },
          profit_per_artefact: { value: 70000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 120 },
          wiki_basis_profit_per_artefact: { value: 70500, kind: 'live-computed (wiki basis)', fetched_at: FETCHED_AT, age_seconds: 120 },
          profit_per_xp: { value: 35.25, kind: 'live-computed (wiki basis)' },
          prices_known: true,
          unpriced: []
        },
        {
          name: 'Unprofiled artefact',
          item_id: null,
          wiki_url: 'https://runescape.wiki/w/Unprofiled_artefact',
          archaeology_level: 90,
          xp_per_artefact: null,
          excluded_reason: 'no disassembly profile for this artefact in the store (run POST /api/disassembly/harvest)'
        }
      ],
      disassemblable_artefacts: 1,
      profit_per_artefact: { value: 70000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 120 },
      profit_per_hour: null,
      prices_known: true
    }
  ],
  ranked_by: 'profit_per_artefact',
  count: 1,
  prices_known: true,
  invention_level: 1,
  artefacts_per_hour: null,
  assumptions: [
    'Every artefact is excavated, restored (its restoration materials bought at live prices) and then disassembled; nothing is handed in for chronotes.'
  ],
  not_covered: [
    'Chronotes are not priced here: handing restored artefacts to a collector or the museum is the collection-cost calculator\u2019s figure (GET /api/calculators/archaeology), and chronotes per hour from excavating is the wiki\u2019s separate Chronotes calculator.'
  ],
  wiki: {
    page: 'Calculator:Archaeology/Disassembly profit',
    url: 'https://runescape.wiki/w/Calculator:Archaeology/Disassembly%20profit',
    module: 'Module:Restoration profit',
    module_url: 'https://runescape.wiki/w/Module:Restoration%20profit',
    accessed: '2026-12-29'
  }
};

// Answers the seven routes; the requests each one received are recorded for
// the tests that assert what was asked. The disassembly handler is registered
// after the archaeology one, so /archaeology/disassembly lands on its own
// answer instead of the collection-cost table's.
async function answerCalculators(page) {
  const requests = {
    machines: [],
    drops: [],
    xp: [],
    disassembly: [],
    farming: [],
    archaeology: [],
    archaeologyDisassembly: []
  };
  const record = (list, route) => {
    list.push(Object.fromEntries(new URL(route.request().url()).searchParams));
  };
  await page.route('**/api/calculators/machines/*', (route) => {
    record(requests.machines, route);
    return route.fulfill(json(200, MACHINES));
  });
  await page.route('**/api/calculators/drops*', (route) => {
    record(requests.drops, route);
    return route.fulfill(json(200, DROPS));
  });
  await page.route('**/api/calculators/xp*', (route) => {
    record(requests.xp, route);
    return route.fulfill(json(200, XP));
  });
  await page.route('**/api/calculators/disassembly*', (route) => {
    record(requests.disassembly, route);
    return route.fulfill(json(200, DISASSEMBLY));
  });
  await page.route('**/api/calculators/farming*', (route) => {
    record(requests.farming, route);
    return route.fulfill(json(200, FARMING));
  });
  await page.route('**/api/calculators/archaeology*', (route) => {
    record(requests.archaeology, route);
    return route.fulfill(json(200, ARCHAEOLOGY));
  });
  await page.route('**/api/calculators/archaeology/disassembly*', (route) => {
    record(requests.archaeologyDisassembly, route);
    // A rate in the request prices the hour from it, as the route does;
    // without one the per-hour figure stays unasked.
    const params = Object.fromEntries(new URL(route.request().url()).searchParams);
    const rate = Number(params.artefacts_per_hour);
    const body =
      Number.isFinite(rate) && rate > 0
        ? {
            ...ARCHAEOLOGY_DISASSEMBLY,
            artefacts_per_hour: rate,
            collections: ARCHAEOLOGY_DISASSEMBLY.collections.map((row) => ({
              ...row,
              profit_per_hour:
                row.profit_per_artefact.value === null
                  ? null
                  : {
                      value: Math.round(row.profit_per_artefact.value * rate * 100) / 100,
                      artefacts_per_hour: rate,
                      kind: 'live-computed (assumed artefacts per hour)',
                      fetched_at: FETCHED_AT,
                      age_seconds: 120
                    }
            }))
          }
        : ARCHAEOLOGY_DISASSEMBLY;
    return route.fulfill(json(200, body));
  });
  return requests;
}

test('the Invention machines price every conversion beside the alchemiser', async ({ page }) => {
  const requests = await answerCalculators(page);
  await page.goto('/calculators');

  // The machines load on mount, ranked best profit per hour first.
  const table = page.getByRole('table', {
    name: 'Every conversion the Plank maker (machine) performs, best profit per hour first'
  });
  await expect(table.getByRole('row', { name: /Oak logs/ })).toBeVisible();
  await expect(page.getByText('Best profit per hour', { exact: true })).toBeVisible();
  await expect(page.getByText(/Prices: guide price \(daily\)/).first()).toBeVisible();
  await expect(page.getByText('What this does not cover').first()).toBeVisible();
  // The route serves the limits, naming the machines' upgraded versions as the
  // wiki does.
  await expect(page.getByText(/upgraded variants/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'The machine on the RuneScape Wiki' })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/Plank%20maker%20(machine)'
  );

  // The charge-cost assumption is the shared money field, sent like the
  // alchemiser's (exact: its label names this section's field only).
  await page.getByLabel('Charge cost (gp per charge)', { exact: true }).fill('40');
  await expect.poll(() => requests.machines.at(-1)?.charge_cost).toBe('40');
  await expect(page.getByText('user-entered').first()).toBeVisible();
  await settle(page);
});

test('every output shows its traded volume and liquidity verdict (issue #1515)', async ({ page }) => {
  const requests = await answerCalculators(page);
  // The evidence below reads the default layout in both themes; the harness
  // opens in dark, so light is asked for by name before the first load.
  await setPreference(page, 'runescape-calc-theme', 'light');
  await page.goto('/calculators');

  // The machines: the two shared columns beside the output, the volume in the
  // mono figure with its unit, the verdict as the badge with the sell-through
  // time in words as its tooltip. The route's order puts the liquid
  // conversion first, though the thin one earns more.
  const table = page.getByRole('table', {
    name: 'Every conversion the Plank maker (machine) performs, best profit per hour first'
  });
  await expect(table.getByRole('columnheader', { name: 'Traded volume' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Liquidity' })).toBeVisible();
  const oak = table.getByRole('row', { name: /Oak logs/ });
  await expect(oak.getByText('12k/h traded')).toBeVisible();
  await expect(oak.getByText('Liquid')).toBeVisible();
  await expect(oak.getByText('Liquid')).toHaveAttribute(
    'title',
    'Oak plank: under a minute to sell 13 at this rate · 12k traded in the last hour, 1.1k in the last 5 minutes'
  );
  const elder = table.getByRole('row', { name: /Elder logs/ });
  await expect(elder.getByText('Thin')).toBeVisible();
  await expect(elder.getByText('—').first()).toBeVisible();
  await expect(elder.getByText('Thin')).toHaveAttribute(
    'title',
    'Elder plank was not traded in the last hour: whatever you make of it will take a long time to sell'
  );
  // The row order: liquid first, thin after, as the route ranked them.
  const rows = table.getByRole('row');
  await expect(rows.nth(1)).toContainText('Oak plank');
  await expect(rows.nth(2)).toContainText('Elder plank');
  // The strip names the best conversion's market.
  await expect(page.getByText(/Oak logs → Oak plank · live-computed · Liquid market/)).toBeVisible();

  // The drops at the kill rate: a volume of 5 against 300 made an hour is
  // thin, "~2.5 days to sell 300 at this rate".
  await page.getByLabel('Monster name').fill('Chicken');
  await page.getByLabel('Kills per hour').fill('300');
  const lines = page.getByRole('table', { name: /drop line/ });
  const chicken = lines.getByRole('row', { name: /Raw chicken/ });
  await expect(chicken.getByText('5/h traded')).toBeVisible();
  await expect(chicken.getByText('Thin')).toHaveAttribute(
    'title',
    'Raw chicken: ~2.5 days to sell 300 at this rate · 5 traded in the last hour'
  );
  expect(requests.drops.at(-1)?.kills_per_hour).toBe('300');
  await settle(page);

  // The evidence for the pull request: the two changed sections in the
  // default layout, light then dark. The theme is a pre-navigation
  // preference, so the dark pass is a fresh load with the forms filled again.
  const machinesSection = page.locator('section', {
    has: page.getByRole('heading', { name: 'Invention machines' })
  });
  const dropsSection = page.locator('section', { has: page.getByRole('heading', { name: 'PvM drop values' }) });
  await machinesSection.screenshot({ path: path.join(SCREENSHOT_DIR, 'liquidity-light-machines.png') });
  await dropsSection.screenshot({ path: path.join(SCREENSHOT_DIR, 'liquidity-light-drops.png') });

  await setPreference(page, 'runescape-calc-theme', 'dark');
  await page.goto('/calculators');
  await expect(
    page.getByRole('table', { name: /Every conversion the Plank maker \(machine\) performs/ })
  ).toBeVisible();
  await page.getByLabel('Monster name').fill('Chicken');
  await page.getByLabel('Kills per hour').fill('300');
  await expect(page.getByRole('table', { name: /drop line/ }).getByText('5/h traded')).toBeVisible();
  await settle(page);
  await machinesSection.screenshot({ path: path.join(SCREENSHOT_DIR, 'liquidity-dark-machines.png') });
  await dropsSection.screenshot({ path: path.join(SCREENSHOT_DIR, 'liquidity-dark-drops.png') });
});

test('the drop calculator prices a monster and its kill rate', async ({ page }) => {
  const requests = await answerCalculators(page);
  await page.goto('/calculators');

  await expect(page.getByText('Name a monster to price its drops')).toBeVisible();
  await page.getByLabel('Monster name').fill('Chicken');
  await expect(page.getByRole('heading', { name: 'Chicken' })).toBeVisible();
  expect(requests.drops.at(-1)?.monster).toBe('Chicken');

  // The strip: per kill with its kind and age, per hour with the assumption,
  // and the wiki's own figure labelled as the wiki's.
  await page.getByLabel('Kills per hour').fill('300');
  await expect(page.getByText('63,000 gp')).toBeVisible();
  expect(requests.drops.at(-1)?.kills_per_hour).toBe('300');
  await expect(page.getByText(/live-computed · just now/)).toBeVisible();
  await expect(page.getByText('Wiki-stated value per kill')).toBeVisible();

  // The lines: the priced one and the one kept out with its reason, never 0.
  const lines = page.getByRole('table', { name: /drop line/ });
  await expect(lines.getByRole('row', { name: /Raw chicken/ })).toBeVisible();
  const feather = lines.getByRole('row', { name: /Feather/ });
  await expect(feather.getByText('Excluded: rarity not exact')).toBeVisible();
  await expect(page.getByText(/1 of 2 lines priced exactly/)).toBeVisible();
  await expect(page.getByText('Supply and death costs are not subtracted.')).toBeVisible();
  await settle(page);
});

test('the skill XP calculator ranks a skill on mount', async ({ page }) => {
  const requests = await answerCalculators(page);
  await page.goto('/calculators');

  const table = page.getByRole('table', { name: /cost per XP/ });
  await expect(table.getByRole('row', { name: /Smithing iron plates/ })).toBeVisible();
  // The table renders with the answer, so the route was asked for the skill.
  expect(requests.xp[0]?.skill).toBe('Smithing');
  await expect(page.getByText('13,034,432')).toBeVisible();
  await expect(page.getByText(/Levels 1 → 99 · wiki-stated/)).toBeVisible();
  // The wiki's own stated profit rides beside the live one, labelled.
  await expect(table.getByRole('columnheader', { name: 'Wiki-stated profit (gp)' })).toBeVisible();
  await expect(page.getByText(/Prices: guide price \(daily\) · 1 hr ago/)).toBeVisible();
  await settle(page);
});

test('the disassembly calculator ranks a component\u2019s items', async ({ page }) => {
  const requests = await answerCalculators(page);
  await page.goto('/calculators');

  await expect(page.getByText('Name a component to price it')).toBeVisible();
  await page.getByLabel('Component').fill('Simple components');
  const table = page.getByRole('table', { name: /cheapest cost per material first/ });
  await expect(table.getByRole('row', { name: /Iron platelegs/ })).toBeVisible();
  expect(requests.disassembly.at(-1)?.component).toBe('Simple components');
  await expect(table.getByRole('cell', { name: '50%' })).toBeVisible();
  await expect(page.getByText('Disassembly XP is not computed.')).toBeVisible();
  await settle(page);
});

test('the farming calculator prices a seed with its boosts', async ({ page }) => {
  const requests = await answerCalculators(page);
  await page.goto('/calculators');

  await expect(page.getByText('Name a seed to price a patch')).toBeVisible();
  await page.getByLabel('Seed name').fill('Potato seed');
  await expect(page.getByText('+1,750 gp')).toBeVisible();
  expect(requests.farming.at(-1)?.seed).toBe('Potato seed');
  await expect(page.getByText('+10,500 gp')).toBeVisible();
  await expect(page.getByText(/6 runs an hour/)).toBeVisible();

  // The seed and crop prices carry their kind and age; a boost toggle is a
  // new request.
  await expect(page.getByText(/dump · 2 min ago/).first()).toBeVisible();
  await page.getByLabel('Magic secateurs').check();
  await expect.poll(() => requests.farming.at(-1)?.secateurs).toBe('true');
  await expect(page.getByText('Disease, death and junk chance are not modelled.')).toBeVisible();
  await settle(page);
});

test('the archaeology calculator ranks every stored collection', async ({ page }) => {
  const requests = await answerCalculators(page);
  await page.goto('/calculators');

  const archaeologySection = page.locator('section', {
    has: page.getByRole('heading', { name: 'Archaeology', exact: true })
  });
  const table = archaeologySection.getByRole('table', { name: 'Collections ranked by profit per XP' });
  await expect(table.getByRole('row', { name: /Zarosian IV/ })).toBeVisible();
  expect(requests.archaeology[0]).toEqual({});
  await expect(table.getByRole('columnheader', { name: 'Chronotes (wiki-stated)' })).toBeVisible();
  // The strip names the best collection with its kind — scoped: the
  // disassembly screen's strip names the same collection.
  await expect(archaeologySection.getByText(/Zarosian IV · live-computed/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Chronotes on the RuneScape Wiki' })).toBeVisible();
  await expect(page.getByText('The Grand Exchange sale tax is not subtracted.')).toBeVisible();

  // The optional collection filter narrows the request (exact: the table's
  // own aria-label contains the word too, and the disassembly screen has a
  // filter of its own).
  await archaeologySection.getByLabel('Collection', { exact: true }).fill('Zarosian IV');
  await expect.poll(() => requests.archaeology.at(-1)?.collection).toBe('Zarosian IV');
  await settle(page);
});

test('the archaeology disassembly calculator prices every collection\u2019s artefacts', async ({ page }) => {
  const requests = await answerCalculators(page);
  await page.goto('/calculators');

  const section = page.locator('section', {
    has: page.getByRole('heading', { name: 'Archaeology disassembly' })
  });
  const table = section.getByRole('table', { name: 'Collections ranked by profit per artefact' });
  const row = table.getByRole('row', { name: /Zarosian IV/ });
  await expect(row).toBeVisible();
  // Asked on mount with no assumptions: the route's own defaults.
  expect(requests.archaeologyDisassembly[0]).toEqual({});

  // The ranked figure is signed, coloured money; the per-hour cell answers no
  // figure until a rate is named — never 0 — and the artefact kept out of the
  // mean is listed with its reason.
  await expect(row.getByText('+70k')).toBeVisible();
  await expect(row.getByText(/1 of 2 artefacts disassemble/)).toBeVisible();
  await expect(row.getByText(/no disassembly profile/)).toBeVisible();
  await expect(section.getByText('Enter your artefacts per hour')).toBeVisible();

  // The rate and level are the route's assumptions; the section prices the
  // hour from them and the wiki-stated chronotes stay out, as not_covered
  // says.
  await section.getByLabel('Artefacts per hour').fill('15');
  await expect.poll(() => requests.archaeologyDisassembly.at(-1)?.artefacts_per_hour).toBe('15');
  await section.getByLabel('Invention level').fill('90');
  await expect.poll(() => requests.archaeologyDisassembly.at(-1)?.invention_level).toBe('90');
  await expect(section.getByText(/15 artefacts an hour · live-computed/)).toBeVisible();
  await expect(section.getByText(/Chronotes are not priced here/)).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'The disassembly calculator on the RuneScape Wiki' })
  ).toHaveAttribute('href', 'https://runescape.wiki/w/Calculator:Archaeology/Disassembly%20profit');
  await settle(page);
});

test('the route-only calculators are accessible in both themes and every layout', async ({ page }) => {
  await answerCalculators(page);

  const archaeologySection = page.locator('section', {
    has: page.getByRole('heading', { name: 'Archaeology', exact: true })
  });
  const disassemblySection = page.locator('section', {
    has: page.getByRole('heading', { name: 'Archaeology disassembly' })
  });

  for (const layout of ['cards', 'ledger', 'panels']) {
    for (const theme of ['light', 'dark']) {
      await setPreference(page, 'runescape-calc-theme', theme);
      await setPreference(page, 'runescape-calc-layout', layout);
      await page.goto('/calculators');

      // Fill every typed section so the scans read the populated page.
      await page.getByLabel('Monster name').fill('Chicken');
      await page.getByLabel('Kills per hour').fill('300');
      await page.getByLabel('Component').fill('Simple components');
      await page.getByLabel('Seed name').fill('Potato seed');
      await archaeologySection.getByLabel('Collection', { exact: true }).fill('Zarosian IV');
      await disassemblySection.getByLabel('Artefacts per hour').fill('15');
      await disassemblySection.getByLabel('Invention level').fill('90');

      await expect(page.getByRole('table', { name: /drop line/ })).toBeVisible();
      await expect(page.getByRole('table', { name: /cost per material first/ })).toBeVisible();
      await expect(page.getByText('+1,750 gp')).toBeVisible();
      await expect(page.getByRole('table', { name: /Collections ranked by profit per XP/ })).toBeVisible();
      await expect(
        page.getByRole('table', { name: /Collections ranked by profit per artefact/ })
      ).toBeVisible();
      await settle(page);

      const violations = await scan(page, '.calculators-page', { threshold: 'all' });
      const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(blocking, `${layout} (${theme}): ${JSON.stringify(violations, null, 2)}`).toEqual([]);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `calculators-${layout}-${theme}.png`),
        fullPage: true
      });
    }
  }
});
