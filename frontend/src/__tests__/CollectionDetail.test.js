import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
});