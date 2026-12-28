import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import Screener from '../pages/Screener';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

// The Screener's market layers (docs/design/direction.md, section 6.18): the
// three lists the summary serves — the guide price movers, the live trade
// movers and the volume anomalies — the 100 most traded the summary ranks on
// the app's own stored history (section 6.24), every row's signals, and the
// Signal filter that asks the server for them. If any of them leave the page
// again, this suite fails.

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const SIGNAL_LABELS = ['surge', 'dump', 'accumulation', 'wide_spread', 'thin', 'alch', 'overpriced'];
const SIGNAL_NAMES = ['Surge', 'Dump', 'Accumulation', 'Wide spread', 'Thin', 'Alch', 'Overpriced'];

// One signal as services/marketSignals.js shapes it.
const signal = (label, figure, { kind = 'stored-history', age = '2026-12-19' } = {}) => ({
  label,
  kind,
  age,
  figure
});
const SURGE = signal('surge', { name: 'deviation7dPct', value: 21.49, threshold: 10 });
const OVERPRICED = signal('overpriced', { name: 'priceVsMedian90Pct', value: 24.04, threshold: 20 });
const DUMP = signal('dump', { name: 'deviation7dPct', value: -35.71, threshold: 10 });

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
    signals: [],
    ...overrides
  };
}

const ROWS = [
  item({ id: 53, name: 'Headless shaft', wiki_url: null, volume: 13892226, signals: [DUMP] }),
  item({ id: 40, name: 'Iron arrowheads', wiki_url: null, volume: 489065, signals: [SURGE, OVERPRICED] }),
  item({ id: 4151, name: 'Abyssal whip', volume: 1234, signals: [SURGE] }),
  item({ id: 52, name: 'Shaft', wiki_url: null, volume: 0 })
];

const page = (items, overrides = {}) => ({
  data: { items, total: items.length, limit: 200, offset: 0, history_coverage: 6, signal_labels: SIGNAL_LABELS, ...overrides }
});

// The route answers its filters: a signal= filter with the rows that carry
// any of its labels, a search with the rows whose name contains it.
const screenerAnswering = () =>
  api.getScreener.mockImplementation((params) => {
    const wanted = params.signal ? params.signal.split(',') : [];
    const term = params.search ? params.search.toLowerCase() : null;
    const items = ROWS.filter((row) => {
      if (wanted.length > 0 && !row.signals.some((entry) => wanted.includes(entry.label))) return false;
      if (term && !row.name.toLowerCase().includes(term)) return false;
      return true;
    });
    return Promise.resolve(page(items));
  });

// --- The summary's lists, in the route's own shapes --------------------------------

const figure = (value, kind, at, ageSeconds) => ({ value, kind, age: { at, age_seconds: ageSeconds } });

function guideMover(id, name, first, last, pct, days = 6) {
  return {
    id,
    name,
    icon: null,
    wiki_url: null,
    change_pct: figure(pct, 'derived: (last - first) / first', '2026-12-19', 50000),
    direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat',
    window: { days, from_day: '2026-12-14', to_day: '2026-12-19' },
    first: figure(first, 'guide price (daily, stored)', '2026-12-14', 500000),
    last: figure(last, 'guide price (daily, stored)', '2026-12-19', 50000)
  };
}

function liveMover(id, name, avg5, avg1h, pct, liveMinutesAgo = 4) {
  return {
    id,
    name,
    icon: null,
    wiki_url: null,
    change_pct: figure(pct, 'derived: (5m mid - 1h mid) / 1h mid', ago(liveMinutesAgo * MINUTE), liveMinutesAgo * 60),
    direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat',
    avg_5m: figure(avg5, 'live reported average (5m, buy/sell mid)', ago(liveMinutesAgo * MINUTE), liveMinutesAgo * 60),
    avg_1h: figure(avg1h, 'live reported average (1h, buy/sell mid)', ago((liveMinutesAgo + 60) * MINUTE), (liveMinutesAgo + 60) * 60)
  };
}

