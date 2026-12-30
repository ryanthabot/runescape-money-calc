import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Calculators from '../pages/Calculators';
import { LayoutProvider } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const NOW_ISO = new Date().toISOString();

// The answer's basis (issue #1514): the recorded feed has no fresh trade of
// these items, so everything is on the guide price and the answer says so.
const GUIDE_BASIS = {
  basis: 'guide',
  assumptions:
    'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
    'instant-sell price (what a seller received); an item with no trade in the last 15 minutes ' +
    'uses its guide price.',
  fetched_at: '2026-12-17T22:28:00.000Z',
  guide_fetched_at: '2026-12-18T00:00:00.000Z',
  counts: { 'instant-buy': 0, 'instant-sell': 0, guide: 3, 'fixed-cost': 0, unknown: 0 }
};

const SMITHING_RESULT = {
  metal: 'bronze',
  bar_name: 'Bronze bar',
  bar_price: 100,
  bar_price_view: { value: 100, kind: 'guide', guide_price: 100, fetched_at: NOW_ISO, age_seconds: 0 },
  kind: 'guide price (daily)',
  fetched_at: NOW_ISO,
  age_seconds: 0,
  price_basis: GUIDE_BASIS,
  assumptions: ['Inputs are priced at the instant-buy price.', "A price's age is its own source's."],
  scroll_modifier: 0.02,
  high_alch_multiplier: 0.6,
  rows: [
    {
      name: 'Bronze sword',
      level: 1,
      xp: 30,
      bars: 2,
      prices_known: true,
      profit_kind: 'live-computed',
      price_kind: 'guide price (daily)',
      price_age: { fetched_at: NOW_ISO, age_seconds: 0 },
      profit_per_item: 300,
      profit_per_xp: 10,
      high_alch_value: 60,
      high_alch_kind: 'wiki-stated',
      high_alch_profit: -240
    }
  ],
  ranked_by: 'profit_per_xp',
  not_covered: ['Per-hour rates are not covered.'],
  from_scratch: {
    bar_name: 'Bronze bar',
    bar_price: 100,
    bar_price_view: { value: 100, kind: 'guide', guide_price: 100, fetched_at: NOW_ISO, age_seconds: 0 },
    ranked_by: 'profit_per_xp',
    count: 1,
    assumptions: [
      'Smelting at a furnace never fails: one set of ores always yields one bar.'
    ],
    rows: [
      {
        method_id: 7,
        name: 'Bronze bar',
        bar: 'Bronze bar',
        skill: 'Smithing',
        level: 1,
        xp: 7.5,
        members: false,
        inputs: [
          { name: 'Copper ore', quantity: 1, unit_price: 20, cost: 20 },
          { name: 'Tin ore', quantity: 1, unit_price: 30, cost: 30 }
        ],
        ore_cost: 50,
        bar_price: 100,
        price_kind: 'guide price (daily)',
        price_age: { fetched_at: NOW_ISO, age_seconds: 0 },
        profit_per_bar: 50,
        profit_per_xp: 6.67,
        prices_known: true,
        unpriced_reason: null,
        profit_kind: 'live-computed',
        wiki_page: 'Bronze bar',
        wiki_url: 'https://runescape.wiki/w/Bronze_bar'
      }
    ]
  },
  wiki: {
    page: 'Module:Smithing profit calculator',
    url: 'https://runescape.wiki/w/Module:Smithing%20profit%20calculator',
    accessed: '2026-12-20'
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

describe('Calculators (smithing)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.getSmithingCalc.mockResolvedValue({ data: SMITHING_RESULT });
  });

  it('renders a metal Select with the nine metals', () => {
    renderPage();
    const select = screen.getByRole('combobox', { name: /metal/i });
    const options = Array.from(select.querySelectorAll('option')).map((o) => o.value);
    expect(options).toEqual([
      'bronze', 'iron', 'steel', 'mithril', 'adamant', 'rune',
      'orikalkum', 'necronium', 'bane'
    ]);
  });

  it('calls getSmithingCalc with the chosen metal and renders its rows', async () => {
    renderPage();
    const select = screen.getByRole('combobox', { name: /metal/i });
    await userEvent.selectOptions(select, 'bronze');
    await screen.findByText('Bronze sword');
    expect(api.getSmithingCalc).toHaveBeenCalledWith({ metal: 'bronze' });
  });

  it('shows the not_covered notes', async () => {
    renderPage();
    const select = screen.getByRole('combobox', { name: /metal/i });
    await userEvent.selectOptions(select, 'bronze');
    await screen.findByText('Bronze sword');
    expect(screen.getByText(/Per-hour rates are not covered/)).toBeInTheDocument();
  });

  it('serves the from-scratch view beside the buy-bars table', async () => {
    renderPage();
    const select = screen.getByRole('combobox', { name: /metal/i });
    await userEvent.selectOptions(select, 'bronze');
    await screen.findByText('Bronze sword');

    // The second table names its order the same way the buy-bars one does.
    const smelting = screen.getByRole('table', { name: 'Smelting from ore ranked by profit per XP' });
    const row = within(smelting).getByRole('row', { name: /Bronze bar/ });
    // The recipe's ore inputs state their quantities: 1 × Copper ore, 1 × Tin ore.
    expect(within(row).getByText(/1 × Copper ore, 1 × Tin ore/)).toBeInTheDocument();

    // The furnace assumption the route states rides beside the table.
    expect(screen.getByText(/never fails/i)).toBeInTheDocument();
  });

  it('teaches the next action when no smelting recipe is recorded yet', async () => {
    api.getSmithingCalc.mockResolvedValue({
      data: { ...SMITHING_RESULT, from_scratch: { ranked_by: 'profit_per_xp', count: 0, assumptions: [], rows: [] } }
    });
    renderPage();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /metal/i }), 'bronze');
    await screen.findByText('Bronze sword');
    expect(screen.getByText('No smelting recipes yet')).toBeInTheDocument();
    expect(screen.getByText(/Harvest the wiki's recipes/)).toBeInTheDocument();
  });

  it('labels its figures with their kind and age', async () => {
    renderPage();
    await screen.findByText('Bronze sword');
    // What the figures are priced on (the answer's basis, the sentence
    // Methods' header carries too), how old the prices are, and the rows'
    // profit kind.
    expect(
      screen.getByText(
        'Guide prices: no item had a trade in the last 15 minutes, so every figure uses the daily guide price. ' +
          'Prices as of just now. Profit figures: live-computed.'
      )
    ).toBeInTheDocument();
  });

  // --- Issue #1514: the price basis ----------------------------------------

  it('carries the Real-time / Guide basis note in the page header, from the answer that landed', async () => {
    renderPage();
    const badge = await screen.findByText('Guide prices', { selector: '.rs-badge' });
    expect(badge).toHaveAttribute('data-basis', 'guide');
    expect(badge).toHaveAttribute('title', GUIDE_BASIS.assumptions);
    // The note under the header (the Smithing caption carries the sentence
    // too).
    expect(
      screen.getAllByText(/Guide prices: no item had a trade in the last 15 minutes, so every figure uses the daily guide price\./).some((el) => el.closest('.rs-note'))
    ).toBe(true);
    // On the guide basis the figures are the guide prices', which the shell's
    // own chip ages; no second live chip.
    expect(screen.queryByText('Real-time prices', { selector: '.rs-badge' })).not.toBeInTheDocument();
  });

  it('names the real-time basis when a trade priced any item, with its note and its age chip', async () => {
    api.getSmithingCalc.mockResolvedValue({
      data: {
        ...SMITHING_RESULT,
        kind: 'real-time prices',
        age_seconds: 190,
        price_basis: {
          ...GUIDE_BASIS,
          basis: 'realtime',
          fetched_at: '2026-12-17T22:28:00.000Z',
          counts: { 'instant-buy': 2, 'instant-sell': 1, guide: 1, 'fixed-cost': 0, unknown: 0 }
        },
        rows: [
          {
            ...SMITHING_RESULT.rows[0],
            price_kind: 'real-time prices',
            price_age: { fetched_at: '2026-12-17T22:24:50.000Z', age_seconds: 190 }
          }
        ]
      }
    });
    renderPage();
    await screen.findByText('Bronze sword');
    const badge = screen.getByText('Real-time prices', { selector: '.rs-badge' });
    expect(badge).toHaveAttribute('data-basis', 'realtime');
    expect(
      screen.getByText(
        /Real-time prices: inputs at the instant-buy price, outputs at the instant-sell price; 1 of 4 items had no trade in the last 15 minutes and use the guide price\. Prices as of 3 min ago\. Profit figures: live-computed\./
      )
    ).toBeInTheDocument();
    // The row's own figures: priced on the real-time prices, as old as their
    // stalest input.
    const table = screen.getByRole('table', { name: /Smithing profit/ });
    expect(within(table).getByText('real-time prices · 3 min ago')).toBeInTheDocument();
  });

  it('an older answer without a basis keeps the one figure\'s kind and age in its caption', async () => {
    api.getSmithingCalc.mockResolvedValue({
      data: { ...SMITHING_RESULT, price_basis: undefined, rows: [{ ...SMITHING_RESULT.rows[0], price_kind: undefined, price_age: undefined }] }
    });
    renderPage();
    await screen.findByText('Bronze sword');
    expect(screen.getByText(/Prices: guide price \(daily\) · just now\. Profit figures: live-computed\./)).toBeInTheDocument();
    // Nothing to badge or note in the header, and the row has no basis to state.
    expect(screen.queryByText('Guide prices', { selector: '.rs-badge' })).not.toBeInTheDocument();
    const table = screen.getByRole('table', { name: /Smithing profit/ });
    expect(within(table).getAllByText('—')).toHaveLength(1);
  });

  it('names the table for the order the answer says it is ranked by', async () => {
    renderPage();
    await screen.findByText('Bronze sword');
    expect(
      screen.getByRole('table', { name: 'Smithing profit ranked by profit per XP' })
    ).toBeInTheDocument();
  });

  it('follows the answer’s ranked_by instead of hardcoding profit per XP', async () => {
    api.getSmithingCalc.mockResolvedValue({
      data: { ...SMITHING_RESULT, ranked_by: 'profit_per_hour' }
    });
    renderPage();
    await screen.findByText('Bronze sword');
    expect(
      screen.getByRole('table', { name: 'Smithing profit ranked by profit per hour' })
    ).toBeInTheDocument();
    // The buy-bars table no longer claims profit per XP (the smelting table
    // answers for itself, from the same answer's from_scratch.ranked_by).
    expect(
      screen.queryByRole('table', { name: 'Smithing profit ranked by profit per XP' })
    ).not.toBeInTheDocument();
  });

  it('makes no ranking claim when the answer carries no ranked_by', async () => {
    api.getSmithingCalc.mockResolvedValue({ data: { ...SMITHING_RESULT, ranked_by: undefined } });
    renderPage();
    await screen.findByText('Bronze sword');
    expect(screen.getByRole('table', { name: 'Smithing profit' })).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Smithing profit ranked' })).not.toBeInTheDocument();
  });

  it('holds the section with the stat skeleton while the metal’s answer is out', async () => {
    let settle;
    api.getSmithingCalc.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        })
    );
    renderPage();
    // The metal is always one of the Select’s, so the skeleton is the loading
    // state: no table, and never a pick-a-metal empty state.
    expect(screen.getByRole('status', { name: 'Loading smithing profit' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('Pick a metal to smith')).not.toBeInTheDocument();

    settle({ data: SMITHING_RESULT });
    await screen.findByText('Bronze sword');
  });

  it('shows a failed load with a Retry that asks again', async () => {
    api.getSmithingCalc.mockRejectedValueOnce(new Error('Network Error'));
    renderPage();
    expect(await screen.findByText('Network Error')).toBeInTheDocument();
    expect(api.getSmithingCalc).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: /retry/i }));

    await screen.findByText('Bronze sword');
    expect(api.getSmithingCalc).toHaveBeenCalledTimes(2);
    expect(api.getSmithingCalc).toHaveBeenLastCalledWith({ metal: 'bronze' });
  });

  it('carries wiki attribution', () => {
    renderPage();
    expect(screen.getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
  });

  // --- Issue #904 ----------------------------------------------------------

  it('says so when the catalogue snapshot behind it is stale', async () => {
    // The caption would name the age ("3 days ago") without ever saying the
    // word stale, so a player can read a stale table with no warning. The
    // alchemiser computes stale at 48 hours and renders an explicit notice.
    api.getSmithingCalc.mockResolvedValue({
      data: { ...SMITHING_RESULT, age_seconds: 3 * 24 * 60 * 60 }
    });
    renderPage();
    await screen.findByText('Bronze sword');
    expect(await screen.findByText(/Prices are stale/)).toHaveTextContent('3 days ago');
  });

  it('signs the profit figures and colours them with their sign', async () => {
    renderPage();
    const table = await screen.findByRole('table', { name: /Smithing profit/ });
    const row = within(table).getByRole('row', { name: /Bronze sword/ });

    // A gain carries its sign in the profit green, a loss its sign in the
    // loss red — signed Money, the bare figure under the unit-carrying header.
    const perItem = within(row).getByText('+300');
    expect(perItem).toHaveClass('rs-money');
    expect(perItem.closest('td')).toHaveClass('trend-positive');

    const perXp = within(row).getByText('+10');
    expect(perXp.closest('td')).toHaveClass('trend-positive');

    const haProfit = within(row).getByText('-240');
    expect(haProfit).toHaveClass('rs-money');
    expect(haProfit.closest('td')).toHaveClass('trend-negative');
  });

  // --- Issue #938 ----------------------------------------------------------

  it('carries the unit in the gp headers and the bare compact figure in the cells', async () => {
    renderPage();
    const table = await screen.findByRole('table', { name: /Smithing profit/ });

    // The unit lives in the header; the cell carries the bare compact figure.
    // The priced-on column says what each row's figures are priced on and
    // how old they are.
    const headers = within(table).getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toEqual([
      'Item',
      'Level',
      'XP',
      'Bars',
      'Kind\u00A0·\u00A0age',
      'Profit/item (gp)',
      'Profit/XP (gp)',
      'High Alch (gp)',
      'HA profit (gp)',
      'HA kind'
    ]);

    const row = within(table).getByRole('row', { name: /Bronze sword/ });
    expect(within(row).getByText('guide price (daily) · just now')).toBeInTheDocument();
    const perItem = within(row).getByText('+300');
    expect(perItem).toHaveClass('rs-money', 'trend-positive');
    expect(within(row).getByText('+10')).toHaveClass('rs-money', 'trend-positive');
    expect(within(row).getByText('60')).toHaveClass('rs-money');
    expect(within(row).getByText('-240')).toHaveClass('rs-money', 'trend-negative');
  });

  it('shows the em dash, never 0, for a figure the answer does not carry', async () => {
    api.getSmithingCalc.mockResolvedValue({
      data: {
        ...SMITHING_RESULT,
        rows: [
          {
            ...SMITHING_RESULT.rows[0],
            prices_known: false,
            profit_per_item: null,
            profit_per_xp: null,
            high_alch_value: null,
            high_alch_profit: null,
            // An unpriced row has no basis or age to state either.
            price_kind: null,
            price_age: null
          }
        ]
      }
    });
    renderPage();
    const table = await screen.findByRole('table', { name: /Smithing profit/ });
    const row = within(table).getByRole('row', { name: /Bronze sword/ });

    const dashes = within(row).getAllByText('—');
    // The four money figures, and the priced-on cell beside them.
    expect(dashes).toHaveLength(5);
    const moneyDashes = dashes.filter((dash) => dash.classList.contains('rs-money'));
    expect(moneyDashes).toHaveLength(4);
    moneyDashes.forEach((dash) => expect(dash).toHaveClass('rs-figure--unknown'));
    dashes.filter((dash) => !dash.classList.contains('rs-money')).forEach((dash) => expect(dash).toHaveClass('rs-figure--unknown'));
  });

  // --- Issue #1184 ----------------------------------------------------------

  it('writes the bar price in the result title through the shared Money', async () => {
    renderPage();
    const title = await screen.findByRole('heading', { level: 4, name: /Bronze bar/ });
    expect(within(title).getByText('100 gp')).toHaveClass('rs-money');
  });

  // --- Issue #1229 ----------------------------------------------------------

  it('reads the catalogue’s 0 bar price as unknown: the em dash, never 0 gp', async () => {
    // The catalogue writes 0 for an item with no price; a Grand Exchange price
    // is never really zero, so the bar price is priced like every other
    // figure on the page and that zero is an unknown price.
    api.getSmithingCalc.mockResolvedValue({ data: { ...SMITHING_RESULT, bar_price: 0 } });
    renderPage();
    const title = await screen.findByRole('heading', { level: 4, name: /Bronze bar/ });
    const dash = within(title).getByText('—');
    expect(dash).toHaveClass('rs-money', 'rs-figure--unknown');
    expect(within(title).queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('reads a bar price the answer does not carry as unknown too', async () => {
    // The backend nulls the bar price when the bar is missing from the item
    // catalogue; the price segment then says unknown the same way, instead of
    // silently dropping off the title.
    api.getSmithingCalc.mockResolvedValue({ data: { ...SMITHING_RESULT, bar_price: null } });
    renderPage();
    const title = await screen.findByRole('heading', { level: 4, name: /Bronze bar/ });
    const dash = within(title).getByText('—');
    expect(dash).toHaveClass('rs-money', 'rs-figure--unknown');
  });

  it('puts its wiki page in the Section head, as the alchemiser does', async () => {
    renderPage();
    await screen.findByText('Bronze sword');

    const section = screen.getByRole('heading', { level: 3, name: 'Smithing' }).closest('section');
    const head = section.querySelector('.card-head');
    expect(head).not.toBeNull();
    const link = within(head).getByRole('link', {
      name: /The Smithing profit calculator on the RuneScape Wiki/
    });
    expect(link).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/Module:Smithing%20profit%20calculator'
    );
    // Not at the bottom of the body any more.
    expect(
      within(section.querySelector('.card-body')).queryByRole('link', {
        name: /The Smithing profit calculator/
      })
    ).not.toBeInTheDocument();
  });
});