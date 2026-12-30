import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Calculators from '../pages/Calculators';
import { LayoutProvider } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

// Recorded-shaped answers for the route-only calculators. Each section
// must render its rows with their kind and age, the route's assumptions and
// its not_covered list, and never fold an unknown into 0.

const FETCHED_AT = '2026-12-29T00:00:00.000Z';

const SMITHING_MINIMAL = {
  metal: 'bronze',
  bar_name: 'Bronze bar',
  bar_price: 100,
  kind: 'guide price (daily)',
  fetched_at: FETCHED_AT,
  age_seconds: 60,
  rows: [],
  ranked_by: 'profit_per_xp',
  not_covered: [],
  wiki: { url: 'https://runescape.wiki/w/Module:Smithing%20profit%20calculator' }
};

const MACHINES_RESULT = {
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
      input: {
        id: 1521,
        name: 'Oak logs',
        icon: null,
        price: 100,
        kind: 'guide price (daily)',
        fetched_at: FETCHED_AT,
        age_seconds: 30
      },
      output: {
        id: 8778,
        name: 'Oak plank',
        icon: null,
        price: 400,
        kind: 'guide price (daily)',
        fetched_at: FETCHED_AT,
        age_seconds: 30
      },
      secondary_input: null,
      charges: {
        per_item: 17.3,
        per_hour: 225,
        items_per_hour: 13,
        cost: 346,
        cost_default: 20,
        cost_kind: 'wiki-stated',
        wiki_stated_cost_per_item: 344.8
      },
      costs: { input: 100, secondary: null, charges: 346, tax: 8, total: 454 },
      prices_known: true,
      profit_per_item: -54,
      profit_per_hour: -702,
      profit_kind: 'live-computed'
    },
    {
      input: {
        id: 29557,
        name: 'Elder logs',
        icon: null,
        price: null,
        kind: 'guide price (daily)',
        fetched_at: FETCHED_AT,
        age_seconds: 30
      },
      output: {
        id: 32623,
        name: 'Eternal plank',
        icon: null,
        price: null,
        kind: 'guide price (daily)',
        fetched_at: FETCHED_AT,
        age_seconds: 30
      },
      secondary_input: null,
      charges: { per_item: 17.3, per_hour: 225, items_per_hour: 13, cost: 346, cost_default: 20, cost_kind: 'wiki-stated', wiki_stated_cost_per_item: 344.8 },
      costs: { input: null, secondary: null, charges: 346, tax: null, total: null },
      prices_known: false,
      profit_per_item: null,
      profit_per_hour: null,
      profit_kind: 'live-computed'
    }
  ],
  prices_known: false,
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
  wiki: {
    page: 'Plank maker (machine)',
    url: 'https://runescape.wiki/w/Plank%20maker%20(machine)',
    accessed: '2026-12-19'
  }
};

const DROPS_RESULT = {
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
      excluded_reason: null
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
    },
    {
      item_name: 'Bone',
      item_id: 526,
      icon: null,
      wiki_url: 'https://runescape.wiki/w/Bone',
      dropped_from: 'Chicken',
      rarity: { raw: 'Always', fraction: 1 },
      rolls: 1,
      rolls_assumed: false,
      quantity: { low: 1, high: 1, expected: 1, assumption: null },
      price: { value: null, kind: 'unknown', fetched_at: null, age_seconds: null },
      drop_value: null,
      drop_value_kind: null,
      wiki_stated_value: null,
      expected_value: null,
      included: false,
      excluded_reason: 'no price'
    }
  ],
  value_per_kill: {
    value: 210,
    kind: 'live-computed',
    fetched_at: FETCHED_AT,
    age_seconds: 30,
    coverage: {
      lines: 3,
      included: 1,
      excluded: 2,
      excluded_by_reason: { 'rarity not exact': 1, 'no price': 1 }
    }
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
    coverage: { lines: 3, included: 1, excluded: 2, excluded_by_reason: { 'rarity not exact': 1, 'no price': 1 } }
  },
  assumptions: ['A drop line with no rolls is treated as one roll.'],
  not_covered: [
    'Supply and death costs are not subtracted.',
    'Rarities the store cannot parse as an exact fraction (it parses N/M integers, 1/N and Always) are excluded and listed with their reason.'
  ]
};

