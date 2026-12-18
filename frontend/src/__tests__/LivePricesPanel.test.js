import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import * as api from '../api';
import LivePricesPanel from '../components/LivePricesPanel';

vi.mock('../api');

const PANEL_DATA = {
  fetchedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  stale: false,
  prices: {
    '4151': {
      buy: 69841,
      buyTime: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      sell: 75000,
      sellTime: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      avg5m: {
        buy: 736,
        buyVolume: 10,
        sell: 722,
        sellVolume: 173,
        blockTime: new Date(Date.now() - 5 * 60 * 1000).toISOString()
      },
      avg1h: {
        buy: 77808.94,
        buyVolume: 34,
        sell: 74313.38,
        sellVolume: 13,
        blockTime: new Date(Date.now() - 60 * 60 * 1000).toISOString()
      },
      source: 'reported-trades'
    }
  }
};

describe('LivePricesPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a loading state initially', () => {
    api.getLivePrices.mockReturnValue(new Promise(() => {}));
    render(<LivePricesPanel itemId={4151} />);
    expect(screen.getByText(/loading live prices/i)).toBeInTheDocument();
  });

  it('renders both sides, ages, averages, volumes and block times', async () => {
    api.getLivePrices.mockResolvedValue({ data: PANEL_DATA });
    render(<LivePricesPanel itemId={4151} />);
    expect(await screen.findByText('Instant buy')).toBeInTheDocument();
    expect(screen.getByText('Instant sell')).toBeInTheDocument();
    expect(screen.getAllByText(/traded .* ago/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Live prices — reported trades/)).toBeInTheDocument();
    expect(screen.getByText(/736/)).toBeInTheDocument();
    expect(screen.getAllByText(/traded\)/).length).toBeGreaterThan(0);
  });

  it('shows the snapshot age in the caption', async () => {
    api.getLivePrices.mockResolvedValue({ data: PANEL_DATA });
    render(<LivePricesPanel itemId={4151} />);
    expect(await screen.findByText(/fetched 5 min ago/)).toBeInTheDocument();
    expect(screen.getByText(/Live prices — reported trades · fetched 5 min ago/)).toBeInTheDocument();
  });

  it('shows the age in the empty state too', async () => {
    api.getLivePrices.mockResolvedValue({
      data: { fetchedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(), stale: false, prices: {} }
    });
    render(<LivePricesPanel itemId={4151} />);
    expect(await screen.findByText('No live trades known for this item')).toBeInTheDocument();
    expect(screen.getByText(/Live prices — reported trades · fetched 2 min ago/)).toBeInTheDocument();
  });

  it('re-renders the age every 30 seconds and makes no request for it', async () => {
    vi.useFakeTimers();
    api.getLivePrices.mockResolvedValue({
      data: { ...PANEL_DATA, fetchedAt: new Date(Date.now() - 1000).toISOString() }
    });
    render(<LivePricesPanel itemId={4151} />);
    await act(async () => {});
    expect(screen.getByText(/fetched 1 sec ago/)).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByText(/fetched 31 sec ago/)).toBeInTheDocument();
    expect(api.getLivePrices).toHaveBeenCalledTimes(1);

    act(() => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByText(/fetched 1 min ago/)).toBeInTheDocument();
    expect(api.getLivePrices).toHaveBeenCalledTimes(1);
  });

  it('flags a stale snapshot and offers a Refresh that asks once per click', async () => {
    api.getLivePrices.mockResolvedValue({
      data: {
        ...PANEL_DATA,
        stale: true,
        fetchedAt: new Date(Date.now() - 40 * 60 * 1000).toISOString()
      }
    });
    render(<LivePricesPanel itemId={4151} />);
    expect(await screen.findByText(/may be out of date/)).toBeInTheDocument();
    expect(api.getLivePrices).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    await act(async () => {});
    expect(api.getLivePrices).toHaveBeenCalledTimes(2);

    // Once per click: a second click asks exactly once more.
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    await act(async () => {});
    expect(api.getLivePrices).toHaveBeenCalledTimes(3);
  });

  it('does not flag a fresh snapshot', async () => {
    api.getLivePrices.mockResolvedValue({ data: PANEL_DATA });
    render(<LivePricesPanel itemId={4151} />);
    expect(await screen.findByText(/fetched 5 min ago/)).toBeInTheDocument();
    expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /refresh/i })).not.toBeInTheDocument();
  });

  it('renders block start times in one fixed clock format', async () => {
    api.getLivePrices.mockResolvedValue({ data: PANEL_DATA });
    render(<LivePricesPanel itemId={4151} />);
    const blocks = await screen.findAllByText(/^Block started/);
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      expect(block).toHaveAttribute('datetime');
      // One fixed format, no OS locale — HH:MM for a block today, "D Mon,
      // HH:MM" otherwise (a run just after midnight puts an hour-old block on
      // yesterday). The exact strings are pinned in timeAgo.test.js.
      expect(block.textContent).toMatch(/^Block started (\d{2}:\d{2}|[1-3]?\d [A-Za-z]{3}, \d{2}:\d{2})$/);
    }
  });

  it('renders the empty state for an unknown item', async () => {
    api.getLivePrices.mockResolvedValue({ data: { prices: {} } });
    render(<LivePricesPanel itemId={4151} />);
    expect(await screen.findByText('No live trades known for this item')).toBeInTheDocument();
  });

  it('renders missing values as an em dash and never seen for null sides', async () => {
    api.getLivePrices.mockResolvedValue({
      data: {
        prices: {
          '4151': {
            buy: null,
            buyTime: null,
            sell: null,
            sellTime: null,
            avg5m: { buy: null, buyVolume: 0, sell: null, sellVolume: 0, blockTime: null },
            avg1h: null,
            source: 'reported-trades'
          }
        }
      }
    });
    render(<LivePricesPanel itemId={4151} />);
    expect((await screen.findAllByText('never seen')).length).toBeGreaterThan(0);
    const dashes = screen.getAllByText('—');
    expect(dashes.length).toBeGreaterThan(0);
  });

  it('shows an error state with a working Retry button', async () => {
    api.getLivePrices.mockRejectedValueOnce(new Error('boom'));
    render(<LivePricesPanel itemId={4151} />);
    const retry = await screen.findByRole('button', { name: /retry/i });
    expect(screen.getByText('boom')).toBeInTheDocument();

    api.getLivePrices.mockResolvedValue({ data: PANEL_DATA });
    fireEvent.click(retry);
    expect(await screen.findByText('Instant buy')).toBeInTheDocument();
    expect(api.getLivePrices).toHaveBeenCalledTimes(2);
  });
});
