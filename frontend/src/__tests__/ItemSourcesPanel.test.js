import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import ItemSourcesPanel from '../components/ItemSourcesPanel';

vi.mock('../api');

const PANEL_DATA = {
  item_id: 4151,
  name: 'Abyssal whip',
  shops_harvested_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  shops: [
    {
      shop_page: 'Battle Rod Store',
      shop_wiki_url: 'https://runescape.wiki/w/Battle%20Rod%20Store',
      price: 120000,
      currency: 'coins',
      stock: 7,
      stock_infinite: false
    },
    {
      shop_page: 'Bottomless pit',
      shop_wiki_url: 'https://runescape.wiki/w/Bottomless%20pit',
      price: 10,
      currency: 'chimes',
      stock: null,
      stock_infinite: true
    }
  ],
  recipes: [
    { id: 7, name: 'Whip duplication rig', quantity: 2, wiki_url: null, source: 'custom', is_yours: true },
    { id: 9, name: 'Headless shafts', quantity: 1, wiki_url: 'https://runescape.wiki/w/Fletching', source: 'seed', is_yours: false }
  ]
};

function renderPanel(itemId = 4151) {
  return render(
    <MemoryRouter initialEntries={['/search']}>
      <ItemSourcesPanel itemId={itemId} />
    </MemoryRouter>
  );
}

describe('ItemSourcesPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  });

  it('shows a loading state initially', () => {
    api.getItemSources.mockReturnValue(new Promise(() => {}));
    renderPanel();
    expect(screen.getByText('Where it comes from')).toBeInTheDocument();
    expect(screen.getByLabelText(/loading where the item comes from/i)).toBeInTheDocument();
  });

  it('renders both groups with prices, stock, currency, quantity and the yours badge', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();

    expect(await screen.findByText('Sold by')).toBeInTheDocument();
    expect(screen.getByText('Made by')).toBeInTheDocument();

    // Shop rows: price through formatGp with its kind label, stock and currency
    expect(screen.getByText('120,000 gp')).toBeInTheDocument();
    expect(screen.getAllByText('store price (wiki)').length).toBe(2);
    expect(screen.getByText('7 in stock')).toBeInTheDocument();
    expect(screen.getByText('infinite stock')).toBeInTheDocument();
    expect(screen.getByText('chimes')).toBeInTheDocument(); // non-coins currency shown
    expect(screen.queryByText('coins')).not.toBeInTheDocument(); // coins currency hidden

    // Recipe rows: quantity made per iteration and the yours badge
    expect(screen.getByText('×2')).toBeInTheDocument();
    expect(screen.getByText('×1')).toBeInTheDocument();
    expect(screen.getByText('your method')).toBeInTheDocument();
  });

  it('links the shop name to its wiki page and the recipe to the method deep link', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();

    const shopLink = await screen.findByRole('link', { name: /Battle Rod Store/ });
    expect(shopLink).toHaveAttribute('href', 'https://runescape.wiki/w/Battle%20Rod%20Store');

    const recipeLink = screen.getByRole('link', { name: /Whip duplication rig/ });
    expect(recipeLink).toHaveAttribute('href', '/methods?method=7');
  });

  it('shows the harvested age from shops_harvested_at', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();
    expect(await screen.findByText(/harvested 2 hr ago/)).toBeInTheDocument();
    expect(screen.getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
  });

  it('caps the shop list at eight rows and counts the rest', async () => {
    const shops = Array.from({ length: 10 }, (_, i) => ({
      shop_page: `Shop ${i + 1}`,
      shop_wiki_url: `https://runescape.wiki/w/Shop_${i + 1}`,
      price: i + 1,
      currency: 'coins',
      stock: 5,
      stock_infinite: false
    }));
    api.getItemSources.mockResolvedValue({ data: { ...PANEL_DATA, shops, recipes: [] } });
    renderPanel();

    expect(await screen.findByText('and 2 more shops')).toBeInTheDocument();
    expect(screen.queryByText('Shop 9')).not.toBeInTheDocument();
  });

  it('renders one group alone and hides the other', async () => {
    const recipesOnly = api.getItemSources.mockResolvedValue({ data: { ...PANEL_DATA, shops: [] } });
    const first = renderPanel();
    expect(await screen.findByText('Made by')).toBeInTheDocument();
    expect(screen.queryByText('Sold by')).not.toBeInTheDocument();
    first.unmount();

    recipesOnly.mockResolvedValue({ data: { ...PANEL_DATA, recipes: [] } });
    renderPanel();
    expect(await screen.findAllByText('Sold by')).toHaveLength(1);
    expect(screen.queryByText('Made by')).not.toBeInTheDocument();
  });

  it('renders the empty state only when both groups are empty', async () => {
    api.getItemSources.mockResolvedValue({
      data: { item_id: 4151, name: 'Abyssal whip', shops_harvested_at: null, shops: [], recipes: [] }
    });
    renderPanel();
    expect(
      await screen.findByText("No shop or method in the app's data mentions this item yet")
    ).toBeInTheDocument();
    expect(screen.queryByText('Sold by')).not.toBeInTheDocument();
    expect(screen.queryByText('Made by')).not.toBeInTheDocument();
  });

  it('shows an error state with a working Retry button', async () => {
    api.getItemSources.mockRejectedValueOnce(new Error('backend down'));
    renderPanel();
    const retry = await screen.findByRole('button', { name: /retry/i });
    expect(screen.getByText('backend down')).toBeInTheDocument();

    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    fireEvent.click(retry);
    expect(await screen.findByText('Sold by')).toBeInTheDocument();
    expect(api.getItemSources).toHaveBeenCalledTimes(2);
  });

  it('requests sources once per mount and never on a timer', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();
    expect(await screen.findByText('Sold by')).toBeInTheDocument();
    expect(api.getItemSources).toHaveBeenCalledTimes(1);
    expect(api.getItemSources).toHaveBeenCalledWith(4151);

    // Loaded: advance a refresh-interval's worth of time; no polling restarts.
    vi.useFakeTimers();
    vi.advanceTimersByTime(20 * 60 * 1000);
    expect(api.getItemSources).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
