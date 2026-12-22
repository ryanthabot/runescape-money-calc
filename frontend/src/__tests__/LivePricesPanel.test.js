import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as api from '../api';
import LivePricesPanel from '../components/LivePricesPanel';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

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

// A snapshot past the refresh interval, as after a failed refresh.
const STALE_DATA = {
  ...PANEL_DATA,
  stale: true,
  fetchedAt: new Date(Date.now() - 40 * 60 * 1000).toISOString()
};

// What a Refresh answers when the backend could reach the feed again.
const FRESH_DATA = {
  fetchedAt: new Date().toISOString(),
  stale: false,
  prices: {
    '4151': {
      ...PANEL_DATA.prices['4151'],
      buy: 123456,
      sell: 130000
    }
  }
};

const caption = () => document.querySelector('.live-prices-caption');
const region = () => screen.getByRole('region', { name: 'Live prices' });
const body = () => document.querySelector('.live-prices-body');
const staleNotice = () => document.querySelector('.live-prices-stale');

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
    expect(caption()).toHaveTextContent('Live prices — reported trades');
    expect(screen.getByText(/736/)).toBeInTheDocument();
    // Per-side volumes sit beside each average, without the label repeating.
    expect(screen.getAllByText(/^\d+ traded$/).length).toBeGreaterThan(0);
  });

  it('shows the snapshot age in the caption', async () => {
    api.getLivePrices.mockResolvedValue({ data: PANEL_DATA });
    render(<LivePricesPanel itemId={4151} />);
    expect(await screen.findByText('Instant buy')).toBeInTheDocument();
    expect(screen.getByText('5 min ago')).toBeInTheDocument();
    expect(caption()).toHaveTextContent('Live prices — reported trades · fetched 5 min ago');
  });

  it('shows the age in the empty state too', async () => {
    api.getLivePrices.mockResolvedValue({
      data: { fetchedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(), stale: false, prices: {} }
    });
    render(<LivePricesPanel itemId={4151} />);
    expect(await screen.findByText('No live trades known for this item')).toBeInTheDocument();
    expect(caption()).toHaveTextContent('Live prices — reported trades · fetched 2 min ago');
  });

  it('re-renders the age every 30 seconds and makes no request for it', async () => {
    vi.useFakeTimers();
    api.getLivePrices.mockResolvedValue({
      data: { ...PANEL_DATA, fetchedAt: new Date(Date.now() - 1000).toISOString() }
    });
    render(<LivePricesPanel itemId={4151} />);
    await act(async () => {});
    expect(screen.getByText('1 sec ago')).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByText('31 sec ago')).toBeInTheDocument();
    expect(api.getLivePrices).toHaveBeenCalledTimes(1);

    act(() => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByText('1 min ago')).toBeInTheDocument();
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
    expect(await screen.findByText(/may be out of date/i)).toBeInTheDocument();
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
    expect(await screen.findByText('5 min ago')).toBeInTheDocument();
    expect(screen.queryByText(/may be out of date/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /refresh/i })).not.toBeInTheDocument();
  });

  it('renders block start times in one fixed clock format', async () => {
    api.getLivePrices.mockResolvedValue({ data: PANEL_DATA });
    render(<LivePricesPanel itemId={4151} />);
    // One block line per average tile: each window's buy and sell tile says
    // when its block started.
    const blocks = await screen.findAllByText(/^Block started/);
    expect(blocks).toHaveLength(4);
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

  it('keeps the figures on screen while a Refresh is in flight, and asks once per click', async () => {
    api.getLivePrices.mockResolvedValueOnce({ data: STALE_DATA });
    render(<LivePricesPanel itemId={4151} />);
    await screen.findByText(/may be out of date/i);

    let answer;
    api.getLivePrices.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await act(async () => {});

    // In flight: the old figures stay, the control says so and is not
    // actionable, and a second click adds no request.
    expect(screen.getByText('69,841 gp')).toBeInTheDocument();
    expect(screen.getByText(/may be out of date/i)).toBeInTheDocument();
    const busy = screen.getByRole('button', { name: 'Refreshing…' });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(body()).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Refreshing live prices…');
    fireEvent.click(busy);
    await act(async () => {});
    expect(api.getLivePrices).toHaveBeenCalledTimes(2);

    // A fresh answer replaces the figures and takes the notice and the
    // control with it.
    await act(async () => { answer({ data: FRESH_DATA }); });
    expect(screen.getByText('123,456 gp')).toBeInTheDocument();
    expect(screen.queryByText('69,841 gp')).not.toBeInTheDocument();
    expect(screen.queryByText(/may be out of date/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /refresh/i })).not.toBeInTheDocument();
    expect(body()).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('status')).toHaveTextContent('The prices are up to date.');
  });

  it('says when a Refresh changed nothing', async () => {
    api.getLivePrices.mockResolvedValue({ data: STALE_DATA });
    render(<LivePricesPanel itemId={4151} />);
    await waitFor(() => expect(staleNotice()).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await act(async () => {});
    // The notice is the warning badge beside the caption.
    expect(staleNotice()).toHaveTextContent('May be out of date');
    expect(staleNotice()).toHaveClass('rs-badge--warning');
    expect(screen.getByRole('status')).toHaveTextContent(
      'These prices may be out of date — fetched 40 min ago.'
    );
  });

  it('keeps keyboard focus in the panel when a Refresh takes the control away', async () => {
    const user = userEvent.setup();
    api.getLivePrices.mockResolvedValueOnce({ data: STALE_DATA });
    render(<LivePricesPanel itemId={4151} />);
    const refresh = await screen.findByRole('button', { name: 'Refresh' });

    api.getLivePrices.mockResolvedValueOnce({ data: FRESH_DATA });
    await user.tab();
    expect(refresh).toHaveFocus();
    await user.keyboard('{Enter}');
    await screen.findByText('123,456 gp');

    expect(screen.queryByRole('button', { name: /refresh/i })).not.toBeInTheDocument();
    expect(region()).toHaveFocus();
  });

  it('announces a first load to assistive technology, and hides the shimmer from it', () => {
    api.getLivePrices.mockReturnValue(new Promise(() => {}));
    render(<LivePricesPanel itemId={4151} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading live prices…');
    expect(document.querySelector('.live-prices-skeleton')).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders the loading skeleton inside the shared body, as the loaded shape', () => {
    api.getLivePrices.mockReturnValue(new Promise(() => {}));
    render(<LivePricesPanel itemId={4151} />);
    // Every state fills the one body, so a layout arranges loading exactly
    // like the figures (the Panels row places its children in columns): the
    // two hero tiles, then the strip of averages.
    const bodyEl = body();
    expect(bodyEl).not.toBeNull();
    const [quotes, averages] = [...bodyEl.children];
    expect(quotes.tagName).toBe('UL');
    expect(quotes).toHaveClass('live-prices-quotes', 'live-prices-skeleton');
    expect(averages.tagName).toBe('DIV');
    expect(averages).toHaveClass('live-prices-skeleton');
  });
});