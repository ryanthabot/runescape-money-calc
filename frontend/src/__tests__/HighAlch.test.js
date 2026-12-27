import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { MarketStatusProvider } from '../components/DataStatus';
import HighAlch from '../pages/HighAlch';
import { MockIntersectionObserver } from '../test/intersectionObserverMock';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// A fixed local clock: 19 Dec 2026, 14:05, for the tests that render the
// shell's data status (the page takes no `now`).
const NOW = new Date(2026, 11, 19, 14, 5).getTime();
const ago = (ms) => new Date(NOW - ms).toISOString();

// The route's row shape: profit is already worked out server-side.
function item(overrides = {}) {
  return {
    id: 4151,
    name: 'Abyssal whip',
    icon: null,
    wiki_url: WIKI_URL,
    price: 100,
    highalch: 200,
    runeCost: 10,
    profit: 90,
    profitPct: 90,
    volume: 5,
    limit: 2,
    members: true,
    ...overrides
  };
}

const page = (items, overrides = {}) => ({
  data: {
    items,
    total: items.length,
    natureRunePrice: 10,
    fireRunePrice: 4,
    fireRunes: 0,
    sort: 'profit',
    direction: 'desc',
    limit: 200,
    offset: 0,
    ...overrides
  }
});

const STATUS = Object.freeze({
  last_snapshot: ago(HOUR),
  last_live_prices: ago(5 * MINUTE),
  last_guide_prices: ago(70 * MINUTE),
  last_refresh_failed: false
});

// The page reads the app layout (Ledger: the table arrangement, so its rows
// exist). With `status` it also has the shell's data status to compare its own
// figures with.
function renderHighAlch({ layout = 'ledger', status = null } = {}) {
  localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  const element = (
    <LayoutProvider>
      <HighAlch />
    </LayoutProvider>
  );
  return status ? render(<MarketStatusProvider>{element}</MarketStatusProvider>) : render(element);
}

const lastAlchCall = () => api.getAlch.mock.calls[api.getAlch.mock.calls.length - 1][0];
const rows = (container) => [...container.querySelectorAll('tbody tr')];
const strip = () => screen.getByRole('list', { name: 'Rune prices and cost settings' });
const statTile = (label) => within(strip()).getByText(label).closest('.stat');

async function rowsReady(container, count) {
  await waitFor(() => expect(rows(container)).toHaveLength(count));
  return rows(container);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getAlch.mockResolvedValue(page([item()]));
  api.getItemHistory.mockResolvedValue({ data: { points: [] } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  MockIntersectionObserver.instances.length = 0;
});

describe('High Alch page header', () => {
  it('is the direction\'s page header: the title, the licence line, a one-line subtitle, and no action', async () => {
    renderHighAlch();
    const title = screen.getByRole('heading', { level: 2, name: 'High Alch Calculator' });
    expect(title).toHaveClass('page-title');
    const header = title.closest('.page-header');
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    expect(within(header).getByText('Profit per cast = High Alch value − GE price − rune cost.')).toHaveClass('page-lede');
    expect(within(header).queryByRole('button')).toBeNull();
    expect(within(header).queryByRole('link')).toBeNull();
    expect(await screen.findByRole('link', { name: 'Abyssal whip' })).toBeInTheDocument();
  });

  it('carries no chip of its own outside the shell', async () => {
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(document.querySelector('.page-heading .rs-data-status')).toBeNull();
    expect(api.getMarketStatus).not.toHaveBeenCalled();
  });

  it("shows its own chip, naming its figures, when the shell's status is older than they are fresh", async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    const { container } = renderHighAlch({ status: true });
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalled());
    const chip = await waitFor(() => {
      const node = container.querySelector('.page-heading .rs-data-status');
      expect(node).not.toBeNull();
      return node;
    });
    // The chip names the day when the fetch was not today, and the clock is
    // real: accept either form, but keep the time asserted (PR #667's fix).
    expect(chip).toHaveTextContent(/^Guide pricesLive · updated (\d{2}:\d{2}|\d{1,2} \w{3}, \d{2}:\d{2})$/);
    expect(container.querySelectorAll('.rs-data-status')).toHaveLength(1);
  });
});

