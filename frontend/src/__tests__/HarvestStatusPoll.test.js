import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Methods from '../pages/Methods';
import Guides from '../pages/Guides';

// The status polls of Methods and Guides (#1118): while a harvest/sync runs,
// the page follows the status route every few seconds. One failed read between
// answers is transient and must keep polling; a run of them (the backend
// restarted mid-harvest, a crash, a network error) means the route is gone, and
// the page must stop saying it is running, mark the status unknown and offer
// the action again instead of staying stuck until the page is reloaded.

const EMPTY_METHODS = { data: { methods: [], total: 0, limit: 20, offset: 0 } };
const EMPTY_GUIDES = { data: { guides: [], total: 0, limit: 20, offset: 0 } };

function renderPage(Page) {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <Page />
      </LayoutProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getMethods.mockResolvedValue(EMPTY_METHODS);
  api.getGuides.mockResolvedValue(EMPTY_GUIDES);
});

describe('harvest status poll', () => {
  it('Methods keeps polling through one failed read, then gives up after a run of them: status unavailable, action offered again', async () => {
    vi.useFakeTimers();
    try {
      api.getMethodsHarvestStatus.mockResolvedValue({
        data: { status: 'running', stage: 'recipes', progress: { imported_recipes: 12 } }
      });
      renderPage(Methods);
      await act(async () => {});
      expect(screen.getByRole('status')).toHaveTextContent('Harvesting wiki methods');

      // One failed read between answers is transient: the next answer lands.
      api.getMethodsHarvestStatus.mockRejectedValueOnce(new Error('status route down'));
      api.getMethodsHarvestStatus.mockResolvedValueOnce({
        data: { status: 'running', stage: 'recipes', progress: { imported_recipes: 34 } }
      });
      await act(async () => {
        // One interval is the failed read, the next is the answer after it.
        await vi.advanceTimersByTimeAsync(5000 * 2);
      });
      expect(screen.getByRole('status')).toHaveTextContent('34 imported');

      // The route stops answering entirely: the poll gives up at its bound.
      api.getMethodsHarvestStatus.mockRejectedValue(new Error('status route down'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000 * 6);
      });

      expect(screen.queryByText(/Harvesting wiki methods/)).toBeNull();
      const chip = screen.getByText('Wiki methods').closest('.rs-data-status');
      expect(chip).toHaveAttribute('data-state', 'unavailable');
      const action = screen.getByRole('button', { name: 'Harvest from wiki' });
      expect(action).toBeEnabled();

      // Nothing keeps polling in the background.
      const calls = api.getMethodsHarvestStatus.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000 * 5);
      });
      expect(api.getMethodsHarvestStatus).toHaveBeenCalledTimes(calls);

      // The action reads the status afresh: that answer clears the
      // unavailable state and the harvest is followed again.
      api.getMethodsHarvestStatus.mockResolvedValue({
        data: {
          status: 'running',
          stage: 'recipes',
          progress: { imported_recipes: 50 },
          last_success: { harvested_at: new Date().toISOString() }
        }
      });
      await act(async () => {
        fireEvent.click(action);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(chip).toHaveAttribute('data-state', 'live');
      expect(screen.getByRole('status')).toHaveTextContent('Harvesting wiki methods');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Guides keeps polling through one failed read, then gives up after a run of them: status unavailable, action offered again', async () => {
    vi.useFakeTimers();
    try {
      api.getGuidesSyncStatus.mockResolvedValue({ data: { status: 'syncing', synced: 2, total: 10 } });
      renderPage(Guides);
      await act(async () => {});
      expect(screen.getByRole('status')).toHaveTextContent('Syncing guides from runescape.wiki… 2 of 10');

      // One failed read between answers is transient: the next answer lands.
      api.getGuidesSyncStatus.mockRejectedValueOnce(new Error('status route down'));
      api.getGuidesSyncStatus.mockResolvedValueOnce({ data: { status: 'syncing', synced: 4, total: 10 } });
      await act(async () => {
        // One interval is the failed read, the next is the answer after it.
        await vi.advanceTimersByTimeAsync(2000 * 2);
      });
      expect(screen.getByRole('status')).toHaveTextContent('4 of 10');

      // The route stops answering entirely: the poll gives up at its bound.
      api.getGuidesSyncStatus.mockRejectedValue(new Error('status route down'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000 * 6);
      });

      expect(screen.queryByText(/Syncing guides from runescape.wiki/)).toBeNull();
      const chip = screen.getByText('Wiki guides').closest('.rs-data-status');
      expect(chip).toHaveAttribute('data-state', 'unavailable');
      const action = screen.getByRole('button', { name: 'Sync from wiki' });
      expect(action).toBeEnabled();

      // Nothing keeps polling in the background.
      const calls = api.getGuidesSyncStatus.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000 * 5);
      });
      expect(api.getGuidesSyncStatus).toHaveBeenCalledTimes(calls);

      // The action reads the status afresh: that answer clears the
      // unavailable state and the sync is followed again.
      api.getGuidesSyncStatus.mockResolvedValue({
        data: { status: 'syncing', synced: 5, total: 10, last_sync: new Date().toISOString() }
      });
      await act(async () => {
        fireEvent.click(action);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(chip).toHaveAttribute('data-state', 'live');
      expect(screen.getByRole('status')).toHaveTextContent('Syncing guides from runescape.wiki');
    } finally {
      vi.useRealTimers();
    }
  });
});
