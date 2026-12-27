import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Collections from '../pages/Collections';

// The list route answers each collection with its items (an id and a
// quantity), so the page prices them all in one request.
const COLLECTIONS = [
  {
    id: 1,
    collection_name: 'Gear set',
    notes: 'The whip and the runes.',
    item_count: 2,
    items: [
      { api_item_id: '4151', quantity: 2 },
      { api_item_id: '453', quantity: 5 }
    ]
  },
  {
    id: 2,
    collection_name: 'Quest kit',
    notes: '',
    item_count: 1,
    items: [{ api_item_id: '53', quantity: 4 }]
  }
];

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
    <MemoryRouter initialEntries={['/collections']}>
      <LayoutProvider>
        <Collections />
      </LayoutProvider>
    </MemoryRouter>
  );
}

function renderTable() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return renderPage();
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  api.getCollections.mockResolvedValue({ data: { collections: COLLECTIONS } });
  api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000], ['53', 60]]));
});

describe('Collections in the direction', () => {
  it('is the direction’s page header: title, one-line subtitle, attribution, and New collection', async () => {
    renderPage();
    await screen.findByText('Gear set');

    const header = screen.getByRole('banner');
    expect(within(header).getByRole('heading', { level: 2, name: 'Collections' })).toBeInTheDocument();
    expect(
      within(header).getByText('Your items grouped into sets, each totalled at guide prices.')
    ).toBeInTheDocument();
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'New collection' })).toBeInTheDocument();
  });

  it('sums the list up in three Stats and prices every collection in one request', async () => {
    renderPage();
    await screen.findByText('Gear set');

    await waitFor(() => expect(api.getPrices).toHaveBeenCalledTimes(1));
    // The strip replaces its skeleton once the prices are in.
    const strip = await screen.findByRole('list', { name: 'Collections summary' });
    const stats = within(strip).getAllByRole('listitem');
    expect(stats).toHaveLength(3);
    expect(stats[0]).toHaveTextContent('Collections2yours, on this machine');
    expect(stats[1]).toHaveTextContent('Items3');
    expect(stats[1]).toHaveTextContent('11 units in all');
    // 3,200,000 (whip) + 240 (shafts): Coal has no price and is left out.
    expect(stats[2]).toHaveTextContent('Total value3,200,240 gp');
    expect(stats[2]).toHaveTextContent('1 collection not fully priced');
  });

  it('totals each collection and says what its figure leaves out', async () => {
    renderTable();
    await screen.findByText('Gear set');

    const gear = screen.getByRole('row', { name: /Gear set/ });
    expect(await within(gear).findByText('3,200,000')).toBeInTheDocument();
    expect(await within(gear).findByText('1 item unpriced')).toBeInTheDocument();
    const quest = screen.getByRole('row', { name: /Quest kit/ });
    expect(await within(quest).findByText('240')).toBeInTheDocument();
    expect(within(quest).queryByText(/unpriced/)).not.toBeInTheDocument();
  });

  it('renders an unknown total as the em dash, never 0 gp', async () => {
    api.getPrices.mockResolvedValue({ data: { prices: {} } });
    renderPage();
    await screen.findByText('Gear set');

    // Both collections' totals and the strip's: nothing is priced.
    expect(await screen.findAllByText('—')).toHaveLength(3);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Collections summary' })).toHaveTextContent(
      '2 collections not fully priced'
    );
  });

  it.each([
    ['cards', 'card'],
    ['ledger', 'table'],
    ['panels', 'table']
  ])('opens on the %s layout’s own arrangement', async (layout, kind) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    renderPage();
    await screen.findByText('Gear set');

    if (kind === 'card') {
      expect(document.querySelectorAll('.collections-page .data-table-card')).toHaveLength(2);
      expect(screen.queryByRole('table', { name: 'Collections' })).not.toBeInTheDocument();
    } else {
      expect(
        within(screen.getByRole('table', { name: 'Collections' })).getAllByRole('row')
      ).toHaveLength(3);
      expect(document.querySelector('.collections-page .data-table-card')).toBeNull();
    }
  });

  it('the Table | Cards switch flips the arrangement for this visit', async () => {
    renderPage();
    await screen.findByText('Gear set');
    expect(document.querySelectorAll('.collections-page .data-table-card')).toHaveLength(2);

    await userEvent.click(screen.getByRole('radio', { name: 'Table' }));
    expect(screen.getByRole('table', { name: 'Collections' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Cards' }));
    expect(document.querySelectorAll('.collections-page .data-table-card')).toHaveLength(2);
  });

  it('teaches the next action when there is no collection, and offers it once', async () => {
    api.getCollections.mockResolvedValue({ data: { collections: [] } });
    renderPage();

    expect(await screen.findByText('No collections yet')).toBeInTheDocument();
    // The header offers no second action.
    expect(within(screen.getByRole('banner')).queryByRole('button', { name: 'New collection' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Collections summary' })).not.toBeInTheDocument();
    expect(api.getPrices).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'New collection' }));
    expect(screen.getByRole('dialog', { name: 'New collection' })).toBeInTheDocument();
  });

  it('a failed read is the red plate with Retry, never "no collections"', async () => {
    api.getCollections.mockRejectedValueOnce(new Error('Collections unavailable'));
    renderPage();

    expect(await screen.findByText('Collections unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No collections yet')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Gear set')).toBeInTheDocument();
    expect(api.getCollections).toHaveBeenCalledTimes(2);
  });

  it('a failed price request keeps the list, with one Retry and no invented figures', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));
    renderPage();

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByText('Gear set')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('3,200,000')).toBeInTheDocument();
    expect(api.getPrices).toHaveBeenCalledTimes(2);
  });

  it('creates a collection from a dialog and reads the list again', async () => {
    api.createCollection.mockResolvedValue({ data: { collection: { id: 3, collection_name: 'New set', items: [] } } });
    renderPage();
    await screen.findByText('Gear set');

    await userEvent.click(screen.getByRole('button', { name: 'New collection' }));
    const dialog = screen.getByRole('dialog', { name: 'New collection' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create collection' }));
    // A name is required, and nothing is sent without one.
    expect(await within(dialog).findByText('Enter a name for the collection')).toBeInTheDocument();
    expect(api.createCollection).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByLabelText('Collection name'), 'New set');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create collection' }));

    await waitFor(() => expect(api.createCollection).toHaveBeenCalledWith({ collection_name: 'New set' }));
    expect(await screen.findByText('Created New set.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.getCollections).toHaveBeenCalledTimes(2));
  });

  it('a failed create keeps its error in the dialog, without a Retry', async () => {
    api.createCollection.mockRejectedValueOnce(new Error('nope'));
    renderPage();
    await screen.findByText('Gear set');

    await userEvent.click(screen.getByRole('button', { name: 'New collection' }));
    const dialog = screen.getByRole('dialog', { name: 'New collection' });
    await userEvent.type(within(dialog).getByLabelText('Collection name'), 'Quest kit');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create collection' }));

    expect(await within(dialog).findByText('nope')).toBeInTheDocument();
    // The load's Retry stays the load's: a failed create offers no Retry.
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('renames a collection from its row and reads the list again', async () => {
    api.updateCollection.mockResolvedValue({ data: { collection: { ...COLLECTIONS[0], collection_name: 'Gear v2' } } });
    renderPage();
    await screen.findByText('Gear set');

    await userEvent.click(screen.getByRole('button', { name: 'Rename Gear set' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename collection' });
    const field = within(dialog).getByLabelText('Collection name');
    expect(field).toHaveValue('Gear set');

    await userEvent.clear(field);
    await userEvent.type(field, 'Gear v2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));

    await waitFor(() => expect(api.updateCollection).toHaveBeenCalledWith(1, { collection_name: 'Gear v2' }));
    expect(await screen.findByText('Renamed to Gear v2.')).toBeInTheDocument();
    await waitFor(() => expect(api.getCollections).toHaveBeenCalledTimes(2));
  });

  it('asks before deleting a collection, and only then removes it', async () => {
    api.deleteCollection.mockResolvedValue({ data: { message: 'Collection deleted successfully', id: 1 } });
    renderPage();
    await screen.findByText('Gear set');

    await userEvent.click(screen.getByRole('button', { name: 'Delete Gear set' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/permanently deletes Gear set/)).toBeInTheDocument();
    expect(api.deleteCollection).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete collection' }));

    await waitFor(() => expect(api.deleteCollection).toHaveBeenCalledWith(1));
    expect(await screen.findByText('Deleted Gear set.')).toBeInTheDocument();
    await waitFor(() => expect(api.getCollections).toHaveBeenCalledTimes(2));
  });

  it('links each collection to its own page', async () => {
    renderPage();
    const link = await screen.findByRole('link', { name: 'Gear set' });
    expect(link).toHaveAttribute('href', '/collections/1');
  });
});
