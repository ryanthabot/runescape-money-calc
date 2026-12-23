import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Calculators from '../pages/Calculators';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const SMITHING_RESULT = {
  metal: 'bronze',
  bar_name: 'Bronze bar',
  bar_price: 100,
  kind: 'guide price (daily)',
  fetched_at: new Date().toISOString(),
  age_seconds: 0,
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
      profit_per_item: 300,
      profit_per_xp: 10,
      high_alch_value: 60,
      high_alch_kind: 'wiki-stated',
      high_alch_profit: -240
    }
  ],
  ranked_by: 'profit_per_xp',
  not_covered: ['Smelting from ore is not covered.'],
  wiki: { page: 'Module:Smithing profit calculator', url: 'https://runescape.wiki/w/Module:Smithing_profit_calculator', accessed: '2026-12-20' }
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
    expect(screen.getByText(/Smelting from ore/)).toBeInTheDocument();
  });

  it('labels its figures with their kind and age', async () => {
    renderPage();
    await screen.findByText('Bronze sword');
    // The catalogue snapshot's own kind and age, then the rows' profit kind.
    expect(screen.getByText(/guide price \(daily\) · just now/)).toBeInTheDocument();
    expect(screen.getByText(/profit figures: live-computed/)).toBeInTheDocument();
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
    expect(screen.queryByRole('table', { name: /profit per XP/ })).not.toBeInTheDocument();
  });

  it('makes no ranking claim when the answer carries no ranked_by', async () => {
    api.getSmithingCalc.mockResolvedValue({ data: { ...SMITHING_RESULT, ranked_by: undefined } });
    renderPage();
    await screen.findByText('Bronze sword');
    expect(screen.getByRole('table', { name: 'Smithing profit' })).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: /ranked/ })).not.toBeInTheDocument();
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
    // loss red; today both render unsigned and uncoloured.
    const perItem = within(row).getByText('+300 gp');
    expect(perItem).toHaveClass('gp-figure');
    expect(perItem.closest('td')).toHaveClass('trend-positive');

    const perXp = within(row).getByText('+10 gp');
    expect(perXp.closest('td')).toHaveClass('trend-positive');

    const haProfit = within(row).getByText('-240 gp');
    expect(haProfit).toHaveClass('gp-figure');
    expect(haProfit.closest('td')).toHaveClass('trend-negative');
  });

  // The head link's placement is arrangement CSS: each layout file styles the
  // Section head under its own html[data-layout] selector (DataTable.test.js
  // pins the convention), so the case runs per layout. A regression that
  // breaks the link only under Ledger or Panels — pushed out of the head,
  // wrapped under the controls — must fail here, not hide behind the
  // default's pass. jsdom has no layout, so what each case proves is the
  // DOM: the link inside that layout's head, named and hrefed, and not in
  // the body.
  it.each([
    ['the default (Cards)', null, '.card-head', '.card-body'],
    ['the Ledger layout', 'ledger', '.section-ledger-head', '.section-body'],
    ['the Panels layout', 'panels', '.panel-head', '.panel-body']
  ])('puts its wiki page in the Section head under %s', async (_name, layout, headSelector, bodySelector) => {
    if (layout) localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    renderPage();
    await screen.findByText('Bronze sword');
    // The provider applies the layout to <html> once the arrangement CSS is
    // in (Cards is eager; the others load on choice) — the attribute the
    // layout files key on.
    await waitFor(() =>
      expect(document.documentElement).toHaveAttribute(
        'data-layout',
        layout ?? 'cards'
      )
    );

    const section = screen.getByRole('heading', { level: 3, name: 'Smithing' }).closest('section');
    const head = section.querySelector(headSelector);
    expect(head).not.toBeNull();
    const link = within(head).getByRole('link', {
      name: /The Smithing profit calculator on the RuneScape Wiki/
    });
    expect(link).toHaveAttribute('href', 'https://runescape.wiki/w/Module:Smithing_profit_calculator');
    // Not at the bottom of the body, under any layout.
    const body = section.querySelector(bodySelector);
    expect(body).not.toBeNull();
    expect(
      within(body).queryByRole('link', {
        name: /The Smithing profit calculator/
      })
    ).not.toBeInTheDocument();
  });
});