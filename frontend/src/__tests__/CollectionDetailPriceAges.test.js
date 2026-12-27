import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import CollectionDetail from '../pages/CollectionDetail';

// Ages relative to the test run: the catalogue (the guide prices) fetched an
// hour ago, the whip's /latest entry three days old — past the 48-hour stale
// line, so its chip's wording is deterministic — and a fresh feed entry two
// minutes old.
const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
const CATALOGUE_FETCHED_AT = new Date(Date.now() - HOUR_MS).toISOString();
const FEED_STALE_AT = new Date(Date.now() - 3 * DAY_MS).toISOString();
const FEED_FRESH_AT = new Date(Date.now() - 2 * MIN_MS).toISOString();

// GET /api/prices answers { fetchedAt, prices: { [itemId]: { price, source,
// timestamp, ... } } } (backend/src/routes/prices.js). The default entry is
// feed-priced with a fresh block instant; a catalogue-priced entry (source
// 'dump') ages by the catalogue fetch.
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
      item_name: 'Nature rune',
      api_item_id: '562',
      quantity: 100,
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

const totalSection = async () => (await screen.findByText('Total cost')).closest('.total-section');
const whipRow = async () => (await screen.findByText('Abyssal whip')).closest('.collection-item');
const runeRow = async () => (await screen.findByText('Nature rune')).closest('.collection-item');

beforeEach(() => {
  vi.clearAllMocks();
  api.getCollection.mockResolvedValue({ data: COLLECTION });
});

describe('CollectionDetail ages its guide prices', () => {
  it('ages a feed-priced row by the block instant and a catalogue-priced row by the catalogue fetch', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([
      // The whip's /latest entry carries its own instant — three days old,
      // past the 48-hour stale line.
      ['4151', 1600000, 'latest', FEED_STALE_AT],
      // The rune is priced by the catalogue: its age is the catalogue fetch
      // the response named (an hour ago — inside the chip's live state),
      // never the block's instant for the item.
      ['562', 432, 'dump', null]
    ]));

    renderPage();

    // The age chip lands with the prices, not with the rows.
    await screen.findByText('1.6m gp ea');
    expect(await whipRow()).toHaveTextContent('Stale · 3 days');
    expect(await runeRow()).toHaveTextContent('Live · updated');
    // The total is as old as its stalest priced row: the whip's.
    expect(within(await totalSection()).getByText('Stale · 3 days')).toBeInTheDocument();
  });

  it('ages the grand total by its priced rows only, never an unpriced row', async () => {
    // The catalogue fetch is three days stale and the whip's feed instant is
    // fresh; the unpriced rune row has an entry but no figure, so it must not
    // drag the total's age back to the stale catalogue fetch.
    api.getPrices.mockResolvedValue({
      data: {
        fetchedAt: FEED_STALE_AT,
        prices: {
          4151: { price: 1600000, source: 'latest', timestamp: FEED_FRESH_AT },
          562: { price: null, source: 'unknown', timestamp: null }
        }
      }
    });

    renderPage();

    await screen.findByText('1.6m gp ea');
    expect(await whipRow()).toHaveTextContent('Live · updated');
    expect(within(await totalSection()).getByText(/^Live · updated/)).toBeInTheDocument();
    expect(within(await totalSection()).queryByText(/^Stale · /)).not.toBeInTheDocument();
  });

  it('marks a priced row with no known instant as unknown, never a guessed age', async () => {
    // The whip is feed-priced but the block carried no instant, and the
    // catalogue fetch describes the guide prices, not this price: the age is
    // unknown — the shared em dash for the row and for the total.
    api.getCollection.mockResolvedValue({
      data: { ...COLLECTION, items: [COLLECTION.items[0]] }
    });
    api.getPrices.mockResolvedValue({
      data: {
        fetchedAt: CATALOGUE_FETCHED_AT,
        prices: {
          4151: { price: 1600000, source: 'latest', timestamp: null }
        }
      }
    });

    renderPage();

    await screen.findByText('1.6m gp ea');
    expect(await whipRow()).toHaveTextContent('1.6m gp ea');
    // One em dash for the row's age, one for the total's.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText(/^Live · updated /)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Stale · /)).not.toBeInTheDocument();
  });

  it('marks a priced row with an unreadable feed instant as unknown, never "No data yet"', async () => {
    // A truthy junk instant is not a moment: a chip built on it would read
    // 'No data yet' beside a price the row shows. The shared em dash stands in.
    api.getCollection.mockResolvedValue({
      data: { ...COLLECTION, items: [COLLECTION.items[0]] }
    });
    api.getPrices.mockResolvedValue({
      data: {
        fetchedAt: CATALOGUE_FETCHED_AT,
        prices: {
          4151: { price: 1600000, source: 'latest', timestamp: 'not-a-date' }
        }
      }
    });

    renderPage();

    await screen.findByText('1.6m gp ea');
    expect(await whipRow()).toHaveTextContent('1.6m gp ea');
    // One em dash for the row's age, one for the total's.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText('No data yet')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Live · updated /)).not.toBeInTheDocument();
  });

  it('shows no age while prices load and none for an unpriced row', async () => {
    // The page asks for prices once per chunk, so queue one deferred per call
    // and answer them all: a single captured resolver would leave the other
    // chunks of the batch pending forever.
    const pendingPrices = [];
    api.getPrices.mockImplementation(
      () => new Promise((resolve) => pendingPrices.push(resolve))
    );

    renderPage();
    await screen.findByText('Abyssal whip');
    await waitFor(() => expect(pendingPrices.length).toBeGreaterThan(0));

    // While the prices wait there is no answer to age by.
    expect(screen.getAllByText('Loading…')).toHaveLength(2);
    expect(screen.queryByText(/^Live · updated /)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Stale · /)).not.toBeInTheDocument();

    pendingPrices.splice(0).forEach((resolve) => resolve(pricesAnswer([
      ['4151', 1600000],
      ['562', null, 'unknown']
    ])));

    // The priced whip's row and the total are aged; the unpriced rune has no
    // figure, so no age marker joins its unknown markers.
    expect(await screen.findByText('1.6m gp ea')).toBeInTheDocument();
    expect(await whipRow()).toHaveTextContent('Live · updated');
    expect(within(await totalSection()).getByText(/^Live · updated/)).toBeInTheDocument();
    expect(within(await runeRow()).queryByText(/^Live · updated/)).not.toBeInTheDocument();
    expect(within(await runeRow()).queryByText(/^Stale · /)).not.toBeInTheDocument();
  });
});
