import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import CollectionDetail from '../pages/CollectionDetail';

// Ages relative to the test run: the catalogue (the guide prices) fetched an
// hour ago, a fresh feed entry two minutes old.
const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const CATALOGUE_FETCHED_AT = new Date(Date.now() - HOUR_MS).toISOString();
const FEED_FRESH_AT = new Date(Date.now() - 2 * MIN_MS).toISOString();

// GET /api/prices answers { fetchedAt, prices: { [itemId]: { price, source,
// timestamp, ... } } } (backend/src/routes/prices.js).
function pricesAnswer(entries) {
  const prices = {};
  entries.forEach(([id, price, source]) => {
    prices[id] = {
      price,
      source: source || 'latest',
      timestamp: FEED_FRESH_AT
    };
  });
  return { data: { fetchedAt: CATALOGUE_FETCHED_AT, prices } };
}

const COLLECTION = {
  id: 7,
  collection_name: 'Rare picks',
  notes: '',
  items: [
    {
      id: 1,
      item_name: 'Abyssal whip',
      api_item_id: '4151',
      quantity: 2,
      sort_order: 1,
      wiki_url: null
    },
    {
      id: 2,
      item_name: 'Bone brooch',
      api_item_id: '9080',
      quantity: 1,
      sort_order: 2,
      wiki_url: null
    }
  ]
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/collections/7']}>
      <Routes>
        <Route path="/collections/:id" element={<CollectionDetail />} />
      </Routes>
    </MemoryRouter>
  );
}

const totalSection = () => screen.getByText('Total cost').closest('.total-section');

beforeEach(() => {
  vi.clearAllMocks();
  api.getCollection.mockResolvedValue({ data: COLLECTION });
});

describe('CollectionDetail with a failed prices request', () => {
  it('shows the failure as an error with a Retry, never as the unknown marker', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();
    await screen.findByText('Abyssal whip');

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    // Every figure cell reads "Unavailable" — a failure, visible and
    // recoverable — and no cell shows the honest unknown em dash, which is
    // the answer for items nothing prices, not for a request that failed.
    expect(screen.getAllByText('Unavailable')).toHaveLength(5);
    expect(screen.queryByText('—')).not.toBeInTheDocument();
    // The rows are not claimed to be unpriced either.
    expect(screen.queryByText(/unpriced/)).not.toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('Retry asks again, the figures land and the error leaves', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();
    await screen.findByText('Prices unavailable');

    api.getPrices.mockResolvedValue(pricesAnswer([
      ['4151', 1600000],
      ['9080', null, 'unknown']
    ]));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('1.6m gp ea')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
    // The brooch is honestly unknown now — the marker is back for it alone.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(within(totalSection()).getByText(/1 item unpriced/)).toBeInTheDocument();
  });

  it('while a retry is out the rows wait on placeholders, not markers, and no stale error claims failure', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();
    await screen.findByText('Prices unavailable');

    api.getPrices.mockImplementation(() => new Promise(() => {}));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    // The asking is out: the previously failed rows wait on placeholders —
    // never the unknown marker, never a stale 'Unavailable'.
    expect(screen.getAllByText('Loading…')).toHaveLength(2);
    expect(screen.getAllByText('…')).toHaveLength(2);
    expect(screen.getByText('Calculating…')).toBeInTheDocument();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
    // The banner stands down while its own retry is out (the SavedItems
    // pattern); it returns if the retry fails too.
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('a failed refetch keeps the figures it could not replace and shows the error', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([
      ['4151', 1600000],
      ['9080', 5000]
    ]));

    renderPage();
    await screen.findByText('1.6m gp ea');

    // Editing a quantity commits a new items array, so the rows ask again.
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));
    const row = screen.getByText('Abyssal whip').closest('li');
    await userEvent.click(within(row).getByRole('button', { name: /Quantity: 2/ }));
    await userEvent.click(within(row).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    // The figures the last answer priced stay — the failure never reads as
    // the unknown marker, and the total keeps what it still stands on.
    expect(screen.getByText('1.6m gp ea')).toBeInTheDocument();
    expect(screen.getByText('5k gp ea')).toBeInTheDocument();
    expect(within(totalSection()).getByText('3,205,000 gp')).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });
});
