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

// GET /api/prices answers { fetchedAt, prices: { [itemId]: { price, source,
// timestamp, ... } } } (backend/src/routes/prices.js).
function pricesAnswer(entries) {
  const prices = {};
  entries.forEach(([id, price, source]) => {
    prices[id] = { price, source: source || 'latest' };
  });
  return { data: { prices } };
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

// The hero region's figure and the line that qualifies it.
const heroFigure = () => document.querySelector('.collection-total-figure');
const heroHint = () => document.querySelector('.collection-total-hint');

beforeEach(() => {
  vi.clearAllMocks();
  api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  api.getCollection.mockResolvedValue({ data: COLLECTION });
});

describe('CollectionDetail with a failed prices request', () => {
  it('shows the failure as an error with a Retry, and no figure invents a value', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();
    await screen.findByText('Abyssal whip');

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    // Every figure cell reads the missing marker — a failed asking prices
    // nothing, and no cell stands in a 0 or a fabricated total. Both rows'
    // unit price, kind and subtotal, and the hero's total.
    expect(screen.getAllByText('—')).toHaveLength(7);
    // The rows are not claimed to be unpriced either: with no answer the
    // premise is not established, so the hero's line names the failure.
    expect(screen.queryByText(/unpriced/)).not.toBeInTheDocument();
    expect(heroHint()).toHaveTextContent('Prices could not be read');
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('Retry asks again, the figures land, and the honest unknown is the unpriced row’s alone', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();
    await screen.findByText('Prices unavailable');

    api.getPrices.mockResolvedValueOnce(pricesAnswer([
      ['4151', 1600000],
      ['9080', null, 'unknown']
    ]));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(screen.getByText('3,200,000')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText('Prices unavailable')).not.toBeInTheDocument();
    // The brooch is honestly unknown now — the marker is back for its two
    // figures alone, and the hero says what the total leaves out.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.getByText('No Grand Exchange price')).toBeInTheDocument();
    expect(heroFigure()).toHaveTextContent('3,200,000 gp');
    expect(heroHint()).toHaveTextContent('1 item unpriced · not counted in the total');
  });

  it('while a retry is out the figures wait on placeholders, and the banner stands down', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();
    await screen.findByText('Prices unavailable');

    api.getPrices.mockImplementation(() => new Promise(() => {}));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    // The asking is out: every figure holds its shape — the rows' unit price,
    // kind and subtotal, and the hero's total — never a marker, never a
    // stale failure.
    expect(screen.getAllByRole('img', { name: 'Loading' })).toHaveLength(6);
    expect(within(heroFigure()).getByRole('img', { name: 'Loading the total' })).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
    // The banner stands down while its own retry is out; it returns if the
    // retry fails too.
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText('Prices unavailable')).not.toBeInTheDocument();
  });

  it('a change that asks again holds placeholders until the new answer lands, and a failed one is the banner again', async () => {
    api.getPrices.mockResolvedValueOnce(pricesAnswer([
      ['4151', 1600000],
      ['9080', 5000]
    ]));

    renderPage();
    await screen.findByText('1,600,000');

    // Removing the brooch changes the ids the prices were asked for, so the
    // figures ask again.
    api.getCollection.mockResolvedValue({ data: { ...COLLECTION, items: [COLLECTION.items[0]] } });
    api.deleteCollectionItem.mockResolvedValue({ data: { message: 'Item removed', id: 2 } });
    let failAsk;
    api.getPrices.mockImplementation(
      () => new Promise((_resolve, reject) => { failAsk = reject; })
    );
    await userEvent.click(screen.getByRole('button', { name: 'Remove Bone brooch from the collection' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove item' }));

    // The new asking is out: the row's figures hold their shape, and no stale
    // figure poses as the new answer's.
    expect(await screen.findAllByRole('img', { name: 'Loading' })).toHaveLength(3);
    expect(screen.queryByText('5,000')).not.toBeInTheDocument();

    // The asking fails: the banner stands, and no figure invents a value.
    failAsk(new Error('Prices unavailable'));
    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(heroFigure()).toHaveTextContent('—');
    expect(heroHint()).toHaveTextContent('Prices could not be read');
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });
});
