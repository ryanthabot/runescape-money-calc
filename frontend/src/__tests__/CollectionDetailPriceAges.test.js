import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import CollectionDetail from '../pages/CollectionDetail';

// Ages relative to the test run: the catalogue (the guide prices) fetched an
// hour ago, the whip's /latest entry three days old — past the 48-hour stale
// line — and a fresh feed entry two minutes old. The page renders none of
// these as a row's age: its figures name their kind in words, and the page's
// guide-prices chip (the shell's) ages them once.
const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
const CATALOGUE_FETCHED_AT = new Date(Date.now() - HOUR_MS).toISOString();
const FEED_STALE_AT = new Date(Date.now() - 3 * DAY_MS).toISOString();
const FEED_FRESH_AT = new Date(Date.now() - 2 * MIN_MS).toISOString();

// GET /api/prices answers { fetchedAt, prices: { [itemId]: { price, source,
// timestamp, ... } } } (backend/src/routes/prices.js). The default entry is
// feed-priced with a fresh block instant; a catalogue-priced entry (source
// 'dump') carries no block instant.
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

// The hero region's figure and the line that qualifies it.
const heroFigure = () => document.querySelector('.collection-total-figure');
const heroHint = () => document.querySelector('.collection-total-hint');

beforeEach(() => {
  vi.clearAllMocks();
  api.getCollection.mockResolvedValue({ data: COLLECTION });
});

// No row carries an age of its own, whatever the answer's instants say: the
// age words belong to the shell's chip, so a row never guesses one.
const expectNoAgeClaims = () => {
  expect(screen.queryByText(/^Live · updated/)).not.toBeInTheDocument();
  expect(screen.queryByText(/^Stale · /)).not.toBeInTheDocument();
  expect(screen.queryByText('No data yet')).not.toBeInTheDocument();
};

describe('CollectionDetail prices carry their kind, and no row claims an age', () => {
  it('names a feed-priced row and a catalogue-priced row by their kind, and never renders a row age', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([
      // The whip's /latest entry carries its own instant — three days stale.
      // The page does not render it: the kind word says where the price came
      // from, and the shell's chip ages the page.
      ['4151', 1600000, 'latest', FEED_STALE_AT],
      // The rune is priced by the catalogue: kind word, not the block's
      // instant for the item.
      ['562', 432, 'dump', null]
    ]));

    renderPage();

    await screen.findByText('Abyssal whip');
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(screen.getByText('3,200,000')).toBeInTheDocument();
    expect(screen.getByText('Guide price (latest)')).toBeInTheDocument();
    expect(screen.getByText('432')).toBeInTheDocument();
    expect(screen.getByText('43,200')).toBeInTheDocument();
    expect(screen.getByText('Guide price (daily)')).toBeInTheDocument();
    // 1,600,000 × 2 + 432 × 100, whatever the two instants say.
    await waitFor(() => expect(heroFigure()).toHaveTextContent('3,243,200 gp'));
    expectNoAgeClaims();
  });

  it('the total prices its rows only, and a stale catalogue fetch claims nothing', async () => {
    // The catalogue fetch is three days stale and the whip's feed instant is
    // fresh; the unpriced rune row has an entry but no figure, so the total
    // is the whip's alone and the hero says what it leaves out. No age is
    // claimed from the stale fetch.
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

    await screen.findByText('Abyssal whip');
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    await waitFor(() => expect(heroFigure()).toHaveTextContent('3,200,000 gp'));
    expect(heroHint()).toHaveTextContent('1 item unpriced · not counted in the total');
    expect(screen.getByText('No Grand Exchange price')).toBeInTheDocument();
    expectNoAgeClaims();
  });

  it('a priced row with no known instant renders its figure, never a guessed age', async () => {
    // The whip is feed-priced but the block carried no instant. The page
    // claims no age for it, so there is no 'No data yet' and no invented
    // chip beside the price.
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

    await screen.findByText('Abyssal whip');
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    await waitFor(() => expect(heroFigure()).toHaveTextContent('3,200,000 gp'));
    expect(screen.getByText('Guide price (latest)')).toBeInTheDocument();
    expectNoAgeClaims();
    // A known price renders no unknown marker either.
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it('a priced row with an unreadable feed instant renders its figure, never "No data yet"', async () => {
    // A truthy junk instant is not a moment. The page claims no age for the
    // row, so a chip built on it — and its 'No data yet' — never renders.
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

    await screen.findByText('Abyssal whip');
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(screen.getByText('Guide price (latest)')).toBeInTheDocument();
    expectNoAgeClaims();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it('shows the placeholders while prices are out, and the kinds once they land', async () => {
    let resolvePrices;
    api.getPrices.mockImplementation(
      () => new Promise((resolve) => { resolvePrices = resolve; })
    );

    renderPage();
    await screen.findByText('Abyssal whip');

    // The figures hold their shapes; no age is claimed for anything.
    expect(screen.getAllByRole('img', { name: 'Loading' })).toHaveLength(6);
    expectNoAgeClaims();

    // The answer may only be resolved once the page has asked for it: the
    // request goes out from an effect that lands after the rows do, and a
    // runner under load can reach this line between the two - resolving
    // earlier answers a promise that nobody holds, and the placeholder is
    // never replaced.
    await waitFor(() => expect(api.getPrices).toHaveBeenCalled());
    resolvePrices(pricesAnswer([
      ['4151', 1600000],
      ['562', 432, 'dump', null]
    ]));
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(screen.getByText('Guide price (latest)')).toBeInTheDocument();
    expect(screen.getByText('Guide price (daily)')).toBeInTheDocument();
    await waitFor(() => expect(heroFigure()).toHaveTextContent('3,243,200 gp'));
  });
});