const XP_RESULT = {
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
    },
    {
      id: 3,
      name: 'Smithing bronze swords',
      skill: 'Smithing',
      source: 'seed',
      members: false,
      wiki_url: null,
      base_xp: 30,
      iterations_per_hour: 1000,
      xp_per_hour: 30000,
      xp_rate_kind: 'wiki-stated',
      profit_per_hour: -60000,
      profit_kind: 'live-computed',
      price_kind: 'guide price (daily)',
      price_fetched_at: FETCHED_AT,
      price_age_seconds: 3600,
      cost_per_xp: 2,
      hours_to_target: 434.5,
      estimated_total_cost: 26068864,
      wiki_stated: null
    }
  ],
  excluded: [
    {
      id: 9,
      name: 'A method without prices',
      skill: 'Smithing',
      source: 'custom',
      wiki_url: null,
      reason: 'prices_unknown',
      message: 'An input or output has no price, so its profit would be invented'
    }
  ],
  not_covered: ['Level boosts and bonus XP: a boosted or doubled XP hour earns more than the base rate.']
};

const DISASSEMBLY_RESULT = {
  component: 'Simple components',
  invention_level: 90,
  count: 2,
  prices_known: false,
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
    },
    {
      item: { id: 47, name: 'Mysterious item', members: true },
      profile: { name: 'Mysterious item', level: 30, category: 'tech', augmented: true },
      kind: 'special',
      special_chance: null,
      quantity: 1,
      junk: 0,
      price: { value: null, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 600 },
      buy_limit: null,
      expected_materials_per_disassembly: null,
      master_modified_chance: null,
      cost_per_material: null,
      materials_per_hour: null,
      prices_known: false
    }
  ],
  not_covered: ['Disassembly XP is not computed.', 'Machine specials are not covered.']
};

const FARMING_RESULT = {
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
    level: 50,
    level_kind: 'user-entered',
    compost: 'supercompost',
    seeds_planted: 4,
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
    crop: { role: 'crop', id: 1942, name: 'Potato', price: 200, kind: 'latest', fetched_at: FETCHED_AT, age_seconds: 40 },
    protections: [
      { role: 'protection', id: 6032, name: 'Compost', price: 100, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120, amount: 3, cost: 300 }
    ]
  },
  costs: { seed: 30, protection: 300, total: 330 },
  profit_per_run: { value: 1750, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 40 },
  profit_per_hour: {
    value: 10500,
    kind: 'live-computed (assumed runs per hour)',
    fetched_at: FETCHED_AT,
    age_seconds: 40,
    runs_per_hour: 6
  },
  prices_known: true,
  assumptions: ['Runs per hour = 60 / cycle_length, assuming back-to-back replanting with no planting or digging time.'],
  not_covered: ['Disease, death and junk chance are not modelled.'],
  wiki: { page: 'Farming', url: 'https://runescape.wiki/w/Farming', seed_bucket: 'https://runescape.wiki/w/Bucket:Infobox_seed', accessed: '2026-12-20' }
};

const ARCHAEOLOGY_RESULT = {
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
    },
    {
      collection: {
        page_name: 'Avernic collection',
        name: 'Avernic',
        level: 69,
        collector: null,
        chronotes: 200,
        wiki_url: 'https://runescape.wiki/w/Avernic_collection'
      },
      recurring: [],
      materials_cost: { value: null, kind: 'live-computed', fetched_at: null, age_seconds: null },
      total_chronotes: { value: 900, kind: 'wiki-stated' },
      chronotes_value: { value: 45000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      profit: { value: null, kind: 'live-computed', fetched_at: null, age_seconds: null },
      xp_with_outfit: { value: null, kind: 'live-computed (wiki formula)' },
      cost_per_xp: { value: null, kind: 'live-computed', fetched_at: null, age_seconds: null },
      profit_per_xp: { value: null, kind: 'live-computed', fetched_at: null, age_seconds: null },
      prices_known: false,
      xp_known: false,
      xp_note: 'No stored XP for 1 artefact',
      unpriced: [{ name: 'Gold ore', reason: 'no price' }],
      xp_missing_artefacts: ['Avernic artefact'],
      chronotes_price: { item_id: 48763, name: 'Chronotes', value: 50, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
      artefacts: [],
      materials: []
    }
  ],
  ranked_by: 'profit_per_xp',
  count: 2,
  prices_known: false,
  assumptions: ['One complete hand-in of every artefact in the collection: each artefact\u2019s materials are bought once.'],
  not_covered: [
    'Disassembly of the artefacts and materials is a separate money-maker on its own route, not part of this table.',
    'The Grand Exchange sale tax is not subtracted.'
  ],
  wiki: { page: 'Chronotes', url: 'https://runescape.wiki/w/Chronotes', accessed: '2026-12-20' }
};

