import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Calculators from '../pages/Calculators';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

// Every calculator section that sells an output shows the output's traded
// volume and its liquidity verdict (issue #1515): the volume as the mono
// figure with its unit, the verdict as the shared Badge, the sell-through time
// in words as the tooltip, and an unknown as the em dash - never a 0. The
// answers below are the routes' shapes with the liquidity fields the backend
// serves (backend/test/calculatorsLiquidity.test.js pins the rule).

const FETCHED_AT = '2026-12-29T00:00:00.000Z';

const liquid = (id, name, oneHour, outputPerHour, minutes, fiveMinute = null) => ({
  volume: { one_hour: oneHour, five_minute: fiveMinute, fetched_at: FETCHED_AT },
  volume_reason: null,
  volume_item: { id, name },
  output_per_hour: outputPerHour,
  sell_through_minutes: minutes,
  liquidity: 'liquid',
  liquidity_reason: null
});

const notTraded = (id, name, outputPerHour) => ({
  volume: null,
  volume_reason: 'not traded in the last hour',
  volume_item: id === null ? null : { id, name },
  output_per_hour: outputPerHour,
  sell_through_minutes: null,
  liquidity: 'thin',
  liquidity_reason: null
});

const noRate = (id, name, oneHour) => ({
  volume: { one_hour: oneHour, five_minute: null, fetched_at: FETCHED_AT },
  volume_reason: null,
  volume_item: { id, name },
  output_per_hour: null,
  sell_through_minutes: null,
  liquidity: null,
  liquidity_reason: 'no actions-per-hour rate'
});

const noItem = (outputPerHour) => ({
  volume: null,
  volume_reason: 'output item not in the catalogue',
  volume_item: null,
  output_per_hour: outputPerHour,
  sell_through_minutes: null,
  liquidity: null,
  liquidity_reason: 'output item not in the catalogue'
});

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
  from_scratch: { rows: [], ranked_by: 'profit_per_xp', count: 0, assumptions: [] },
  wiki: { url: 'https://runescape.wiki/w/Module:Smithing%20profit%20calculator' }
};

const SMITHING_WITH_MARKET = {
  ...SMITHING_MINIMAL,
  rows: [
    {
      name: 'Bronze sword',
      level: 1,
      xp: 30,
      bars: 2,
      amount: 1,
      prices_known: true,
      profit_per_item: 400,
      profit_per_xp: 13.33,
      high_alch_value: 180,
      high_alch_profit: -620,
      high_alch_kind: 'wiki-stated',
      ...noRate(5002, 'Bronze sword', 12000)
    },
    {
      name: 'Bronze med helm',
      level: 1,
      xp: 30,
      bars: 2,
      amount: 1,
      prices_known: true,
      profit_per_item: 4800,
      profit_per_xp: 160,
      high_alch_value: 180,
      high_alch_profit: -4820,
      high_alch_kind: 'wiki-stated',
      ...notTraded(5003, 'Bronze med helm', null)
    }
  ]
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
      input: { id: 1521, name: 'Oak logs', icon: null, price: 100, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 30 },
      output: { id: 8778, name: 'Oak plank', icon: null, price: 400, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 30 },
      secondary_input: null,
      charges: { per_item: 17.3, per_hour: 225, items_per_hour: 13, cost: 346, cost_default: 20, cost_kind: 'wiki-stated', wiki_stated_cost_per_item: 344.8 },
      costs: { input: 100, secondary: null, charges: 346, tax: 8, total: 454 },
      prices_known: true,
      profit_per_item: -54,
      profit_per_hour: -702,
      profit_kind: 'live-computed',
      ...liquid(8778, 'Oak plank', 12000, 13, 0.07, 1100)
    },
    {
      input: { id: 29557, name: 'Elder logs', icon: null, price: 5000, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 30 },
      output: { id: 32623, name: 'Elder plank', icon: null, price: 7000, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 30 },
      secondary_input: null,
      charges: { per_item: 17.3, per_hour: 225, items_per_hour: 13, cost: 346, cost_default: 20, cost_kind: 'wiki-stated', wiki_stated_cost_per_item: 344.8 },
      costs: { input: 5000, secondary: null, charges: 346, tax: 140, total: 5486 },
      prices_known: true,
      profit_per_item: 1514,
      profit_per_hour: 19682,
      profit_kind: 'live-computed',
      ...notTraded(32623, 'Elder plank', 13)
    },
    {
      input: null,
      output: null,
      secondary_input: null,
      charges: { per_item: 17.3, per_hour: 225, items_per_hour: 13, cost: 346, cost_default: 20, cost_kind: 'wiki-stated', wiki_stated_cost_per_item: 344.8 },
      costs: { input: null, secondary: null, charges: 346, tax: null, total: null },
      prices_known: false,
      profit_per_item: null,
      profit_per_hour: null,
      profit_kind: 'live-computed',
      ...noItem(13)
    }
  ],
  prices_known: false,
  charge_cost: 20,
  warnings: [],
  assumptions: { items_per_hour: 13, machine_charges_per_hour: 225, secondary_input_per_item: 0, charge_cost_gp: 20, tax: '' },
  not_covered: ['Only the mk. I machine is priced.'],
  wiki: { page: 'Plank maker (machine)', url: 'https://runescape.wiki/w/Plank%20maker%20(machine)', accessed: '2026-12-19' }
};

