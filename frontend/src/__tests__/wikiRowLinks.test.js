import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Screener from '../pages/Screener';
import HighAlch from '../pages/HighAlch';
import ShopDeals from '../pages/ShopDeals';
import SavedItems from '../pages/SavedItems';
import FrequentItems from '../pages/FrequentItems';
import CollectionDetail from '../pages/CollectionDetail';
import Guides from '../pages/Guides';

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';
const SHOP_URL = 'https://runescape.wiki/w/Nardah%20Herbologist';

const WHIP = {
  id: 4151,
  name: 'Abyssal whip',
  icon: null,
  wiki_url: WIKI_URL,
  price: 100,
  volume: 5,
  avg7d: null,
  deviation7dPct: null,
  deviation30dPct: null,
  alchSpread: null,
  highalch: 200,
  runeCost: 10,
  profit: 90,
  profitPct: 90,
  limit: 2,
  members: true
};

// Same item without the resolved link: the name must stay plain text.
const UNLINKED = {
  ...WHIP,
  id: 453,
  name: 'Coal',
  wiki_url: null,
  price: 50,
  volume: 1
};

// Every wiki anchor in a view must be one the API provided, canonical
// (https://runescape.wiki/w/...), and encoded: no raw space or parenthesis.
function expectCanonicalWikiLinks(container, allowed) {
  for (const anchor of container.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href');
    if (!href.includes('runescape.wiki')) continue;
    expect(allowed, `unexpected wiki href ${href}`).toContain(href);
    expect(href.startsWith('https://runescape.wiki/w/')).toBe(true);
    expect(href).not.toMatch(/[ ()]/);
    expect(anchor).toHaveAttribute('target', '_blank');
    expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
  }
}

function expectWikiAnchor(anchor, href) {
  expect(anchor).toHaveAttribute('href', href);
  expect(anchor).toHaveAttribute('target', '_blank');
  expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
}

function tableRows(container) {
  return [...container.querySelectorAll('tbody tr')];
}

// The Screener reads the app layout (Ledger: the table arrangement, so its
// rows exist). Outside the shell it has no data status to compare with.
function renderScreener() {
  return render(
    <LayoutProvider>
      <Screener />
    </LayoutProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // Ledger: every data page reads as a dense table, so rows can be checked.
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  api.getMarketSummary.mockResolvedValue({
    data: { most_active: [], potential_deals: [], refresh: null, backfill: { state: null } }
  });
  api.getMarketIndexes.mockResolvedValue({ data: { indexes: [] } });
  api.getItemHistory.mockResolvedValue({ data: { points: [] } });
  api.getShopsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
  api.getGuidesSyncStatus.mockResolvedValue({ data: { status: 'idle' } });
});