// The archaeology disassembly money-maker's answer: one collection priced
// whole, one artefact kept out of the mean with its reason, and no per-hour
// figure until the player names a rate.
const ARCHAEOLOGY_DISASSEMBLY_RESULT = {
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
              price: {
                value: 40000,
                basis: 'small crate',
                kind: 'live-computed (material crate)',
                fetched_at: FETCHED_AT,
                age_seconds: 120
              },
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
    },
    {
      collection: {
        page_name: 'Avernic collection',
        name: 'Avernic',
        level: 69,
        chronotes: 200,
        wiki_url: 'https://runescape.wiki/w/Avernic_collection'
      },
      artefacts: [],
      disassemblable_artefacts: 0,
      profit_per_artefact: {
        value: null,
        kind: 'live-computed',
        fetched_at: null,
        age_seconds: null
      },
      profit_per_hour: null,
      prices_known: false
    }
  ],
  ranked_by: 'profit_per_artefact',
  count: 2,
  prices_known: true,
  invention_level: 1,
  artefacts_per_hour: null,
  assumptions: [
    'Every artefact is excavated, restored (its restoration materials bought at live prices) and then disassembled; nothing is handed in for chronotes.'
  ],
  not_covered: [
    'Chronotes are not priced here: handing restored artefacts to a collector or the museum is the collection-cost calculator\u2019s figure (GET /api/calculators/archaeology), and chronotes per hour from excavating is the wiki\u2019s separate Chronotes calculator.',
    'Only restored artefacts are disassembled - damaged artefacts are not modelled (only restored artefacts disassemble).'
  ],
  wiki: {
    page: 'Calculator:Archaeology/Disassembly profit',
    url: 'https://runescape.wiki/w/Calculator:Archaeology/Disassembly%20profit',
    module: 'Module:Restoration profit',
    module_url: 'https://runescape.wiki/w/Module:Restoration%20profit',
    accessed: '2026-12-29'
  }
};

function renderPage() {
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <Calculators />
      </LayoutProvider>
    </MemoryRouter>
  );
}

