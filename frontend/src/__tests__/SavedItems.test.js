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

// The backend's answer shape: { prices: { [itemId]: { price, source, ... } } }.
function pricesAnswer(entries) {
  const prices = {};
  entries.forEach(([id, price]) => {
    prices[id] = { price, source: 'latest' };
  });
  return { data: { prices } };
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
        prices: {
          4151: { price: 1600000, source: 'latest' },
          536: { price: null, source: 'unknown' }
        }
      }
    });

    renderPage();

    await screen.findByText('Abyssal whip');
    expect(await screen.findByText('1,600,000 gp')).toBeInTheDocument();
    // The unknown marker twice: Dragon bones' price cell and its line total.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    // Only the priced row counts toward the header total (1,600,000 × 2).
    expect(total().getByText('3,200,000 gp')).toBeInTheDocument();
  });

  it('shows a placeholder while prices load, never a fake 0', async () => {
    let resolvePrices;
    api.getPrices.mockImplementation(
      () => new Promise((resolve) => { resolvePrices = resolve; })
    );

    renderPage();
    await screen.findByText('Abyssal whip');

    expect(api.getPrices).toHaveBeenCalledTimes(1);
    // The header and both price cells wait, and both line totals wait.
    expect(screen.getAllByText('Loading…')).toHaveLength(3);
    expect(screen.getAllByText('…')).toHaveLength(2);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();

    await act(async () => {
      resolvePrices(pricesAnswer([['4151', 1600000], ['536', 5000]]));
    });

    expect(await screen.findByText('1,600,000 gp')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('keeps the list on a failed price request and retries on demand', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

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
