import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MarketIndexes from '../components/MarketIndexes';
import { formatTimeAgo } from '../timeAgo';
import { getMarketIndexes } from '../api';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  getMarketIndexes: vi.fn()
}));

const HOUR_MS = 60 * 60 * 1000;

// The served response names its own freshness beside the rows:
// GET /api/market/indexes answers { source, kind, fetched_at, indexes }.
const FETCHED_AT = new Date(Date.now() - 60 * 1000).toISOString();

function index(overrides = {}) {
  return {
    id: 'GE Common Trade Index',
    name: 'Common Trade Index',
    price: 100,
    updated_at: new Date(Date.now() - 3 * HOUR_MS - 60 * 1000).toISOString(),
    series_fetched_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    previous: 95,
    change: 5,
    change_pct: 5.26,
    wiki_url: 'https://runescape.wiki/w/RuneScape:Grand%20Exchange%20Market%20Watch/Common%20Trade%20Index',
    ...overrides
  };
}

const SIX = [
  index(),
  index({ id: 'GE Food Index', name: 'Food Index', price: 12.35, previous: 10, change: 2.35, change_pct: 23.5 }),
  index({ id: 'GE Herb Index', name: 'Herb Index', price: 80, previous: 85, change: -5, change_pct: -5.88 }),
  index({ id: 'GE Log Index', name: 'Log Index', price: 120, previous: 120, change: 0, change_pct: 0 }),
  index({ id: 'GE Metal Index', name: 'Metal Index', price: 298, previous: 293, change: 5, change_pct: 1.71 }),
  index({ id: 'GE Rune Index', name: 'Rune Index', price: 42.5, previous: null, change: null, change_pct: null, series_fetched_at: null })
];

function tile(name) {
  return screen.getByText(name).closest('li');
}

