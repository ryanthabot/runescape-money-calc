import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Guides from '../pages/Guides';

// The guides page on the price basis (issue #1513): beside the profit the wiki
// states, the route cross-checks each guide with the live figure of its
// page's harvested method (inputs at instant-buy, outputs at instant-sell),
// and the response says what those figures are priced on.

const ASSUMPTIONS =
  'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
  'instant-sell price (what a seller received); an item with no trade in the last 15 ' +
  'minutes uses its guide price.';

const REALTIME = {
  basis: 'realtime',
  assumptions: ASSUMPTIONS,
  fetched_at: '2026-12-17T22:28:00.000Z',
  guide_fetched_at: '2026-12-18T00:00:00.000Z',
  counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 0, 'fixed-cost': 0, unknown: 0 }
};

// One variant of a page's method, as the route's cross_check carries it.
function variant(overrides = {}) {
  return {
    method_id: 7,
    name: 'Cleaning guam leaves',
    version: null,
    stated_profit: 912000,
    profit_per_hour: 940000,
    profit_per_hour_after_tax: 910000,
    prices_known: true,
    price_basis: REALTIME,
    ...overrides
  };
}

function guide(overrides = {}) {
  return {
    id: 3,
    wiki_key: 'Money making guide/Cleaning guam leaves',
    origin: 'wiki',
    parent_id: null,
    name: 'Cleaning guam leaves',
    category: 'Herblore',
    members: false,
    profit_per_hour_stated: 912000,
    requirements: [],
    description: 'Clean grimy guam herbs.',
    wiki_url: 'https://runescape.wiki/w/Money_making_guide/Cleaning_guam_leaves',
    wiki_fetched_at: '2026-12-18T10:00:00Z',
    is_modified: false,
    created_at: '2026-12-18 10:00:00',
    updated_at: '2026-12-18 10:00:00',
    cross_check: null,
    ...overrides
  };
}

const WITH_LIVE = guide({ cross_check: { variants: [variant()] } });
const TWO_VARIANTS = guide({
  id: 4,
  name: 'Killing abyssal beasts',
  wiki_key: 'Money making guide/Killing abyssal beasts',
  profit_per_hour_stated: 2400000,
  cross_check: {
    variants: [
      variant({ method_id: 11, name: 'Killing abyssal beasts', version: 'Melee', profit_per_hour_after_tax: 2190000 }),
      variant({ method_id: 12, name: 'Killing abyssal beasts', version: 'Necromancy', profit_per_hour_after_tax: 1980000 })
    ]
  }
});
const NO_METHOD = guide({ id: 5, name: 'Agility', wiki_key: 'Money making guide/Agility', profit_per_hour_stated: null, cross_check: null });

const page = (guides, priceBasis = REALTIME) => ({ data: { guides, total: guides.length, limit: 20, offset: 0, price_basis: priceBasis } });
const IDLE_SYNC = { data: { status: 'idle', synced: 0, total: 0, errors: 0, last_sync: null } };

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="search">{location.search}</span>;
}

// The page reads the app layout (Ledger: the table arrangement, so a row's
// cells are there). Outside the shell it has no data status to compare with.
function renderGuides(initialEntry = '/guides') {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <LayoutProvider>
        <LocationProbe />
        <Guides />
      </LayoutProvider>
    </MemoryRouter>
  );
}

const header = () => screen.getByRole('heading', { level: 2, name: 'Guides' }).closest('.page-header');
const cellsByHeader = (container, row) => {
  const headers = [...container.querySelectorAll('thead th')].map((th) => th.textContent.trim());
  const cells = [...row.querySelectorAll('td')];
  return Object.fromEntries(headers.map((heading, index) => [heading, cells[index]]));
};
const rowOf = (container, name) => [...container.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(name));
const tileByLabel = (detail, label) =>
  within(detail)
    .getAllByText((content, element) => element.classList.contains('stat-label') && content.startsWith(label))
    .at(-1)
    .closest('.stat');

