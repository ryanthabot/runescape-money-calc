import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import ItemSourcesPanel from '../components/ItemSourcesPanel';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const HARVESTED_AT = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

const PANEL_DATA = {
  item_id: 4151,
  name: 'Abyssal whip',
  shops_harvested_at: HARVESTED_AT,
  shops: [
    {
      shop_page: 'Lumber Yard',
      shop_wiki_url: 'https://runescape.wiki/w/Lumber%20Yard',
      price: 12,
      currency: 'coins',
      stock: 30,
      stock_infinite: false
    },
    {
      shop_page: 'General store',
      shop_wiki_url: 'https://runescape.wiki/w/General%20store',
      price: 9,
      currency: 'RuneCoins',
      stock: null,
      stock_infinite: true
    }
  ],
  recipes: [
    {
      id: 7,
      name: 'Whip crafting',
      quantity: 2,
      wiki_url: null,
      source: 'custom',
      is_yours: true
    },
    {
      id: 3,
      name: 'Headless shafts',
      quantity: 1,
      wiki_url: 'https://runescape.wiki/w/Money%20making%20guide/Fletching%20headless%20arrows',
      source: 'seed',
      is_yours: false
    }
  ]
};

function shop(index, overrides = {}) {
  return {
    shop_page: `Shop ${index}`,
    shop_wiki_url: `https://runescape.wiki/w/Shop_${index}`,
    price: 100 + index,
    currency: 'coins',
    stock: 10,
    stock_infinite: false,
    ...overrides
  };
}

function method(index, overrides = {}) {
  return {
    id: index,
    name: `Method ${index}`,
    quantity: 1,
    wiki_url: null,
    source: 'seed',
    is_yours: false,
    ...overrides
  };
}

function renderPanel(itemId = 4151) {
  return render(
    <MemoryRouter>
      <ItemSourcesPanel itemId={itemId} />
    </MemoryRouter>
  );
}

