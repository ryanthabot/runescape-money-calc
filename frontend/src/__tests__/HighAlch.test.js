import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import HighAlch from '../pages/HighAlch';

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';

const WHIP = {
  id: 4151,
  name: 'Abyssal whip',
  icon: null,
  wiki_url: WIKI_URL,
  price: 142350,
  highalch: 200,
  runeCost: 180,
  profit: 90,
  profitPct: 0.06,
  volume: 5,
  limit: 2,
  members: true
};

const RUNE = {
  ...WHIP,
  id: 562,
  name: 'Nature rune',
  wiki_url: 'https://runescape.wiki/w/Nature_rune',
  price: 180,
  highalch: 230,
  profit: 50,
  profitPct: 27.8,
  volume: 120000,
  limit: 12000,
  members: false
};

// A stub the test drives by hand: DataTable observes its own sentinel with a
// real IntersectionObserver in the browser; here the test fires the callback.
class MockIntersectionObserver {
  static instances = [];

  constructor(callback) {
    this.callback = callback;
    this.observed = [];
    this.disconnect = vi.fn();
    MockIntersectionObserver.instances.push(this);
  }

  observe(target) {
    this.observed.push(target);
  }
}

// The page reads the app layout (the shared DataTable's arrangement), so it
// renders inside the provider. Ledger opens on the table; Cards (the app's
// default) on the card grid.
function renderPage(layout = 'ledger') {
  localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  return render(
    <LayoutProvider>
      <HighAlch />
    </LayoutProvider>
  );
}