describe('High Alch rune strip: the two prices and the one assumption', () => {
  it('is a strip of three Stats: the rune prices as Money, and the fire-rune stepper', async () => {
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });

    const nature = statTile('Nature rune');
    expect(within(nature).getByText('10 gp')).toHaveClass('rs-money');
    expect(within(nature).getByText('One per cast')).toHaveClass('stat-hint');
    const fire = statTile('Fire rune');
    expect(within(fire).getByText('4 gp')).toHaveClass('rs-money');
    expect(within(fire).getByText('Not used: a fire staff supplies it')).toBeInTheDocument();
    const assumption = statTile('Fire runes per cast');
    expect(within(assumption).getByText('0 assumes a fire staff equipped')).toBeInTheDocument();

    // The stepper is three shared controls on one line: the count, named by
    // the tile's label, between a step down and a step up.
    const input = within(assumption).getByLabelText('Fire runes per cast');
    expect(input).toHaveValue(0);
    expect(input).toHaveClass('ds-input', 'ds-sm');
    expect(within(assumption).getByRole('button', { name: 'Decrease fire runes' })).toHaveClass('ds-btn', 'ds-btn--sm');
    expect(within(assumption).getByRole('button', { name: 'Increase fire runes' })).toHaveClass('ds-btn', 'ds-btn--sm');
    expect(input.closest('.stat-value')).not.toBeNull();
  });

  it('steps and types the fire-rune count into the query, never below zero', async () => {
    const user = userEvent.setup();
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(lastAlchCall()).toMatchObject({ fire_runes: 0, offset: 0 });

    const increase = within(strip()).getByRole('button', { name: 'Increase fire runes' });
    await user.click(increase);
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ fire_runes: 1, offset: 0 }));
    await screen.findByText('1 per cast');
    expect(screen.getByText('Adds 4 gp to each cast')).toBeInTheDocument();

    // The strip stays while the list is asked again: the button under the
    // pointer is the same one, and keeps the focus.
    expect(within(strip()).getByRole('button', { name: 'Increase fire runes' })).toBe(increase);
    expect(increase).toHaveFocus();

    const input = within(strip()).getByLabelText('Fire runes per cast');
    // A typed count replaces the one shown (the box is selected first).
    fireEvent.change(input, { target: { value: '3' } });
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ fire_runes: 3 }));

    fireEvent.change(input, { target: { value: '-2' } });
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ fire_runes: 0 }));

    await user.click(within(strip()).getByRole('button', { name: 'Decrease fire runes' }));
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ fire_runes: 0 }));
    expect(within(strip()).getByLabelText('Fire runes per cast')).toHaveValue(0);
  });

  it('says an unknown rune price with its dashes, and every figure that depends on it', async () => {
    api.getAlch.mockResolvedValue(page([item()], { natureRunePrice: null, fireRunePrice: null, fireRunes: 0 }));
    const { container } = renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });

    expect(within(statTile('Nature rune')).getByText('—')).toHaveClass('rs-money', 'rs-figure--unknown');
    expect(within(statTile('Nature rune')).getByText('No Grand Exchange price yet')).toBeInTheDocument();
    expect(within(statTile('Fire rune')).getByText('—')).toHaveClass('rs-figure--unknown');

    // The server works its profit out from a missing price as if the runes
    // were free: that figure is not shown. The cost, the profit and the margin
    // are unknown until the catalogue has the price.
    const [row] = rows(container);
    const dashes = within(row).getAllByText('—');
    expect(dashes).toHaveLength(3); // rune cost, profit, profit %
    for (const dash of dashes) expect(dash.className).toMatch(/rs-figure--unknown|trend-neutral/);
    expect(within(row).getByText('100')).toHaveClass('rs-money'); // the item's own price stands
  });

  it('keeps the rune cost and every profit unknown while a fire rune a cast needs has no price', async () => {
    const user = userEvent.setup();
    // Nature is priced, fire is not; the row carries the server's figures,
    // which it worked out from the missing fire price as if it were free.
    api.getAlch.mockResolvedValue(
      page([item()], { natureRunePrice: 10, fireRunePrice: null, fireRunes: 0 })
    );
    const { container } = renderHighAlch();
    const [row] = await rowsReady(container, 1);

    // No fire rune a cast: the fire price is not needed, so the figures stand.
    expect(within(statTile('Fire rune')).getByText('Not used: a fire staff supplies it')).toBeInTheDocument();
    expect(within(row).getByText('10')).toHaveClass('rs-money'); // rune cost
    expect(within(row).getByText('+90')).toHaveClass('rs-money', 'trend-positive');
    expect(within(row).getByText('+90.0%')).toHaveClass('rs-change', 'trend-positive');

    // One fire rune a cast, and no price for it: the cost, the profit and the
    // margin are unknown, never the figure built on a zero.
    await user.click(within(strip()).getByRole('button', { name: 'Increase fire runes' }));
    await waitFor(() => {
      expect(lastAlchCall()).toMatchObject({ fire_runes: 1 });
      const [charged] = rows(container);
      const dashes = within(charged).getAllByText('—');
      expect(dashes).toHaveLength(3); // rune cost, profit, profit %
      for (const dash of dashes) expect(dash.className).toMatch(/rs-figure--unknown|trend-neutral/);
      expect(within(charged).queryByText('+90')).toBeNull();
    });
    expect(within(statTile('Fire rune')).getByText('1 per cast: price unknown')).toBeInTheDocument();

    // Back to none: the price is not needed again and the figures return.
    await user.click(within(strip()).getByRole('button', { name: 'Decrease fire runes' }));
    await waitFor(() => {
      expect(lastAlchCall()).toMatchObject({ fire_runes: 0 });
      const [free] = rows(container);
      expect(within(free).getByText('+90')).toHaveClass('rs-money', 'trend-positive');
    });
  });

  it('does not fold an unknown fire-rune price into 0 in the assumption tile hint', async () => {
    const user = userEvent.setup();
    api.getAlch.mockResolvedValue(
      page([item()], { natureRunePrice: 10, fireRunePrice: null, fireRunes: 0 })
    );
    const { container } = renderHighAlch();
    await rowsReady(container, 1);
    await user.click(within(strip()).getByRole('button', { name: 'Increase fire runes' }));
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ fire_runes: 1 }));
    expect(within(statTile('Fire runes per cast')).getByText('1 per cast: price unknown')).toBeInTheDocument();
  });

  it('says the rune prices are unknown again when a later answer fails, keeping the strip', async () => {
    const user = userEvent.setup();
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(within(statTile('Nature rune')).getByText('10 gp')).toBeInTheDocument();
    expect(within(statTile('Fire rune')).getByText('4 gp')).toBeInTheDocument();

    api.getAlch.mockRejectedValueOnce(new Error('wiki did not answer'));
    await user.click(within(strip()).getByRole('button', { name: 'Increase fire runes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('wiki did not answer');

    // The strip stays where it was (no skeleton), its prices now unknown.
    expect(screen.queryByRole('status', { name: 'Loading rune prices' })).toBeNull();
    expect(within(statTile('Nature rune')).getByText('—')).toHaveClass('rs-figure--unknown');
    expect(within(statTile('Nature rune')).getByText('No Grand Exchange price yet')).toBeInTheDocument();
    expect(within(statTile('Fire rune')).getByText('—')).toHaveClass('rs-figure--unknown');
  });

  it('loads as the shape of the strip, once, and stays through every later query', async () => {
    let releaseFirst;
    api.getAlch.mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseFirst = () => resolve(page([item()]));
      })
    );
    renderHighAlch();
    expect(screen.getByRole('status', { name: 'Loading rune prices' })).toHaveClass('skeleton-stats');
    expect(screen.queryByRole('button', { name: 'Increase fire runes' })).toBeNull();

    releaseFirst();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(screen.queryByRole('status', { name: 'Loading rune prices' })).toBeNull();
    expect(strip()).toHaveClass('stat-strip');

    // A new query loads the table again, never the strip.
    api.getAlch.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Increase fire runes' }));
    await screen.findByLabelText('Loading high-alch results');
    expect(strip()).toBeInTheDocument();
  });

  it('says the rune prices are unknown, not still loading, once an answer failed', async () => {
    api.getAlch.mockRejectedValueOnce(new Error('wiki did not answer'));
    renderHighAlch();
    expect(await screen.findByRole('alert')).toHaveTextContent('wiki did not answer');
    expect(screen.queryByRole('status', { name: 'Loading rune prices' })).toBeNull();
    expect(within(statTile('Nature rune')).getByText('—')).toHaveClass('rs-figure--unknown');
    expect(screen.getByRole('button', { name: 'Increase fire runes' })).toBeInTheDocument();
  });
});