describe('ItemSourcesPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a loading state initially', () => {
    api.getItemSources.mockReturnValue(new Promise(() => {}));
    renderPanel();
    expect(screen.getByText(/loading sources/i)).toBeInTheDocument();
    expect(screen.getByText('Where it comes from')).toBeInTheDocument();
  });

  it('renders both groups from the answer', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();

    expect(await screen.findByText('Sold by')).toBeInTheDocument();
    expect(screen.getByText('Made by')).toBeInTheDocument();
    expect(screen.getByText('Lumber Yard')).toBeInTheDocument();
    expect(screen.getByText('12 gp')).toBeInTheDocument();
    // The wiki's kind is said once, as the label of the price column.
    expect(screen.getAllByText('store price (wiki)')).toHaveLength(1);
    expect(screen.getByText('30 in stock')).toBeInTheDocument();
    expect(screen.getByText('infinite stock')).toBeInTheDocument();
    expect(screen.getByText('Whip crafting')).toBeInTheDocument();
    expect(screen.getByText('×2')).toBeInTheDocument();
    expect(screen.getByText('your method')).toBeInTheDocument();
    expect(screen.getByText('×1')).toBeInTheDocument();
    expect(screen.getAllByText('Data from the RuneScape Wiki').length).toBeGreaterThan(0);
  });

  it('is a named region of labelled groups', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();

    const region = await screen.findByRole('region', { name: 'Where it comes from' });
    expect(region).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Sold by' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Made by' })).toBeInTheDocument();
  });

  it('links each shop through its wiki page address', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();

    const link = await screen.findByRole('link', { name: 'Lumber Yard' });
    expect(link).toHaveAttribute('href', 'https://runescape.wiki/w/Lumber%20Yard');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('prices stock sold in another currency in that currency, not in gp', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();

    expect(await screen.findByText('9 RuneCoins')).toBeInTheDocument();
    expect(screen.queryByText('9 gp')).not.toBeInTheDocument();
  });

  it('claims nothing about the stock of a finite row that carries no number', async () => {
    api.getItemSources.mockResolvedValue({
      data: {
        ...PANEL_DATA,
        recipes: [],
        shops: [shop(1, { shop_page: 'Quiet shop', stock: null, stock_infinite: false })]
      }
    });
    renderPanel();

    expect(await screen.findByText('Quiet shop')).toBeInTheDocument();
    expect(screen.queryByText(/in stock/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/null/)).not.toBeInTheDocument();
  });

  it('deep-links each method into the app, without a second wiki link', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();

    const row = await screen.findByRole('link', { name: /Whip crafting/ });
    expect(row).toHaveAttribute('href', '/methods?method=7');
    // The row adds no second link: the method's wiki page is the detail's link.
    expect(screen.queryByRole('link', { name: /Fletching headless arrows/i })).not.toBeInTheDocument();
  });

  it('shows how long ago the shops were harvested', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    renderPanel();

    expect(await screen.findByText(/shop prices harvested .* ago/i)).toBeInTheDocument();
  });

  it('renders one group alone', async () => {
    api.getItemSources.mockResolvedValue({
      data: { ...PANEL_DATA, recipes: [] }
    });
    renderPanel();

    expect(await screen.findByText('Sold by')).toBeInTheDocument();
    expect(screen.queryByText('Made by')).not.toBeInTheDocument();
  });

  it('folds the rows past the first eight behind a control that reveals them', async () => {
    const shops = Array.from({ length: 11 }, (_, index) => shop(index));
    api.getItemSources.mockResolvedValue({
      data: { ...PANEL_DATA, shops, recipes: [] }
    });
    renderPanel();

    const more = await screen.findByRole('button', { name: 'Show 3 more shops' });
    expect(screen.getAllByRole('link', { name: /^Shop / })).toHaveLength(8);
    expect(more).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(more);
    expect(screen.getAllByRole('link', { name: /^Shop / })).toHaveLength(11);
    const fewer = screen.getByRole('button', { name: 'Show fewer' });
    expect(fewer).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(fewer);
    expect(screen.getAllByRole('link', { name: /^Shop / })).toHaveLength(8);
  });

  it('folds a long list of methods the same way, and folds again for the next item', async () => {
    api.getItemSources.mockResolvedValue({
      data: { ...PANEL_DATA, shops: [], recipes: Array.from({ length: 9 }, (_, i) => method(i)) }
    });
    const { rerender } = renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: 'Show 1 more method' }));
    expect(screen.getAllByRole('link', { name: /^Method / })).toHaveLength(9);

    api.getItemSources.mockResolvedValue({
      data: {
        ...PANEL_DATA,
        shops: [],
        recipes: Array.from({ length: 9 }, (_, i) => method(i + 20))
      }
    });
    rerender(
      <MemoryRouter>
        <ItemSourcesPanel itemId={53} />
      </MemoryRouter>
    );
    // The next item starts folded, with its own rows.
    expect(await screen.findByRole('button', { name: 'Show 1 more method' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Method 0' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Method 20/ })).toBeInTheDocument();
  });

  it('renders the empty state only when both groups are empty', async () => {
    api.getItemSources.mockResolvedValue({
      data: { ...PANEL_DATA, shops: [], recipes: [] }
    });
    renderPanel();

    expect(
      await screen.findByText("No shop or method in the app's data mentions this item yet")
    ).toBeInTheDocument();
    expect(screen.queryByText('Sold by')).not.toBeInTheDocument();
    expect(screen.queryByText('Made by')).not.toBeInTheDocument();
  });

  it('teaches the next step from the empty state', async () => {
    api.getItemSources.mockResolvedValue({
      data: { ...PANEL_DATA, shops: [], recipes: [] }
    });
    renderPanel();

    expect(await screen.findByRole('link', { name: 'Shops' })).toHaveAttribute('href', '/shops');
    expect(screen.getByRole('link', { name: 'Methods' })).toHaveAttribute('href', '/methods');
  });

  it('shows an error state with a working Retry button', async () => {
    api.getItemSources.mockRejectedValueOnce(new Error('boom'));
    renderPanel();

    const retry = await screen.findByRole('button', { name: /retry/i });
    expect(screen.getByText('boom')).toBeInTheDocument();

    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    fireEvent.click(retry);
    expect(await screen.findByText('Sold by')).toBeInTheDocument();
    expect(api.getItemSources).toHaveBeenCalledTimes(2);
  });

  it('requests once per item and never on a timer', async () => {
    api.getItemSources.mockResolvedValue({ data: PANEL_DATA });
    const { rerender } = renderPanel();

    await screen.findByText('Sold by');
    rerender(
      <MemoryRouter>
        <ItemSourcesPanel itemId={4151} />
      </MemoryRouter>
    );
    expect(api.getItemSources).toHaveBeenCalledTimes(1);
  });
});
