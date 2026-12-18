import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import * as api from '../api';
import LivePricesPanel from '../components/LivePricesPanel';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const PANEL_DATA = {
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