describe('High Alch results: the shared DataTable with the shared figures', () => {
  it('lists item, the three amounts, the profit and its margin, volume and buy limit', async () => {
    const { container } = renderHighAlch();
    const [row] = await rowsReady(container, 1);

    const headers = [...container.querySelectorAll('thead th')].map((th) => th.textContent.replace(/[▼▲↕]/g, '').trim());
    expect(headers).toEqual([
      'Item',
      'GE Price (gp)',
      'High Alch (gp)',
      'Rune Cost (gp)',
      'Profit (gp)',
      'Profit %',
      'Volume',
      'Buy Limit',
      'Details'
    ]);

    expect(within(row).getByRole('link', { name: 'Abyssal whip' })).toHaveAttribute('href', WIKI_URL);
    // The unit is in each gp column's header; the cell carries the bare figure.
    expect(within(row).getByText('100')).toHaveClass('rs-money');
    expect(within(row).getByText('200')).toHaveClass('rs-money');
    expect(within(row).getByText('10')).toHaveClass('rs-money');
    expect(within(row).queryByText(/ gp$/)).toBeNull();
    // A profit carries its sign in the colour of that sign; the margin is a
    // Change. The profit is the table's emphasis.
    expect(within(row).getByText('+90')).toHaveClass('rs-money', 'trend-positive');
    expect(within(row).getByText('+90').closest('td')).toHaveClass('data-table-emphasis');
    expect(within(row).getByText('+90.0%')).toHaveClass('rs-change', 'trend-positive');
    // Plain counts stay plain numbers.
    expect(within(row).getByText('5')).not.toHaveClass('rs-money');
  });

  it('colours a loss red and a flat profit not at all', async () => {
    api.getAlch.mockResolvedValue(
      page([item({ profit: -30, profitPct: -30 }), item({ id: 2, name: 'Flat item', wiki_url: null, price: 190, profit: 0, profitPct: 0 })])
    );
    const { container } = renderHighAlch();
    const [loss, flat] = await rowsReady(container, 2);
    expect(within(loss).getByText('-30')).toHaveClass('rs-money', 'trend-negative');
    expect(within(loss).getByText('-30.0%')).toHaveClass('rs-change', 'trend-negative');
    expect(within(flat).getByText('0')).toHaveClass('rs-money', 'trend-neutral');
    expect(within(flat).getByText('0.0%')).toHaveClass('rs-change', 'trend-neutral');
  });

  it('shows an item without a Grand Exchange price as dashes for it and for its profit, never 0', async () => {
    api.getAlch.mockResolvedValue(
      page([item({ id: 99, name: 'Unpriced relic', wiki_url: null, price: null, profit: null, profitPct: null, limit: null })])
    );
    const { container } = renderHighAlch();
    const [row] = await rowsReady(container, 1);
    const dashes = within(row).getAllByText('—');
    expect(dashes).toHaveLength(4); // price, profit, profit %, buy limit
    for (const dash of dashes) expect(dash.className).toMatch(/rs-figure--unknown|trend-neutral/);
    expect(within(row).getByText('200')).toHaveClass('rs-money'); // its High Alch value still shows
    expect(within(row).queryByText(/^0$/)).toBeNull();  });

  it('says how many items the screen holds, in the table\'s own toolbar', async () => {
    api.getAlch.mockResolvedValue(page([item()], { total: 3512 }));
    renderHighAlch();
    const count = await screen.findByText('Every item with a High Alch value — 3,512 items');
    expect(count).toHaveAttribute('aria-live', 'polite');
    expect(count.closest('.data-table-summary')).not.toBeNull();
    expect(count.closest('.data-table-toolbar')).not.toBeNull();
  });

  it('opens the shared drawer from a row, with the figures in the shared faces', async () => {
    const user = userEvent.setup();
    const { container } = renderHighAlch();
    const [row] = await rowsReady(container, 1);
    await user.click(row);

    const drawer = await screen.findByRole('dialog', { name: 'Abyssal whip details' });
    // A ledger column shows each figure in full, with its unit.
    expect(within(drawer).getByText('GE price').nextElementSibling).toHaveTextContent(/^100 gp$/);
    expect(within(drawer).getByText('GE price').nextElementSibling.querySelector('.rs-money')).not.toBeNull();
    expect(within(drawer).getByText('Rune cost per cast').nextElementSibling).toHaveTextContent(/^10 gp$/);
    const profit = within(drawer).getByText('Profit per cast').nextElementSibling;
    expect(profit).toHaveTextContent(/^\+90 gp$/);
    expect(profit.querySelector('.rs-money')).toHaveClass('trend-positive');
    expect(within(drawer).getByText('Profit margin').nextElementSibling.querySelector('.rs-change')).toHaveTextContent('+90.0%');
    expect(within(drawer).getByText('Yes')).toBeInTheDocument(); // Members, as the badge above says
    expect(within(drawer).getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', WIKI_URL);
    expect(within(drawer).getByText('Price history (last 90 days)')).toBeInTheDocument();
    expect(row).toHaveAttribute('aria-current', 'true');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('loads as the shape of the table, and says no count until it has one', () => {
    api.getAlch.mockReturnValue(new Promise(() => {}));
    const { container } = renderHighAlch();
    expect(screen.getByLabelText('Loading high-alch results')).toHaveClass('data-table-skeleton');
    expect(container.querySelector('.alch-count')).toBeNull();
  });

  it('offers a Retry on an error, and reads as loading again while the retry is out', async () => {
    const user = userEvent.setup();
    api.getAlch.mockRejectedValueOnce(new Error('wiki did not answer'));
    let resolveRetry;
    api.getAlch.mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve; }));
    renderHighAlch();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('wiki did not answer');
    expect(screen.queryByRole('table')).toBeNull();

    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(api.getAlch).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Loading high-alch results')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    resolveRetry(page([item()]));
    expect(await screen.findByRole('link', { name: 'Abyssal whip' })).toBeInTheDocument();
  });

  it('an empty screen with filters teaches the way out, and the way out is its one action', async () => {
    const user = userEvent.setup();
    api.getAlch.mockResolvedValue(page([]));
    renderHighAlch();
    await user.type(screen.getByLabelText('Search items'), 'zzz');
    const empty = (await screen.findByText('No items match these filters')).closest('.empty-state');
    expect(within(empty).getByText(/Lower the minimum profit or volume/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(1);

    await user.click(within(empty).getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getByLabelText('Search items')).toHaveValue(''));
    await waitFor(() => expect(lastAlchCall()).not.toHaveProperty('search'));
    expect(await screen.findByText('Nothing to alchemise yet')).toBeInTheDocument();
  });

  it('an empty screen with no filters says the catalogue has not answered, and offers a Retry', async () => {
    const user = userEvent.setup();
    api.getAlch.mockResolvedValue(page([]));
    renderHighAlch();
    expect(await screen.findByText('Nothing to alchemise yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(api.getAlch).toHaveBeenCalledTimes(2);
  });

  it('sorts on the server from the table header, stacking keys as the server spells them', async () => {
    const { container } = renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(lastAlchCall()).toMatchObject({ sort: 'profit', offset: 0 });
    const head = () => within(container.querySelector('thead'));

    fireEvent.click(head().getByRole('button', { name: /^Volume/ }));
    // A new key joins the stack ahead of the page's own (profit desc).
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ sort: 'volume,profit' }));
    expect(within(container.querySelector('.sort-status-row')).getByRole('button', { name: /^Volume/ })).toBeInTheDocument();

    // A second click flips the direction; a third column joins the stack.
    fireEvent.click(head().getByRole('button', { name: /^Volume/ }));
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ sort: '-volume,profit' }));
    fireEvent.click(head().getByRole('button', { name: /^GE Price \(gp\)/ }));
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ sort: 'price,-volume,profit' }));
    expect(lastAlchCall().offset).toBe(0);
  });

  it('never shows an answer that belongs to an earlier query', async () => {
    let resolveFirst;
    let resolveSecond;
    api.getAlch
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    const user = userEvent.setup();
    const { container } = renderHighAlch();
    await user.selectOptions(screen.getByLabelText('Members'), 'f2p');
    await waitFor(() => expect(api.getAlch).toHaveBeenCalledTimes(2));

    resolveSecond(page([item({ id: 2, name: 'Rune sword', wiki_url: null })]));
    await rowsReady(container, 1);
    expect(screen.getByText('Rune sword')).toBeInTheDocument();

    resolveFirst(page([item()]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Abyssal whip')).toBeNull();
    expect(rows(container)).toHaveLength(1);
    expect(lastAlchCall()).toMatchObject({ members: 'f2p' });
  });

  it('appends the next chunk when the end of the table comes into view', async () => {
    const first = Array.from({ length: 200 }, (_, i) => item({ id: i + 1, name: `Item ${i + 1}`, wiki_url: null }));
    const last = Array.from({ length: 50 }, (_, i) => item({ id: 1000 + i, name: `Tail ${i}`, wiki_url: null }));
    let call = 0;
    api.getAlch.mockImplementation(() => {
      call += 1;
      return Promise.resolve(call === 1 ? page(first, { total: 600 }) : page(last, { total: 600, offset: 200 }));
    });
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const { container } = renderHighAlch();
    await rowsReady(container, 200);
    expect(screen.getByText('Every item with a High Alch value — 600 items')).toHaveClass('alch-count');
    // While more remains, the loaded count is said under the table.
    expect(screen.getByText('Showing 200 of 600 items')).toHaveClass('list-progress');

    act(() => {
      MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]);
    });
    await waitFor(() => expect(rows(container)).toHaveLength(250));
    expect(api.getAlch).toHaveBeenCalledTimes(2);
    expect(lastAlchCall()).toMatchObject({ offset: 200, sort: 'profit' });
    expect(await screen.findByText('Showing 250 of 600 items')).toHaveClass('list-progress');
  });

  it('says how far the list has loaded only while more remains', async () => {
    api.getAlch.mockResolvedValue(page([item()], { total: 2 }));
    const partial = renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(screen.getByText('Showing 1 of 2 items')).toBeInTheDocument();
    partial.unmount();

    api.getAlch.mockResolvedValue(page([item()]));
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(screen.queryByText(/^Showing /)).not.toBeInTheDocument();
  });

  it('opens as a card grid in the Cards layout, the profit leading each card', async () => {
    const { container } = renderHighAlch({ layout: 'cards' });
    await waitFor(() => expect(container.querySelectorAll('.data-table-card')).toHaveLength(1));
    expect(rows(container)).toHaveLength(0);
    const card = container.querySelector('.data-table-card');
    expect(within(card).getByText('Profit (gp)')).toBeInTheDocument();
    expect(within(card).getByText('+90')).toHaveClass('rs-money');
    expect(within(card).getByText('+90.0%')).toHaveClass('rs-change');
    expect(within(card).getByText('GE Price (gp)')).toBeInTheDocument();
    // The rune cost is the same on every row: the strip says it, not the card.
    expect(within(card).queryByText('Rune Cost (gp)')).toBeNull();
  });
});

