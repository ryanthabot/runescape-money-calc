import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Search from '../pages/Search';
import HighAlch from '../pages/HighAlch';
import Screener from '../pages/Screener';
import ShopDeals from '../pages/ShopDeals';
import Methods from '../pages/Methods';
import Guides from '../pages/Guides';
import MyMethods from '../pages/MyMethods';
import ShareImport from '../pages/ShareImport';
import CollectionDetail from '../pages/CollectionDetail';

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';
const SHOP_URL = 'https://runescape.wiki/w/Nardah%20Herbologist';
const ATTRIBUTION = 'Data from the RuneScape Wiki';

function expectWikiLink(href = WIKI_URL) {
  expect(screen.getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', href);
}

function expectAttribution() {
  expect(screen.getAllByText(ATTRIBUTION).length).toBeGreaterThan(0);
}

// Pages that read URL parameters (deep links) need a router around them.
function renderInRouter(ui) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

// Shop deals reads the app layout: Ledger reads as a table, so its rows exist.
function renderShopDeals() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <LayoutProvider>
      <ShopDeals />
    </LayoutProvider>
  );
}

// The Screener reads the app layout the same way (its rows exist in Ledger).
function renderScreener() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <LayoutProvider>
      <Screener />
    </LayoutProvider>
  );
}

// High Alch reads the app layout too (Ledger: the table arrangement, so its
// rows exist), as the Screener does.
function renderHighAlch() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <LayoutProvider>
      <HighAlch />
    </LayoutProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // Every page polls a status endpoint on mount; idle is the quiet answer.
  api.getMethodsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
  api.getGuidesSyncStatus.mockResolvedValue({ data: { status: 'idle' } });
  api.getShopsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
  api.getMarketSummary.mockResolvedValue({
    data: { most_active: [], potential_deals: [], refresh: null, backfill: { state: null } }
  });
  api.getMarketIndexes.mockResolvedValue({ data: { indexes: [] } });
  api.getItemHistory.mockResolvedValue({ data: { points: [] } });
});

describe('item detail drawers', () => {
  it('Search shows the item wiki link and the attribution', async () => {
    api.searchItems.mockResolvedValue({
      data: {
        items: [
          {
            id: 4151,
            name: 'Abyssal whip',
            description: '',
            icon: null,
            members: true,
            wiki_url: WIKI_URL,
            current: { price: 100, trend: 'neutral' },
            highAlch: 1,
            lowAlch: 0,
            buyLimit: 1
          }
        ]
      }
    });
    renderInRouter(<Search />);

    await userEvent.type(screen.getByLabelText('Search items'), 'whip');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    // The results are the shared table: the item's name is its wiki link, and
    // the row's button opens the item page.
    await userEvent.click(await screen.findByRole('button', { name: 'Open this item' }));

    expectWikiLink();
    expectAttribution();
  });

  it('High Alch shows the item wiki link and the attribution', async () => {
    api.getAlch.mockResolvedValue({
      data: {
        items: [
          {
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
            members: true
          }
        ],
        total: 1,
        natureRunePrice: 10,
        fireRunePrice: 1
      }
    });
    renderHighAlch();

    // The name is its own wiki link now (and stops the row click), so open
    // the drawer from the row itself.
    await userEvent.click((await screen.findByText('Abyssal whip')).closest('tr'));

    expectWikiLink();
    expectAttribution();
  });

  it('Screener shows the item wiki link and the attribution', async () => {
    api.getScreener.mockResolvedValue({
      data: {
        items: [
          {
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
            highalch: 0,
            limit: null,
            members: true
          }
        ],
        total: 1,
        history_coverage: 3
      }
    });
    renderScreener();

    // The name is its own wiki link now (and stops the row click), so open
    // the drawer from the row itself.
    await userEvent.click((await screen.findByText('Abyssal whip')).closest('tr'));

    expectWikiLink();
    expectAttribution();
  });

  it('Shop Deals shows the item and shop wiki links and the attribution', async () => {
    api.getShopDeals.mockResolvedValue({
      data: {
        items: [
          {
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
          }
        ],
        total: 1
      }
    });
    renderShopDeals();

    // The name is its own wiki link now (and stops the row click), so open
    // the drawer from the row itself.
    await userEvent.click((await screen.findByText('Snape grass')).closest('tr'));

    expectWikiLink();
    expect(screen.getByRole('link', { name: 'View this shop on wiki' })).toHaveAttribute(
      'href',
      SHOP_URL
    );
    expectAttribution();
  });
});

describe('method and guide detail views', () => {
  it('Methods shows the wiki link in the detail pane and the attribution', async () => {
    api.getMethods.mockResolvedValue({
      data: {
        methods: [
          {
            id: 7,
            name: 'Steel bars',
            source: 'wiki-mmg',
            wiki_url: WIKI_URL,
            inputs: [],
            outputs: [],
            requirements: []
          }
        ],
        total: 1
      }
    });
    renderInRouter(<Methods />);

    // The list is the shared table and the method's name is its wiki link
    // now (the link is the target, not the row), so the row's own button
    // opens the detail.
    await userEvent.click(await screen.findByRole('button', { name: 'Open this method' }));

    expectWikiLink();
    expectAttribution();
  });

  it('Guides shows the wiki link in the detail pane and the attribution', async () => {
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
    api.getGuide.mockResolvedValue({ data: guide });
    renderInRouter(<Guides />);

    await userEvent.click(await screen.findByRole('button', { name: 'Open this guide' }));

    expectWikiLink();
    expectAttribution();
  });

  it('My Methods previews the optional wiki link in the editor', async () => {
    api.getMethods.mockResolvedValue({
      data: {
        methods: [
          {
            id: 9,
            name: 'Mine',
            source: 'custom',
            wiki_url: WIKI_URL,
            inputs: [],
            outputs: [],
            requirements: []
          }
        ]
      }
    });
    // The list reads the app layout; the editor opens as a dialog.
    render(
      <LayoutProvider>
        <MyMethods />
      </LayoutProvider>
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));

    expectWikiLink();
  });

  it('Share import previews the method wiki link', () => {
    const code = self.MethodCodec.encodeMethod({
      name: 'Shared method',
      members: true,
      inputs: [],
      outputs: [],
      wiki_url: WIKI_URL
    });
    window.location.hash = `#${code}`;

    render(
      <LayoutProvider>
        <ShareImport />
      </LayoutProvider>
    );

    expectWikiLink();
    window.location.hash = '';
  });
});

describe('collection detail', () => {
  it('carries the attribution', async () => {
    api.getCollection.mockResolvedValue({
      data: { id: 1, collection_name: 'Gear', notes: '', items: [] }
    });
    render(
      <MemoryRouter initialEntries={['/collections/1']}>
        <Routes>
          <Route path="/collections/:id" element={<CollectionDetail />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(ATTRIBUTION)).toBeInTheDocument();
  });
});