describe('Calculators (Invention machines)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_MINIMAL });
    api.getMachineCalc.mockResolvedValue({ data: MACHINES_RESULT });
  });

  it('offers the three machines beside the alchemiser and prices their conversions', async () => {
    renderPage();

    const select = screen.getByRole('combobox', { name: 'Machine' });
    const options = Array.from(select.querySelectorAll('option')).map((o) => o.value);
    expect(options).toEqual(['plank-maker', 'hide-tanner', 'partial-potion-producer']);

    const section = screen.getByRole('heading', { name: 'Invention machines' }).closest('section');
    const table = await within(section).findByRole('table', {
      name: 'Every conversion the Plank maker (machine) performs, best profit per hour first'
    });
    const row = within(table).getByRole('row', { name: /Oak logs/ });
    expect(within(row).getByText('Oak plank')).toBeInTheDocument();
    // The conversion's figures: charges and tax in the bare compact form under
    // their unit headers, the profits signed and coloured by their sign.
    expect(within(row).getByText('346')).toHaveClass('rs-money');
    expect(within(row).getByText('8')).toHaveClass('rs-money');
    const perHour = within(row).getByText('-702');
    expect(perHour).toHaveClass('rs-money');
    expect(perHour.closest('td')).toHaveClass('trend-negative');

    // The strip names the best conversion and labels the wiki's constants.
    expect(within(section).getByText('Best profit per hour')).toBeInTheDocument();
    expect(within(section).getByText(/Oak logs → Oak plank · live-computed/)).toBeInTheDocument();
    expect(within(section).getByText('Invention level')).toBeInTheDocument();

    // The prices' shared kind and age, the tax assumption in the sources, and
    // the section's own limits.
    expect(within(section).getByText(/Prices: guide price \(daily\) · just now/)).toBeInTheDocument();
    expect(within(section).getByText(/Profit is after the Grand Exchange sale tax/)).toBeInTheDocument();
    expect(within(section).getByText('What this does not cover')).toBeInTheDocument();
    // The route serves the limits; the section renders the served list, which
    // names the machines' upgraded versions as the wiki does.
    expect(within(section).getByText(/upgraded variants/)).toBeInTheDocument();
    expect(within(section).getByText(/Perk, gizmo and boost effects/)).toBeInTheDocument();
    expect(api.getMachineCalc).toHaveBeenCalledWith('plank-maker', {});
  });

  it('shows no profit figures, never 0, for a conversion with unknown prices', async () => {
    renderPage();
    const table = await screen.findByRole('table', { name: /Every conversion/ });
    const row = within(table).getByRole('row', { name: /Elder logs/ });
    // The unpriced row's tax and both profit figures answer no figure at all
    // (the money dashes); every dash on the row is the muted unknown.
    const dashes = within(row).getAllByText('—');
    const moneyDashes = dashes.filter((dash) => dash.classList.contains('rs-money'));
    expect(moneyDashes.length).toBeGreaterThanOrEqual(3);
    moneyDashes.forEach((dash) => expect(dash).toHaveClass('rs-money', 'rs-figure--unknown'));
    dashes.forEach((dash) => expect(dash).toHaveClass('rs-figure--unknown'));
    expect(within(row).queryByText('0')).not.toBeInTheDocument();
  });

  it('keeps the caption honest when no conversion resolves in the catalogue', async () => {
    // Regression: the real catalogue can resolve none of a machine's inputs
    // and outputs, so the answer carries no price meta at all — the caption
    // says so, and the page never crashes on it.
    api.getMachineCalc.mockResolvedValue({
      data: {
        ...MACHINES_RESULT,
        prices_known: false,
        conversions: [
          {
            input: null,
            output: null,
            secondary_input: null,
            charges: MACHINES_RESULT.conversions[0].charges,
            costs: { input: null, secondary: null, charges: 346, tax: null, total: null },
            prices_known: false,
            profit_per_item: null,
            profit_per_hour: null,
            profit_kind: 'live-computed'
          }
        ]
      }
    });
    renderPage();
    const section = screen.getByRole('heading', { name: 'Invention machines' }).closest('section');
    expect(await within(section).findByText(/Prices: —/)).toBeInTheDocument();
    const row = within(await within(section).findByRole('table', { name: /Every conversion/ })).getByRole(
      'row',
      { name: /—/ }
    );
    expect(within(row).getAllByText('—').length).toBeGreaterThanOrEqual(2);
  });

  it('sends the charge-cost assumption and flips the kind chip', async () => {
    renderPage();
    await screen.findByRole('table', { name: /Every conversion/ });

    const input = screen.getByLabelText('Charge cost (gp per charge)');
    await userEvent.type(input, '40');

    // The debounced entry is a new request carrying the assumption.
    await waitFor(() => expect(api.getMachineCalc).toHaveBeenLastCalledWith('plank-maker', { charge_cost: 40 }));
    expect(screen.getAllByText('user-entered').length).toBeGreaterThan(0);
  });
});

