import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';

import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import CollectionDetail from '../pages/CollectionDetail';

const COLLECTION = {
  id: 1,
  collection_name: 'Test collection',
  notes: '',
  items: [
    { id: 10, item_name: 'Abyssal whip', api_item_id: '4151', quantity: 2 },
    { id: 11, item_name: 'Dragon bones', api_item_id: '536', quantity: 3 },
    { id: 12, item_name: 'Unknown item', api_item_id: '9999', quantity: 1 }
  ]
};

function pricesAnswer(entries) {
  const prices = {};
  entries.forEach(([id, price]) => {
    prices[id] = { price, source: 'latest' };
  });
  return { data: { prices } };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/collections/1']}>
      <Routes>
        <Route path="/collections/:id" element={<CollectionDetail />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  api.getCollection.mockResolvedValue({ data: COLLECTION });
  api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000], ['536', 5000]]));
});

describe('CollectionDetail prices', () => {
  it('renders unit price and subtotal for priced items', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
    expect(screen.getByText(/1\.6m gp ea/)).toBeInTheDocument();
  });

  it('renders em-dash for items absent from price map', async () => {
    renderPage();
    await screen.findByText('Unknown item');
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
    // at least one em dash
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
  });

  it('shows error with Retry on fetch failure', async () => {
    api.getPrices.mockRejectedValue(new Error('boom'));
    renderPage();
    await screen.findByText('Test collection');
    await waitFor(() => expect(screen.getByText('boom')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('shows incomplete note until all priced', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
    expect(screen.getByText('2 of 3 items priced')).toBeInTheDocument();
  });

  it('retries a failed price fetch and renders the complete total', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    await screen.findByText('Test collection');
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(api.getPrices).toHaveBeenCalledTimes(1);

    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText('boom')).not.toBeInTheDocument());
    expect(api.getPrices).toHaveBeenCalledTimes(2);
    await screen.findByText('1.6m gp ea');
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
    expect(screen.getByText('3,215,000 gp')).toBeInTheDocument();
  });

  it('omits the incomplete note when every item is priced', async () => {
    api.getPrices.mockResolvedValue(
      pricesAnswer([['4151', 1600000], ['536', 5000], ['9999', 500]])
    );
    renderPage();
    await screen.findByText('Unknown item');
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
    expect(screen.queryByText(/items priced/)).not.toBeInTheDocument();
    expect(screen.getByText('3,215,500 gp')).toBeInTheDocument();
  });

  it('renders 0 gp for a real zero price and em-dashes for an unknown id', async () => {
    api.getCollection.mockResolvedValue({
      data: {
        ...COLLECTION,
        items: [
          { id: 10, item_name: 'Abyssal whip', api_item_id: '4151', quantity: 1 },
          { id: 11, item_name: 'Unknown item', api_item_id: '9999', quantity: 1 }
        ]
      }
    });
    api.getPrices.mockResolvedValue(pricesAnswer([['4151', 0]]));
    renderPage();
    await screen.findByText('Abyssal whip');
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());

    // A real 0 gp price renders `0 gp` in both cells with no em-dash.
    const zeroRow = screen.getByText('Abyssal whip').closest('li');
    expect(within(zeroRow).getAllByText('0 gp').length).toBe(2);
    expect(within(zeroRow).queryByText('—')).not.toBeInTheDocument();

    // An id absent from the price response renders the em-dash in both cells.
    const unknownRow = screen.getByText('Unknown item').closest('li');
    expect(within(unknownRow).getAllByText('—').length).toBe(2);
    expect(within(unknownRow).queryByText('0 gp')).not.toBeInTheDocument();
  });
});