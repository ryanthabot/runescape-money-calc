import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Guides from '../pages/Guides';
import Methods from '../pages/Methods';

// Wiki content refreshes on demand (a button) or on the backend's schedule
// (the startup refresh) — never per page view. Reads serve what is on disk,
// so an empty table must not make the pages start wiki work or loop: before
// this was fixed, a GET /api/guides with no rows started a sync and the
// Guides page restarted it every two seconds for as long as it was open.

const EMPTY_GUIDES = { data: { guides: [], total: 0, limit: 50, offset: 0 } };
const IDLE_SYNC = { data: { status: 'idle', synced: 0, total: 0, last_sync: null } };
const IDLE_HARVEST = {
  data: { status: 'idle', failed_at: null, last_success: null, stage: 'complete' }
};
const DONE_HARVEST = {
  data: {
    status: 'done',
    failed_at: null,
    stage: 'complete',
    last_success: {
      status: 'done',
      harvested_at: '2026-12-18T10:00:00Z',
      imported_recipes: 3,
      imported_mmg: 7,
      skipped: 5
    }
  }
};

function renderPage(ui) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

// Flush the promise chains (mount reads, click handlers) under fake timers.
async function flush() {
  await act(async () => {});
}

describe('Guides with an empty table and no running sync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    api.getGuides.mockResolvedValue(EMPTY_GUIDES);
    api.getGuidesSyncStatus.mockResolvedValue(IDLE_SYNC);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the list once on mount, shows the empty state with its button, and never loops', async () => {
    renderPage(<Guides />);
    await flush();

    expect(api.getGuides).toHaveBeenCalledTimes(1);
    expect(screen.getByText('No guides yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Sync from wiki' }).length).toBeGreaterThan(0);
    // No syncing panel: nothing on the page started a sync.
    expect(screen.queryByText(/Syncing guides/)).toBeNull();

    // Ten seconds of the old poll-and-reload loop would re-read both the
    // list and the status endpoint; with no sync running neither happens.
    act(() => { vi.advanceTimersByTime(10_000); });
    await flush();

    expect(api.getGuides).toHaveBeenCalledTimes(1);
    expect(api.getGuidesSyncStatus).toHaveBeenCalledTimes(1); // the mount read only
  });
});

describe('Methods harvest button', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    api.getMethods.mockResolvedValue({ data: { methods: [], total: 0, limit: 50, offset: 0 } });
    api.getMethodsHarvestStatus.mockResolvedValue(IDLE_HARVEST);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('posts /api/methods/harvest on click, disables the button and shows the progress line', async () => {
    api.harvestMethods.mockResolvedValue({ data: { status: 'running' } });

    renderPage(<Methods />);
    await flush();

    const button = screen.getByRole('button', { name: 'Harvest from wiki' });
    expect(button).toBeEnabled();

    fireEvent.click(button);
    await flush();

    expect(api.harvestMethods).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Harvesting wiki methods');
    expect(screen.queryByText(/failed/i)).toBeNull();
  });

  it('reloads the list once and re-enables the button when the harvest finishes', async () => {
    api.harvestMethods.mockResolvedValue({ data: { status: 'running' } });

    renderPage(<Methods />);
    await flush();
    expect(api.getMethods).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Harvest from wiki' }));
    await flush();
    // Starting a harvest does not itself refetch the list; the poll does.
    expect(api.getMethods).toHaveBeenCalledTimes(1);

    api.getMethodsHarvestStatus.mockResolvedValue(DONE_HARVEST);
    act(() => { vi.advanceTimersByTime(5000); }); // first poll tick
    await flush();

    expect(api.getMethods).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Harvest from wiki' })).toBeEnabled();
    expect(screen.queryByRole('status')).toBeNull(); // progress line gone
  });

  it('shows the progress line and no error when the POST answers 409', async () => {
    // A harvest started elsewhere (startup refresh, second tab) is already
    // running: watch it instead of erroring.
    api.harvestMethods.mockRejectedValue({ response: { status: 409 } });

    renderPage(<Methods />);
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Harvest from wiki' }));
    await flush();

    expect(screen.getByRole('status')).toHaveTextContent('Harvesting wiki methods');
    expect(screen.queryByText(/Failed to start wiki method harvest/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Harvest from wiki' })).toBeDisabled();
  });
});