describe('Calculators (PvM drops)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_MINIMAL });
    api.getDropsCalc.mockResolvedValue({ data: DROPS_RESULT });
  });

  it('prices a monster and its kill rate through the route', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText('Monster name'), 'Chicken');
    await screen.findByText('Chicken', { selector: 'h4' }, { timeout: 2000 });
    expect(api.getDropsCalc).toHaveBeenLastCalledWith({ monster: 'Chicken' });

    await userEvent.type(screen.getByLabelText('Kills per hour'), '300');
    await screen.findByText('63,000 gp', {}, { timeout: 2000 });
    expect(api.getDropsCalc).toHaveBeenLastCalledWith({ monster: 'Chicken', kills_per_hour: 300 });

    // The strip: the per-kill value with its kind and age, the per-hour one
    // naming the assumption, and the wiki's own figure labelled as the wiki's.
    expect(screen.getByText('210 gp')).toBeInTheDocument();
    expect(screen.getByText(/live-computed · just now/)).toBeInTheDocument();
    expect(screen.getByText(/300 kills an hour · user-entered assumption/)).toBeInTheDocument();
    expect(screen.getByText('Wiki-stated value per kill')).toBeInTheDocument();
    expect(screen.getByText(/wiki-stated · 1 of 3 lines/)).toBeInTheDocument();
  });

  it('lists a line it cannot price with its reason, never as 0', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText('Monster name'), 'Chicken');
    const table = await screen.findByRole('table', { name: /drop line/ }, { timeout: 2000 });

    const feather = within(table).getByRole('row', { name: /Feather/ });
    expect(within(feather).getByText('Excluded: rarity not exact')).toBeInTheDocument();
    // Its value/kill and wiki-stated cells answer no figure, never 0 (the
    // money dashes); every dash on the row is the muted unknown.
    const dashes = within(feather).getAllByText('—');
    const moneyDashes = dashes.filter((dash) => dash.classList.contains('rs-money'));
    expect(moneyDashes.length).toBeGreaterThanOrEqual(2);
    moneyDashes.forEach((dash) => expect(dash).toHaveClass('rs-money', 'rs-figure--unknown'));
    dashes.forEach((dash) => expect(dash).toHaveClass('rs-figure--unknown'));

    // The coverage summary says what entered the sum and what did not.
    expect(screen.getByText(/1 of 3 lines priced exactly/)).toBeInTheDocument();
    expect(screen.getByText(/Supply and death costs are not subtracted/)).toBeInTheDocument();
  });

  it('refuses a kill rate the route would reject and sends nothing', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText('Monster name'), 'Chicken');
    await screen.findByText('210 gp', {}, { timeout: 2000 });

    await userEvent.type(screen.getByLabelText('Kills per hour'), 'abc');
    expect(screen.getByText('Enter a number of kills per hour, like 120')).toBeInTheDocument();
    const calls = api.getDropsCalc.mock.calls.length;
    // Waiting past the debounce: no further request goes out with the junk rate.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(api.getDropsCalc.mock.calls.length).toBe(calls);
  });
});

describe('Calculators (skill XP)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_MINIMAL });
    api.getXpCalc.mockResolvedValue({ data: XP_RESULT });
  });

  it('ranks the skill\u2019s methods by cost per XP on mount', async () => {
    renderPage();
    expect(api.getXpCalc).toHaveBeenCalledWith({ skill: 'Smithing', from: 1, to: 99 });

    const table = await screen.findByRole('table', {
      name: 'The skill\u2019s methods, cheapest cost per XP first'
    });
    const winner = within(table).getByRole('row', { name: /Smithing iron plates/ });
    // A profitable method trains for a negative cost per XP, signed and green;
    // the wiki's own stated profit is the column labelled as the wiki's.
    expect(within(winner).getByText('-2')).toHaveClass('rs-money');
    expect(within(winner).getByText('+250k')).toBeInTheDocument();

    const headers = within(table).getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toContain('Wiki-stated profit (gp)');
    expect(within(winner).getByText('+240k')).toBeInTheDocument();

    expect(screen.getByText('13,034,432')).toBeInTheDocument();
    expect(screen.getByText(/Levels 1 → 99 · wiki-stated/)).toBeInTheDocument();
    expect(screen.getByText(/Prices: guide price \(daily\) · 1 hr ago/)).toBeInTheDocument();
  });

  it('lists the methods it cannot rank with their reason and what it does not cover', async () => {
    renderPage();
    await screen.findByRole('table', { name: /cost per XP/ });
    expect(screen.getByText(/A method without prices — An input or output has no price/)).toBeInTheDocument();
    expect(screen.getByText(/Level boosts and bonus XP/)).toBeInTheDocument();
  });

  it('answers another skill through the Select', async () => {
    // The answer for the switched skill is the only one this form shows.
    api.getXpCalc
      .mockResolvedValueOnce({ data: XP_RESULT })
      .mockResolvedValue({ data: { ...XP_RESULT, skill: 'Mining' } });
    renderPage();
    await screen.findByRole('table', { name: /cost per XP/ });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Skill' }), 'Mining');
    await waitFor(() =>
      expect(api.getXpCalc).toHaveBeenLastCalledWith({ skill: 'Mining', from: 1, to: 99 })
    );
    await screen.findByText('Cheapest cost per XP', {}, { timeout: 2000 });
  });
});

