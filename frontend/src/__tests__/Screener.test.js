import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { MarketStatusProvider } from '../components/DataStatus';
import Screener from '../pages/Screener';
import { MockIntersectionObserver } from '../test/intersectionObserverMock';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// A fixed local clock: 19 Dec 2026, 14:05. The chip the page shows through
// MarketStatusProvider ages its figures against the real clock (the page takes
// no `now`), so the tests that render it pin the system time to this moment
// and build their fixtures from it.
const NOW = new Date(2026, 11, 19, 14, 5).getTime();
const ago = (ms) => new Date(NOW - ms).toISOString();

function item(overrides = {}) {
  return {
    id: 4151,
    name: 'Abyssal whip',
    icon: null,
    wiki_url: WIKI_URL,
    price: 1523456,
    volume: 1234567,
    highalch: 72000,
    limit: 4,
    members: true,
    avg7d: 1400000.5,
    avg30d: 1300000,
    deviation7dPct: 8.82,
    deviation30dPct: 17.19,
    alchSpread: -1452274,
    // The route decorates every row with its signals; none flagged here.
    signals: [],
    ...overrides
  };
}

// The labels the route names on every answer, so the Signal filter has its
// choices wherever an answer lands.
const SIGNAL_LABELS = ['surge', 'dump', 'accumulation', 'wide_spread', 'thin', 'alch', 'overpriced'];

const page = (items, overrides = {}) => ({
  data: { items, total: items.length, limit: 200, offset: 0, history_coverage: 12, signal_labels: SIGNAL_LABELS, ...overrides }
});

const summaryOf = (overrides = {}) => ({
  data: { most_active: [], potential_deals: [], refresh: null, backfill: { state: null }, ...overrides }
});

const STATUS = Object.freeze({
  last_snapshot: ago(HOUR),
  last_live_prices: ago(5 * MINUTE),
  last_guide_prices: ago(70 * MINUTE),
  last_refresh_failed: false
});

// The Screener reads the app layout (Ledger: the table arrangement, so its
// rows exist). With `status` it also has the shell's data status to compare
// its own figures with. It renders links into the app (a mover's row opens
// the item page), so it sits in a router.
function renderScreener({ layout = 'ledger', status = null } = {}) {
  localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  const page_ = (
    <MemoryRouter>
      <LayoutProvider>
        <Screener />
      </LayoutProvider>
    </MemoryRouter>
  );
  return status
    ? render(<MarketStatusProvider>{page_}</MarketStatusProvider>)
    : render(page_);
}

const lastScreenerCall = () => api.getScreener.mock.calls[api.getScreener.mock.calls.length - 1][0];
const rows = (container) => [...container.querySelectorAll('tbody tr')];

