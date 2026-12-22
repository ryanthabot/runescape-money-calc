import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ItemPicker from '../components/ItemPicker';
import { searchItems } from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((err, fallback) => err?.message || fallback)
  });
});

const ITEMS = [
  { id: 1, name: 'Abyssal whip', icon: 'whip.png', current: { price: 100 }, highAlch: 72000, wiki_url: null },
  { id: 2, name: 'Iron arrow', icon: 'arrow.png', current: { price: 45 }, highAlch: 1, wiki_url: null },
  { id: 3, name: 'Unpriced thing', icon: 'thing.png', current: {}, highAlch: 0, wiki_url: null }
];

const COLUMNS = [
  {
    key: 'alch',
    label: 'High Alch',
    numeric: true,
    sortable: true,
    value: (item) => (item.highAlch > 0 ? item.highAlch : null),
    render: (item) => (item.highAlch > 0 ? `${item.highAlch} gp` : 'No High Alch')
  }
];

async function search(user, term = 'arrow') {
  await user.type(screen.getByRole('textbox', { name: 'Search items' }), term);
  await user.click(screen.getByRole('button', { name: 'Search' }));
}

describe('ItemPicker', () => {
  const user = userEvent.setup();

  beforeEach(() => {
    vi.clearAllMocks();
    searchItems.mockResolvedValue({ data: { items: ITEMS } });
  });

  it('teaches its own next action before any search, and sends nothing', () => {
    render(<ItemPicker onPick={vi.fn()} />);
    expect(screen.getByText('Search for an item')).toBeInTheDocument();
    expect(screen.getByText(/Type part of an item's name/)).toBeInTheDocument();
    expect(searchItems).not.toHaveBeenCalled();
  });

  it('an `intro` replaces the empty state shown before any search', () => {
    render(<ItemPicker onPick={vi.fn()} intro={<p>Find the item to alchemise.</p>} />);
    expect(screen.getByText('Find the item to alchemise.')).toBeInTheDocument();
  });

  it('searches from the button, and answers as the shared table', async () => {
    const onPick = vi.fn();
    render(<ItemPicker onPick={onPick} columns={COLUMNS} />);
    expect(document.querySelectorAll('form')).toHaveLength(0);

    await search(user);
    const row = await screen.findByRole('row', { name: /Iron arrow/ });
    expect(searchItems).toHaveBeenCalledTimes(1);
    expect(searchItems).toHaveBeenCalledWith('arrow');
    expect(screen.getByRole('table', { name: 'Search results' })).toBeInTheDocument();
    expect(within(row).getByText('1 gp')).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /Unpriced thing/ })).getByText('No High Alch')).toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('searches once from Enter in the field, which submits no form around it', async () => {
    render(<ItemPicker onPick={vi.fn()} />);
    await user.type(screen.getByRole('textbox', { name: 'Search items' }), 'arrow{Enter}');
    await screen.findByRole('row', { name: /Iron arrow/ });
    expect(searchItems).toHaveBeenCalledTimes(1);
    expect(searchItems).toHaveBeenCalledWith('arrow');
  });

  it('says so when nothing matches, and offers the search again', async () => {
    searchItems.mockResolvedValue({ data: { items: [] } });
    render(<ItemPicker onPick={vi.fn()} />);
    await search(user, 'zzz');
    expect(await screen.findByText('No items found for “zzz”')).toBeInTheDocument();
    expect(screen.getByText(/Check the spelling or try a broader term/)).toBeInTheDocument();
  });

  it('a failed search shows the error state, and Retry asks again with the same term', async () => {
    searchItems.mockRejectedValueOnce(new Error('Catalogue offline'));
    render(<ItemPicker onPick={vi.fn()} />);
    await search(user, 'whip');

    expect(await screen.findByText('Catalogue offline')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('row', { name: /Abyssal whip/ });
    expect(searchItems).toHaveBeenCalledTimes(2);
    expect(searchItems).toHaveBeenLastCalledWith('whip');
  });

  it('a row and its pick button both pick the item', async () => {
    const onPick = vi.fn();
    const { unmount } = render(<ItemPicker onPick={onPick} />);
    await search(user);
    await user.click(await screen.findByRole('row', { name: /Iron arrow/ }));
    expect(onPick).toHaveBeenCalledWith(ITEMS[1]);
    unmount();

    const onPickAgain = vi.fn();
    render(<ItemPicker onPick={onPickAgain} pickLabel="Choose this item" />);
    await search(user);
    await user.click((await screen.findAllByRole('button', { name: 'Choose this item' }))[0]);
    expect(onPickAgain).toHaveBeenCalledWith(ITEMS[0]);
    expect(screen.getAllByRole('columnheader', { name: 'Pick' })).toHaveLength(1);
  });

  it('marks the chosen row and sorts by a column’s own value, unknowns last', async () => {
    render(<ItemPicker onPick={vi.fn()} columns={COLUMNS} selectedId={2} />);
    await search(user);
    await screen.findByRole('row', { name: /Iron arrow/ });
    expect(screen.getByRole('row', { name: /Iron arrow/ })).toHaveAttribute('aria-current', 'true');

    await user.click(within(screen.getByRole('table')).getByRole('button', { name: /^High Alch/ }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0].textContent)).toEqual([
      'Abyssal whip',
      'Iron arrow',
      'Unpriced thing'
    ]);
  });

  it('with onClose it offers Cancel, which closes it without searching', async () => {
    const onClose = vi.fn();
    render(<ItemPicker onPick={vi.fn()} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(searchItems).not.toHaveBeenCalled();
  });

  it('keeps the Search button quiet while a search is out and until there is a term', async () => {
    let resolve;
    searchItems.mockReturnValue(new Promise((done) => { resolve = done; }));
    render(<ItemPicker onPick={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();

    await user.type(screen.getByRole('textbox', { name: 'Search items' }), 'whip');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('status', { name: 'Searching items' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Searching…' })).toBeDisabled();

    await waitFor(() => resolve({ data: { items: ITEMS } }));
    await screen.findByRole('row', { name: /Abyssal whip/ });
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
  });

  it('with `request` the owner keeps the request state: the picker opens on its term and reports every request it makes', async () => {
    const request = { term: 'arrow', status: 'ready', items: ITEMS, error: null };
    const onRequestChange = vi.fn();
    render(<ItemPicker onPick={vi.fn()} request={request} onRequestChange={onRequestChange} />);
    expect(screen.getByRole('textbox', { name: 'Search items' })).toHaveValue('arrow');
    expect(screen.getByRole('row', { name: /Iron arrow/ })).toBeInTheDocument();
    expect(searchItems).not.toHaveBeenCalled();

    await user.type(screen.getByRole('textbox', { name: 'Search items' }), 'head');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(searchItems).toHaveBeenCalledWith('arrowhead'));
    expect(onRequestChange).toHaveBeenCalledWith({ term: 'arrowhead', status: 'loading', items: [], error: null });
    await waitFor(() =>
      expect(onRequestChange).toHaveBeenCalledWith({
        term: 'arrowhead',
        status: 'ready',
        items: ITEMS,
        error: null
      })
    );
  });

  it('passes its class and the arrangement through, to the table', () => {
    render(<ItemPicker className="home-picker" arrangement="cards" onArrangementChange={vi.fn()} />);
    expect(document.querySelector('.item-picker')).toHaveClass('home-picker');
    expect(document.querySelector('.data-table')).toHaveClass('data-table--cards');
  });
});