describe('Calculators (disassembly)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_MINIMAL });
    api.getDisassemblyCalc.mockResolvedValue({ data: DISASSEMBLY_RESULT });
  });

  it('ranks a component\u2019s items by cost per material once it is typed', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText('Component'), 'Simple components');

    const table = await screen.findByRole(
      'table',
      { name: 'Items giving the component, cheapest cost per material first' },
      { timeout: 2000 }
    );
    expect(api.getDisassemblyCalc).toHaveBeenLastCalledWith({ component: 'Simple components' });

    const platelegs = within(table).getByRole('row', { name: /Iron platelegs/ });
    expect(within(platelegs).getByText('50%')).toBeInTheDocument();
    // The cost per material is the shared Money figure (whole gp) under its
    // unit header.
    expect(within(platelegs).getByText('61')).toHaveClass('rs-money');
    expect(within(platelegs).getByText('level 12')).toBeInTheDocument();

    // The unpriced row answers no figures, and the limits follow the route.
    const mystery = within(table).getByRole('row', { name: /Mysterious item/ });
    expect(within(mystery).getAllByText('—').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText('Disassembly XP is not computed.')).toBeInTheDocument();
  });

  it('sends the Invention level assumption when one is typed', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText('Component'), 'Simple components');
    await screen.findByRole('table', { name: /cost per material/ }, { timeout: 2000 });

    // Scoped to this section: the archaeology disassembly screen has an
    // Invention level field of its own.
    const section = screen.getByRole('heading', { name: 'Disassembly' }).closest('section');
    await userEvent.type(within(section).getByLabelText('Invention level'), '90');
    await screen.findByText('90', { selector: '.stat-value' }, { timeout: 2000 });
    expect(api.getDisassemblyCalc).toHaveBeenLastCalledWith({
      component: 'Simple components',
      invention_level: 90
    });
  });
});

describe('Calculators (farming)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_MINIMAL });
    api.getFarmingCalc.mockResolvedValue({ data: FARMING_RESULT });
  });

  it('prices a seed and follows the assumptions and boosts', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText('Seed name'), 'Potato seed');
    await screen.findByText('+1,750 gp', {}, { timeout: 2000 });
    expect(api.getFarmingCalc).toHaveBeenLastCalledWith(
      expect.objectContaining({ seed: 'Potato seed', compost: 'none', seeds_planted: 1 })
    );

    // The strip: per run, per hour with the run rate, and the formula's yield.
    // Profits are signed Money figures.
    expect(screen.getByText('Profit per run')).toBeInTheDocument();
    expect(screen.getByText('+10,500 gp')).toBeInTheDocument();
    expect(screen.getByText(/6 runs an hour/)).toBeInTheDocument();
    expect(screen.getByText('10.4')).toBeInTheDocument();

    // The priced inputs carry their kind and age; the wiki-stated yield is
    // labelled when the store states one.
    expect(screen.getByText('Seed price')).toBeInTheDocument();
    const seedPriceRow = screen.getByText('Seed price').closest('div');
    expect(within(seedPriceRow).getByText(/dump · 2 min ago/)).toBeInTheDocument();
    expect(screen.getByText('Compost × 3')).toBeInTheDocument();

    await userEvent.click(screen.getByLabelText('Magic secateurs'));
    await waitFor(() =>
      expect(api.getFarmingCalc).toHaveBeenLastCalledWith(expect.objectContaining({ secateurs: true }))
    );

    expect(screen.getByText(/Disease, death and junk chance are not modelled/)).toBeInTheDocument();
    const farmingSection = screen
      .getByRole('heading', { name: 'Farming', level: 3 })
      .closest('section');
    expect(within(farmingSection).getByText('Assumptions', { selector: 'h4' })).toBeInTheDocument();
  });

  it('names an unknown price and keeps its figures unknown', async () => {
    api.getFarmingCalc.mockResolvedValue({
      data: {
        ...FARMING_RESULT,
        prices: {
          ...FARMING_RESULT.prices,
          known: false,
          unknown: ['seed "Potato seed"'],
          seed: { ...FARMING_RESULT.prices.seed, price: null }
        },
        prices_known: false,
        costs: { seed: null, protection: 300, total: null },
        profit_per_run: { value: null, kind: 'live-computed', fetched_at: null, age_seconds: null },
        profit_per_hour: { value: null, kind: 'live-computed (assumed runs per hour)', fetched_at: null, age_seconds: null, runs_per_hour: 6 }
      }
    });
    renderPage();
    await userEvent.type(screen.getByLabelText('Seed name'), 'Potato seed');

    expect(
      await screen.findByText(/No price for seed "Potato seed"/, {}, { timeout: 2000 })
    ).toBeInTheDocument();
    const lead = screen.getByText('Profit per run').closest('.stat');
    expect(within(lead).getByText('—')).toHaveClass('rs-money', 'rs-figure--unknown');
    expect(within(lead).getByText('An input has no price')).toBeInTheDocument();
  });
});