const alchData = (items, extra = {}) => ({
  data: { items, total: extra.total ?? items.length, natureRunePrice: 180, fireRunePrice: 5 }
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getAlch.mockResolvedValue(alchData([RUNE, WHIP]));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('High Alch on the shared DataTable', () => {
  it('renders the shared table with the rune strip and a plain Rune Cost column', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');

    const table = screen.getByRole('table', { name: 'High-alch results' });
    // Rune Cost is identical on every row: a plain columnheader, no sort button.
    const runeCostHeader = within(table).getByRole('columnheader', { name: 'Rune Cost' });
    expect(within(runeCostHeader).queryByRole('button')).not.toBeInTheDocument();

    // The row keeps its cells outside the name link, and the strip prices the
    // cast model from the response.
    const row = screen.getByText('Abyssal whip').closest('tr');
    expect(within(row).getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText('Nature rune', { selector: '.rune-label' })).toBeInTheDocument();
    expect(screen.getByText('Fire rune', { selector: '.rune-label' })).toBeInTheDocument();
    expect(screen.getByText('0 assumes a fire staff equipped')).toBeInTheDocument();
  });

  it('re-queries the server from the first chunk on every sort change', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');
    expect(api.getAlch).toHaveBeenLastCalledWith({
      limit: 200,
      offset: 0,
      fire_runes: 0,
      sort: 'profit'
    });

    // The header button, scoped to the table: the toolbar chips repeat it.
    // Keys stack: the clicked column leads, the previous keys break ties.
    const gePriceHeader = () =>
      within(screen.getByRole('table')).getByRole('button', { name: /^GE Price/ });
    await userEvent.click(gePriceHeader());
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith({
        limit: 200,
        offset: 0,
        fire_runes: 0,
        sort: 'price,profit'
      })
    );

    // A second click flips the direction into the endpoint's '-'=asc form.
    await userEvent.click(gePriceHeader());
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith({
        limit: 200,
        offset: 0,
        fire_runes: 0,
        sort: '-price,profit'
      })
    );

    // A third key joins the stack: volume primary, price then profit behind it.
    const volumeHeader = () =>
      within(screen.getByRole('table')).getByRole('button', { name: /^Volume/ });
    await userEvent.click(volumeHeader());
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith({
        limit: 200,
        offset: 0,
        fire_runes: 0,
        sort: 'volume,-price,profit'
      })
    );
  });

  it('restarts from the first chunk when a filter changes', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');

    // Search is debounced by 300ms into the fetch-effective value.
    await userEvent.type(screen.getByRole('textbox', { name: 'Search items' }), 'whip');
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: 'whip', offset: 0 })
      )
    );

    await userEvent.type(screen.getByLabelText('Min profit (gp)'), '500');
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith(
        expect.objectContaining({ min_profit: 500, offset: 0 })
      )
    );

    await userEvent.type(screen.getByLabelText('Min volume'), '100');
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith(
        expect.objectContaining({ min_volume: 100, offset: 0 })
      )
    );

    await userEvent.selectOptions(screen.getByLabelText('Members'), 'Free-to-play');
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith(
        expect.objectContaining({ members: 'f2p', offset: 0 })
      )
    );

    await userEvent.click(screen.getByRole('button', { name: 'Increase fire runes' }));
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith(
        expect.objectContaining({ fire_runes: 1, offset: 0 })
      )
    );
  });

  it('appends the next chunk through onEndReached, and never past the total', async () => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    MockIntersectionObserver.instances = [];
    let resolveAppend;
    api.getAlch
      .mockResolvedValueOnce(alchData([RUNE, WHIP], { total: 3 }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAppend = () => resolve(alchData([{ ...RUNE, id: 554, name: 'Fire rune' }]));
          })
      );
    renderPage();
    await screen.findByText('Abyssal whip');

    // The mount's debounced search tick (300ms) must pass before the sentinel
    // work: it re-issues offset 0 and would otherwise race the append below.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    // DataTable owns the sentinel; the observer watches it from the first chunk.
    expect(MockIntersectionObserver.instances).toHaveLength(1);

    // The sentinel scrolling into view asks for exactly one more chunk.
    const observer = MockIntersectionObserver.instances[0];
    observer.callback([{ isIntersecting: true }]);
    await waitFor(() =>
      expect(api.getAlch).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 2 }))
    );

    // While the append is in flight, further triggers queue nothing.
    observer.callback([{ isIntersecting: true }]);
    observer.callback([{ isIntersecting: true }]);
    await waitFor(() => expect(api.getAlch).toHaveBeenCalledTimes(2));

    resolveAppend();
    // The appended row proves the chunk landed (the rune strip's label shares
    // its text, so the lookup is scoped to the table).
    await waitFor(() =>
      expect(within(screen.getByRole('table')).getByText('Fire rune')).toBeInTheDocument()
    );

    // The list is complete (3 of 3): the sentinel has nothing left to ask.
    observer.callback([{ isIntersecting: true }]);
    observer.callback([{ isIntersecting: false }, { isIntersecting: true }]);
    expect(within(screen.getByRole('table')).getByText('Fire rune')).toBeInTheDocument();
    expect(api.getAlch).toHaveBeenCalledTimes(2);
  });

  it('shows a failed load as an error with a Retry, never "no matches"', async () => {
    api.getAlch.mockRejectedValueOnce({
      response: { status: 502, data: { error: { message: 'Upstream unavailable' } } }
    });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Upstream unavailable');
    expect(screen.queryByText('No items match these filters')).not.toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();

    api.getAlch.mockResolvedValue(alchData([WHIP]));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Abyssal whip');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says it is loading instead of counting zero items', () => {
    api.getAlch.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole('status', { name: 'Loading high-alch results' })).toBeInTheDocument();
    expect(screen.getByText('Loading high-alch results…')).toBeInTheDocument();
    expect(screen.queryByText(/0 items/)).not.toBeInTheDocument();
  });

  it('shows no matches as an empty state with nothing left to sort', async () => {
    api.getAlch.mockResolvedValue(alchData([]));
    renderPage();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Search items' }), 'zzz');
    await screen.findByText('No items match these filters');
    expect(await screen.findByText('0 items match the current filters')).toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Cards' })).not.toBeInTheDocument();
  });

  it('opens on the layout: Cards a card grid, Ledger a table; the switch flips it', async () => {
    const cards = renderPage('cards');
    expect(await screen.findAllByRole('article')).toHaveLength(2);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    let view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Cards' })).toBeChecked();

    // The card leads with the profit figure, labelled, then lists the rest.
    const card = screen.getAllByRole('article')[1];
    expect(within(card).getByRole('heading', { level: 3, name: 'Abyssal whip' })).toBeInTheDocument();
    expect(within(card).getByText('Profit')).toBeInTheDocument();
    expect(within(card).getByText('+90 gp')).toBeInTheDocument();
    expect(within(card).getByText('GE Price')).toBeInTheDocument();

    await userEvent.click(within(view).getByRole('radio', { name: 'Table' }));
    screen.getByRole('table');
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    cards.unmount();

    renderPage('ledger');
    await screen.findByText('Abyssal whip');
    view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Table' })).toBeChecked();
  });

  it('opens the detail drawer from the row details button and closes it with Escape', async () => {
    renderPage();
    const row = (await screen.findByText('Abyssal whip')).closest('tr');
    await userEvent.click(within(row).getByRole('button', { name: 'View details' }));

    const drawer = screen.getByRole('dialog', { name: 'Abyssal whip details' });
    expect(within(drawer).getByText('High Alch value')).toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: 'View on wiki' })).toHaveAttribute(
      'href',
      WIKI_URL
    );

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('the High Alch conversion holds', () => {
  const pageSource = readFileSync(join(__dirname, '..', 'pages', 'HighAlch.js'), 'utf8');
  const cssSource = readFileSync(join(__dirname, '..', 'styles', 'HighAlch.css'), 'utf8');

  it('the page renders no bespoke table, sort controls or scroll wiring', () => {
    expect(pageSource).toContain('<DataTable');
    expect(pageSource).not.toMatch(/market-table|SortableTh|SortChips|scroll-sentinel|IntersectionObserver/);
  });

  it('HighAlch.css owns none of the styles the shared table brings', () => {
    for (const selector of [
      '.market-table',
      '.table-scroll',
      '.th-sortable',
      '.th-sort-button',
      '.sort-badge',
      '.sort-status',
      '.sort-chip',
      '.sort-reset',
      '.sort-hint',
      '.profit-cell'
    ]) {
      expect(cssSource, selector).not.toContain(selector);
    }
  });
});