function anomaly(id, name, live, daily, liveMinutesAgo = 5) {
  const hourly = Math.round((daily / 24) * 100) / 100;
  return {
    id,
    name,
    icon: null,
    wiki_url: null,
    live_volume_1h: figure(live, 'live reported volume (1h, buy+sell)', ago(liveMinutesAgo * MINUTE), liveMinutesAgo * 60),
    stored_avg_daily_volume: figure(daily, 'stored daily volume average', '2026-12-19', 50000),
    stored_avg_hourly_volume: figure(hourly, 'stored daily average / 24', '2026-12-19', 50000),
    ratio: figure(live / hourly, 'live 1h volume / stored hourly equivalent', ago(liveMinutesAgo * MINUTE), liveMinutesAgo * 60),
    threshold: 2,
    window: { days: 6, from_day: '2026-12-14', to_day: '2026-12-19' }
  };
}

const GUIDE = [
  guideMover(53, 'Headless shaft', 100, 60, -40),
  guideMover(40, 'Iron arrowheads', 6, 8, 33.33),
  guideMover(4151, 'Abyssal whip', 1200000, 1523456, 26.95),
  guideMover(11698, 'Saradomin godsword', 100000, 85000, -15, 5),
  guideMover(884, 'Iron arrow', 44, 45, 2.27),
  guideMover(314, 'Feather', 2, 3, 50)
];
const LIVE = [
  liveMover(4151, 'Abyssal whip', 1512300, 1489500, 1.53),
  liveMover(11698, 'Saradomin godsword', 388200, 396400, -2.07)
];
const ANOMALIES = [anomaly(4151, 'Abyssal whip', 47, 216)];

// One most_traded row, in the route's own shape (buildMostTradedView): the
// identity, the trailing mean daily volume and the window total as summary
// figures, and the stored window.
function mostTradedRow(id, name, trailing, total, { days = 90, fromDay = '2026-09-21', toDay = '2026-12-19' } = {}) {
  return {
    id,
    name,
    icon: null,
    wiki_url: null,
    trailing_volume: figure(trailing, 'stored daily volume (mean over window)', toDay, 50000),
    total_volume: figure(total, 'stored daily volume (sum over window)', toDay, 50000),
    window: { days, from_day: fromDay, to_day: toDay }
  };
}

const MOST_TRADED = [
  mostTradedRow(53, 'Headless shaft', 13892226.5, 1250300385),
  mostTradedRow(40, 'Iron arrowheads', 489065, 44011585),
  mostTradedRow(4151, 'Abyssal whip', 1234567, 150000000),
  mostTradedRow(995, 'Coins', 995, 89955)
];

// The cap the route serves (SUMMARY_MOST_TRADED_LIMIT): a full answer of 100.
const HUNDRED = Array.from({ length: 100 }, (_, index) =>
  mostTradedRow(1000 + index, `Item ${index + 1}`, 100000 - index, 9000000 - index * 1000)
);

const summaryOf = (overrides = {}) => ({
  data: {
    most_active: [],
    potential_deals: [],
    most_traded: [],
    movers_guide: [],
    movers_live: [],
    volume_anomalies: [],
    refresh: ago(HOUR),
    backfill: { state: null },
    ...overrides
  }
});

const panel = (title) => screen.getByRole('heading', { level: 3, name: title }).closest('.panel');
const lastScreenerCall = () => api.getScreener.mock.calls[api.getScreener.mock.calls.length - 1][0];
const rowOf = (container, name) => [...container.querySelectorAll('tbody tr')].find((row) => within(row).queryByText(name));
// The Signals cell closes a row's columns; the details button's cell follows it.
const signalsCell = (row) => row.querySelector('td:nth-last-of-type(2)');

