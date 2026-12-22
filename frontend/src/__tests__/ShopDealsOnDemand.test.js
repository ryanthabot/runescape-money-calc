import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  getShopDeals: vi.fn(),
  getShopsHarvestStatus: vi.fn(),
  harvestShops: vi.fn(),
}));

import { LayoutProvider } from '../context/LayoutContext';
import ShopDeals from '../pages/ShopDeals';

// The page opens on its app layout's own arrangement, so it renders inside the
// layout provider, as it does in the app (Cards, the default).
function renderPage() {
  return render(
    <LayoutProvider>
      <ShopDeals />
    </LayoutProvider>
  );
}

describe('ShopDeals on-demand harvest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getShopDeals.mockResolvedValue({ data: { items: [], total: 0 } });
    api.getShopsHarvestStatus.mockResolvedValue({ data: { status: 'idle', progress: { rows: 7 } } });
    api.harvestShops.mockResolvedValue({ data: { status: 'running' } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the list once on mount and not again in fifteen seconds, showing the new empty state with its button', async () => {
    vi.useFakeTimers();
    renderPage();
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(api.getShopDeals).toHaveBeenCalledTimes(1);
    expect(screen.getByText('No shop prices yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(api.getShopDeals).toHaveBeenCalledTimes(1);
  });

  it('posts the harvest, disables the button and shows the progress line', async () => {
    vi.useFakeTimers();
    renderPage();
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const btn = screen.getByRole('button', { name: 'Harvest shop prices' });
    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.harvestShops).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeDisabled();
    expect(screen.getByText(/Harvesting shop prices/)).toBeInTheDocument();
    expect(screen.getByText(/7 shop rows read/)).toBeInTheDocument();
  });

  it('reloads the list once and re-enables the button when the harvest ends in done', async () => {
    vi.useFakeTimers();
    renderPage();
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    api.getShopsHarvestStatus.mockReset();
    api.getShopsHarvestStatus
      .mockResolvedValueOnce({ data: { status: 'running', progress: { rows: 1 } } })
      .mockResolvedValueOnce({
        data: {
          status: 'done',
          last_success: { status: 'done', harvested_at: '2026-01-01T00:00:00.000Z', imported: 5 }
        }
      });

    const btn = screen.getByRole('button', { name: 'Harvest shop prices' });
    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
      await Promise.resolve();
    });

    // first poll: still running
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    // second poll: done -> reload
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getShopDeals).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).not.toBeDisabled();
  });

  it('a 409 shows the progress line and no error', async () => {
    vi.useFakeTimers();
    api.harvestShops.mockRejectedValueOnce({ response: { status: 409 } });
    api.getShopsHarvestStatus
      .mockResolvedValueOnce({ data: { status: 'idle' } })
      .mockResolvedValueOnce({ data: { status: 'running', progress: { rows: 7 } } });

    const { container } = renderPage();
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const btn = screen.getByRole('button', { name: 'Harvest shop prices' });
    expect(btn).not.toBeDisabled();
    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.harvestShops).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Harvesting shop prices/)).toBeInTheDocument();
    expect(screen.getByText(/7 shop rows read/)).toBeInTheDocument();
    expect(container.querySelector('.error-message')).toBeNull();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeDisabled();
  });
});