describe('High Alch filters: the shared FormControls at the small size', () => {
  it('are labelled fields on the shared toolbar, every control the small size', async () => {
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    const toolbar = screen.getByRole('region', { name: 'Filters' });
    expect(toolbar).toHaveClass('panel');
    expect(toolbar.querySelector('.ds-toolbar')).not.toBeNull();
    for (const label of ['Search items', 'Min profit (gp)', 'Min volume', 'Members']) {
      expect(screen.getByLabelText(label), label).toHaveClass('ds-sm');
    }
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('send each filter to the API as the server spells it', async () => {
    const user = userEvent.setup();
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });

    await user.type(screen.getByLabelText('Min volume'), '500');
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ min_volume: 500 }));

    // Short money reads; a negative floor is allowed.
    await user.type(screen.getByLabelText('Min profit (gp)'), '2.5m');
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ min_profit: 2500000 }));

    await user.selectOptions(screen.getByLabelText('Members'), 'f2p');
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ members: 'f2p' }));

    await user.type(screen.getByLabelText('Search items'), 'whip');
    await waitFor(() =>
      expect(lastAlchCall()).toMatchObject({
        search: 'whip',
        min_volume: 500,
        min_profit: 2500000,
        members: 'f2p',
        offset: 0
      })
    );
    expect(await screen.findByText('1 item matches the current filters')).toHaveClass('alch-count');
  });

  it('never send a price that does not parse: only a whole parsed amount ever reaches the API', async () => {
    const user = userEvent.setup();
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });

    await user.type(screen.getByLabelText('Min profit (gp)'), '2.5x');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Enter gp as a number/);
    expect(screen.getByLabelText('Min profit (gp)')).toHaveAccessibleName('Min profit (gp)');
    await new Promise((resolve) => setTimeout(resolve, 350));
    const sent = api.getAlch.mock.calls.map(([params]) => params.min_profit).filter((value) => value !== undefined);
    expect(sent.every((value) => Number.isInteger(value))).toBe(true);
    expect(sent).not.toContain(2.5);
    expect(lastAlchCall()).not.toHaveProperty('min_profit');
  });

  it('Clear filters empties every field, the price box included', async () => {
    const user = userEvent.setup();
    renderHighAlch();
    await screen.findByRole('link', { name: 'Abyssal whip' });

    await user.type(screen.getByLabelText('Min profit (gp)'), '500k');
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ min_profit: 500000 }));
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await waitFor(() => expect(lastAlchCall()).toMatchObject({ search: 'whip' }));

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getByLabelText('Min profit (gp)')).toHaveValue(''));
    expect(screen.getByLabelText('Search items')).toHaveValue('');
    await waitFor(() => {
      const params = lastAlchCall();
      expect(params).not.toHaveProperty('search');
      expect(params).not.toHaveProperty('min_profit');
      expect(params.members).toBeUndefined();
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull());
  });
});