describe('Calculators (archaeology)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_MINIMAL });
    api.getArchaeologyCalc.mockResolvedValue({ data: ARCHAEOLOGY_RESULT });
  });

  it('ranks every stored collection by profit per XP on mount', async () => {
    renderPage();
    expect(api.getArchaeologyCalc).toHaveBeenCalledWith({});

    const table = await screen.findByRole('table', { name: 'Collections ranked by profit per XP' });
    const row = within(table).getByRole('row', { name: /Zarosian IV/ });
    expect(within(row).getByText('1,234')).toBeInTheDocument();
    const profit = within(row).getByText('-38.3k');
    expect(profit).toHaveClass('rs-money');
    expect(profit.closest('td')).toHaveClass('trend-negative');

    // The wiki-stated chronotes are labelled in the header; the strip names
    // the best collection and its kind.
    const headers = within(table).getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toContain('Chronotes (wiki-stated)');
    expect(screen.getByText(/Zarosian IV · live-computed/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Chronotes on the RuneScape Wiki' })).toBeInTheDocument();
    expect(screen.getByText(/The Grand Exchange sale tax is not subtracted/)).toBeInTheDocument();
  });

  it('reads a collection with no prices as unknowns, never 0', async () => {
    renderPage();
    const table = await screen.findByRole('table', { name: /Collections ranked by profit per XP/ });
    const row = within(table).getByRole('row', { name: /Avernic/ });
    // The money cells answer the shared unknown; the XP cell is a plain
    // count, unknown in the muted ink the same way.
    const dashes = within(row).getAllByText('—');
    expect(dashes.length).toBeGreaterThanOrEqual(5);
    dashes
      .filter((dash) => dash.classList.contains('rs-money'))
      .forEach((dash) => expect(dash).toHaveClass('rs-figure--unknown'));
    expect(within(row).queryByText('0')).not.toBeInTheDocument();
    expect(within(row).getByText('No stored XP for 1 artefact')).toBeInTheDocument();
    expect(screen.getByText(/Some materials have no price/)).toBeInTheDocument();
  });

  it('narrows the answer to one collection', async () => {
    renderPage();
    await screen.findByRole('table', { name: /Collections ranked by profit per XP/ });
    // Scoped to this section: the archaeology disassembly screen has a
    // collection filter of its own.
    const section = screen.getByRole('heading', { name: 'Archaeology', level: 3 }).closest('section');
    await userEvent.type(within(section).getByLabelText('Collection'), 'Zarosian IV');
    await waitFor(() =>
      expect(api.getArchaeologyCalc).toHaveBeenLastCalledWith({ collection: 'Zarosian IV' })
    );
  });
});