async function rowsReady(container, count) {
  await waitFor(() => expect(rows(container)).toHaveLength(count));
  return rows(container);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getMarketIndexes.mockResolvedValue({ data: { indexes: [] } });
  api.getMarketSummary.mockResolvedValue(summaryOf());
  api.getScreener.mockResolvedValue(page([item()]));
  api.getItemHistory.mockResolvedValue({ data: { points: [] } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  MockIntersectionObserver.instances.length = 0;
});

describe('Screener page header', () => {
  it('is the direction\'s page header: the title, the attribution, a one-line subtitle, and no action', async () => {
    renderScreener();
    const title = screen.getByRole('heading', { level: 2, name: 'Market Screener' });
    expect(title).toHaveClass('page-title');
    const header = title.closest('.page-header');
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    expect(within(header).getByText(/What is moving, what is trading/)).toHaveClass('page-subtitle');
    expect(within(header).queryByRole('button')).toBeNull();
    expect(within(header).queryByRole('link')).toBeNull();
    // The page's sections sit one level under its title.
    expect(await screen.findByRole('heading', { level: 3, name: 'Most traded' })).toBeInTheDocument();
  });

  it('carries no chip of its own outside the shell', async () => {
    renderScreener();
    await screen.findByText('Abyssal whip');
    expect(document.querySelector('.page-heading .rs-data-status')).toBeNull();
    expect(api.getMarketStatus).not.toHaveBeenCalled();
  });

  it("shows its own chip, naming its figures, when the shell's status is older than they are fresh", async () => {
    // The page's chip reads the clock itself, so it runs against the fixture
    // clock (shouldAdvanceTime keeps waitFor's polling timers running).
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    const { container } = renderScreener({ status: true });
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalled());
    const chip = await waitFor(() => {
      const node = container.querySelector('.page-heading .rs-data-status');
      expect(node).not.toBeNull();
      return node;
    });
    expect(chip).toHaveTextContent(/^Guide pricesLive · updated \d{2}:\d{2}$/);
    // The page's own chip is the one in its header, once; beside it, each
    // stored list ages itself with the same chip (section 6.18).
    expect(container.querySelectorAll('.page-heading .rs-data-status')).toHaveLength(1);
    expect(container.querySelectorAll('.screener-panel-most .rs-data-status, .screener-panel-deals .rs-data-status')).toHaveLength(2);
  });

  it('asks the shell to re-read its status once a fresh query has read the catalogue', async () => {
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    renderScreener({ status: true });
    await screen.findByText('Abyssal whip');
    // The shell's own first read, then the one this page's landing asked for.
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalledTimes(2));
  });
});