describe('Guides page on the price basis (issue #1513)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getGuidesSyncStatus.mockResolvedValue(IDLE_SYNC);
  });

  it('says in its header what the cross-checked figures are priced on', async () => {
    api.getGuides.mockResolvedValue(page([WITH_LIVE]));
    renderGuides();
    await screen.findAllByRole('button', { name: 'Open this guide' });

    const badge = within(header()).getByText('Real-time prices');
    expect(badge).toHaveClass('rs-badge');
    expect(badge).toHaveAttribute('data-basis', 'realtime');
    expect(badge).toHaveAttribute('title', ASSUMPTIONS);
    const note = screen.getByText(/Real-time prices: inputs at the instant-buy price/);
    expect(note.closest('.rs-note')).not.toBeNull();
    expect(note.textContent).toBe(
      'Real-time prices: inputs at the instant-buy price, outputs at the instant-sell price, every item from a fresh trade.'
    );
  });

  it('shows both figures in the list: the live one beside the wiki’s stated one, and the em dash where a page has no method', async () => {
    api.getGuides.mockResolvedValue(page([WITH_LIVE, NO_METHOD]));
    const { container } = renderGuides();
    await screen.findAllByRole('button', { name: 'Open this guide' });

    const live = cellsByHeader(container, rowOf(container, 'Cleaning guam leaves'));
    expect(live['Live / hour after tax (gp)'].textContent).toBe('+910k');
    expect(live['Live / hour after tax (gp)'].querySelector('.trend-positive')).not.toBeNull();
    // The stated figure is unchanged: the wiki's own, in the plain ink.
    expect(live['Wiki stated / hour (gp)'].textContent).toBe('912k');
    expect(live['Wiki stated / hour (gp)'].querySelector('.trend-positive, .trend-negative')).toBeNull();

    const none = cellsByHeader(container, rowOf(container, 'Agility'));
    expect(none['Live / hour after tax (gp)'].textContent).toBe('—');
    expect(none['Live / hour after tax (gp)'].querySelector('.rs-figure--unknown')).not.toBeNull();
  });

  it('the reading pane stands the live figure beside the stated one, each with its kind, with a way into Methods', async () => {
    api.getGuides.mockResolvedValue(page([WITH_LIVE]));
    api.getGuide.mockResolvedValue({ data: WITH_LIVE });
    renderGuides('/guides?guide=3');
    const detail = await waitForDetail();

    const live = tileByLabel(detail, 'Live profit / hour after tax');
    expect(live.querySelector('.stat-value').textContent).toBe('+910,000 gp');
    expect(live.querySelector('.stat-hint').textContent).toBe(
      'live-computedreal-time prices, GE tax taken off · Open in Methods'
    );
    expect(within(live).getByRole('link', { name: 'Open in Methods' })).toHaveAttribute('href', '/methods?method=7');

    const stated = tileByLabel(detail, 'Wiki stated profit / hour');
    expect(stated.querySelector('.stat-value').textContent).toBe('912,000 gp');
    expect(within(stated).getByText('wiki-stated')).toHaveClass('rs-badge');
  });

  it('a page with several setups shows one live tile per variant, named by its version', async () => {
    api.getGuides.mockResolvedValue(page([TWO_VARIANTS]));
    api.getGuide.mockResolvedValue({ data: TWO_VARIANTS });
    renderGuides('/guides?guide=4');
    const detail = await waitForDetail();

    expect(tileByLabel(detail, 'Live profit / hour after tax · Melee').querySelector('.stat-value').textContent).toBe(
      '+2,190,000 gp'
    );
    expect(tileByLabel(detail, 'Live profit / hour after tax · Necromancy').querySelector('.stat-value').textContent).toBe(
      '+1,980,000 gp'
    );
    // The list's one figure is the first variant's.
    expect(tileByLabel(detail, 'Wiki stated profit / hour').querySelector('.stat-value').textContent).toBe('2,400,000 gp');
  });

  it('a Guide basis says so in the header and in the hint', async () => {
    const guideBasis = { ...REALTIME, basis: 'guide', fetched_at: null, counts: { 'instant-buy': 0, 'instant-sell': 0, guide: 2, 'fixed-cost': 0, unknown: 0 } };
    const onGuide = { ...WITH_LIVE, cross_check: { variants: [variant({ price_basis: guideBasis })] } };
    api.getGuides.mockResolvedValue(page([onGuide], guideBasis));
    api.getGuide.mockResolvedValue({ data: onGuide });
    renderGuides('/guides?guide=3');
    // The header's badge rides on the list's answer, the pane on the guide's.
    await screen.findAllByRole('button', { name: 'Open this guide' });
    const detail = await waitForDetail();

    expect(within(header()).getByText('Guide prices')).toHaveAttribute('data-basis', 'guide');
    expect(screen.getByText(/Guide prices: the real-time feed is unavailable/)).toBeInTheDocument();
    expect(tileByLabel(detail, 'Live profit / hour after tax').querySelector('.stat-hint').textContent).toBe(
      'live-computedguide prices, GE tax taken off · Open in Methods'
    );
  });

  it('a list with nothing to cross-check adds no badge and no note', async () => {
    api.getGuides.mockResolvedValue({ data: { guides: [NO_METHOD], total: 1, limit: 20, offset: 0, price_basis: null } });
    renderGuides();
    await screen.findAllByRole('button', { name: 'Open this guide' });
    expect(within(header()).queryByText('Real-time prices')).toBeNull();
    expect(within(header()).queryByText('Guide prices')).toBeNull();
    expect(document.querySelector('.rs-note')).toBeNull();
  });
});

// The reading pane's detail, once the guide's own answer has landed (the
// live tile's way into Methods is the last thing it renders).
async function waitForDetail() {
  await screen.findAllByRole('link', { name: 'Open in Methods' });
  return document.querySelector('.guide-detail');
}