describe('wiki links on item names', () => {
  it('Screener rows and pulse chips link the name; an unlinked row stays text', async () => {
    api.getMarketSummary.mockResolvedValue({
      data: {
        most_active: [{ id: 4151, name: 'Abyssal whip', wiki_url: WIKI_URL, price: 100, volume: 5, icon: null }],
        potential_deals: [],
        refresh: null,
        backfill: { state: null }
      }
    });
    api.getScreener.mockResolvedValue({
      data: { items: [WHIP, UNLINKED], total: 2, history_coverage: 3 }
    });
    const { container } = renderScreener();

    await waitFor(() => expect(tableRows(container)).toHaveLength(2));
    const whipRow = tableRows(container).find((row) => row.textContent.includes('Abyssal whip'));
    const coalRow = tableRows(container).find((row) => row.textContent.includes('Coal'));

    const rowLink = within(whipRow).getByRole('link', { name: 'Abyssal whip' });
    expectWikiAnchor(rowLink, WIKI_URL);
    expect(whipRow.querySelectorAll('a[href]')).toHaveLength(1);
    expect(coalRow.querySelectorAll('a[href]')).toHaveLength(0);

    const chip = container.querySelector('.pulse-chip');
    const chipLink = within(chip).getByRole('link', { name: 'Abyssal whip' });
    expectWikiAnchor(chipLink, WIKI_URL);

    expectCanonicalWikiLinks(container, [WIKI_URL]);
  });

  it('clicking a Screener name link does not open the drawer', async () => {
    const user = userEvent.setup();
    api.getScreener.mockResolvedValue({ data: { items: [WHIP], total: 1, history_coverage: 3 } });
    const { container } = renderScreener();

    await waitFor(() => expect(tableRows(container)).toHaveLength(1));
    await user.click(within(tableRows(container)[0]).getByRole('link', { name: 'Abyssal whip' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('High Alch rows link the name and keep the other cells outside it', async () => {
    api.getAlch.mockResolvedValue({
      data: { items: [WHIP, UNLINKED], total: 2, natureRunePrice: 10, fireRunePrice: 1 }
    });
    // The page reads the app layout (Ledger, set above: the table arrangement).
    const { container } = render(
      <LayoutProvider>
        <HighAlch />
      </LayoutProvider>
    );

    await waitFor(() => expect(tableRows(container)).toHaveLength(2));
    const whipRow = tableRows(container).find((row) => row.textContent.includes('Abyssal whip'));
    expectWikiAnchor(within(whipRow).getByRole('link', { name: 'Abyssal whip' }), WIKI_URL);
    expect(whipRow.querySelectorAll('a[href]')).toHaveLength(1);
    expectCanonicalWikiLinks(container, [WIKI_URL]);
  });

  it('Shop deals rows link the name and the shop', async () => {
    const shopItem = {
      item_id: 231,
      name: 'Snape grass',
      icon: null,
      wiki_url: WIKI_URL,
      shop_wiki_url: SHOP_URL,
      shop_page: 'Nardah Herbologist',
      shop_price: 2,
      ge_price: 330,
      currency: 'coins',
      stock: 10,
      stock_infinite: false,
      profit_per_unit: 328,
      margin_pct: 99.4,
      profit_per_stock: 3280
    };
    api.getShopDeals.mockResolvedValue({
      data: {
        items: [
          shopItem,
          {
            ...shopItem,
            item_id: 453,
            name: 'Coal',
            wiki_url: null,
            shop_page: '',
            shop_wiki_url: null
          }
        ],
        total: 2
      }
    });
    const { container } = render(
      <LayoutProvider>
        <ShopDeals />
      </LayoutProvider>
    );

    await waitFor(() => expect(tableRows(container)).toHaveLength(2));
    const row = tableRows(container).find((r) => r.textContent.includes('Snape grass'));
    expectWikiAnchor(within(row).getByRole('link', { name: 'Snape grass' }), WIKI_URL);
    expectWikiAnchor(within(row).getByRole('link', { name: 'Nardah Herbologist' }), SHOP_URL);
    expect(row.querySelectorAll('a[href]')).toHaveLength(2);

    // The shop link is the target, not the row: it opens the wiki page.
    const user = userEvent.setup();
    await user.click(within(row).getByRole('link', { name: 'Nardah Herbologist' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // No resolved pages: the name and the shop stay text.
    const coalRow = tableRows(container).find((r) => r.textContent.includes('Coal'));
    expect(coalRow.querySelectorAll('a[href]')).toHaveLength(0);
    expectCanonicalWikiLinks(container, [WIKI_URL, SHOP_URL]);
  });

  it('Saved items link the name; an item without wiki_url has no anchor', async () => {
    api.getSavedItems.mockResolvedValue({
      data: {
        items: [
          { id: 1, item_name: 'Abyssal whip', api_item_id: '4151', quantity: 2, group_name: null, wiki_url: WIKI_URL },
          { id: 2, item_name: 'Coal', api_item_id: '453', quantity: 5, group_name: null, wiki_url: null }
        ]
      }
    });
    api.getSavedGroups.mockResolvedValue({ data: { groups: [] } });
    const { container } = render(
      <MemoryRouter>
        <SavedItems />
      </MemoryRouter>
    );

    const whipRow = (await screen.findByText('Abyssal whip')).closest('li');
    expectWikiAnchor(within(whipRow).getByRole('link', { name: 'Abyssal whip' }), WIKI_URL);
    expect(whipRow.querySelectorAll('a[href]')).toHaveLength(1);

    const coalRow = screen.getByText('Coal').closest('li');
    expect(coalRow.querySelectorAll('a[href]')).toHaveLength(0);
    expectCanonicalWikiLinks(container, [WIKI_URL]);
  });

  it('Frequent items link the name', async () => {
    api.getFrequentItems.mockResolvedValue({
      data: {
        items: [
          {
            id: 1,
            item_name: 'Abyssal whip',
            api_item_id: '4151',
            is_pinned: false,
            last_searched: '2026-12-17T00:00:00Z',
            search_count: 3,
            wiki_url: WIKI_URL
          },
          {
            id: 2,
            item_name: 'Coal',
            api_item_id: '453',
            is_pinned: false,
            last_searched: '2026-12-16T00:00:00Z',
            search_count: 1,
            wiki_url: null
          }
        ]
      }
    });
    // The page now teaches its next action (a route of its own), so it reads
    // inside a router.
    const { container } = render(
      <MemoryRouter>
        <FrequentItems />
      </MemoryRouter>
    );

    // The list is the shared table: the item's name is its wiki link, and an
    // item without one stays text.
    const link = await screen.findByRole('link', { name: 'Abyssal whip' });
    expectWikiAnchor(link, WIKI_URL);
    expect(link.closest('.data-table-card, .data-table-row')).not.toBeNull();
    expect(screen.queryByRole('link', { name: 'Coal' })).not.toBeInTheDocument();
    expect(screen.getByText('Coal').closest('.data-table-card, .data-table-row')).not.toBeNull();
    expectCanonicalWikiLinks(container, [WIKI_URL]);
  });

  it('Collection items and picker results link the name', async () => {
    const user = userEvent.setup();
    api.getCollection.mockResolvedValue({
      data: {
        id: 1,
        collection_name: 'Gear',
        notes: '',
        items: [
          { id: 11, collection_id: 1, item_name: 'Abyssal whip', api_item_id: '4151', quantity: 2, sort_order: 1, wiki_url: WIKI_URL },
          { id: 12, collection_id: 1, item_name: 'Coal', api_item_id: '453', quantity: 5, sort_order: 2, wiki_url: null }
        ]
      }
    });
    api.getPrices.mockResolvedValue({
      data: { prices: { '4151': { price: 100 }, '453': { price: 50 } } }
    });
    api.searchItems.mockResolvedValue({
      data: { items: [{ id: 4151, name: 'Abyssal whip', icon: null, wiki_url: WIKI_URL }] }
    });

    render(
      <MemoryRouter initialEntries={['/collections/1']}>
        <Routes>
          <Route path="/collections/:id" element={<CollectionDetail />} />
        </Routes>
      </MemoryRouter>
    );

    // The item rows are the shared table's (a card grid in the default
    // layout): the name is its wiki link, and the row holds no other link.
    const itemRow = (await screen.findByText('Abyssal whip')).closest('.data-table-card, .data-table-row');
    expectWikiAnchor(within(itemRow).getByRole('link', { name: 'Abyssal whip' }), WIKI_URL);
    expect(itemRow.querySelectorAll('a[href]')).toHaveLength(1);
    expect(screen.getByText('Coal').closest('.data-table-card, .data-table-row').querySelectorAll('a[href]')).toHaveLength(0);

    // The add dialog holds the shared picker: its answers are the shared
    // table too, and a row's name is its wiki link. The dialog renders into
    // the body, outside this container.
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    const pick = await screen.findByRole('button', { name: 'Choose this item' });
    const pickerRow = pick.closest('.data-table-row');
    expectWikiAnchor(within(pickerRow).getByRole('link', { name: 'Abyssal whip' }), WIKI_URL);

    expectCanonicalWikiLinks(document.body, [WIKI_URL]);
  });

  it('the guide row links its name with the shared WikiLink and the link does not open the guide', async () => {
    const user = userEvent.setup();
    const guide = {
      id: 3,
      name: 'Cleaning guam leaves',
      category: 'Herblore',
      members: false,
      profit_per_hour_stated: 1000,
      wiki_url: WIKI_URL,
      requirements: []
    };
    api.getGuides.mockResolvedValue({ data: { guides: [guide], total: 1 } });
    const { container } = render(
      <MemoryRouter>
        <Guides />
      </MemoryRouter>
    );

    // The list is the shared table: the guide's name is the row's wiki link.
    const link = await screen.findByRole('link', { name: 'Cleaning guam leaves' });
    expect(link).toHaveClass('wiki-link');
    expect(link.closest('.data-table-card, .data-table-row')).not.toBeNull();
    expectWikiAnchor(link, WIKI_URL);

    await user.click(link);
    expect(api.getGuide).not.toHaveBeenCalled();
    expect(container.querySelector('.guide-detail')).toBeNull();
    expectCanonicalWikiLinks(container, [WIKI_URL]);
  });
});
