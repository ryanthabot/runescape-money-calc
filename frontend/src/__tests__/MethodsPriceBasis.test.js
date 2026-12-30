import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Methods from '../pages/Methods';

// The methods page on the price basis (issue #1513): the backend answers the
// real-time price a calculation used (an input at instant-buy, an output at
// instant-sell) with its kind and age, the guide price beside as the daily
// reference, and the response's `price_basis`. The page shows both figures
// and says in its header what everything is priced on.

const ASSUMPTIONS =
  'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
  'instant-sell price (what a seller received); an item with no trade in the last 15 ' +
  'minutes uses its guide price.';

const REALTIME_BASIS = {
  basis: 'realtime',
  assumptions: ASSUMPTIONS,
  fetched_at: '2026-12-17T22:28:00.000Z',
  guide_fetched_at: '2026-12-18T00:00:00.000Z',
  counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 1, 'fixed-cost': 0, unknown: 0 }
};

// One method: Magic logs bought live (736, the guide says 211), a whip sold
// live (75,000, the guide says 1,523,456) and a steel bar with no fresh trade
// on the guide price (1,324). 75,000 + 1,324 - 2 × 736, ten times an hour.
function whipFromLogs(overrides = {}) {
  return {
    id: 1,
    name: 'Whip from logs',
    source: 'custom',
    skill: null,
    category: null,
    members: true,
    description: '',
    requirements: [],
    wiki_url: null,
    intensity: null,
    stated_profit: 500000,
    inputs: [
      {
        id: 1513,
        name: 'Magic logs',
        quantity: 2,
        price: 736,
        price_kind: 'instant-buy',
        price_time: '2026-12-17T22:24:50.000Z',
        price_age_seconds: 190,
        guide_price: 211,
        total: 1472,
        wiki_url: null
      }
    ],
    outputs: [
      {
        id: 4151,
        name: 'Abyssal whip',
        quantity: 1,
        price: 75000,
        price_kind: 'instant-sell',
        price_time: '2026-12-17T22:22:39.000Z',
        price_age_seconds: 321,
        guide_price: 1523456,
        total: 75000,
        wiki_url: null,
        tax: 1500,
        totalAfterTax: 73500
      },
      {
        id: 2353,
        name: 'Steel bar',
        quantity: 1,
        price: 1324,
        price_kind: 'guide',
        price_time: '2026-12-18T00:00:00.000Z',
        price_age_seconds: 3600,
        guide_price: 1324,
        total: 1324,
        wiki_url: null,
        tax: 26,
        totalAfterTax: 1298
      }
    ],
    prices_known: true,
    price_basis: REALTIME_BASIS,
    profitPerIteration: 74307,
    taxPerIteration: 1526,
    profitPerIterationAfterTax: 72781,
    profitPerHour: 743070,
    profitPerHourAfterTax: 727810,
    xpPerHour: 0,
    base_xp: 0,
    iterations_per_hour: 10,
    ...overrides
  };
}

// The same answer on the guide basis: the feed unavailable, every entry the
// guide price, labelled so.
function onGuidePrices() {
  const guide = (entry) => ({
    ...entry,
    price: entry.guide_price,
    price_kind: 'guide',
    price_time: '2026-12-18T00:00:00.000Z',
    price_age_seconds: 3600,
    total: entry.guide_price * entry.quantity
  });
  const method = whipFromLogs();
  return whipFromLogs({
    inputs: method.inputs.map(guide),
    outputs: method.outputs.map((entry) => {
      const priced = guide(entry);
      return { ...priced, tax: Math.floor((priced.price * 0.02)), totalAfterTax: priced.total - Math.floor(priced.price * 0.02) };
    }),
    price_basis: { ...REALTIME_BASIS, basis: 'guide', fetched_at: null, counts: { 'instant-buy': 0, 'instant-sell': 0, guide: 3, 'fixed-cost': 0, unknown: 0 } }
  });
}

const GUIDE_BASIS = { ...REALTIME_BASIS, basis: 'guide', fetched_at: null, counts: { 'instant-buy': 0, 'instant-sell': 0, guide: 3, 'fixed-cost': 0, unknown: 0 } };

const page = (methods, priceBasis) => ({
  data: { methods, total: methods.length, limit: 20, offset: 0, price_basis: priceBasis }
});

const IDLE_HARVEST = { data: { status: 'idle', stage: 'complete', last_success: null } };

// The page reads the app layout (Ledger: the table arrangement, so a row's
// cells are there). Outside the shell it has no data status to compare its
// own figures with.
function renderMethods() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <Methods />
      </LayoutProvider>
    </MemoryRouter>
  );
}

const rowOf = (container, name) =>
  [...container.querySelectorAll('.method-detail tbody tr')].find((tr) => tr.textContent.includes(name));
const cellsOf = (container, name) => [...rowOf(container, name).querySelectorAll('td')].map((td) => td.textContent);
const header = () => screen.getByRole('heading', { level: 2, name: 'Methods' }).closest('.page-header');
const tileByLabel = (detail, label) =>
  within(detail)
    .getAllByText((content, element) => element.classList.contains('stat-label') && content.startsWith(label))
    .at(-1)
    .closest('.stat');

async function openFirst(container) {
  await userEvent.click(screen.getByRole('button', { name: 'Open this method' }));
  return container.querySelector('.method-detail');
}