function renderScreener({ layout = 'ledger' } = {}) {
  localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <Screener />
      </LayoutProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getMarketIndexes.mockResolvedValue({ data: { indexes: [] } });
  api.getMarketSummary.mockResolvedValue(summaryOf());
  screenerAnswering();
  api.getItemHistory.mockResolvedValue({ data: { points: [] } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the Screener shows the summary\'s movers and anomalies', () => {
  it('is a band of three panels after the pulse row: the guide price movers, the live trade movers, the volume anomalies', async () => {
    api.getMarketSummary.mockResolvedValue(summaryOf({ movers_guide: GUIDE, movers_live: LIVE, volume_anomalies: ANOMALIES }));
    const { container } = renderScreener();
    await screen.findByRole('link', { name: 'Headless shaft -40.0% 100 to 60 gp' });

    const band = container.querySelector('.market-movers');
    expect(band).toBeInTheDocument();
    for (const [className, title] of [
      ['market-movers-guide', 'Guide price movers'],
      ['market-movers-live', 'Live trade movers'],
      ['market-movers-anomalies', 'Volume anomalies']
    ]) {
      const region = band.querySelector(`.${className}`);
      expect(region, title).toHaveClass('panel');
      expect(within(region).getByRole('heading', { level: 3, name: title })).toBeInTheDocument();
    }
    // After the two pulse panels, before the filters: what is moving, then the tool.
    const deals = container.querySelector('.screener-panel-deals');
    const toolbar = screen.getByRole('region', { name: 'Filters' });
    expect(deals.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(band.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows a guide-price mover as a ranked row that opens its item page: the move as a Change, the two prices it was taken from', async () => {
    api.getMarketSummary.mockResolvedValue(summaryOf({ movers_guide: GUIDE }));
    const { container } = renderScreener();
    const guide = panel('Guide price movers');
    // The summary serves six; the panel shows the first five, as the pulse panels do.
    const rows = await within(guide).findAllByRole('link');
    expect(rows).toHaveLength(5);

    const shaft = within(guide).getByRole('link', { name: 'Headless shaft -40.0% 100 to 60 gp' });
    expect(shaft).toHaveClass('rs-ranked-row');
    // The item view from slice 5, in the app — never the wiki.
    expect(shaft).toHaveAttribute('href', '/search?item=53');
    expect(shaft.querySelector('a')).toBeNull();
    expect(within(shaft).getByText('Headless shaft')).toHaveClass('rs-ranked-name');
    expect(shaft.querySelector('.rs-ranked-leading .rs-change')).toHaveTextContent('-40.0%');
    expect(shaft.querySelector('.rs-ranked-leading .rs-change')).toHaveClass('trend-negative');
    // Both prices through the shared Money, the unit once.
    const support = shaft.querySelector('.rs-ranked-support');
    expect([...support.querySelectorAll('.rs-money')].map((node) => node.textContent)).toEqual(['100', '60 gp']);
    // The arrow's air is text, and it is the eye's only.
    expect(support.querySelector('.rs-ranked-arrow')).toHaveAttribute('aria-hidden', 'true');
    // The figures in full, with their kind and age, in the row's tooltip.
    expect(shaft).toHaveAttribute(
      'title',
      'Headless shaft: 100 gp on 14 Dec to 60 gp on 19 Dec — -40.0% over 6 stored days. Guide price (daily, stored).'
    );

    // The caption says what a row's two figures are.
    expect(guide.querySelector('.panel-caption')).toHaveTextContent('First to latest stored guide price');
    expect(container.querySelector('.pulse-since')).toBeNull();
  });

  it('shows a live mover as the 5-minute average against the 1-hour one, and an anomaly as the hour against the usual hour', async () => {
    api.getMarketSummary.mockResolvedValue(summaryOf({ movers_live: LIVE, volume_anomalies: ANOMALIES }));
    renderScreener();
    await screen.findByRole('link', { name: 'Saradomin godsword -2.1% 396k to 388k gp' });

    const godsword = within(panel('Live trade movers')).getByRole('link', { name: 'Saradomin godsword -2.1% 396k to 388k gp' });
    expect(godsword.getAttribute('href')).toBe('/search?item=11698');
    expect([...godsword.querySelectorAll('.rs-ranked-support .rs-money')].map((node) => node.textContent)).toEqual([
      '396k',
      '388k gp'
    ]);
    expect(godsword).toHaveAttribute(
      'title',
      'Saradomin godsword: 1-hour average 396,400 gp (1 hr ago) to 5-minute average 388,200 gp (4 min ago) — -2.1%. Reported trades.'
    );
    expect(panel('Live trade movers').querySelector('.panel-caption')).toHaveTextContent('1-hour to 5-minute average');

    const spike = within(panel('Volume anomalies')).getByRole('link', { name: 'Abyssal whip 5.22× 47 vs 9 an hour' });
    expect(spike).toHaveAttribute('href', '/search?item=4151');
    // The ratio is the figure the list ranks by, in the mono face; the two volumes explain it.
    expect(spike.querySelector('.rs-ranked-leading')).toHaveTextContent('5.22×');
    expect(spike.querySelector('.rs-ranked-support')).toHaveTextContent('47 vs 9 an hour');
    expect(spike).toHaveAttribute(
      'title',
      'Abyssal whip: 47 reported trades in the last hour (5 min ago) against a stored average of 9 an hour over 6 stored days to 19 Dec — 5.22×, flagged from 2×.'
    );
    expect(panel('Volume anomalies').querySelector('.panel-caption')).toHaveTextContent("Last hour's trades vs the usual hour");
  });

  it('ages each list with the shared chip in its head: the stored list by the last snapshot, a live one by its own figures', async () => {
    api.getMarketSummary.mockResolvedValue(
      summaryOf({
        movers_guide: GUIDE,
        // A feed that last answered three days ago.
        movers_live: [liveMover(4151, 'Abyssal whip', 1512300, 1489500, 1.53, 3 * 24 * 60)],
        volume_anomalies: ANOMALIES
      })
    );
    renderScreener();
    await screen.findByRole('link', { name: 'Headless shaft -40.0% 100 to 60 gp' });

    expect(panel('Guide price movers').querySelector('.panel-head .rs-data-status')).toHaveAttribute('data-state', 'live');
    expect(panel('Volume anomalies').querySelector('.panel-head .rs-data-status')).toHaveAttribute('data-state', 'live');
    const stale = panel('Live trade movers').querySelector('.panel-head .rs-data-status');
    expect(stale).toHaveAttribute('data-state', 'stale');
    expect(stale).toHaveTextContent('Stale · 3 days');
  });

  it('teaches what an empty list is waiting for, and ages nothing it does not show', async () => {
    renderScreener();
    const anomalies = panel('Volume anomalies');
    expect(await within(anomalies).findByText('No volume anomalies yet')).toBeInTheDocument();
    expect(within(anomalies).getByText(/Keep the app running/)).toBeInTheDocument();
    expect(within(panel('Guide price movers')).getByText('No guide-price movers yet')).toBeInTheDocument();
    expect(within(panel('Live trade movers')).getByText('No live movers yet')).toBeInTheDocument();
    for (const title of ['Guide price movers', 'Live trade movers', 'Volume anomalies']) {
      expect(panel(title).querySelector('.panel-head .rs-data-status')).toBeNull();
      expect(panel(title).querySelector('.rs-ranked-row')).toBeNull();
    }
  });

  it('shows an unknown figure as the em dash, never 0, on a row whose figures the summary lacks', async () => {
    api.getMarketSummary.mockResolvedValue(
      summaryOf({
        volume_anomalies: [
          { id: 4151, name: 'Abyssal whip', icon: null, wiki_url: null, live_volume_1h: figure(null, 'x', null, null), ratio: figure(null, 'x', null, null), window: { days: 1 } }
        ]
      })
    );
    renderScreener();
    const row = await within(panel('Volume anomalies')).findByRole('link', { name: /Abyssal whip/ });
    expect(row.querySelector('.rs-ranked-leading .rs-figure--unknown')).toHaveTextContent('—');
    expect(row.querySelector('.rs-ranked-support')).toHaveTextContent('— vs — an hour');
    expect(row).not.toHaveTextContent(/\b0\b/);
    expect(row).not.toHaveAttribute('title', /NaN|undefined/);
  });

  it('loads as the shape of its rows, each chip keeping its place in the head', () => {
    api.getMarketSummary.mockReturnValue(new Promise(() => {}));
    renderScreener();
    for (const title of ['Guide price movers', 'Live trade movers', 'Volume anomalies']) {
      const region = panel(title);
      const skeleton = within(region).getByLabelText(`Loading ${title.toLowerCase()}`);
      expect(skeleton).toHaveClass('rs-ranked--skeleton');
      expect(skeleton.querySelectorAll('.rs-ranked-item')).toHaveLength(5);
      expect(region.querySelector('.panel-head .rs-data-status--loading[aria-hidden="true"]')).toBeInTheDocument();
      expect(region.querySelector('.panel-caption')).toBeInTheDocument();
    }
  });

  it('says a failed summary once, with its Retry, draws no band, and keeps the results table', async () => {
    const user = userEvent.setup();
    api.getMarketSummary.mockRejectedValueOnce(new Error('summary down'));
    const { container } = renderScreener();
    expect(await screen.findByText('Headless shaft')).toBeInTheDocument();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('summary down');
    expect(container.querySelector('.market-movers')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Guide price movers' })).toBeNull();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(ROWS.length);

    api.getMarketSummary.mockResolvedValueOnce(summaryOf({ movers_guide: GUIDE }));
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Volume anomalies' })).toBeInTheDocument();
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(ROWS.length);
  });
});

describe("the summary's 100 most traded", () => {
  it('is a panel after the movers band, before the filters, fed by most_traded', async () => {
    api.getMarketSummary.mockResolvedValue(summaryOf({ most_traded: MOST_TRADED }));
    const { container } = renderScreener();
    await within(panel('100 most traded')).findByRole('link', { name: 'Headless shaft 13.9m 1.25b' });

    const most = panel('100 most traded');
    expect(most.querySelector('.panel-caption')).toHaveTextContent("Mean daily volume, and the window's total");
    // After what is moving, before the tool: the goal's own order.
    const band = container.querySelector('.market-movers');
    const toolbar = screen.getByRole('region', { name: 'Filters' });
    expect(band.compareDocumentPosition(most) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(most.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows each served item as a ranked row that opens its item page: the mean a day, the window total beside it', async () => {
    api.getMarketSummary.mockResolvedValue(summaryOf({ most_traded: MOST_TRADED }));
    renderScreener();
    const most = panel('100 most traded');
    expect(await within(most).findAllByRole('link')).toHaveLength(MOST_TRADED.length);

    const shaft = within(most).getByRole('link', { name: 'Headless shaft 13.9m 1.25b' });
    expect(shaft).toHaveClass('rs-ranked-row');
    // The item view from slice 5, in the app — never the wiki.
    expect(shaft).toHaveAttribute('href', '/search?item=53');
    // The figure the list ranks by, then the one that explains it, both compact.
    expect(shaft.querySelector('.rs-ranked-leading')).toHaveTextContent('13.9m');
    expect(shaft.querySelector('.rs-ranked-support')).toHaveTextContent('1.25b');
    // The figures in full, with their window and their kind, in the row's tooltip.
    expect(shaft).toHaveAttribute(
      'title',
      'Headless shaft: 13,892,226.5 a day on average, 1,250,300,385 in all over 90 stored days to 19 Dec. Stored daily volume (mean and sum over window).'
    );

    // A row whose window the answer names shorter says that window.
    const coins = within(most).getByRole('link', { name: 'Coins 995 90k' });
    expect(coins).toHaveAttribute(
      'title',
      expect.stringContaining('over 90 stored days to 19 Dec')
    );
  });

  it('renders the whole served list, to the cap of 100 and its columns balanced to what it holds', async () => {
    api.getMarketSummary.mockResolvedValue(summaryOf({ most_traded: HUNDRED }));
    const { container } = renderScreener();
    const most = panel('100 most traded');
    await within(most).findByRole('link', { name: /^Item 1 / });
    expect(within(most).getAllByRole('link')).toHaveLength(100);
    expect(within(most).getByRole('link', { name: /^Item 100 / })).toBeInTheDocument();
    // The rows a column holds is the list's own: 100 items over three columns.
    expect(container.querySelector('.screener-most-frame').getAttribute('style')).toMatch(/--most-rows:\s*34/);
  });

  it('renders a short list whole, its columns balanced to what it holds', async () => {
    api.getMarketSummary.mockResolvedValue(summaryOf({ most_traded: MOST_TRADED }));
    const { container } = renderScreener();
    const most = panel('100 most traded');
    await within(most).findByRole('link', { name: 'Headless shaft 13.9m 1.25b' });
    expect(within(most).getAllByRole('link')).toHaveLength(MOST_TRADED.length);
    expect(container.querySelector('.screener-most-frame').getAttribute('style')).toMatch(/--most-rows:\s*2(?!\d)/);
  });

  it('ages its figures with the shared chip when it has rows, the stored data by the last snapshot', async () => {
    api.getMarketSummary.mockResolvedValue(summaryOf({ most_traded: MOST_TRADED }));
    renderScreener();
    await within(panel('100 most traded')).findByRole('link', { name: 'Headless shaft 13.9m 1.25b' });
    // The stored data's age is the summary's own refresh (the last snapshot).
    expect(panel('100 most traded').querySelector('.panel-head .rs-data-status')).toHaveAttribute('data-state', 'live');
  });

  it('teaches what an empty list is waiting for, with no rows and no chip', async () => {
    renderScreener();
    const most = panel('100 most traded');
    expect(await within(most).findByText('No stored history yet')).toBeInTheDocument();
    expect(within(most).getByText(/they appear after the first market snapshot/)).toBeInTheDocument();
    expect(most.querySelector('.panel-head .rs-data-status')).toBeNull();
    expect(most.querySelector('.rs-ranked-row')).toBeNull();
  });

  it('loads as the shape of its rows, the chip keeping its place in the head', () => {
    api.getMarketSummary.mockReturnValue(new Promise(() => {}));
    renderScreener();
    const region = panel('100 most traded');
    const skeleton = within(region).getByLabelText('Loading the 100 most traded');
    expect(skeleton).toHaveClass('rs-ranked--skeleton');
    expect(skeleton.querySelectorAll('.rs-ranked-item')).toHaveLength(5);
    expect(region.querySelector('.panel-head .rs-data-status--loading[aria-hidden="true"]')).toBeInTheDocument();
    expect(region.querySelector('.panel-caption')).toBeInTheDocument();
  });

  it('says the em dash for a figure the summary lacks, never 0', async () => {
    api.getMarketSummary.mockResolvedValue(
      summaryOf({
        most_traded: [
          mostTradedRow(4151, 'Abyssal whip', null, null)
        ]
      })
    );
    renderScreener();
    const row = await within(panel('100 most traded')).findByRole('link', { name: /^Abyssal whip/ });
    expect(row.querySelector('.rs-ranked-leading .rs-figure--unknown')).toHaveTextContent('—');
    expect(row.querySelector('.rs-ranked-support .rs-figure--unknown')).toHaveTextContent('—');
    expect(row).not.toHaveTextContent(/\b0\b/);
    expect(row).not.toHaveAttribute('title', /NaN|undefined/);
  });

  it('draws nothing while the summary failed, like the band, and keeps the results table', async () => {
    api.getMarketSummary.mockRejectedValueOnce(new Error('summary down'));
    const { container } = renderScreener();
    expect(await screen.findByText('Headless shaft')).toBeInTheDocument();
    expect(container.querySelector('.screener-most-traded')).toBeNull();
    expect(screen.queryByRole('heading', { name: '100 most traded' })).toBeNull();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(ROWS.length);
  });
});

describe('every results row carries its signals', () => {
  it('shows the row\'s signal labels as the shared Badge, each with the figure that triggered it', async () => {
    const { container } = renderScreener();
    await screen.findByText('Headless shaft');

    const row = rowOf(container, 'Iron arrowheads');
    const cell = signalsCell(row);
    // A text column, not a figure column: the badges start at the left.
    expect(cell).not.toHaveClass('data-table-num');
    const badges = [...cell.querySelectorAll('.rs-signals li')];
    expect(badges.map((node) => node.textContent)).toEqual(['Surge', 'Overpriced']);
    expect(cell.querySelectorAll('.rs-badge--neutral')).toHaveLength(2);
    expect(badges[0]).toHaveAttribute(
      'title',
      'Surge — +21.5% against the 7-day average, flagged from 10%. Stored daily history, as of 19 Dec.'
    );
    expect(badges[1]).toHaveAttribute(
      'title',
      'Overpriced — +24.0% against the 90-day median, flagged from 20%. Stored daily history, as of 19 Dec.'
    );

    // The column closes the table and sorts nothing: it is no server key.
    const header = [...container.querySelectorAll('thead th')].find((th) => th.textContent.trim() === 'Signals');
    expect(header).toHaveClass('data-table-text');
    expect(header.querySelector('button')).toBeNull();
    // A row with nothing flagged says so; it is not an unknown figure.
    expect(rowOf(container, 'Shaft').querySelector('.rs-signals-none')).toHaveTextContent('None');
  });

  it('says the em dash for an answer that carries no signals at all', async () => {
    api.getScreener.mockResolvedValue(
      page([{ ...item(), signals: undefined }], { total: 1 })
    );
    const { container } = renderScreener();
    await screen.findByText('Abyssal whip');
    const cell = signalsCell(rowOf(container, 'Abyssal whip'));
    expect(cell.querySelector('.rs-figure--unknown')).toHaveTextContent('—');
    expect(cell.querySelector('.rs-signals-none')).toBeNull();
  });

  it('lists the signals with what triggered them in the drawer', async () => {
    const user = userEvent.setup();
    const { container } = renderScreener();
    await screen.findByText('Headless shaft');
    await user.click(rowOf(container, 'Iron arrowheads'));

    const drawer = await screen.findByRole('dialog', { name: 'Iron arrowheads details' });
    const surge = within(drawer).getByText('Surge', { selector: 'dt' }).closest('.stat-row');
    expect(surge.querySelector('dd')).toHaveTextContent(
      '+21.5% against the 7-day average, flagged from 10%. Stored daily history, as of 19 Dec.'
    );
    expect(within(drawer).getByText('Overpriced', { selector: 'dt' }).closest('.stat-row').querySelector('dd')).toHaveTextContent(
      /^\+24\.0% against the 90-day median, flagged from 20%\./
    );
    // After the row's own figures.
    const members = within(drawer).getByText('Members', { selector: 'dt' });
    expect(members.compareDocumentPosition(surge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('the Signal filter', () => {
  const group = () => screen.getByRole('group', { name: 'Signals (any chosen)' });

  it('offers exactly the labels the server names, as press-chips on the shared toolbar, each small', async () => {
    renderScreener();
    await screen.findByText('Headless shaft');

    const toolbar = screen.getByRole('region', { name: 'Filters' });
    expect(within(toolbar).getByRole('group', { name: 'Signals (any chosen)' })).toHaveClass('ds-fieldset--inline', 'screener-signals');
    const chips = within(group()).getAllByRole('button');
    expect(chips.map((chip) => chip.textContent)).toEqual(SIGNAL_NAMES);
    for (const chip of chips) {
      expect(chip).toHaveClass('rs-chip');
      expect(chip).toHaveAttribute('aria-pressed', 'false');
      expect(chip.getAttribute('title')).toMatch(/^[A-Z].*\.$/);
    }
    expect(within(group()).getByRole('button', { name: 'Thin' })).toHaveAttribute(
      'title',
      'Too little trading to trust a fill.'
    );
  });

  it('sends each chosen label as the server spells it, comma separated, in the server\'s order', async () => {
    const user = userEvent.setup();
    renderScreener();
    await screen.findByText('Headless shaft');

    await user.click(within(group()).getByRole('button', { name: 'Surge' }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'surge', offset: 0 }));
    expect(within(group()).getByRole('button', { name: 'Surge' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group()).getByRole('button', { name: 'Surge' })).toHaveClass('is-pressed');

    // Pressed second, sent first: surge is the server's first label.
    await user.click(within(group()).getByRole('button', { name: 'Dump' }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'surge,dump' }));

    // A pressed chip pressed again lets go of it.
    await user.click(within(group()).getByRole('button', { name: 'Surge' }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'dump' }));

    await user.click(within(group()).getByRole('button', { name: 'Dump' }));
    await waitFor(() => expect(lastScreenerCall()).not.toHaveProperty('signal'));
  });

  it('shows the rows that carry the chosen signal, each saying why it is here with a gold badge', async () => {
    const user = userEvent.setup();
    const { container } = renderScreener();
    await screen.findByText('Headless shaft');
    expect(container.querySelectorAll('tbody tr')).toHaveLength(ROWS.length);

    await user.click(within(group()).getByRole('button', { name: 'Surge' }));
    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(2));
    expect(rowOf(container, 'Iron arrowheads')).toBeInTheDocument();
    expect(rowOf(container, 'Abyssal whip')).toBeInTheDocument();
    expect(rowOf(container, 'Headless shaft')).toBeUndefined();
    expect(await screen.findByText('2 items match the current filters')).toHaveClass('screener-count');

    // The badge that matches the filter is the selected state; the row's other badge stays neutral.
    const badges = [...rowOf(container, 'Iron arrowheads').querySelectorAll('.rs-signals li')];
    expect(badges.map((node) => `${node.textContent}:${node.querySelector('.rs-badge').dataset.variant}`)).toEqual([
      'Surge:gold',
      'Overpriced:neutral'
    ]);
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();

    // Clearing it restores the unfiltered list and the neutral badges.
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(ROWS.length));
    expect(lastScreenerCall()).not.toHaveProperty('signal');
    expect(rowOf(container, 'Iron arrowheads').querySelector('.rs-badge--gold')).toBeNull();
    for (const chip of within(group()).getAllByRole('button')) expect(chip).toHaveAttribute('aria-pressed', 'false');
  });

  it('composes with the other filters', async () => {
    const user = userEvent.setup();
    renderScreener();
    await screen.findByText('Headless shaft');

    await user.click(within(group()).getByRole('button', { name: 'Surge' }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'surge' }));
    await user.type(screen.getByLabelText('Min volume'), '500000');
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'surge', min_volume: 500000, offset: 0 }));
  });

  it('teaches the way out when nothing carries the chosen signal: one Clear filters, on the empty state', async () => {
    const user = userEvent.setup();
    renderScreener();
    await screen.findByText('Headless shaft');

    await user.click(within(group()).getByRole('button', { name: 'Alch' }));
    const empty = (await screen.findByText('No items carry these signals')).closest('.empty-state');
    expect(within(empty).getByText(/Nothing is flagged with the chosen signal/)).toBeInTheDocument();
    expect(lastScreenerCall()).toMatchObject({ signal: 'alch' });
    expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(1);
    expect(screen.queryByText('No items match these filters')).toBeNull();

    await user.click(within(empty).getByRole('button', { name: 'Clear filters' }));
    await screen.findByText('Headless shaft');
    expect(lastScreenerCall()).not.toHaveProperty('signal');
    expect(within(group()).getByRole('button', { name: 'Alch' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps the other limits\' wording when a signal is only one of the filters that match nothing', async () => {
    const user = userEvent.setup();
    renderScreener();
    await screen.findByText('Headless shaft');

    await user.click(within(group()).getByRole('button', { name: 'Surge' }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'surge' }));
    await user.type(screen.getByLabelText('Search items'), 'zzz');
    expect(await screen.findByText('No items match these filters')).toBeInTheDocument();
    expect(screen.queryByText('No items carry these signals')).toBeNull();
  });

  it('still offers a signal these words have not met, by its own name, and asks the server for it', async () => {
    const user = userEvent.setup();
    api.getScreener.mockResolvedValue(page(ROWS, { total: ROWS.length, signal_labels: [...SIGNAL_LABELS, 'new_signal'] }));
    renderScreener();
    await screen.findByText('Headless shaft');

    await user.click(within(group()).getByRole('button', { name: 'New signal' }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'new_signal' }));
    expect(within(group()).getByRole('button', { name: 'New signal' })).not.toHaveAttribute('title');
  });

  it('shows its shape while the first answer is out, and nothing after a first load that failed until the Retry names them', async () => {
    const user = userEvent.setup();
    api.getScreener.mockReturnValue(new Promise(() => {}));
    const first = renderScreener();
    const shape = screen.getByRole('group', { name: 'Signals (any chosen)' });
    expect(shape).toHaveClass('screener-signals');
    expect(shape.querySelectorAll('.rs-skeleton-pill')).toHaveLength(4);
    expect(within(shape).getByText('Loading signals…')).toHaveClass('rs-visually-hidden');
    expect(within(shape).getByLabelText('Loading signals')).toHaveClass('rs-visually-hidden');
    expect(within(shape).queryByRole('button')).toBeNull();
    first.unmount();

    api.getMarketIndexes.mockResolvedValue({ data: { indexes: [] } });
    api.getMarketSummary.mockResolvedValue(summaryOf());
    api.getScreener.mockRejectedValueOnce(new Error('wiki did not answer'));
    const second = renderScreener();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('wiki did not answer');
    expect(screen.queryByRole('group', { name: 'Signals (any chosen)' })).toBeNull();
    expect(screen.queryByLabelText('Loading signals')).toBeNull();

    screenerAnswering();
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    await within(second.container).findByText('Headless shaft');
    expect(within(second.container).getByRole('group', { name: 'Signals (any chosen)' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading signals')).toBeNull();
  });

  it('keeps the chips through a re-query, so the control just used does not jump', async () => {
    const user = userEvent.setup();
    renderScreener();
    await screen.findByText('Headless shaft');
    await user.click(within(group()).getByRole('button', { name: 'Surge' }));
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'surge' }));

    await user.selectOptions(screen.getByLabelText('Members'), 'f2p');
    await waitFor(() => expect(lastScreenerCall()).toMatchObject({ signal: 'surge', members: 'f2p' }));
    expect(within(group()).getAllByRole('button')).toHaveLength(SIGNAL_LABELS.length);
    expect(within(group()).getByRole('button', { name: 'Surge' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('the lists in the Cards arrangement', () => {
  it('close each card with its signals', async () => {
    const { container } = renderScreener({ layout: 'cards' });
    await screen.findByText('Headless shaft');
    const card = container.querySelector('.data-table-card');
    expect(within(card).getByText('Signals')).toBeInTheDocument();
    expect(within(card).getAllByText('Dump')).toHaveLength(1);
    // The panels of the band are panels there too, the same content in the layout's own arrangement.
    expect(container.querySelector('.market-movers .panel')).toBeInTheDocument();
  });
});
