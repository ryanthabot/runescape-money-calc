import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import CollectionDetail from '../pages/CollectionDetail';

// Ages relative to the test run: the catalogue (the guide prices) fetched an
// hour ago, a fresh feed entry two minutes old — so a figure's age is known
// unless a test says otherwise.
const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const CATALOGUE_FETCHED_AT = new Date(Date.now() - HOUR_MS).toISOString();
const FEED_FRESH_AT = new Date(Date.now() - 2 * MIN_MS).toISOString();

// GET /api/prices answers { fetchedAt, prices: { [itemId]: { price, source,
// timestamp, ... } } }. An item in the catalogue that nothing prices gets
// `price: null, source: 'unknown'`; an id the catalogue does not know is
// omitted entirely (backend/src/routes/prices.js). The default entry is
// feed-priced with a fresh block instant.
function pricesAnswer(entries) {
  const prices = {};
  entries.forEach(([id, price, source, timestamp]) => {
    prices[id] = {
      price,
      source: source || 'latest',
      timestamp: timestamp === undefined ? FEED_FRESH_AT : timestamp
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
      wiki_url: 'https://runescape.wiki/w/Abyssal_whip'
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
const totalFigure = () => document.querySelector('.collection-total-figure');
const totalHint = () => document.querySelector('.collection-total-hint');

beforeEach(() => {
  vi.clearAllMocks();
  api.getCollection.mockResolvedValue({ data: COLLECTION });
});

describe('CollectionDetail with unknown prices', () => {
  it('renders a null price (source unknown) as the missing marker, never 0 gp', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([
      ['4151', 1600000],
      ['9080', null, 'unknown']
    ]));

    renderPage();

    await screen.findByText('Abyssal whip');
    // The priced row keeps its exact figures, in full, the unit in the header.
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(screen.getByText('3,200,000')).toBeInTheDocument();

    // The unpriced row: unit price and subtotal are the missing marker, twice
    // (never a fabricated 0), and its kind says which unknown it is.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.getByText('No Grand Exchange price')).toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('keeps the total at the priced sum and says what it leaves out', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([
      ['4151', 1600000],
      ['9080', null, 'unknown']
    ]));

    renderPage();

    await screen.findByText('Abyssal whip');

    // The total sums only the priced row (1,600,000 × 2)…
    await waitFor(() => expect(totalFigure()).toHaveTextContent('3,200,000 gp'));
    // …and says so, instead of silently omitting the unpriced item.
    expect(totalHint()).toHaveTextContent('1 item unpriced · not counted in the total');
  });

  it('shows the missing marker for the total when nothing in the collection is priced', async () => {
    api.getCollection.mockResolvedValue({
      data: {
        ...COLLECTION,
        items: [COLLECTION.items[1]]
      }
    });
    api.getPrices.mockResolvedValue(pricesAnswer([['9080', null, 'unknown']]));

    renderPage();

    await screen.findByText('Bone brooch');

    // No priced item exists, so there is no total: the marker, never "0 gp".
    await waitFor(() => expect(totalFigure()).toHaveTextContent('—'));
    expect(totalFigure()).not.toHaveTextContent('0');
    expect(totalHint()).toHaveTextContent('1 item unpriced · not counted in the total');
  });

  it('labels an id the catalogue omits as unknown too, never 0 gp', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000]]));

    renderPage();

    await screen.findByText('Abyssal whip');

    // The brooch's id was left out of the answer entirely; its row still
    // shows the missing marker and the total still names it.
    expect((await screen.findAllByText('—')).length).toBe(2);
    expect(screen.getByText('Not in the catalogue')).toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(totalHint()).toHaveTextContent('1 item unpriced · not counted in the total');
  });

  it('keeps exact economics for a collection whose prices are all known', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([
      ['4151', 1600000],
      ['9080', 5000]
    ]));

    renderPage();

    await screen.findByText('1,600,000');
    // The brooch's unit price and its subtotal (quantity 1).
    expect(screen.getAllByText('5,000')).toHaveLength(2);
    expect(screen.getByText('3,200,000')).toBeInTheDocument();

    expect(totalFigure()).toHaveTextContent('3,205,000 gp');
    // A fully priced collection needs no annotation.
    expect(totalHint()).toHaveTextContent('At guide prices, every item counted');
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it('renders the placeholders on the first frame the rows appear, never the unknown marker or the unpriced note', async () => {
    api.getCollection.mockResolvedValue({ data: COLLECTION });
    // The prices request stays out for the whole test: the rows' first frame
    // is all there is, so whatever that commit wrote is what a reader sees.
    api.getPrices.mockImplementation(() => new Promise(() => {}));

    // The rows' first commit is captured as the DOM mutates. The observer's
    // callback drains before React's passive effects — the prices fetch
    // starts in one — so the capture reads the commit frame itself, whatever
    // later commits write and however loaded the run is. The loading state is
    // derived during render (the prices answer belongs to the ids it was
    // asked for), so that first frame holds the placeholders.
    const firstFrame = { text: null };
    const observer = new MutationObserver(() => {
      const region = document.querySelector('.collection-items');
      if (region && firstFrame.text === null) firstFrame.text = region.textContent;
    });
    observer.observe(document.body, { childList: true, subtree: true });

    renderPage();
    await screen.findByText('Abyssal whip');
    // Let whatever follows the commit flush: the capture is already taken.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    observer.disconnect();

    expect(firstFrame.text).toBeTruthy();
    const frame = firstFrame.text;
    // The rows are really there, and their figures are not: the first paint
    // carries no unknown marker, no unpriced note, no fabricated 0.
    expect(frame).toContain('Abyssal whip');
    expect(frame).not.toContain('—');
    expect(frame).not.toContain('unpriced');
    expect(frame).not.toContain('0 gp');
  });

  it('shows a placeholder while prices load, never a fake 0', async () => {
    let resolvePrices;
    api.getPrices.mockImplementation(
      () => new Promise((resolve) => { resolvePrices = resolve; })
    );

    renderPage();
    await screen.findByText('Abyssal whip');

    // The hero figure and each row's price, kind and subtotal hold their shape.
    expect(within(totalFigure()).getByRole('img', { name: 'Loading the total' })).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: 'Loading' })).toHaveLength(6);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();

    // The answer may only be resolved once the page has asked for it: the
    // request goes out from an effect that lands after the rows do, and a
    // runner under load can reach this line between the two.
    await waitFor(() => expect(api.getPrices).toHaveBeenCalledTimes(1));
    resolvePrices(pricesAnswer([
      ['4151', 1600000],
      ['9080', null, 'unknown']
    ]));

    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });
});