describe('MarketIndexes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the six indexes with value, change, age and wiki link after one fetch', async () => {
    getMarketIndexes.mockResolvedValue({
      data: { kind: 'wiki index (daily guide prices)', fetched_at: FETCHED_AT, indexes: SIX }
    });
    render(<MarketIndexes />);

    expect(await screen.findAllByRole('listitem')).toHaveLength(6);
    expect(getMarketIndexes).toHaveBeenCalledTimes(1);

    const metal = tile('Metal Index');
    expect(within(metal).getByText('298')).toBeInTheDocument();
    expect(within(metal).getByText('+5 (+1.7%)')).toBeInTheDocument();
    expect(within(metal).getByText('updated 3 hr ago')).toBeInTheDocument();
    expect(within(metal).getByRole('link', { name: 'Wiki' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/RuneScape:Grand%20Exchange%20Market%20Watch/Common%20Trade%20Index'
    );
  });

  it('marks gains positive, losses negative and a flat change neutral', async () => {
    getMarketIndexes.mockResolvedValue({ data: { fetched_at: FETCHED_AT, indexes: SIX } });
    render(<MarketIndexes />);
    await screen.findAllByRole('listitem');

    expect(tile('Metal Index').querySelector('.rs-change')).toHaveClass('trend-positive');
    expect(tile('Herb Index').querySelector('.rs-change')).toHaveClass('trend-negative');
    expect(tile('Log Index').querySelector('.rs-change')).toHaveClass('trend-neutral');
    // No previous point: a dash, no invented sign.
    expect(tile('Rune Index').querySelector('.rs-change')).toHaveTextContent('—');
  });

  it('is a strip of stats: a label, a figure, and the change with its age and a way out', async () => {
    getMarketIndexes.mockResolvedValue({ data: { kind: 'wiki index (daily guide prices)', fetched_at: FETCHED_AT, indexes: SIX } });
    render(<MarketIndexes />);
    await screen.findAllByRole('listitem');

    const strip = screen.getByRole('heading', { name: 'Market indexes' }).closest('.market-indexes');
    expect(strip.querySelector('ul').querySelectorAll('li .stat')).toHaveLength(6);
    // Each index is one Stat: its name labels the tile, its value is the figure.
    const metal = tile('Metal Index');
    expect(metal.querySelector('.stat-label')).toHaveTextContent('Metal Index');
    expect(metal.querySelector('.stat-value')).toHaveTextContent('298');
    expect(metal.querySelector('.stat-value .rs-change')).toBeNull();
    expect(metal.querySelector('.stat-hint .rs-change')).toHaveTextContent('+5 (+1.7%)');
    // Each figure names its own age: the day change's, then the value's.
    const ages = metal.querySelectorAll('.stat-hint .market-index-age');
    expect(ages).toHaveLength(2);
    expect(ages[0]).toHaveTextContent('day change 30 min ago');
    expect(ages[1]).toHaveTextContent('updated 3 hr ago');
    // The figures' kind is said once, beside the strip's name.
    expect(strip.querySelector('.rs-badge')).toHaveTextContent('wiki index (daily guide prices)');
  });

  // Regression test for #931: a backed-off series' day change must carry its
  // own (older) age, never the value stamp's freshness.
  it('ages the day change by its own series fetch, not the value stamp', async () => {
    const stale = index({
      id: 'GE Metal Index',
      name: 'Metal Index',
      price: 298,
      previous: 293,
      change: 5,
      change_pct: 1.71,
      updated_at: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
      series_fetched_at: new Date(Date.now() - 6 * HOUR_MS).toISOString()
    });
    getMarketIndexes.mockResolvedValue({ data: { fetched_at: FETCHED_AT, indexes: [stale] } });
    render(<MarketIndexes />);
    await screen.findAllByRole('listitem');

    const metal = tile('Metal Index');
    const ages = metal.querySelectorAll('.market-index-age');
    expect(ages).toHaveLength(2);
    expect(ages[0]).toHaveTextContent('day change 6 hr ago');
    expect(ages[1]).toHaveTextContent('updated 3 min ago');
  });

  it('shows no day-change age for a series that never fetched', async () => {
    const never = index({
      id: 'GE Rune Index',
      name: 'Rune Index',
      previous: null,
      change: null,
      change_pct: null,
      series_fetched_at: null
    });
    getMarketIndexes.mockResolvedValue({ data: { fetched_at: FETCHED_AT, indexes: [never] } });
    render(<MarketIndexes />);
    await screen.findAllByRole('listitem');

    const rune = tile('Rune Index');
    // No series yet: the dash and the value's age only, no invented stamp.
    const ages = rune.querySelectorAll('.market-index-age');
    expect(ages).toHaveLength(1);
    expect(ages[0]).toHaveTextContent(/^updated/);
    expect(rune.querySelector('.rs-change')).toHaveTextContent('—');
  });

  // Regression test for #1008: a series can land with no usable previous
  // point (a single point, or an older point dropped as unpriced), and the
  // backend answers change: null for it. A dash is no figure to stamp.
  it('shows no day-change age when a fetched series has no previous point', async () => {
    const single = index({
      id: 'GE Rune Index',
      name: 'Rune Index',
      previous: null,
      change: null,
      change_pct: null,
      series_fetched_at: new Date(Date.now() - 30 * 60 * 1000).toISOString()
    });
    getMarketIndexes.mockResolvedValue({ data: { indexes: [single] } });
    render(<MarketIndexes />);
    await screen.findAllByRole('listitem');

    const rune = tile('Rune Index');
    // The change is a dash and the fresh series stamp stays unshown beside it.
    expect(within(rune).queryByText(/^day change/)).not.toBeInTheDocument();
    const ages = rune.querySelectorAll('.market-index-age');
    expect(ages).toHaveLength(1);
    expect(ages[0]).toHaveTextContent(/^updated/);
    expect(rune.querySelector('.rs-change')).toHaveTextContent('—');
  });

  // Regression test for #1008, second tail: a long-backed-off series' day
  // change is no day change any more — past 48 hours it takes the shared
  // DataStatus stale treatment ('Stale · N days', the amber dot) instead of
  // the misnomer, per the recorded wording decision.
  it('ages a day change older than 48 hours as stale, not as a day change', async () => {
    const stale = index({
      id: 'GE Metal Index',
      name: 'Metal Index',
      previous: 293,
      change: 5,
      change_pct: 1.71,
      series_fetched_at: new Date(Date.now() - 3 * 24 * HOUR_MS).toISOString()
    });
    getMarketIndexes.mockResolvedValue({ data: { indexes: [stale] } });
    render(<MarketIndexes />);
    await screen.findAllByRole('listitem');

    const metal = tile('Metal Index');
    // The shared stale chip replaces the 'day change … ago' line.
    const chip = metal.querySelector('.rs-data-status');
    expect(chip).not.toBeNull();
    expect(chip).toHaveAttribute('data-state', 'stale');
    expect(chip).toHaveClass('rs-data-status--warning');
    expect(chip).toHaveTextContent('Stale · 3 days');
    expect(within(metal).queryByText(/^day change/)).not.toBeInTheDocument();
    // The value's own age line is untouched.
    const ages = metal.querySelectorAll('.market-index-age');
    expect(ages).toHaveLength(1);
    expect(ages[0]).toHaveTextContent(/^updated/);
    // The change itself still shows.
    expect(metal.querySelector('.rs-change')).toHaveTextContent('+5 (+1.7%)');
  });

  it('loads as the shape of the strip: a tile per index, named for assistive technology', () => {
    getMarketIndexes.mockReturnValue(new Promise(() => {}));
    render(<MarketIndexes />);
    expect(screen.getByText('Loading market indexes…')).toBeInTheDocument();
    const strip = document.querySelector('.market-indexes-grid[role="status"]');
    expect(strip).toHaveAttribute('aria-label', 'Loading market indexes');
    expect(strip.querySelectorAll('.stat')).toHaveLength(6);
    expect(strip.querySelector('.rs-skeleton-value')).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('names the kind of its figures only once they are known', async () => {
    getMarketIndexes.mockReturnValue(new Promise(() => {}));
    const { container } = render(<MarketIndexes />);
    expect(container.querySelector('.market-indexes .rs-badge')).toBeNull();
  });

  it('describes the age of a value with the shared helper', () => {
    expect(formatTimeAgo(new Date(Date.now() - 3 * HOUR_MS - 60 * 1000).toISOString())).toBe('3 hr ago');
    expect(formatTimeAgo(null)).toBe('');
  });

  it('shows a loading state while the request is pending', () => {
    getMarketIndexes.mockReturnValue(new Promise(() => {}));
    render(<MarketIndexes />);
    expect(screen.getByText('Loading market indexes…')).toBeInTheDocument();
  });

  it('shows an empty state when the backend has no indexes yet', async () => {
    getMarketIndexes.mockResolvedValue({ data: { fetched_at: null, indexes: [] } });
    render(<MarketIndexes />);
    expect(await screen.findByText(/No market index data yet/)).toBeInTheDocument();
  });

  it('shows the error and refetches when Retry is clicked', async () => {
    getMarketIndexes
      .mockRejectedValueOnce(new Error('upstream exploded'))
      .mockResolvedValueOnce({ data: { fetched_at: FETCHED_AT, indexes: SIX } });
    render(<MarketIndexes />);

    expect(await screen.findByRole('alert')).toHaveTextContent('upstream exploded');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findAllByRole('listitem')).toHaveLength(6);
    expect(getMarketIndexes).toHaveBeenCalledTimes(2);
  });
});