// The regression pin for a failed next chunk (#698): the sentinel's request
// for chunk 2 can fail like any other (a 502, a dropped connection). That is
// the list's own failure — the rows, the count and the loaded count stay, and
// the chunk gets its own Retry at its own offset — never the page's error,
// which only a failed first chunk is.
describe('High Alch loads more: a failed next chunk keeps the loaded rows', () => {
  const first = Array.from({ length: 200 }, (_, i) => item({ id: i + 1, name: `Item ${i + 1}`, wiki_url: null }));
  const tail = Array.from({ length: 50 }, (_, i) => item({ id: 1000 + i, name: `Tail ${i}`, wiki_url: null }));

  it('a failed first chunk is the page error; a failed later chunk keeps the rows and retries that chunk at its offset', async () => {
    const user = userEvent.setup();
    let releaseRetry;
    api.getAlch
      .mockRejectedValueOnce(new Error('wiki did not answer'))
      .mockResolvedValueOnce(page(first, { total: 600 }))
      // The sentinel's chunk: a 502.
      .mockRejectedValueOnce({ response: { status: 502, data: { error: { message: 'Upstream unavailable' } } } })
      // Its Retry hangs until the test releases it.
      .mockImplementationOnce(
        () => new Promise((resolve) => {
          releaseRetry = () => resolve(page(tail, { total: 600, offset: 200 }));
        })
      );
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const { container } = renderHighAlch();

    // A failed first chunk is still the page's error, with its Retry.
    const pageError = await screen.findByRole('alert');
    expect(pageError).toHaveTextContent('wiki did not answer');
    expect(screen.queryByRole('table')).toBeNull();
    await user.click(within(pageError).getByRole('button', { name: 'Retry' }));
    expect(api.getAlch).toHaveBeenCalledTimes(2);
    expect(lastAlchCall()).toMatchObject({ offset: 0 });
    await rowsReady(container, 200);
    expect(screen.getByText('Showing 200 of 600 items')).toHaveClass('list-progress');

    // The sentinel asks for chunk 2, and that one request fails.
    act(() => {
      MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]);
    });
    const chunkError = await screen.findByRole('alert');
    expect(chunkError).toHaveTextContent('Upstream unavailable');
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    // The rows, the count and the loaded count stay: the table is still the table.
    expect(rows(container)).toHaveLength(200);
    expect(screen.getByText('Every item with a High Alch value — 600 items')).toHaveClass('alch-count');
    expect(screen.getByText('Showing 200 of 600 items')).toHaveClass('list-progress');
    // The failure sits where the chunk would have landed — under the rows,
    // inside the table's own scroll frame — as the shared ErrorState with the
    // shared small Retry.
    expect(chunkError).toHaveClass('error-state');
    expect(chunkError.closest('.data-table-scroll')).not.toBeNull();
    expect(within(chunkError).getByRole('button', { name: 'Retry' })).toHaveClass('ds-btn', 'ds-btn--sm');

    // The sentinel is still in view and keeps reporting it: nothing is asked
    // again until Retry — no retry storm.
    const observer = MockIntersectionObserver.instances[0];
    act(() => observer.callback([{ isIntersecting: true }]));
    act(() => observer.callback([{ isIntersecting: true }]));
    expect(api.getAlch).toHaveBeenCalledTimes(3);

    // Retry asks for the same chunk, never from the first: the plate gives
    // way to the loading line and the rows stay while it is out.
    await user.click(within(chunkError).getByRole('button', { name: 'Retry' }));
    expect(api.getAlch).toHaveBeenCalledTimes(4);
    expect(lastAlchCall()).toMatchObject({ offset: 200, sort: 'profit' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Loading more');
    expect(rows(container)).toHaveLength(200);
    expect(screen.getByText('Showing 200 of 600 items')).toHaveClass('list-progress');

    // A success appends its rows and clears the failure.
    releaseRetry();
    await rowsReady(container, 250);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Showing 250 of 600 items')).toHaveClass('list-progress');
  });

  // #808: the failed next chunk names no price, but the last answer that did
  // still stands. Clearing the rune strip turned runeCostKnown false under the
  // kept rows: their rune cost, profit and margin, the strip's tiles and the
  // drawer all read as unknown even though the rows were priced.
  it('a failed later chunk keeps the rune strip and every kept row\'s figures', async () => {
    const user = userEvent.setup();
    api.getAlch
      .mockResolvedValueOnce(page(first, { total: 600 }))
      .mockRejectedValueOnce({ response: { status: 502, data: { error: { message: 'Upstream unavailable' } } } })
      .mockResolvedValueOnce(page(tail, { total: 600, offset: 200 }));
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const { container } = renderHighAlch();
    await rowsReady(container, 200);
    expect(within(statTile('Nature rune')).getByText('10 gp')).toBeInTheDocument();
    expect(within(statTile('Fire rune')).getByText('4 gp')).toBeInTheDocument();
    const [row] = rows(container);
    expect(within(row).getByText('10')).toHaveClass('rs-money'); // rune cost
    expect(within(row).getByText('+90')).toHaveClass('rs-money', 'trend-positive');

    act(() => {
      MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]);
    });
    const chunkError = await screen.findByRole('alert');
    expect(chunkError).toHaveTextContent('Upstream unavailable');
    expect(rows(container)).toHaveLength(200);

    expect(within(statTile('Nature rune')).getByText('10 gp')).toBeInTheDocument();
    expect(within(statTile('Fire rune')).getByText('4 gp')).toBeInTheDocument();
    const [kept] = rows(container);
    expect(within(kept).getByText('10')).toHaveClass('rs-money');
    expect(within(kept).getByText('+90')).toHaveClass('rs-money', 'trend-positive');
    expect(within(kept).getByText('+90.0%')).toHaveClass('rs-change', 'trend-positive');

    // The chunk's Retry does not start from blank runes either: it succeeds
    // and the rows extend, the strip still priced.
    await user.click(within(chunkError).getByRole('button', { name: 'Retry' }));
    await rowsReady(container, 250);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(within(statTile('Nature rune')).getByText('10 gp')).toBeInTheDocument();
  });
});
