import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import SavedItems from '../pages/SavedItems';

const ITEMS = [
  { id: 1, item_name: 'Abyssal whip', api_item_id: '4151', quantity: 2, group_name: null },
  { id: 2, item_name: 'Dragon bones', api_item_id: '536', quantity: 3, group_name: 'Gear' }
];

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

// The backend's answer shape: { fetchedAt, prices: { [itemId]: { price,
// timestamp, source, ... } } }. The default entry is feed-priced with a fresh
// block instant, so a figure's age is known unless a test says otherwise; a
// catalogue-priced figure (source 'dump') ages by the catalogue fetch.
function pricesAnswer(entries) {
  const prices = {};
  entries.forEach(([id, price, timestamp]) => {
    prices[id] = {
      price,
      source: 'latest',
      timestamp: timestamp === undefined ? FEED_FRESH_AT : timestamp
    };
  });
  return { data: { fetchedAt: CATALOGUE_FETCHED_AT, prices } };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <SavedItems />
    </MemoryRouter>
  );
}

const total = () => within(screen.getByRole('status'));

beforeEach(() => {
  vi.clearAllMocks();
  // The auto-mock would otherwise return undefined for every error message.
  api.getApiErrorMessage.mockImplementation(
    (err, fallback) => err?.message || fallback
  );
  api.getSavedItems.mockResolvedValue({ data: { items: ITEMS } });
  api.getSavedGroups.mockResolvedValue({ data: { groups: ['Gear'] } });
  api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000], ['536', 5000]]));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('saved items load error', () => {
  it('shows the load error with a Retry, and the page recovers when it is clicked', async () => {
    api.getSavedItems.mockRejectedValueOnce(new Error('Database locked'));

    renderPage();

    expect(await screen.findByText('Database locked')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry).toHaveClass('ds-btn', 'ds-btn--sm');

    await userEvent.click(retry);

    expect(await screen.findByText('Abyssal whip')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText('Database locked')).not.toBeInTheDocument();
  });

  it('a failed load does not claim there are no saved items', async () => {
    api.getSavedItems.mockRejectedValueOnce(new Error('Database locked'));

    renderPage();

    expect(await screen.findByText('Database locked')).toBeInTheDocument();
    expect(screen.queryByText('No saved items yet')).not.toBeInTheDocument();
  });

  it('an empty load still shows the empty state', async () => {
    api.getSavedItems.mockResolvedValue({ data: { items: [] } });
    api.getSavedGroups.mockResolvedValue({ data: { groups: [] } });

    renderPage();

    expect(await screen.findByText('No saved items yet')).toBeInTheDocument();
  });

  it('a failed delete keeps its feedback line without a Retry', async () => {
    api.deleteSavedItem.mockRejectedValueOnce(new Error('nope'));

    renderPage();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Delete Abyssal whip' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete item' }));

    expect(await screen.findByText('nope')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});