const DROPS_RESULT = {
  monster: {
    page_name: 'Chicken',
    name: 'Chicken',
    wiki_url: 'https://runescape.wiki/w/Chicken',
    versions: [{ version_anchor: '', name: 'Chicken', combat_level: 2, life_points: 50, slayer_category: ['birds'], slayer_level: 1, members_only: false }]
  },
  drops: [
    {
      item_name: 'Bones',
      item_id: 526,
      icon: null,
      wiki_url: 'https://runescape.wiki/w/Bones',
      dropped_from: 'Chicken',
      rarity: { raw: 'Always', fraction: 1 },
      rolls: 1,
      rolls_assumed: false,
      quantity: { low: 100, high: 100, expected: 100, assumption: null },
      price: { value: 15, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
      drop_value: 15,
      drop_value_kind: 'wiki-stated',
      wiki_stated_value: 15,
      expected_value: 1500,
      included: true,
      excluded_reason: null,
      ...liquid(526, 'Bones', 12000, 10000, 50, 1000)
    },
    {
      item_name: 'Raw chicken',
      item_id: 2138,
      icon: null,
      wiki_url: 'https://runescape.wiki/w/Raw_chicken',
      dropped_from: 'Chicken',
      rarity: { raw: 'Always', fraction: 1 },
      rolls: 1,
      rolls_assumed: false,
      quantity: { low: 100, high: 100, expected: 100, assumption: null },
      price: { value: 36, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
      drop_value: 36,
      drop_value_kind: 'wiki-stated',
      wiki_stated_value: 36,
      expected_value: 3600,
      included: true,
      excluded_reason: null,
      ...{ ...liquid(2138, 'Raw chicken', 5, 10000, 120000), liquidity: 'thin' }
    },
    {
      item_name: 'Feather',
      item_id: 314,
      icon: null,
      wiki_url: 'https://runescape.wiki/w/Feather',
      dropped_from: 'Chicken',
      rarity: { raw: 'Always', fraction: 1 },
      rolls: 1,
      rolls_assumed: false,
      quantity: { low: 100, high: 100, expected: 100, assumption: null },
      price: { value: 4, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
      drop_value: 4,
      drop_value_kind: 'wiki-stated',
      wiki_stated_value: 4,
      expected_value: 400,
      included: true,
      excluded_reason: null,
      ...notTraded(314, 'Feather', 10000)
    }
  ],
  value_per_kill: { value: 5500, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 30, coverage: { lines: 3, included: 3, excluded: 0, excluded_by_reason: {} } },
  value_per_hour: { value: 550000, kills_per_hour: 100, kind: 'user-entered assumption', fetched_at: FETCHED_AT, age_seconds: 30 },
  wiki_stated_value_per_kill: { value: 55, kind: 'wiki-stated', coverage: { lines: 3, included: 3, excluded: 0, excluded_by_reason: {} } },
  assumptions: [],
  not_covered: ['Supply and death costs are not subtracted.']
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
      name: 'Cutting magic logs',
      skill: 'Smithing',
      source: 'seed',
      members: false,
      wiki_url: null,
      base_xp: 100,
      iterations_per_hour: 100,
      xp_per_hour: 10000,
      xp_rate_kind: 'wiki-stated',
      profit_per_hour: 84400,
      profit_kind: 'live-computed',
      price_kind: 'guide price (daily)',
      price_fetched_at: FETCHED_AT,
      price_age_seconds: 3600,
      cost_per_xp: -8.44,
      hours_to_target: 1303.44,
      estimated_total_cost: -110010597.64,
      wiki_stated: null,
      ...liquid(1513, 'Magic logs', 215653, 400, 0.11, 183)
    },
    {
      id: 3,
      name: 'Smelting steel bars',
      skill: 'Smithing',
      source: 'seed',
      members: false,
      wiki_url: null,
      base_xp: 17.5,
      iterations_per_hour: 2500,
      xp_per_hour: 43750,
      xp_rate_kind: 'wiki-stated',
      profit_per_hour: 1112500,
      profit_kind: 'live-computed',
      price_kind: 'guide price (daily)',
      price_fetched_at: FETCHED_AT,
      price_age_seconds: 3600,
      cost_per_xp: -25.43,
      hours_to_target: 297.6,
      estimated_total_cost: -331368672,
      wiki_stated: null,
      ...notTraded(2353, 'Steel bar', 2500)
    }
  ],
  excluded: [],
  not_covered: []
};

const DISASSEMBLY_RESULT = {
  component: 'Base parts',
  invention_level: 1,
  count: 2,
  prices_known: true,
  results: [
    {
      item: { id: 1217, name: 'Black dagger', members: false },
      profile: { name: 'Black dagger', level: 25, category: 'dagger', augmented: false },
      kind: 'normal',
      raw_chance: 0.35,
      master_modified_chance: 0.35,
      quantity: 8,
      junk: 72.5,
      price: { value: 240, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 600 },
      buy_limit: 100,
      expected_materials_per_disassembly: 0.78,
      cost_per_material: 923.08,
      materials_per_hour: 2340,
      prices_known: true,
      ...liquid(43492, 'Base parts', 215653, 2340, 0.65)
    },
    {
      item: { id: 900, name: 'Unpriced relic', members: true },
      profile: { name: 'Unpriced relic', level: 1, category: 'default', augmented: false },
      kind: 'normal',
      raw_chance: 0.35,
      master_modified_chance: null,
      quantity: 2,
      junk: 98.9,
      price: { value: null, kind: 'guide price (daily)', fetched_at: FETCHED_AT, age_seconds: 600 },
      buy_limit: null,
      expected_materials_per_disassembly: 0.01,
      cost_per_material: null,
      materials_per_hour: 21,
      prices_known: false,
      ...liquid(43492, 'Base parts', 215653, 21, 0.01)
    }
  ],
  not_covered: ['Disassembly XP is not computed.']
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
    crop_names: ['Raw potato']
  },
  inputs: { level: 50, level_kind: 'user-entered', compost: 'supercompost', seeds_planted: 4, secateurs: false, amulet: false, ring_of_whispers: false, outfit: 'none' },
  yield: { covered: true, kind: 'wiki-formula', expected: 10.4, exact: 10.43, lives: 4, stat_roll: 2.2, chance_to_save: 0.5, unbounded: false, low: 2, high: 8, base_lives: 3 },
  wiki_stated_yield: null,
  prices: {
    known: true,
    unknown: [],
    seed: { role: 'seed', id: 5318, name: 'Potato seed', price: 10, kind: 'dump', fetched_at: FETCHED_AT, age_seconds: 120 },
    crop: { role: 'crop', id: 1942, name: 'Raw potato', price: 200, kind: 'latest', fetched_at: FETCHED_AT, age_seconds: 40 },
    protections: []
  },
  costs: { seed: 30, protection: 0, total: 30 },
  profit_per_run: { value: 2050, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 40 },
  profit_per_hour: { value: 12300, kind: 'live-computed (assumed runs per hour)', fetched_at: FETCHED_AT, age_seconds: 40, runs_per_hour: 6 },
  ...liquid(1942, 'Raw potato', 12000, 62.58, 0.31),
  prices_known: true,
  assumptions: [],
  not_covered: [],
  wiki: { page: 'Farming', url: 'https://runescape.wiki/w/Farming', seed_bucket: 'https://runescape.wiki/w/Bucket:Infobox_seed', accessed: '2026-12-20' }
};