describe('Screener results: the shared DataTable with the shared figures', () => {
  it('lists item, price, volume, the averages and both deviations in the table', async () => {
    const { container } = renderScreener();
    const [row] = await rowsReady(container, 1);

    const headers = [...container.querySelectorAll('thead th')].map((th) => th.textContent.replace(/[▼▲↕]/g, '').trim());
    expect(headers).toEqual([
      'Item',
      'Price (gp)',
      'Volume',
      'Avg 7d (gp)',
      '7d deviation',
      '30d deviation',
      'Alch spread (gp)',
      'Signals',
      'Details'
    ]);

    expect(within(row).getByRole('link', { name: 'Abyssal whip' })).toHaveAttribute('href', WIKI_URL);
    // The unit is in each gp column's header; the cell carries the compact figure.
    expect(within(row).getByText('1.52m')).toHaveClass('rs-money');
    expect(within(row).getByText('1.23m')).not.toHaveClass('rs-money');
    expect(within(row).getByText('1.4m')).toHaveClass('rs-money');
    expect(within(row).getByText('-1.45m')).toHaveClass('rs-money');
    // A deviation is a Change: the sign and the percent, in the colour of the sign.
    const week = within(row).getByText('+8.8%');
    expect(week).toHaveClass('rs-change', 'trend-positive');
    expect(within(row).getByText('+17.2%')).toHaveClass('rs-change', 'trend-positive');
  });

  it('shows an unknown figure as an em dash in the muted ink, never 0', async () => {
    api.getScreener.mockResolvedValue(
      page([
        item({
          id: 99,
          name: 'Unpriced relic',
          wiki_url: null,
          price: 0,
          avg7d: null,
          deviation7dPct: null,
          deviation30dPct: -0.04,
          alchSpread: null
        })
      ])
    );
    const { container } = renderScreener();
    const [row] = await rowsReady(container, 1);

    const dashes = within(row).getAllByText('—');
    expect(dashes).toHaveLength(4); // price, avg 7d, 7d deviation, alch spread
    // Each is in the muted ink: a Money unknown, or a Change in the neutral grey.
    for (const dash of dashes) expect(dash.className).toMatch(/rs-figure--unknown|trend-neutral/);
    expect(within(row).queryByText(/^0(?: gp)?$/)).toBeNull(); // an unknown is never written as 0
    // A deviation that rounds flat is 0.0%, a value, in the neutral grey.
    expect(within(row).getByText('0.0%')).toHaveClass('trend-neutral');
  });

  it('says how many items the screen holds, in the table\'s own toolbar', async () => {
    api.getScreener.mockResolvedValue(page([item()], { total: 7312 }));
    renderScreener();
    const count = await screen.findByText('Every tradeable RS3 item — 7,312 items');
    expect(count).toHaveClass('screener-count');
    expect(count).toHaveAttribute('aria-live', 'polite');
    expect(count.closest('.data-table-summary')).not.toBeNull();
    expect(count.closest('.data-table-toolbar')).not.toBeNull();
  });

  it('opens the shared drawer from a row, with the figures in the shared faces', async () => {
    const user = userEvent.setup();
    const { container } = renderScreener();
    const [row] = await rowsReady(container, 1);
    await user.click(row);

    const drawer = await screen.findByRole('dialog', { name: 'Abyssal whip details' });
    expect(within(drawer).getByText('GE price').nextElementSibling).toHaveTextContent(/^1,523,456 gp$/);
    expect(within(drawer).getByText('GE price').nextElementSibling.querySelector('.rs-money')).not.toBeNull();
    expect(within(drawer).getByText('Deviation (7d)').nextElementSibling.querySelector('.rs-change')).toHaveTextContent('+8.8%');
    expect(within(drawer).getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', WIKI_URL);
    expect(within(drawer).getByText('Price history (last 90 days)')).toBeInTheDocument();
    expect(row).toHaveAttribute('aria-current', 'true');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('loads as the shape of the table, and says no count until it has one', async () => {
    api.getScreener.mockReturnValue(new Promise(() => {}));
    const { container } = renderScreener();
    expect(screen.getByLabelText('Loading screener results')).toHaveClass('data-table-skeleton');
    expect(container.querySelector('.screener-count')).toBeNull();
    // Let the other regions settle so none updates after the test.
    await screen.findByText('No market index data yet');
    await screen.findByText('No trading data yet');
  });

  it('offers a Retry on an error, and reads as loading again while the retry is out', async () => {
    const user = userEvent.setup();
    api.getScreener.mockRejectedValueOnce(new Error('wiki did not answer'));
    let resolveRetry;
    api.getScreener.mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve; }));
    renderScreener();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('wiki did not answer');
    expect(screen.queryByRole('table')).toBeNull();

    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(api.getScreener).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Loading screener results')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    resolveRetry(page([item()]));
    expect(await screen.findByRole('link', { name: 'Abyssal whip' })).toBeInTheDocument();
  });

  it('an empty screen with filters teaches the way out, and the way out is its one action', async () => {
    const user = userEvent.setup();
    api.getScreener.mockResolvedValue(page([], { history_coverage: 5 }));
    renderScreener();
    await user.type(screen.getByLabelText('Search items'), 'zzz');
    const empty = (await screen.findByText('No items match these filters')).closest('.empty-state');
    expect(within(empty).getByText(/Loosen the volume or price limits/)).toBeInTheDocument();
    // One way out, where the eye already is: not twice on one screen.
    expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(1);

    await user.click(within(empty).getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getByLabelText('Search items')).toHaveValue(''));
    await waitFor(() => expect(lastScreenerCall()).not.toHaveProperty('search'));
    expect(await screen.findByText('Nothing to screen yet')).toBeInTheDocument();
  });

  it('an empty screen with no filters says the catalogue has not answered, and offers a Retry', async () => {
    const user = userEvent.setup();
    api.getScreener.mockResolvedValue(page([], { history_coverage: 5 }));
    renderScreener();
    expect(await screen.findByText('Nothing to screen yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(api.getScreener).toHaveBeenCalledTimes(2);
  });

  it('sorts on the server from the table header: a click for descending, again for ascending', async () => {
    const { container } = renderScreener();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(lastScreenerCall()).toMatchObject({ sort: 'volume', direction: 'desc', offset: 0 });
    const head = () => within(container.querySelector('thead'));

    fireEvent.click(head().getByRole('button', { name: /^Price \(gp\)/ }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ sort: 'price', direction: 'desc' }));
    // The chips above the table say what the server was asked.
    expect(within(container.querySelector('.sort-status-row')).getByRole('button', { name: /^Price \(gp\)/ })).toBeInTheDocument();

    fireEvent.click(head().getByRole('button', { name: /^Price \(gp\)/ }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ sort: 'price', direction: 'asc' }));
  });

  it('never shows an answer that belongs to an earlier query', async () => {
    let resolveFirst;
    let resolveSecond;
    api.getScreener
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    const user = userEvent.setup();
    const { container } = renderScreener();
    await user.selectOptions(screen.getByLabelText('Members'), 'f2p');
    await waitFor(() => expect(api.getScreener).toHaveBeenCalledTimes(2));

    resolveSecond(page([item({ id: 2, name: 'Rune sword', wiki_url: null })]));
    await rowsReady(container, 1);
    expect(screen.getByText('Rune sword')).toBeInTheDocument();

    resolveFirst(page([item()]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Abyssal whip')).toBeNull();
    expect(rows(container)).toHaveLength(1);
    expect(lastScreenerCall()).toMatchObject({ members: 'f2p' });
  });

  it('appends the next chunk when the end of the table comes into view', async () => {
    const first = Array.from({ length: 200 }, (_, i) => item({ id: i + 1, name: `Item ${i + 1}`, wiki_url: null }));
    const last = Array.from({ length: 50 }, (_, i) => item({ id: 1000 + i, name: `Tail ${i}`, wiki_url: null }));
    let call = 0;
    api.getScreener.mockImplementation(() => {
      call += 1;
      return Promise.resolve(call === 1 ? page(first, { total: 600 }) : page(last, { total: 600, offset: 200 }));
    });
    // The shared table's sentinel reports visible, as it would when a short
    // chunk leaves it inside the scroll port.
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const { container } = renderScreener();
    await rowsReady(container, 200);
    expect(screen.getByText('Every tradeable RS3 item — 600 items')).toHaveClass('screener-count');
    // While more remains, the loaded count is said under the table.
    expect(screen.getByText('Showing 200 of 600 items')).toHaveClass('list-progress');

    act(() => {
      MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]);
    });
    await waitFor(() => expect(rows(container)).toHaveLength(250));
    expect(api.getScreener).toHaveBeenCalledTimes(2);
    expect(lastScreenerCall()).toMatchObject({ offset: 200, sort: 'volume' });
    expect(await screen.findByText('Showing 250 of 600 items')).toHaveClass('list-progress');
  });

  it('opens as a card grid in the Cards layout, the price leading each card', async () => {
    const { container } = renderScreener({ layout: 'cards' });
    await waitFor(() => expect(container.querySelectorAll('.data-table-card')).toHaveLength(1));
    expect(rows(container)).toHaveLength(0);
    const card = container.querySelector('.data-table-card');
    expect(within(card).getByText('Price (gp)')).toBeInTheDocument();
    expect(within(card).getByText('1.52m')).toHaveClass('rs-money');
    expect(within(card).getByText('7d deviation')).toBeInTheDocument();
    expect(within(card).getByText('+8.8%')).toHaveClass('rs-change');
    // The averages and the alch spread stay in the table.
    expect(within(card).queryByText('Avg 7d (gp)')).toBeNull();
    // The receipt closes with the row's signals (section 6.18).
    expect(within(card).getByText('Signals')).toBeInTheDocument();
    expect(within(card).getByText('None')).toHaveClass('rs-signals-none');
  });
});