describe('saved items prices', () => {
  it('asks once for every saved id', async () => {
    renderPage();

    await screen.findByText('Abyssal whip');

    expect(api.getPrices).toHaveBeenCalledTimes(1);
    expect(api.getPrices).toHaveBeenCalledWith(['4151', '536']);
  });

  it('splits more than 100 ids into requests of at most 100', async () => {
    const many = Array.from({ length: 101 }, (_, index) => ({
      id: index + 1,
      item_name: `Item ${index + 1}`,
      api_item_id: String(1000 + index),
      quantity: 1,
      group_name: null
    }));
    api.getSavedItems.mockResolvedValue({ data: { items: many } });
    api.getPrices.mockImplementation((ids) =>
      Promise.resolve(pricesAnswer(ids.map((id) => [id, 10])))
    );

    renderPage();

    await screen.findByText('Item 1');
    await waitFor(() => expect(api.getPrices).toHaveBeenCalledTimes(2));
    expect(api.getPrices.mock.calls[0][0]).toHaveLength(100);
    expect(api.getPrices.mock.calls[1][0]).toHaveLength(1);
    expect(api.getPrices.mock.calls[1][0][0]).toBe('1100');
  });

  it('shows each price with its kind, the line total and the header total', async () => {
    renderPage();

    await screen.findByText('Abyssal whip');
    await screen.findByText('1,600,000 gp');

    expect(screen.getAllByText('Guide price (daily)')).toHaveLength(2);
    expect(screen.getByText('5,000 gp')).toBeInTheDocument();
    expect(screen.getByText('3,200,000 gp')).toBeInTheDocument();
    expect(screen.getByText('15,000 gp')).toBeInTheDocument();
    // 3,200,000 (whip) + 15,000 (bones).
    expect(total().getByText('3,215,000 gp')).toBeInTheDocument();
  });

  it('follows the group filter with the prices already loaded', async () => {
    renderPage();
    await screen.findByText('1,600,000 gp');

    const filter = screen.getByLabelText('Filter by group:');

    await userEvent.selectOptions(filter, 'Gear');
    expect(total().getByText('15,000 gp')).toBeInTheDocument();

    await userEvent.selectOptions(filter, 'ungrouped');
    expect(total().getByText('3,200,000 gp')).toBeInTheDocument();

    await userEvent.selectOptions(filter, 'all');
    expect(total().getByText('3,215,000 gp')).toBeInTheDocument();

    // Changing the filter never asks the catalogue again.
    expect(api.getPrices).toHaveBeenCalledTimes(1);
  });

  it('labels an id the catalogue no longer knows and leaves it out of the total', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000]]));

    renderPage();

    await screen.findByText('Dragon bones');
    expect(await screen.findByText('Not in the catalogue')).toBeInTheDocument();
    expect(screen.queryByText('5,000 gp')).not.toBeInTheDocument();
    expect(total().getByText('3,200,000 gp')).toBeInTheDocument();
  });

  it('renders a null price (source unknown) as the unknown marker, never 0 gp', async () => {
    // GET /api/prices answers price: null, source: 'unknown' when no source
    // has a number — the row must not read as a real 0 gp.
    api.getPrices.mockResolvedValue({
      data: {
        fetchedAt: CATALOGUE_FETCHED_AT,
        prices: {
          4151: { price: 1600000, source: 'latest', timestamp: FEED_FRESH_AT },
          536: { price: null, source: 'unknown', timestamp: null }
        }
      }
    });

    renderPage();

    await screen.findByText('Abyssal whip');
    expect(await screen.findByText('1,600,000 gp')).toBeInTheDocument();
    // The unknown marker twice: Dragon bones' price cell and its line total.
    // An unpriced row has no figure to age, so no age marker joins them.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    // The priced whip ages by its feed instant: the row's chip and the
    // total's.
    expect(screen.getAllByText(/^Live · updated /)).toHaveLength(2);
    // Only the priced row counts toward the header total (1,600,000 × 2).
    expect(total().getByText('3,200,000 gp')).toBeInTheDocument();
  });

  it('ages a feed-priced figure with no block instant as unknown, not by the catalogue fetch', async () => {
    // fetchedAt describes the catalogue's guide prices, not this /latest
    // price — without the block's own instant the age is unknown: the shared
    // em dash, never the catalogue's fetch posing as this price's age.
    api.getSavedItems.mockResolvedValue({
      data: { items: [ITEMS[0]] }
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

    await screen.findByText('1,600,000 gp');
    // One em dash for the row's age, one for the total's.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText(/^Live · updated /)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Stale · /)).not.toBeInTheDocument();
  });

  it('ages a feed-priced figure with an unreadable block instant as unknown, never "No data yet"', async () => {
    // A truthy junk instant is not a moment: a chip built on it would read
    // 'No data yet' beside a price the row shows. The shared em dash stands in.
    api.getSavedItems.mockResolvedValue({
      data: { items: [ITEMS[0]] }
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

    await screen.findByText('1,600,000 gp');
    // One em dash for the row's age, one for the total's.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText('No data yet')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Live · updated /)).not.toBeInTheDocument();
  });

  it('ages the header total by its priced rows only, never an unpriced row', async () => {
    // The catalogue fetch is three days stale and the whip's feed instant is
    // fresh; the unpriced bones row has an entry but no figure, so it must
    // not drag the total's age back to the stale catalogue fetch.
    api.getPrices.mockResolvedValue({
      data: {
        fetchedAt: FEED_STALE_AT,
        prices: {
          4151: { price: 1600000, source: 'latest', timestamp: FEED_FRESH_AT },
          536: { price: null, source: 'unknown', timestamp: null }
        }
      }
    });

    renderPage();

    await screen.findByText('1,600,000 gp');
    // The whip's row and the total are both aged by the feed instant.
    expect(screen.getAllByText(/^Live · updated /)).toHaveLength(2);
    expect(screen.queryByText(/^Stale · /)).not.toBeInTheDocument();
  });

  it('ages each priced figure: the feed instant for a latest price, the catalogue fetch otherwise', async () => {
    api.getPrices.mockResolvedValue({
      data: {
        fetchedAt: CATALOGUE_FETCHED_AT,
        prices: {
          // The whip's /latest entry carries its own instant — three days
          // old, past the 48-hour stale line.
          4151: { price: 1600000, source: 'latest', timestamp: FEED_STALE_AT },
          // The bones' entry has none: the figure ages by the catalogue fetch
          // the response named (an hour ago — inside the chip's live state).
          536: { price: 5000, source: 'dump', timestamp: null }
        }
      }
    });

    renderPage();

    await screen.findByText('1,600,000 gp');
    // The whip's row and the total are as old as its figure: Stale · 3 days.
    expect(screen.getAllByText('Stale · 3 days')).toHaveLength(2);
    // The bones' row is the only live-aged figure.
    expect(screen.getAllByText(/^Live · updated /)).toHaveLength(1);
  });

  it('ages the header total by the stalest priced row the filter shows', async () => {
    api.getPrices.mockResolvedValue({
      data: {
        fetchedAt: CATALOGUE_FETCHED_AT,
        prices: {
          4151: { price: 1600000, source: 'latest', timestamp: FEED_STALE_AT },
          536: { price: 5000, source: 'dump', timestamp: null }
        }
      }
    });

    renderPage();

    await screen.findByText('1,600,000 gp');
    expect(screen.getAllByText('Stale · 3 days')).toHaveLength(2);

    // Filtered to the fresh row, the total is as fresh as it: the stale
    // figure is out of the comparison with the rows it priced.
    await userEvent.selectOptions(screen.getByLabelText('Filter by group:'), 'Gear');
    expect(screen.queryByText('Stale · 3 days')).not.toBeInTheDocument();
    expect(screen.getAllByText(/^Live · updated /)).toHaveLength(2);
  });

  it('marks a priced figure with no age as unknown, never a guessed age', async () => {
    // No fetchedAt and no per-item instant: no age is known. The shared em
    // dash stands in for it — never a fabricated 0 or a made-up age.
    api.getSavedItems.mockResolvedValue({
      data: { items: [ITEMS[0]] }
    });
    api.getPrices.mockResolvedValue({
      data: {
        prices: {
          4151: { price: 1600000, source: 'latest', timestamp: null }
        }
      }
    });

    renderPage();

    await screen.findByText('1,600,000 gp');
    // One em dash for the row's age, one for the total's.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText(/^Live · updated /)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Stale · /)).not.toBeInTheDocument();
  });

  it('shows a placeholder while prices load, never a fake 0', async () => {
    let resolvePrices;
    api.getPrices.mockImplementation(
      () => new Promise((resolve) => { resolvePrices = resolve; })
    );

    renderPage();
    await screen.findByText('Abyssal whip');

    expect(api.getPrices).toHaveBeenCalledTimes(1);
    // The header and both price cells wait, and both line totals wait. No
    // figure shows an age yet: there is no answer to age by.
    expect(screen.getAllByText('Loading…')).toHaveLength(3);
    expect(screen.getAllByText('…')).toHaveLength(2);
    expect(screen.queryByText(/^Live · updated /)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Stale · /)).not.toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();

    await act(async () => {
      resolvePrices(pricesAnswer([['4151', 1600000], ['536', 5000]]));
    });

    expect(await screen.findByText('1,600,000 gp')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    // The answer's catalogue fetch ages the figures: the row chips and the
    // total's.
    expect(screen.getAllByText(/^Live · updated /)).toHaveLength(3);
  });

  it('keeps the list on a failed price request and retries on demand', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();

    const retry = screen.getByRole('button', { name: 'Retry' });
    // The shared button family, as the other pages' Retry banners use.
    expect(retry).toHaveClass('ds-btn', 'ds-btn--sm');
    await userEvent.click(retry);

    expect(await screen.findByText('1,600,000 gp')).toBeInTheDocument();
    expect(api.getPrices).toHaveBeenCalledTimes(2);
  });

  it('never asks again while the page stays mounted', async () => {
    renderPage();
    await screen.findByText('1,600,000 gp');
    expect(api.getPrices).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    vi.advanceTimersByTime(60 * 60 * 1000);

    expect(api.getPrices).toHaveBeenCalledTimes(1);
  });
});
