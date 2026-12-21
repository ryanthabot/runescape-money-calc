import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import * as api from '../api';
import OfferHint from '../components/OfferHint';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const NOW = new Date('2026-12-20T12:00:00Z');

function side(value, basis, age) {
  return {
    suggestion: { value, kind: 'reported-trades', basis, time: NOW.toISOString(), age_seconds: age },
    reason: null
  };
}

// The shape the margin change adds to the route: a margin before and after
// tax, each with its profit kind and the older of the two sides' ages.
const ANSWERED = {
  item: { id: 4151, name: 'Abyssal whip' },
  source: 'reported-trades',
  fetchedAt: NOW.toISOString(),
  stale: false,
  buy: side(69841, 'instant', 3600),
  sell: side(75000, '5m-average', 120),
  margin: { value: 5159, profit_kind: 'live-computed', time: NOW.toISOString(), age_seconds: 3600 },
  margin_after_tax: { value: 3659, profit_kind: 'live-computed', time: NOW.toISOString(), age_seconds: 3600 }
};

// The tree this slice is built on: the two sides, and no margin fields yet.
const NO_MARGIN_FIELDS = {
  item: ANSWERED.item,
  source: 'reported-trades',
  fetchedAt: NOW.toISOString(),
  stale: false,
  buy: ANSWERED.buy,
  sell: ANSWERED.sell
};

// A side with no suggestion answers null with the route's reason.
const BUY_MISSING = {
  ...ANSWERED,
  buy: { suggestion: null, reason: 'no instant buy trade' },
  margin: null,
  margin_after_tax: null
};

const region = () => screen.getByRole('region', { name: 'What to offer' });

describe('OfferHint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  });

  it('asks for the item once, and shows a skeleton shaped like the strip until the answer lands', () => {
    api.getOfferHint.mockReturnValue(new Promise(() => {}));
    render(<OfferHint itemId={4151} />);
    expect(api.getOfferHint).toHaveBeenCalledTimes(1);
    expect(api.getOfferHint).toHaveBeenCalledWith(4151);
    expect(screen.getByRole('status', { name: 'Loading the offer hint' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'What to offer' })).toBeInTheDocument();
  });

  it('shows the margin after tax, the margin, and the two offers, each saying what it is', async () => {
    api.getOfferHint.mockResolvedValue({ data: ANSWERED });
    render(<OfferHint itemId={4151} />);
    expect(await screen.findByText('+3.66k gp')).toBeInTheDocument();
    expect(screen.getByText('+5.16k gp')).toBeInTheDocument();
    expect(screen.getByText('69.8k gp')).toBeInTheDocument();
    expect(screen.getByText('75k gp')).toBeInTheDocument();
    // Every figure carries its kind and age.
    expect(screen.getAllByText('per item')).toHaveLength(2);
    expect(screen.getByText('after tax')).toBeInTheDocument();
    expect(screen.getByText('before tax')).toBeInTheDocument();
    expect(screen.getByText('last instant trade')).toBeInTheDocument();
    expect(screen.getByText('5-minute average')).toBeInTheDocument();
    expect(screen.getAllByText('1 hr ago').length).toBeGreaterThan(0);
    expect(screen.getByText('2 min ago')).toBeInTheDocument();
    expect(screen.getByText('live-computed')).toBeInTheDocument();
    // A margin is a profit figure: the sign is in the text and the colour follows it.
    expect(screen.getByText('+3.66k gp')).toHaveClass('trend-positive');
  });

  it('a side with no suggestion is an em dash with the reason, and so are the margins', async () => {
    api.getOfferHint.mockResolvedValue({ data: BUY_MISSING });
    render(<OfferHint itemId={4151} />);
    expect(await screen.findAllByText('No instant buy trade')).toHaveLength(3);
    expect(screen.getAllByText('—')).toHaveLength(3);
    // The side that has a suggestion still shows it: the only figure on the strip.
    expect(screen.getAllByText(/gp$/)).toHaveLength(1);
    expect(screen.getByText('75k gp')).toBeInTheDocument();
  });

  it('while the route answers no margin fields, the margins are the em dash with a reason of their own', async () => {
    api.getOfferHint.mockResolvedValue({ data: NO_MARGIN_FIELDS });
    render(<OfferHint itemId={4151} />);
    expect(await screen.findAllByText('No margin yet')).toHaveLength(2);
    expect(screen.getByText('69.8k gp')).toBeInTheDocument();
    expect(screen.getByText('75k gp')).toBeInTheDocument();
  });

  it('a negative margin carries its minus, in the colour of a loss', async () => {
    api.getOfferHint.mockResolvedValue({
      data: {
        ...ANSWERED,
        margin: { value: -1234, profit_kind: 'live-computed', time: NOW.toISOString(), age_seconds: 5 },
        margin_after_tax: { value: -2234, profit_kind: 'live-computed', time: NOW.toISOString(), age_seconds: 5 }
      }
    });
    render(<OfferHint itemId={4151} />);
    const afterTax = await screen.findByText('-2.23k gp');
    expect(afterTax).toHaveClass('trend-negative');
    expect(screen.getByText('-1.23k gp')).toHaveClass('trend-negative');
  });

  it('a stale answer says so, as a warning badge beside the band’s name', async () => {
    api.getOfferHint.mockResolvedValue({ data: { ...ANSWERED, stale: true } });
    render(<OfferHint itemId={4151} />);
    const badge = await screen.findByText('May be out of date');
    expect(badge).toHaveClass('rs-badge--warning');
    expect(region()).toContainElement(badge);
  });

  it('an answer with no sides is the empty state, not a strip of dashes', async () => {
    api.getOfferHint.mockResolvedValue({ data: {} });
    render(<OfferHint itemId={4151} />);
    expect(await screen.findByText('No offer hint for this item yet')).toBeInTheDocument();
    expect(screen.queryByText('Margin after tax')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('an item the feed does not know (a 404) is no data, not a failure', async () => {
    api.getOfferHint.mockRejectedValue({ response: { status: 404 } });
    render(<OfferHint itemId={4151} />);
    expect(await screen.findByText('No offer hint for this item yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('a failed answer is the error state, and Retry asks for the same item again', async () => {
    api.getOfferHint.mockRejectedValueOnce(new Error('boom'));
    render(<OfferHint itemId={4151} />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('boom')).toBeInTheDocument();

    api.getOfferHint.mockResolvedValue({ data: ANSWERED });
    fireEvent.click(retry);
    expect(await screen.findByText('+3.66k gp')).toBeInTheDocument();
    expect(api.getOfferHint).toHaveBeenCalledTimes(2);
    expect(api.getOfferHint).toHaveBeenLastCalledWith(4151);
  });

  it('renders nothing without an item', () => {
    const { container } = render(<OfferHint itemId={null} />);
    expect(container).toBeEmptyDOMElement();
    expect(api.getOfferHint).not.toHaveBeenCalled();
  });
});
