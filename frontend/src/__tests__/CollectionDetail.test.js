import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import CollectionDetail from '../pages/CollectionDetail';

const WIKI_URL = 'https://runescape.wiki/w/Abyssal_whip';

const COLLECTION = {
  id: 7,
  collection_name: 'Rare picks',
  notes: 'For the boss trip.',
  items: [
    {
      id: 11,
      collection_id: 7,
      item_name: 'Abyssal whip',
      api_item_id: '4151',
      quantity: 2,
      sort_order: 1,
      wiki_url: WIKI_URL
    },
    { id: 12, collection_id: 7, item_name: 'Coal', api_item_id: '453', quantity: 5, sort_order: 2, wiki_url: null },
    { id: 13, collection_id: 7, item_name: 'Headless shaft', api_item_id: '53', quantity: 50, sort_order: 3, wiki_url: null }
  ]
};

// The backend's answer shape: { prices: { [itemId]: { price, source } } }.
function pricesAnswer(entries) {
  const prices = {};
  entries.forEach(([id, price, source]) => {
    prices[id] = { price, source: source || 'latest' };
  });
  return { data: { prices } };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/collections/7']}>
      <LayoutProvider>
        <Routes>
          <Route path="/collections/:id" element={<CollectionDetail />} />
          <Route path="/collections" element={<p>The collections list</p>} />
        </Routes>
      </LayoutProvider>
    </MemoryRouter>
  );
}

function renderTable() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return renderPage();
}

const heroFigure = () => document.querySelector('.collection-total-figure');
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  api.getCollection.mockResolvedValue({ data: COLLECTION });
  api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000], ['53', 60]]));
});

