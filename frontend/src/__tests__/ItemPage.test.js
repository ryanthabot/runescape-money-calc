import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Search from '../pages/Search';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';

// The reported-trade feed's snapshot for the whip.
const LIVE = {
  fetchedAt: '2026-12-20T12:00:00Z',
  stale: false,
  prices: {
    '4151': {
      buy: 69841,
      buyTime: '2026-12-20T11:00:00Z',
      sell: 75000,
      sellTime: '2026-12-20T11:58:00Z',
      avg5m: null,
      avg1h: null,
      source: 'reported-trades'
    }
  }
};

const ITEM = {
  id: 4151,
  name: 'Abyssal whip',
  description: 'A weapon from the abyss.',
  members: true,
  icon: null,
  wiki_url: WIKI_URL,
  current: { price: 1600000, trend: 'neutral' },
  highAlch: 72000,
  lowAlch: 48000,
  buyLimit: 4,
  volume: null,
  exchange_status: null
};

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Search />
    </MemoryRouter>
  );
}

const calculator = () => screen.getByRole('heading', { name: 'Quantity calculator' }).closest('section');

describe('the item page (/search?item=)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApiErrorMessage.mockImplementation(
      (err, fallback) => err?.response?.data?.error?.message || err?.message || fallback
    );
    api.getSearchItem.mockResolvedValue({ data: ITEM });
    api.searchItems.mockResolvedValue({ data: { items: [ITEM] } });
    api.createSavedItem.mockResolvedValue({ data: {} });
    api.getLivePrices.mockResolvedValue({ data: LIVE });
  });

  it('opens the item the address names: the header, both sides of the market, what to offer, the history, the facts, the sources and the calculator', async () => {
    renderAt('/search?item=4151');

    const title = await screen.findByRole('heading', { level: 2, name: 'Abyssal whip' });
    expect(api.getSearchItem).toHaveBeenCalledWith(4151);
    expect(title).toBeInTheDocument();
    expect(screen.getByText('A weapon from the abyss.')).toBeInTheDocument();
    expect(screen.getAllByText('Data from the RuneScape Wiki').length).toBeGreaterThan(0);

    // Members is a fact, not a meaning: the neutral badge.
    expect(screen.getByText('Members', { selector: '.rs-badge' })).not.toHaveClass('rs-badge--gold');

    // "View on wiki" is an outline button, and still opens outside the app.
    const wiki = screen.getByRole('link', { name: 'View on wiki' });
    expect(wiki).toHaveAttribute('href', WIKI_URL);
    expect(wiki).toHaveAttribute('target', '_blank');
    expect(wiki).toHaveClass('ds-btn');

    expect(screen.getByRole('region', { name: 'Live prices' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Instant buy' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Instant sell' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'What to offer' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Price history' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Facts' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Where it comes from' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Quantity calculator' })).toBeInTheDocument();

    const facts = screen.getByRole('region', { name: 'Facts' });
    expect(within(facts).getByText('Guide price (daily)')).toBeInTheDocument();
    expect(await within(facts).findByText('1.6m gp')).toBeInTheDocument();
    expect(within(facts).getByText('72k gp')).toBeInTheDocument();
    expect(within(facts).getByText('48k gp')).toBeInTheDocument();
    expect(within(facts).getByText('4', { selector: '.stat-value' })).toBeInTheDocument();
    expect(within(facts).getByText('per 4 hours')).toBeInTheDocument();

    // The item page is its own page: the market home's search is not on it,
    // and a player who arrived by the address has no results to go back to.
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Search results' })).not.toBeInTheDocument();
  });

  it('a result row opens its item at once, hands the focus to the title, and Search results comes back to the same list', async () => {
    const user = userEvent.setup();
    renderAt('/search');
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.click(await screen.findByRole('button', { name: 'Open this item' }));

    const title = await screen.findByRole('heading', { level: 2, name: 'Abyssal whip' });
    // The row is the catalogue's own answer for the item: the page opens on
    // it without asking again, and the title says where the player landed.
    expect(api.getSearchItem).not.toHaveBeenCalled();
    expect(title).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Search results' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Search results' }));
    expect(screen.getByRole('search')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Open this item' })).toBeInTheDocument();
    expect(screen.getByLabelText('Search items')).toHaveValue('whip');
    // The same results, without asking again.
    expect(api.searchItems).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('heading', { level: 2, name: 'Abyssal whip' })).not.toBeInTheDocument();
  });

  it('an address that names no item keeps the market home and says so', () => {
    renderAt('/search?item=abc');
    expect(screen.getByRole('alert')).toHaveTextContent('Item not found.');
    expect(screen.getByLabelText('Search items')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Search' })).toBeInTheDocument();
    expect(api.getSearchItem).not.toHaveBeenCalled();
  });

  it('an item that cannot be read is the error state over the home, and Retry asks again', async () => {
    api.getSearchItem.mockRejectedValueOnce({
      response: { status: 502, data: { error: { message: 'The item catalogue could not be reached.' } } }
    });
    renderAt('/search?item=4151');

    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('The item catalogue could not be reached.')).toBeInTheDocument();
    expect(screen.getByLabelText('Search items')).toBeInTheDocument();

    fireEvent.click(retry);
    expect(await screen.findByRole('heading', { level: 2, name: 'Abyssal whip' })).toBeInTheDocument();
    expect(api.getSearchItem).toHaveBeenCalledTimes(2);
  });

  it('an unknown guide price is the em dash, and so is every total built on it', async () => {
    api.getSearchItem.mockResolvedValue({
      data: { ...ITEM, current: { price: 0, trend: 'neutral' }, highAlch: 0, lowAlch: 0 }
    });
    renderAt('/search?item=4151');

    const facts = await screen.findByRole('region', { name: 'Facts' });
    expect(await within(facts).findByText('No guide price yet')).toBeInTheDocument();
    expect(within(facts).getAllByText('—')).toHaveLength(3);
    expect(within(facts).queryByText('0 gp')).not.toBeInTheDocument();
    // The buy limit and the members flag are still known.
    expect(within(facts).getByText('4', { selector: '.stat-value' })).toBeInTheDocument();

    const section = calculator();
    expect(await within(section).findByText('No guide price yet')).toBeInTheDocument();
    expect(within(section).getAllByText('—')).toHaveLength(2);
    expect(within(section).queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('the calculator works the stack out from the quantity or from a budget, and Save Item keeps the quantity', async () => {
    const user = userEvent.setup();
    api.getSearchItem.mockResolvedValue({ data: { ...ITEM, current: { price: 100, trend: 'neutral' } } });
    renderAt('/search?item=4151');
    await screen.findByRole('heading', { level: 2, name: 'Abyssal whip' });

    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    const section = calculator();
    expect(await within(section).findByText('200 gp')).toBeInTheDocument();
    expect(within(section).getByText('2 × 100 gp')).toBeInTheDocument();
    expect(within(section).getByText('144k gp')).toBeInTheDocument();
    expect(within(section).getByText('Within the limit of 4 per 4 hours')).toBeInTheDocument();

    // A budget, in the short forms every money field takes, sets the
    // quantity it buys.
    await user.type(screen.getByLabelText('Spend (gp)'), '2.5k');
    expect(within(section).getByText('25', { selector: '.stat-value' })).toBeInTheDocument();
    expect(within(section).getByText('25 × 100 gp')).toBeInTheDocument();
    expect(within(section).getByText('Over the limit of 4 per 4 hours: about 7 windows')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save Item' }));
    await waitFor(() =>
      expect(api.createSavedItem).toHaveBeenCalledWith({
        item_name: 'Abyssal whip',
        api_item_id: 4151,
        quantity: 25
      })
    );
    expect(screen.getByText('Item saved successfully!')).toHaveAttribute('role', 'status');
  });

  it('a failed save is said where the button is', async () => {
    const user = userEvent.setup();
    api.createSavedItem.mockRejectedValueOnce({
      response: { data: { error: { message: 'Saved items are unavailable.' } } }
    });
    renderAt('/search?item=4151');
    await screen.findByRole('heading', { level: 2, name: 'Abyssal whip' });

    await user.click(screen.getByRole('button', { name: 'Save Item' }));
    const notice = await screen.findByText('Saved items are unavailable.');
    expect(notice).toHaveAttribute('role', 'alert');
    expect(calculator()).toContainElement(notice);
  });

  it('labels an item Jagex removed from the exchange, and a free-to-play item as such', async () => {
    api.getSearchItem.mockResolvedValue({
      data: {
        ...ITEM,
        exchange_status: { status: 'removed', reason: 'Not in the catalogue', sweep_at: '2026-12-20T00:00:00Z' }
      }
    });
    const first = renderAt('/search?item=4151');
    const removed = await screen.findByText('Removed from the Grand Exchange');
    expect(removed).toHaveClass('rs-badge--warning');
    first.unmount();

    api.getSearchItem.mockResolvedValue({ data: { ...ITEM, members: false } });
    renderAt('/search?item=4151');
    expect(await screen.findByText('Free-to-play', { selector: '.rs-badge' })).toBeInTheDocument();
    expect(screen.queryByText('Removed from the Grand Exchange')).not.toBeInTheDocument();
  });
});
