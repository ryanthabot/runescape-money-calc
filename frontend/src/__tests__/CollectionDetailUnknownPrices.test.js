import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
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

const totalSection = () => screen.getByText('Total cost').closest('.total-section');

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
    // The priced row keeps its exact figures.
    expect(await screen.findByText('1.6m gp ea')).toBeInTheDocument();
    expect(screen.getByText('3.2m gp')).toBeInTheDocument();

    // The unpriced row: unit price and subtotal are the missing marker, twice —
    // never a fabricated "0 gp" with its silently suppressed ' ea'.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('keeps the grand total at the priced sum and says what it leaves out', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([
      ['4151', 1600000],
      ['9080', null, 'unknown']
    ]));

    renderPage();

    await screen.findByText('3.2m gp');

    const total = within(totalSection());
    // The total sums only the priced row (1,600,000 × 2)…
    expect(total.getByText('3,200,000 gp')).toBeInTheDocument();
    // …and says so, instead of silently omitting the unpriced item.
    expect(total.getByText(/1 item unpriced/)).toBeInTheDocument();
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

    const total = within(totalSection());
    // No priced item exists, so there is no total: the marker, never "0 gp".
    expect(await total.findByText('—')).toBeInTheDocument();
    expect(total.queryByText('0 gp')).not.toBeInTheDocument();
    expect(total.getByText(/1 item unpriced/)).toBeInTheDocument();
  });

  it('labels an id the catalogue omits as unknown too, never 0 gp', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000]]));

    renderPage();

    await screen.findByText('Abyssal whip');

    // The brooch's id was left out of the answer entirely; its row still
    // shows the missing marker and the total still names it.
    expect((await screen.findAllByText('—')).length).toBe(2);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(within(totalSection()).getByText(/1 item unpriced/)).toBeInTheDocument();
  });

  it('keeps exact economics for a collection whose prices are all known', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([
      ['4151', 1600000],
      ['9080', 5000]
    ]));

    renderPage();

    await screen.findByText('1.6m gp ea');
    expect(screen.getByText('5k gp ea')).toBeInTheDocument();
    expect(screen.getByText('3.2m gp')).toBeInTheDocument();
    expect(screen.getByText('5k gp')).toBeInTheDocument();

    const total = within(totalSection());
    expect(total.getByText('3,205,000 gp')).toBeInTheDocument();
    // A fully priced collection needs no annotation and no marker.
    expect(total.queryByText(/unpriced/)).not.toBeInTheDocument();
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
    // later commits write and however loaded the run is. When the loading
    // state had to be flipped by that effect (the one-frame defect), this
    // capture held the unknown marker and the unpriced note; derived during
    // render, the first frame is the placeholder.
    const firstFrame = { text: null };
    const observer = new MutationObserver(() => {
      const section = document.querySelector('.items-section');
      if (section && firstFrame.text === null) firstFrame.text = section.textContent;
    });
    observer.observe(document.body, { childList: true, subtree: true });

    renderPage();
    await screen.findByText('Abyssal whip');
    // Let whatever follows the commit flush: the capture is already taken.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    observer.disconnect();

    expect(firstFrame.text).toBeTruthy();
    const frame = firstFrame.text;
    // The rows' first paint is the placeholder — never the unknown marker,
    // never the unpriced note, never a fabricated 0.
    expect(frame).toContain('Loading…');
    expect(frame).toContain('Calculating…');
    expect(frame).not.toContain('—');
    expect(frame).not.toContain('unpriced');
    expect(frame).not.toContain('0 gp');
  });

  it('shows a placeholder while prices load, never a fake 0', async () => {
    // The answer waits on a promise made at mock time, so the resolve is in
    // hand however the effect flush lands — see the same fix in
    // CollectionDetailPriceAges.test.js: the placeholders below render with
    // the rows, before the prices effect has even run, so a resolve captured
    // only inside the mock's own closure can still be undefined here.
    let resolvePrices;
    const pricesOnHold = new Promise((resolve) => { resolvePrices = resolve; });
    api.getPrices.mockImplementation(() => pricesOnHold);

    renderPage();
    await screen.findByText('Abyssal whip');

    expect(screen.getAllByText('Loading…')).toHaveLength(2);
    expect(screen.getAllByText('…')).toHaveLength(2);
    expect(screen.getByText('Calculating…')).toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();

    await screen.findByText('Calculating…');
    resolvePrices(pricesAnswer([
      ['4151', 1600000],
      ['9080', null, 'unknown']
    ]));

    expect(await screen.findByText('3.2m gp')).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });
});