describe('CollectionDetail in the direction', () => {
  it('is the direction’s page header, named for the collection', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'Rare picks' });

    // The page's own header (a card's head is a header too, but not this one).
    const header = document.querySelector('.page-header');
    expect(
      within(header).getByText('Every item in the collection with its quantity, and what the set costs at guide prices.')
    ).toBeInTheDocument();
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Collections' })).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Add item' })).toBeInTheDocument();
  });

  it('leads with the total in a hero region, saying what it leaves out', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');

    // 2 × 1,600,000 + 50 × 60: Coal has no price and is left out.
    await waitFor(() => expect(heroFigure()).toHaveTextContent('3,203,000 gp'));
    expect(document.querySelector('.collection-total-hint')).toHaveTextContent(
      '1 item unpriced · not counted in the total'
    );
    // The total is the page's own emphasis figure (the sheen).
    expect(heroFigure().querySelector('.rs-money--emphasis')).not.toBeNull();
  });

  it('writes an unknown total as the em dash, never 0 gp', async () => {
    api.getPrices.mockResolvedValue({ data: { prices: {} } });
    renderPage();
    await screen.findByText('Abyssal whip');

    await waitFor(() => expect(heroFigure()).toHaveTextContent('—'));
    expect(heroFigure()).not.toHaveTextContent('0');
    expect(document.querySelector('.collection-total-hint')).toHaveTextContent(
      '3 items unpriced · not counted in the total'
    );
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('holds every figure’s shape while the prices are out', async () => {
    let resolvePrices;
    api.getPrices.mockImplementation(() => new Promise((resolve) => { resolvePrices = resolve; }));

    renderPage();
    await screen.findByText('Abyssal whip');

    // The answer may only be resolved once the page has asked for it: the
    // request goes out from an effect that lands after the rows do, and a
    // runner under load can reach this line between the two.
    await waitFor(() => expect(api.getPrices).toHaveBeenCalledTimes(1));

    expect(within(heroFigure()).getByRole('img', { name: 'Loading the total' })).toBeInTheDocument();
    // Each row's unit price, kind and subtotal.
    expect(screen.getAllByRole('img', { name: 'Loading' })).toHaveLength(9);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();

    await act(async () => {
      resolvePrices(pricesAnswer([['4151', 1600000], ['53', 60]]));
    });
    await waitFor(() => expect(heroFigure()).toHaveTextContent('3,203,000 gp'));
  });

  it('keeps the collection on a failed price request, with one Retry', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));
    renderPage();

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
    expect(heroFigure()).toHaveTextContent('—');
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(heroFigure()).toHaveTextContent('3,203,000 gp'));
    expect(api.getPrices).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['cards', 'card'],
    ['ledger', 'table'],
    ['panels', 'table']
  ])('opens the items on the %s layout’s own arrangement', async (layout, kind) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    renderPage();
    await screen.findByText('Abyssal whip');

    if (kind === 'card') {
      expect(document.querySelectorAll('.collection-detail-page .data-table-card')).toHaveLength(3);
      expect(screen.queryByRole('table', { name: 'Items in this collection' })).not.toBeInTheDocument();
    } else {
      expect(
        within(screen.getByRole('table', { name: 'Items in this collection' })).getAllByRole('row')
      ).toHaveLength(4);
      expect(document.querySelector('.collection-detail-page .data-table-card')).toBeNull();
    }
  });

  it('holds the page’s shape while the collection is read', async () => {
    api.getCollection.mockImplementationOnce(() => new Promise(() => {}));
    renderPage();

    expect(await screen.findByRole('status', { name: 'Loading the collection' })).toBeInTheDocument();
    expect(document.querySelector('.skeleton-stats')).not.toBeNull();
    // The header is there from the first paint, titled for what it will name.
    expect(screen.getByRole('heading', { level: 2, name: 'Collection' })).toBeInTheDocument();
  });

  it('links an item’s name to its wiki page, and leaves a name without one as text', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const whip = screen.getByRole('row', { name: /Abyssal whip/ });
    const link = within(whip).getByRole('link', { name: 'Abyssal whip' });
    expect(link).toHaveAttribute('href', WIKI_URL);
    const coal = screen.getByRole('row', { name: /Coal/ });
    expect(within(coal).queryByRole('link')).not.toBeInTheDocument();
  });

  it('edits a row’s quantity in place and reads the collection again', async () => {
    api.updateCollectionItem.mockResolvedValue({ data: { item: { ...COLLECTION.items[0], quantity: 6 } } });
    renderTable();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Edit quantity for Abyssal whip' }));
    const field = screen.getByLabelText('Quantity');
    expect(field).toHaveValue('2');

    await userEvent.clear(field);
    await userEvent.type(field, '6');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.updateCollectionItem).toHaveBeenCalledWith('7', 11, { quantity: 6 }));
    expect(await screen.findByText('Quantity saved for Abyssal whip.')).toBeInTheDocument();
    await waitFor(() => expect(api.getCollection).toHaveBeenCalledTimes(2));
  });

  it('refuses a quantity that is not a whole number of 1 or more, and sends nothing', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Edit quantity for Abyssal whip' }));
    const field = screen.getByLabelText('Quantity');
    await userEvent.clear(field);
    await userEvent.type(field, '0');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Enter a quantity of 1 or more')).toBeInTheDocument();
    expect(api.updateCollectionItem).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Quantity')).toHaveValue('0');
  });

  it('Escape leaves the quantity as it was, and the focus returns to its Edit button', async () => {
    renderTable();
    const edit = await screen.findByRole('button', { name: 'Edit quantity for Abyssal whip' });
    await userEvent.click(edit);
    expect(screen.getByLabelText('Quantity')).toHaveFocus();

    await userEvent.keyboard('{Escape}');

    expect(api.updateCollectionItem).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Quantity')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit quantity for Abyssal whip' })).toHaveFocus();
  });

  it('reorders with Move up / Move down, disabled at the ends, and numbers the list whole', async () => {
    api.reorderCollection.mockResolvedValue({ data: { message: 'Items reordered successfully' } });
    renderTable();
    await screen.findByText('Abyssal whip');

    expect(screen.getByRole('button', { name: 'Move Abyssal whip up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Headless shaft down' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Move Abyssal whip down' }));

    await waitFor(() =>
      expect(api.reorderCollection).toHaveBeenCalledWith('7', [
        { item_id: 12, sort_order: 1 },
        { item_id: 11, sort_order: 2 },
        { item_id: 13, sort_order: 3 }
      ])
    );
    expect(await screen.findByText('Abyssal whip moved down.')).toBeInTheDocument();
    await waitFor(() => expect(api.getCollection).toHaveBeenCalledTimes(2));
  });

  it('adds an item from the shared picker, with its quantity', async () => {
    api.searchItems.mockResolvedValue({
      data: { items: [{ id: 4151, name: 'Abyssal whip', icon: null, wiki_url: WIKI_URL }] }
    });
    api.addCollectionItem.mockResolvedValue({ data: { item: { id: 14 } } });
    renderPage();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const dialog = screen.getByRole('dialog', { name: 'Add item' });
    await userEvent.type(within(dialog).getByLabelText('Search items'), 'whip');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Search' }));

    await userEvent.click(await within(dialog).findByRole('button', { name: 'Choose this item' }));
    const quantity = within(dialog).getByLabelText('Quantity');
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '3');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add to collection' }));

    await waitFor(() =>
      expect(api.addCollectionItem).toHaveBeenCalledWith('7', {
        item_name: 'Abyssal whip',
        api_item_id: 4151,
        quantity: 3
      })
    );
    expect(await screen.findByText('Added Abyssal whip to the collection.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.getCollection).toHaveBeenCalledTimes(2));
  });

  it('asks before removing an item, and only then removes it', async () => {
    api.deleteCollectionItem.mockResolvedValue({ data: { message: 'Item removed', id: 11 } });
    renderTable();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Remove Abyssal whip from the collection' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Abyssal whip leaves this collection/)).toBeInTheDocument();
    expect(api.deleteCollectionItem).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove item' }));
    await waitFor(() => expect(api.deleteCollectionItem).toHaveBeenCalledWith('7', 11));
    expect(await screen.findByText('Removed Abyssal whip from the collection.')).toBeInTheDocument();
  });

  it('edits the notes in place and saves them', async () => {
    api.updateCollection.mockResolvedValue({ data: { collection: COLLECTION } });
    renderPage();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    const field = screen.getByLabelText('Notes');
    expect(field).toHaveValue('For the boss trip.');
    await userEvent.clear(field);
    await userEvent.type(field, 'Buy the whip first.');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.updateCollection).toHaveBeenCalledWith('7', { notes: 'Buy the whip first.' }));
    expect(await screen.findByText('Notes saved.')).toBeInTheDocument();
    await waitFor(() => expect(api.getCollection).toHaveBeenCalledTimes(2));
  });

  it('exports the collection as JSON', async () => {
    const createObjectURL = vi.fn(() => 'blob:collection');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPage();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Export' }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:collection');
    clicks.mockRestore();
  });

  it('a collection that is not there says so, and leads back', async () => {
    api.getCollection.mockRejectedValue({ response: { status: 404 } });
    renderPage();

    expect(await screen.findByText('Collection not found')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to collections' }));
    expect(await screen.findByText('The collections list')).toBeInTheDocument();
  });

  it('a failed read is the red plate with Retry, never "not found"', async () => {
    api.getCollection.mockRejectedValueOnce(new Error('Collection unavailable'));
    renderPage();

    expect(await screen.findByText('Collection unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Collection not found')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Abyssal whip')).toBeInTheDocument();
    expect(api.getCollection).toHaveBeenCalledTimes(2);
  });
});