const ARCHAEOLOGY_RESULT = {
  collections: [
    {
      collection: { page_name: 'Zarosian IV', name: 'Zarosian IV', level: 96, collector: null, chronotes: 300, wiki_url: 'https://runescape.wiki/w/Zarosian_IV' },
      recurring: [],
      materials_cost: { value: 100000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      total_chronotes: { value: 1234, kind: 'wiki-stated' },
      chronotes_value: { value: 61700, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      profit: { value: -38300, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      xp_with_outfit: { value: 5000, kind: 'live-computed (wiki formula)' },
      cost_per_xp: { value: 20, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      profit_per_xp: { value: -7.66, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 90 },
      ...notTraded(48763, 'Chronotes', null),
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
  assumptions: [],
  not_covered: [],
  wiki: { page: 'Chronotes', url: 'https://runescape.wiki/w/Chronotes', accessed: '2026-12-20' }
};

const ARCHAEOLOGY_DISASSEMBLY_RESULT = {
  collections: [
    {
      collection: { page_name: 'Zarosian IV', name: 'Zarosian IV', level: 96, chronotes: 300, wiki_url: 'https://runescape.wiki/w/Zarosian_IV' },
      artefacts: [],
      disassemblable_artefacts: 1,
      ...liquid(50169, 'Large crate (vintage components)', 200000, 1.2, 0),
      profit_per_artefact: { value: 70000, kind: 'live-computed', fetched_at: FETCHED_AT, age_seconds: 120 },
      profit_per_hour: { value: 1050000, artefacts_per_hour: 15, kind: 'live-computed (assumed artefacts per hour)', fetched_at: FETCHED_AT, age_seconds: 120 },
      prices_known: true
    }
  ],
  ranked_by: 'profit_per_artefact',
  count: 1,
  prices_known: true,
  invention_level: 1,
  artefacts_per_hour: 15,
  assumptions: [],
  not_covered: [],
  wiki: { page: 'Calculator:Archaeology/Disassembly profit', url: 'https://runescape.wiki/w/Calculator:Archaeology/Disassembly%20profit', accessed: '2026-12-29' }
};

function renderPage(layout = null) {
  localStorage.clear();
  if (layout) localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  document.documentElement.removeAttribute('data-layout');
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <Calculators />
      </LayoutProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  api.getSmithingCalc.mockResolvedValue({ data: SMITHING_MINIMAL });
  api.getMachineCalc.mockResolvedValue({ data: MACHINES_RESULT });
});

const sectionOf = (title) => screen.getByRole('heading', { name: title }).closest('section');

describe('Calculators: traded volume and liquidity beside each output', () => {
  it.each([
    ['cards', '.card'],
    ['ledger', '.section--ledger'],
    ['panels', '.panel']
  ])('renders the machines\u2019 volume and badge in the %s layout', async (layout, selector) => {
    renderPage(layout);
    const table = await screen.findByRole('table', { name: /Every conversion/ });
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-layout', layout));
    // The section sits in the layout's own container (a card, the Ledger's
    // sheet or a panel), the same content inside each.
    expect(within(table).getByText('12k/h traded').closest(selector)).not.toBeNull();

    const headers = within(table).getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers.slice(0, 4)).toEqual(['Input', 'Output', 'Traded volume', 'Liquidity']);

    const oak = within(table).getByRole('row', { name: /Oak plank/ });
    const figure = within(oak).getByText('12k/h traded');
    expect(figure).toHaveClass('rs-money');
    expect(figure).toHaveAttribute(
      'title',
      'Oak plank: under a minute to sell 13 at this rate · 12k traded in the last hour, 1.1k in the last 5 minutes'
    );
    const badge = within(oak).getByText('Liquid');
    expect(badge).toHaveClass('rs-badge', 'rs-badge--success');
    expect(badge).toHaveAttribute('title', expect.stringContaining('under a minute to sell 13 at this rate'));

    // An output that did not trade: the em dash, never a 0, and Thin.
    const elder = within(table).getByRole('row', { name: /Elder plank/ });
    expect(within(elder).getByText('—')).toHaveClass('rs-figure--unknown');
    expect(within(elder).getByText('Thin')).toHaveClass('rs-badge', 'rs-badge--error');
    expect(within(elder).queryByText(/^0/)).not.toBeInTheDocument();

    // An output the catalogue cannot name: no verdict either, the reason in
    // the tooltip of its two cells.
    const unknown = within(table).getByRole('row', { name: /^—/ });
    const cells = within(unknown).getAllByRole('cell');
    const volumeCell = cells[headers.indexOf('Traded volume')];
    const liquidityCell = cells[headers.indexOf('Liquidity')];
    expect(within(volumeCell).getByText('—')).toHaveClass('rs-figure--unknown');
    expect(within(liquidityCell).getByText('—')).toHaveClass('rs-figure--unknown');
    for (const cell of [volumeCell, liquidityCell]) {
      expect(cell.querySelector('.rs-figure--unknown').closest('[title]')).toHaveAttribute(
        'title',
        'Output item not in the catalogue: no traded volume'
      );
    }
  });

  it('names the best conversion\u2019s market in the machines\u2019 strip', async () => {
    renderPage();
    const section = sectionOf('Invention machines');
    expect(await within(section).findByText(/Oak logs → Oak plank · live-computed · Liquid market/)).toHaveAttribute(
      'title',
      expect.stringContaining('under a minute to sell 13 at this rate')
    );
  });

  it('shows the drop lines\u2019 volume and verdict at the kill rate, in words', async () => {
    api.getDropsCalc.mockResolvedValue({ data: DROPS_RESULT });
    renderPage();
    await userEvent.type(screen.getByLabelText('Monster name'), 'Chicken');
    await userEvent.type(screen.getByLabelText('Kills per hour'), '100');
    const table = await screen.findByRole('table', { name: /drop line/ }, { timeout: 2000 });

    const bones = within(table).getByRole('row', { name: /Bones/ });
    expect(within(bones).getByText('12k/h traded')).toHaveClass('rs-money');
    expect(within(bones).getByText('Liquid')).toHaveAttribute(
      'title',
      'Bones: ~50 min to sell 10k at this rate · 12k traded in the last hour, 1k in the last 5 minutes'
    );

    // The owner's case: a volume of 5 against 10,000 made an hour.
    const chicken = within(table).getByRole('row', { name: /Raw chicken/ });
    expect(within(chicken).getByText('5/h traded')).toBeInTheDocument();
    expect(within(chicken).getByText('Thin')).toHaveAttribute(
      'title',
      'Raw chicken: ~3 months to sell 10k at this rate · 5 traded in the last hour'
    );

    const feather = within(table).getByRole('row', { name: /Feather/ });
    expect(within(feather).getByText('—')).toHaveClass('rs-figure--unknown');
    expect(within(feather).getByText('Thin')).toHaveAttribute(
      'title',
      'Feather was not traded in the last hour: whatever you make of it will take a long time to sell'
    );
  });

  it('states the Smithing rows\u2019 volume with no verdict, the reason in the tooltip', async () => {
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_WITH_MARKET });
    renderPage();
    const table = await screen.findByRole('table', { name: /Smithing profit ranked by/ });
    const headers = within(table).getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toContain('Traded volume');
    expect(headers).toContain('Liquidity');

    // No rate in a per-item table: the volume stands, no verdict is invented.
    const sword = within(table).getByRole('row', { name: /Bronze sword/ });
    expect(within(sword).getByText('12k/h traded')).toHaveClass('rs-money');
    const dash = within(sword).getAllByText('—');
    expect(dash.some((node) => node.classList.contains('rs-figure--unknown') && node.closest('[title]')?.getAttribute('title') === '12k traded in the last hour · no actions-per-hour rate, so no sell-through time')).toBe(true);
    expect(within(sword).queryByText('Liquid')).not.toBeInTheDocument();

    const helm = within(table).getByRole('row', { name: /Bronze med helm/ });
    expect(within(helm).getByText('Thin')).toHaveAttribute(
      'title',
      'Bronze med helm was not traded in the last hour: whatever you make of it will take a long time to sell'
    );
  });

  it('names the method\u2019s lead output in the Skill XP tooltip', async () => {
    api.getXpCalc.mockResolvedValue({ data: XP_RESULT });
    renderPage();
    const table = await screen.findByRole('table', { name: /cost per XP/ });
    const logs = within(table).getByRole('row', { name: /Cutting magic logs/ });
    expect(within(logs).getByText('216k/h traded')).toHaveClass('rs-money');
    expect(within(logs).getByText('Liquid')).toHaveAttribute(
      'title',
      'Magic logs: under a minute to sell 400 at this rate · 216k traded in the last hour, 183 in the last 5 minutes'
    );
    const steel = within(table).getByRole('row', { name: /Smelting steel bars/ });
    expect(within(steel).getByText('Thin')).toHaveAttribute(
      'title',
      'Steel bar was not traded in the last hour: whatever you make of it will take a long time to sell'
    );
  });

  it('shows the component\u2019s volume on the Disassembly rows', async () => {
    api.getDisassemblyCalc.mockResolvedValue({ data: DISASSEMBLY_RESULT });
    renderPage();
    await userEvent.type(screen.getByLabelText('Component'), 'Base parts');
    const table = await screen.findByRole('table', { name: /cheapest cost per material first/ }, { timeout: 2000 });
    const dagger = within(table).getByRole('row', { name: /Black dagger/ });
    expect(within(dagger).getByText('216k/h traded')).toBeInTheDocument();
    expect(within(dagger).getByText('Liquid')).toHaveAttribute('title', expect.stringContaining('to sell 2.34k at this rate'));
  });

  it('shows the crop\u2019s volume as a Stat on the Farming strip', async () => {
    api.getFarmingCalc.mockResolvedValue({ data: FARMING_RESULT });
    renderPage();
    await userEvent.type(screen.getByLabelText('Seed name'), 'Potato seed');
    const stat = (await screen.findByText('Traded/hour', {}, { timeout: 2000 })).closest('.stat');
    expect(within(stat).getByText('12k/h traded')).toHaveClass('rs-money');
    expect(within(stat).getByText('Liquid')).toHaveClass('rs-badge', 'rs-badge--success');
    expect(within(stat).getByText('Liquid')).toHaveAttribute('title', 'Raw potato: under a minute to sell 62.6 at this rate · 12k traded in the last hour');
  });

  it('says the chronotes trade nowhere on the Archaeology table', async () => {
    api.getArchaeologyCalc.mockResolvedValue({ data: ARCHAEOLOGY_RESULT });
    renderPage();
    const table = await screen.findByRole('table', { name: /Collections ranked by profit per XP/ });
    const row = within(table).getByRole('row', { name: /Zarosian IV/ });
    expect(within(row).getByText('Thin')).toHaveAttribute(
      'title',
      'Chronotes was not traded in the last hour: whatever you make of it will take a long time to sell'
    );
  });

  it('names the lead crate on the Archaeology disassembly table', async () => {
    api.getArchaeologyDisassemblyCalc.mockResolvedValue({ data: ARCHAEOLOGY_DISASSEMBLY_RESULT });
    renderPage();
    const section = sectionOf('Archaeology disassembly');
    const table = await within(section).findByRole('table', { name: /Collections/ });
    const row = within(table).getByRole('row', { name: /Zarosian IV/ });
    expect(within(row).getByText('200k/h traded')).toHaveClass('rs-money');
    expect(within(row).getByText('Liquid')).toHaveAttribute(
      'title',
      'Large crate (vintage components): under a minute to sell 1.2 at this rate · 200k traded in the last hour'
    );
  });

  it('shows no volume on the alchemiser, whose output is coins', async () => {
    renderPage();
    await screen.findByRole('table', { name: /Every conversion/ });
    const section = sectionOf('Invention alchemiser');
    expect(within(section).queryByText('Traded volume')).not.toBeInTheDocument();
    expect(within(section).queryByText('Liquidity')).not.toBeInTheDocument();
  });
});