describe('Calculators (archaeology disassembly)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_MINIMAL });
    api.getArchaeologyDisassemblyCalc.mockResolvedValue({ data: ARCHAEOLOGY_DISASSEMBLY_RESULT });
  });

  const disassemblySection = () =>
    screen.getByRole('heading', { name: 'Archaeology disassembly' }).closest('section');

  it('ranks every stored collection by profit per artefact on mount', async () => {
    renderPage();
    // No rate or level typed: the route's own defaults are asked, nothing else.
    expect(api.getArchaeologyDisassemblyCalc).toHaveBeenCalledWith({});

    const table = await within(disassemblySection()).findByRole('table', {
      name: 'Collections ranked by profit per artefact'
    });
    const row = within(table).getByRole('row', { name: /Zarosian IV/ });
    // The ranked figure is signed, coloured Money under its unit header; the
    // per-hour cell answers no figure until a rate is named — never 0.
    const profit = within(row).getByText('+70k');
    expect(profit).toHaveClass('rs-money');
    expect(profit.closest('td')).toHaveClass('trend-positive');
    const dashes = within(row).getAllByText('—');
    expect(dashes.length).toBeGreaterThanOrEqual(1);
    expect(within(row).queryByText('0')).not.toBeInTheDocument();

    // The kept-out artefact is listed with its reason, not folded into the
    // mean, and the count says how many of the collection's artefacts remain.
    expect(within(row).getByText(/1 of 2 artefacts disassemble/)).toBeInTheDocument();
    expect(within(row).getByText(/no disassembly profile/)).toBeInTheDocument();

    // The strip names the best collection with its kind and age, and teaches
    // the per-hour rate; the route's own limits close the section.
    expect(within(disassemblySection()).getByText(/Zarosian IV · live-computed/)).toBeInTheDocument();
    expect(within(disassemblySection()).getByText('Enter your artefacts per hour')).toBeInTheDocument();
    expect(within(disassemblySection()).getByText(/Chronotes are not priced here/)).toBeInTheDocument();
    expect(
      within(disassemblySection()).getByRole('link', {
        name: 'The disassembly calculator on the RuneScape Wiki'
      })
    ).toHaveAttribute('href', 'https://runescape.wiki/w/Calculator:Archaeology/Disassembly%20profit');
  });

  it('sends the rate and level assumptions and prices the hour', async () => {
    renderPage();
    await within(disassemblySection()).findByRole('table', { name: /profit per artefact/ });

    await userEvent.type(screen.getByLabelText('Artefacts per hour'), '15');
    await waitFor(() =>
      expect(api.getArchaeologyDisassemblyCalc).toHaveBeenLastCalledWith({
        artefacts_per_hour: 15
      })
    );
    await userEvent.type(within(disassemblySection()).getByLabelText('Invention level'), '90');
    await waitFor(() =>
      expect(api.getArchaeologyDisassemblyCalc).toHaveBeenLastCalledWith({
        artefacts_per_hour: 15,
        invention_level: 90
      })
    );
    await userEvent.type(within(disassemblySection()).getByLabelText('Collection'), 'Zarosian IV');
    await waitFor(() =>
      expect(api.getArchaeologyDisassemblyCalc).toHaveBeenLastCalledWith({
        collection: 'Zarosian IV',
        artefacts_per_hour: 15,
        invention_level: 90
      })
    );
  });

  it('fills the per-hour figure from the answer once a rate is in', async () => {
    api.getArchaeologyDisassemblyCalc
      .mockResolvedValueOnce({ data: ARCHAEOLOGY_DISASSEMBLY_RESULT })
      .mockResolvedValue({
        data: {
          ...ARCHAEOLOGY_DISASSEMBLY_RESULT,
          artefacts_per_hour: 15,
          collections: ARCHAEOLOGY_DISASSEMBLY_RESULT.collections.map((row) => ({
            ...row,
            profit_per_hour:
              row.profit_per_artefact.value === null
                ? null
                : {
                    value: row.profit_per_artefact.value * 15,
                    artefacts_per_hour: 15,
                    kind: 'live-computed (assumed artefacts per hour)',
                    fetched_at: FETCHED_AT,
                    age_seconds: 120
                  }
          }))
        }
      });
    renderPage();
    await within(disassemblySection()).findByRole('table', { name: /profit per artefact/ });

    await userEvent.type(screen.getByLabelText('Artefacts per hour'), '15');

    // The per-hour stat carries the assumption and its kind; the row's
    // per-hour cell carries the signed figure.
    expect(
      await screen.findByText(/15 artefacts an hour · live-computed \(assumed artefacts per hour\)/)
    ).toBeInTheDocument();
    const row = within(disassemblySection()).getByRole('row', { name: /Zarosian IV/ });
    expect(within(row).getByText('+1.05m')).toHaveClass('rs-money');
  });

  it('refuses a rate that is not a number and never sends it', async () => {
    renderPage();
    await within(disassemblySection()).findByRole('table', { name: /profit per artefact/ });

    const input = screen.getByLabelText('Artefacts per hour');
    await userEvent.type(input, 'fast');
    expect(screen.getByText('Enter a number of artefacts per hour, like 15')).toBeInTheDocument();

    const calls = api.getArchaeologyDisassemblyCalc.mock.calls.length;
    // Waiting past the debounce: no further request goes out with the junk rate.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(api.getArchaeologyDisassemblyCalc.mock.calls.length).toBe(calls);
    // The answer on hand stays, and names the figures it was computed with.
    expect(within(disassemblySection()).getByText(/Invention level 1 and no artefacts-per-hour rate/)).toBeInTheDocument();
  });
});