describe('Screener filters: the shared FormControls at the small size', () => {
  it('are labelled fields on the shared toolbar, every control the small size', async () => {
    renderScreener();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    const toolbar = screen.getByRole('region', { name: 'Filters' });
    expect(toolbar).toHaveClass('panel', 'screener-toolbar');
    expect(toolbar.querySelector('.ds-toolbar')).not.toBeNull();
    for (const label of ['Search items', 'Min volume', 'Max price', 'Members']) {
      expect(screen.getByLabelText(label), label).toHaveClass('ds-sm');
    }
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('send each filter to the API as the server spells it', async () => {
    const user = userEvent.setup();
    renderScreener();
    await screen.findByRole('link', { name: 'Abyssal whip' });

    await user.type(screen.getByLabelText('Min volume'), '500');
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ min_volume: 500 }));

    await user.type(screen.getByLabelText('Max price'), '2.5m');
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ max_price: 2500000 }));

    await user.selectOptions(screen.getByLabelText('Members'), 'f2p');
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ members: 'f2p' }));

    await user.type(screen.getByLabelText('Search items'), 'whip');
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ search: 'whip', min_volume: 500, max_price: 2500000, members: 'f2p', offset: 0 }));
    expect(await screen.findByText('1 item matches the current filters')).toBeInTheDocument();
  });

  it('never send a price that does not parse: only a whole parsed amount ever reaches the API', async () => {
    const user = userEvent.setup();
    renderScreener();
    await screen.findByRole('link', { name: 'Abyssal whip' });

    await user.type(screen.getByLabelText('Max price'), '2.5x');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Enter gp as a number/);
    // The field is still named by its label alone.
    expect(screen.getByLabelText('Max price')).toHaveAccessibleName('Max price');
    await new Promise((resolve) => setTimeout(resolve, 350));
    // Every amount that was sent is one the box parsed in full; the text that
    // cannot be read sends no price filter at all.
    const sent = api.getScreener.mock.calls.map(([params]) => params.max_price).filter((value) => value !== undefined);
    expect(sent.every((value) => Number.isInteger(value) && value > 0)).toBe(true);
    expect(sent).not.toContain(2.5);
    expect(lastScreenerCall()).not.toHaveProperty('max_price');
  });

  it('Clear filters empties every field, the price box included', async () => {
    const user = userEvent.setup();
    renderScreener();
    await screen.findByRole('link', { name: 'Abyssal whip' });

    await user.type(screen.getByLabelText('Max price'), '500k');
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ max_price: 500000 }));
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ search: 'whip' }));

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getByLabelText('Max price')).toHaveValue(''));
    expect(screen.getByLabelText('Search items')).toHaveValue('');
    await waitFor(() => {
      const params = lastScreenerCall();
      expect(params).not.toHaveProperty('search');
      expect(params).not.toHaveProperty('max_price');
      expect(params.members).toBeUndefined();
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull());
  });
});