describe('Methods page on the price basis (issue #1513)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getMethodsHarvestStatus.mockResolvedValue(IDLE_HARVEST);
  });

  it('says in its header what the figures are priced on: a Real-time badge and the one-sentence rule', async () => {
    api.getMethods.mockResolvedValue(page([whipFromLogs()], REALTIME_BASIS));
    renderMethods();
    await screen.findAllByRole('button', { name: 'Open this method' });

    const badge = within(header()).getByText('Real-time prices');
    expect(badge).toHaveClass('rs-badge');
    expect(badge).toHaveAttribute('data-basis', 'realtime');
    // The rule is the badge's tooltip, the API's own sentence.
    expect(badge).toHaveAttribute('title', ASSUMPTIONS);
    const note = screen.getByText(
      /Real-time prices: inputs at the instant-buy price, outputs at the instant-sell price; 1 of 3 items/
    );
    expect(note.closest('.rs-note')).not.toBeNull();
    expect(note.textContent).toBe(
      'Real-time prices: inputs at the instant-buy price, outputs at the instant-sell price; 1 of 3 items had no trade in the last 15 minutes and use the guide price.'
    );
  });

  it('shows both figures on a line: the real-time price with its kind and age, the guide price beside', async () => {
    api.getMethods.mockResolvedValue(page([whipFromLogs()], REALTIME_BASIS));
    const { container } = renderMethods();
    await screen.findAllByRole('button', { name: 'Open this method' });
    const detail = await openFirst(container);

    // An input: bought at the instant-buy price, traded 3 min ago; the guide
    // price (211) stands beside as the daily reference.
    expect(cellsOf(detail, 'Magic logs')).toEqual(['Magic logs', '2', '736', 'Instant buy · 3 min ago', '211', '1,472']);
    // An output: sold at the instant-sell price, traded 5 min ago, with the
    // tax worked on that price (1,500).
    expect(cellsOf(detail, 'Abyssal whip')).toEqual([
      'Abyssal whip',
      '1',
      '75,000',
      'Instant sell · 5 min ago',
      '1,523,456',
      '75,000',
      '1,500',
      '73,500'
    ]);
    // An item with no fresh trade: the guide price prices it and says so —
    // the same figure in both columns, never a silent mix.
    expect(cellsOf(detail, 'Steel bar')).toEqual([
      'Steel bar',
      '1',
      '1,324',
      'Guide price (daily) · 1 hr ago',
      '1,324',
      '1,324',
      '26',
      '1,298'
    ]);
    // The headers carry the unit once and name the two prices.
    expect(within(detail).getAllByRole('columnheader', { name: 'Price (gp)' })).toHaveLength(2);
    expect(within(detail).getAllByRole('columnheader', { name: 'Guide (gp)' })).toHaveLength(2);
    expect(within(detail).getAllByRole('columnheader', { name: /^Kind\s*·\s*age$/ })).toHaveLength(2);

    // The totals agree on the real-time figures.
    const totals = [...detail.querySelectorAll('tfoot th')].map((th) => {
      const cells = [...th.parentElement.querySelectorAll('td')].map((td) => td.textContent);
      return `${th.textContent}: ${cells.join(' / ')}`;
    });
    expect(totals).toEqual(['Inputs total: 1,472 gp', 'Outputs total: 76,324 gp / 1,526 gp / 74,798 gp']);
  });

  it('the stat hints name the method’s own basis, and the items that fell back to the guide price', async () => {
    api.getMethods.mockResolvedValue(page([whipFromLogs()], REALTIME_BASIS));
    const { container } = renderMethods();
    await screen.findAllByRole('button', { name: 'Open this method' });
    const detail = await openFirst(container);

    expect(tileByLabel(detail, 'Profit / hour after tax').querySelector('.stat-value').textContent).toBe('+727,810 gp');
    expect(tileByLabel(detail, 'Profit / hour after tax').querySelector('.stat-hint').textContent).toBe(
      'live-computedreal-time prices (1 item on the guide price), GE tax taken off'
    );
    expect(tileByLabel(detail, 'Profit / hour before tax').querySelector('.stat-hint').textContent).toBe(
      'live-computed · real-time prices (1 item on the guide price) · no tax taken off'
    );
  });

  it('a Guide basis says so: the badge, the note, and every hint — the feed unavailable', async () => {
    api.getMethods.mockResolvedValue(page([onGuidePrices()], GUIDE_BASIS));
    const { container } = renderMethods();
    await screen.findAllByRole('button', { name: 'Open this method' });

    const badge = within(header()).getByText('Guide prices');
    expect(badge).toHaveAttribute('data-basis', 'guide');
    expect(screen.getByText(/Guide prices: the real-time feed is unavailable, so every figure uses the daily guide price\./)).toBeInTheDocument();
    expect(screen.queryByText('Real-time prices')).toBeNull();

    const detail = await openFirst(container);
    expect(cellsOf(detail, 'Magic logs')).toEqual(['Magic logs', '2', '211', 'Guide price (daily) · 1 hr ago', '211', '422']);
    expect(tileByLabel(detail, 'Profit / hour after tax').querySelector('.stat-hint').textContent).toBe(
      'live-computedguide prices, GE tax taken off'
    );
  });

  it('an answer without a basis (an older route) adds no badge and no note', async () => {
    api.getMethods.mockResolvedValue({ data: { methods: [whipFromLogs()], total: 1 } });
    renderMethods();
    await screen.findAllByRole('button', { name: 'Open this method' });
    expect(within(header()).queryByText('Real-time prices')).toBeNull();
    expect(within(header()).queryByText('Guide prices')).toBeNull();
    expect(document.querySelector('.rs-note')).toBeNull();
  });
});