describe('Screener market pulse: two panels of pills', () => {
  const deals = item({ id: 257, name: 'Clean ranarr', price: 14310, volume: 52281, deviation30dPct: -12.34, avg30d: 16325 });

  it('are panels: Most traded with the volume, Potential deals with the deviation as a Change, each aged by the chip in its head', async () => {
    api.getMarketSummary.mockResolvedValue(
      summaryOf({
        most_active: [item()],
        potential_deals: [deals],
        refresh: new Date(Date.now() - HOUR).toISOString()
      })
    );
    const { container } = renderScreener();
    await screen.findByText('Abyssal whip', { selector: '.pulse-chip-name' });

    const most = screen.getByRole('heading', { name: 'Most traded' }).closest('.panel');
    const dealPanel = screen.getByRole('heading', { name: 'Potential deals' }).closest('.panel');
    expect(most).toHaveClass('panel', 'screener-panel-most');
    expect(dealPanel).toHaveClass('panel', 'screener-panel-deals');

    const mostPill = most.querySelector('.pulse-chip');
    expect(mostPill).toHaveClass('rs-pill');
    expect(within(mostPill).getByRole('link', { name: 'Abyssal whip' })).toHaveAttribute('href', WIKI_URL);
    expect(within(mostPill).getByText('1.23m vol')).toHaveClass('rs-pill-meta');

    const dealPill = dealPanel.querySelector('.pulse-chip');
    expect(within(dealPill).getByText('-12.3%')).toHaveClass('rs-change', 'trend-negative', 'rs-pill-meta');
    expect(dealPill).toHaveAttribute('title', 'Clean ranarr — 14,310 gp (30d avg 16,325 gp)');

    // The span of the stored data is said once per list, as the shared age
    // chip in its head (section 6.18): the chip ages by the last snapshot.
    for (const panel of [most, dealPanel]) {
      const chip = panel.querySelector('.panel-head .rs-data-status');
      expect(chip).toHaveTextContent(/^Live · updated /);
      expect(chip).toHaveAttribute('data-state', 'live');
    }
    // The old caption under the panels is gone: one grammar, not two.
    expect(container.querySelector('.pulse-since')).toBeNull();
    expect(screen.queryByText(/^Data since /)).toBeNull();
  });

  it('load as the shape of a panel of pills, and say so', () => {
    api.getMarketSummary.mockReturnValue(new Promise(() => {}));
    renderScreener();
    for (const label of ['Loading most traded', 'Loading potential deals']) {
      const group = screen.getByLabelText(label);
      expect(group).toHaveClass('pulse-chips');
      expect(group.querySelectorAll('.rs-skeleton-pill')).toHaveLength(5);
    }
    expect(screen.getByText('Loading most traded…')).toHaveClass('rs-visually-hidden');
    // Each chip keeps its place in the head, so the chip lands without a jump.
    const placeholders = document.querySelectorAll('.panel-head .rs-data-status--loading[aria-hidden="true"]');
    expect(placeholders.length).toBeGreaterThanOrEqual(2);
  });

  it('teach what an empty panel is waiting for', async () => {
    renderScreener();
    expect(await screen.findByText('No trading data yet')).toBeInTheDocument();
    expect(screen.getByText(/busiest items appear after the first market snapshot/)).toBeInTheDocument();
    expect(screen.getByText('No deals to show yet')).toBeInTheDocument();
    expect(screen.getByText(/Deviations unlock once history builds up/)).toBeInTheDocument();
    // Nothing has been snapshotted yet: the stored lists say so, never a
    // made-up age.
    expect(screen.getAllByText('No data yet').length).toBeGreaterThanOrEqual(2);
  });

  it('offer a Retry when the summary fails, without touching the table', async () => {
    const user = userEvent.setup();
    api.getMarketSummary.mockRejectedValueOnce(new Error('summary down'));
    renderScreener();
    expect(await screen.findByRole('link', { name: 'Abyssal whip' })).toBeInTheDocument();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('summary down');

    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(api.getMarketSummary).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('heading', { name: 'Most traded' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Screener history notes', () => {
  it('explain the dashes on a fresh install', async () => {
    api.getScreener.mockResolvedValue(page([item()], { history_coverage: 1 }));
    renderScreener();
    const note = await screen.findByText(/Price history builds up while the app runs/);
    expect(note.closest('.rs-note')).not.toHaveAttribute('role');
  });

  it('report a running backfill as a status, with its progress', async () => {
    api.getMarketSummary.mockResolvedValue(
      summaryOf({ backfill: { state: 'running', done: 12, total: 100 } })
    );
    api.getScreener.mockResolvedValue(page([item()], { history_coverage: 1 }));
    renderScreener();
    const note = (await screen.findByText(/Building price history: 12\/100 top items backfilled/)).closest('.rs-note');
    expect(note).toHaveAttribute('role', 'status');
    expect(note.querySelector('.loading-spinner')).not.toBeNull();
  });

  it('say nothing once a couple of days are recorded', async () => {
    renderScreener();
    await screen.findByRole('link', { name: 'Abyssal whip' });
    expect(document.querySelector('.rs-note')).toBeNull();
  });
});

// The regression pin for #796: the sentinel's request for chunk 2 can fail
// like any other (a 502, a dropped connection). That is the list's own
// failure — the rows, the count and the loaded count stay, and the chunk
// gets its own Retry at its own offset — never the page's error, which only
// a failed first chunk is.
describe('Screener loads more: a failed next chunk keeps the loaded rows', () => {
  const first = Array.from({ length: 200 }, (_, i) => item({ id: i + 1, name: `Item ${i + 1}`, wiki_url: null }));
  const tail = Array.from({ length: 50 }, (_, i) => item({ id: 1000 + i, name: `Tail ${i}`, wiki_url: null }));

  it('a failed first chunk is the page error; a failed later chunk keeps the rows and retries that chunk at its offset', async () => {
    const user = userEvent.setup();
    let releaseRetry;
    api.getScreener
      .mockRejectedValueOnce(new Error('wiki did not answer'))
      .mockResolvedValueOnce(page(first, { total: 600 }))
      // The sentinel's chunk: a 502.
      .mockRejectedValueOnce({ response: { status: 502, data: { error: { message: 'Upstream unavailable' } } } })
      // Its Retry hangs until the test releases it.
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseRetry = () => resolve(page(tail, { total: 600, offset: 200 }));
          })
      );
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const { container } = renderScreener();

    // A failed first chunk is still the page's error, with its Retry.
    const pageError = await screen.findByRole('alert');
    expect(pageError).toHaveTextContent('wiki did not answer');
    expect(screen.queryByRole('table')).toBeNull();
    await user.click(within(pageError).getByRole('button', { name: 'Retry' }));
    expect(api.getScreener).toHaveBeenCalledTimes(2);
    expect(lastScreenerCall()).toMatchObject({ offset: 0 });
    await rowsReady(container, 200);
    expect(screen.getByText('Showing 200 of 600 items')).toHaveClass('list-progress');

    // The sentinel asks for chunk 2, and that one request fails.
    act(() => {
      MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]);
    });
    const chunkError = await screen.findByRole('alert');
    // The rows stay: the table is still the table, never the page's error.
    expect(rows(container)).toHaveLength(200);
    expect(chunkError).toHaveTextContent('The rest of this list did not load.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    // The count and the loaded count stay too.
    expect(screen.getByText('Every tradeable RS3 item — 600 items')).toHaveClass('screener-count');
    expect(screen.getByText('Showing 200 of 600 items')).toHaveClass('list-progress');
    // The failure sits where the chunk would have landed — under the rows,
    // inside the table's own scroll frame — as the shared ErrorState: the
    // message, the cause under it as the detail, and the shared small Retry.
    expect(chunkError).toHaveClass('error-state');
    expect(chunkError.closest('.data-table-scroll')).not.toBeNull();
    expect(within(chunkError).getByText('Upstream unavailable')).toHaveClass('error-state-detail');
    expect(within(chunkError).getByRole('button', { name: 'Retry' })).toHaveClass('ds-btn', 'ds-btn--sm');

    // The sentinel is still in view and keeps reporting it: nothing is asked
    // again until Retry — no retry storm.
    const observer = MockIntersectionObserver.instances[0];
    act(() => observer.callback([{ isIntersecting: true }]));
    act(() => observer.callback([{ isIntersecting: true }]));
    expect(api.getScreener).toHaveBeenCalledTimes(3);

    // Retry asks for the same chunk, never from the first: the plate gives
    // way to the loading line and the rows stay while it is out.
    await user.click(within(chunkError).getByRole('button', { name: 'Retry' }));
    expect(api.getScreener).toHaveBeenCalledTimes(4);
    expect(lastScreenerCall()).toMatchObject({ offset: 200, sort: 'volume' });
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
});
