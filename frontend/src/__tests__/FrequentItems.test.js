import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { MarketStatusProvider } from '../components/DataStatus';
import { formatTimestamp } from '../dateTime';
import { formatClock } from '../timeAgo';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import FrequentItems from '../pages/FrequentItems';

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// A fixed local clock: 19 Dec 2026, 14:05, for the test that renders the
// shell's data status (the page takes no `now`).
const NOW = new Date(2026, 11, 19, 14, 5).getTime();
const ago = (ms) => new Date(NOW - ms).toISOString();
// The shell's status: the guide prices this page shows are the oldest fetch,
// the app's newest (live prices) newer, so the header names their age.
const STATUS = Object.freeze({
  last_snapshot: ago(HOUR),
  last_live_prices: ago(5 * MINUTE),
  last_guide_prices: ago(70 * MINUTE),
  last_refresh_failed: false
});

// The route's answer: pinned first, then the most recently viewed. A time
// SQLite stored is UTC with no zone marker.
const ITEMS = [
  { id: 1, item_name: 'Abyssal whip', api_item_id: '4151', is_pinned: true, last_searched: '2026-12-17 09:00:00', search_count: 6, wiki_url: WIKI_URL },
  { id: 2, item_name: 'Nature rune', api_item_id: '562', is_pinned: false, last_searched: '2026-12-17 08:00:00', search_count: 4, wiki_url: 'https://runescape.wiki/w/Nature_rune' },
  { id: 3, item_name: 'Iron arrow', api_item_id: '884', is_pinned: false, last_searched: '2026-12-16 20:00:00', search_count: 2, wiki_url: null }
];

const PRICES = {
  data: {
    prices: {
      4151: { price: 1600000, source: 'latest' },
      562: { price: 214, source: 'dump' }
      // 884 left out: an id the catalogue no longer knows
    }
  }
};

// The page reads the app layout for the arrangement it opens on; outside the
// shell (a page rendered on its own) that is the default, Cards. With
// `status` it also has the shell's data status to compare its own figures
// with, as the Dashboard wraps every page.
function renderPage(ui = <FrequentItems />, { status = false } = {}) {
  const element = status ? <MarketStatusProvider>{ui}</MarketStatusProvider> : ui;
  return render(
    <MemoryRouter initialEntries={['/frequent']}>
      <LayoutProvider>{element}</LayoutProvider>
    </MemoryRouter>
  );
}

// Ledger: every data page reads as a dense table, so rows can be checked.
function renderTable() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return renderPage();
}

const row = (name) => screen.findByRole('row', { name: new RegExp(name) });

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.getApiErrorMessage.mockImplementation(
    (err, fallback) => err?.response?.data?.error?.message || err?.message || fallback
  );
  api.getFrequentItems.mockResolvedValue({ data: { items: ITEMS } });
  api.getPrices.mockResolvedValue(PRICES);
});

afterEach(() => {
  vi.useRealTimers();
});

// Frequent Items in the direction (docs/design/direction.md, section 6.19).
describe('frequent items in the direction', () => {
  it('is the direction’s page header: the title, a one-line subtitle and the wiki attribution line', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');

    const header = screen.getByRole('banner');
    expect(within(header).getByRole('heading', { level: 2, name: 'Frequent Items' })).toBeInTheDocument();
    expect(
      within(header).getByText('The items you looked at most recently, ready to open again, with pinned ones first.')
    ).toBeInTheDocument();
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Clear unpinned' })).toBeInTheDocument();
  });

  // The header's chip (vision #51: the age of prices on every page), the pin
  // High Alch and the Screener already carry: a regression that empties or
  // mislabels it must not ship green.
  it("shows its own chip, naming its figures, when the shell's status is older than they are fresh", async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    const { container } = renderPage(<FrequentItems />, { status: true });
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalled());
    const chip = await waitFor(() => {
      const node = container.querySelector('.page-heading .rs-data-status');
      expect(node).not.toBeNull();
      return node;
    });
    // The chip names the day when the fetch was not today, and the clock is
    // real: accept either form, but keep the time asserted (PR #667's fix).
    expect(chip).toHaveTextContent(/^Guide pricesLive · updated (\d{2}:\d{2}|\d{1,2} \w{3}, \d{2}:\d{2})$/);
    // The header's is the page's one chip.
    expect(container.querySelectorAll('.rs-data-status')).toHaveLength(1);
  });

  it('keeps the route’s order — pinned first — and marks a pinned item with the gold badge', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const rows = within(screen.getByRole('table', { name: 'Frequent items' })).getAllByRole('row');
    expect(rows.slice(1).map((r) => r.textContent)).toEqual([
      expect.stringContaining('Abyssal whip'),
      expect.stringContaining('Nature rune'),
      expect.stringContaining('Iron arrow')
    ]);
    const pinned = within(rows[1]).getByText('Pinned');
    expect(pinned).toHaveClass('rs-badge--gold');
    expect(within(rows[2]).queryByText('Pinned')).not.toBeInTheDocument();
  });

  it('says when each item was last viewed, in the player’s clock, reading the stored UTC time as UTC', async () => {
    renderTable();
    const whip = await row('Abyssal whip');

    const viewed = within(whip).getByText(formatClock('2026-12-17T09:00:00Z'));
    // The full moment is the cell's tooltip.
    expect(viewed).toHaveAttribute('title', formatTimestamp('2026-12-17T09:00:00Z'));
    // It is not the stored time read as local: the two differ wherever the
    // player is not on UTC, and agree only through the zone.
    expect(within(whip).getByText('6')).toBeInTheDocument();
  });

  it('asks the catalogue once for every id, and shows each guide price with its kind', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    // The list paints first; its prices are asked for in the effect that
    // follows that paint.
    await waitFor(() => expect(api.getPrices).toHaveBeenCalledTimes(1));
    expect(api.getPrices).toHaveBeenCalledWith(['4151', '562', '884']);
    await waitFor(() => expect(screen.getByText('1,600,000')).toBeInTheDocument());
    // The unit is in the gp column's header; the cell carries the bare figure.
    expect(screen.getByText('Guide price (latest)')).toBeInTheDocument();
    expect(screen.getByText('214')).toBeInTheDocument();
    expect(screen.getByText('Guide price (daily)')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Guide price (gp)' })).toBeInTheDocument();
  });

  it('an id the catalogue no longer knows is the em dash with its reason, never 0', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const arrow = screen.getByRole('row', { name: /Iron arrow/ });
    expect(await within(arrow).findByText('Not in the catalogue')).toBeInTheDocument();
    expect(within(arrow).getAllByText('—')).toHaveLength(1);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('holds each figure’s shape while the prices are out', async () => {
    // A request that never answers.
    api.getPrices.mockImplementation(() => new Promise(() => {}));
    renderTable();
    await screen.findByText('Abyssal whip');

    // Each row's price and kind wait: two cells a row.
    expect(screen.getAllByRole('img', { name: 'Loading' })).toHaveLength(6);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it('keeps the list on a failed price request, with unknown figures and one Retry', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));
    renderTable();

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.queryByText('Not in the catalogue')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(api.getPrices).toHaveBeenCalledTimes(2);
  });

  it('links each name to its wiki page; a name without one stays text', async () => {
    renderTable();
    const whip = await row('Abyssal whip');
    const link = within(whip).getByRole('link', { name: 'Abyssal whip' });
    expect(link).toHaveAttribute('href', WIKI_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(whip).getAllByRole('link')).toHaveLength(1);
    expect(within(screen.getByRole('row', { name: /Iron arrow/ })).queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    ['cards', 3],
    ['ledger', 3],
    ['panels', 3]
  ])('opens on the %s layout’s own arrangement', async (layout, count) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    renderPage();
    await screen.findByText('Abyssal whip');

    if (layout === 'cards') {
      expect(document.querySelectorAll('.frequent-page .data-table-card')).toHaveLength(count);
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    } else {
      expect(within(screen.getByRole('table', { name: 'Frequent items' })).getAllByRole('row')).toHaveLength(count + 1);
      expect(document.querySelector('.frequent-page .data-table-card')).toBeNull();
    }
  });

  it('the Table | Cards switch flips the arrangement for this visit, and the table does not sort', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');
    expect(screen.queryByText('Sort by')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'Table' }));

    expect(screen.getByRole('table', { name: 'Frequent items' })).toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Guide price/ })).not.toBeInTheDocument();
  });

  it('teaches the next action when nothing was looked up', async () => {
    api.getFrequentItems.mockResolvedValue({ data: { items: [] } });
    renderPage(
      <Routes>
        <Route path="/frequent" element={<FrequentItems />} />
        <Route path="/search" element={<p>The Search page</p>} />
      </Routes>
    );

    expect(await screen.findByText('No frequently searched items yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear unpinned' })).not.toBeInTheDocument();
    expect(api.getPrices).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Search items' }));
    expect(await screen.findByText('The Search page')).toBeInTheDocument();
  });

  it('a failed read is the red plate with Retry, never "no items"', async () => {
    api.getFrequentItems.mockRejectedValueOnce(new Error('Frequent items unavailable'));
    renderPage();

    expect(await screen.findByText('Frequent items unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No frequently searched items yet')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Abyssal whip')).toBeInTheDocument();
    expect(api.getFrequentItems).toHaveBeenCalledTimes(2);
  });
});

describe('frequent items actions', () => {
  it('pins an item and moves it to the top; unpinning lets it fall back', async () => {
    api.togglePin.mockResolvedValue({ data: { item: { ...ITEMS[2], is_pinned: true } } });
    renderTable();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Pin Iron arrow' }));

    await waitFor(() => expect(api.togglePin).toHaveBeenCalledWith(3, true));
    await waitFor(() => {
      const names = within(screen.getByRole('table', { name: 'Frequent items' }))
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.textContent);
      expect(names[1]).toEqual(expect.stringContaining('Iron arrow')); // after the whip, before the rune
      expect(names[0]).toEqual(expect.stringContaining('Abyssal whip'));
      expect(names[2]).toEqual(expect.stringContaining('Nature rune'));
    });
    expect(within(screen.getByRole('row', { name: /Iron arrow/ })).getByText('Pinned')).toHaveClass('rs-badge--gold');

    api.togglePin.mockResolvedValue({ data: { item: { ...ITEMS[0], is_pinned: false } } });
    await userEvent.click(screen.getByRole('button', { name: 'Unpin Abyssal whip' }));

    await waitFor(() => expect(api.togglePin).toHaveBeenLastCalledWith(1, false));
    await waitFor(() => {
      const names = within(screen.getByRole('table', { name: 'Frequent items' }))
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.textContent);
      // Pinned first (the arrow), then the most recent: the whip, the rune.
      expect(names.map((name) => (name.includes('Iron arrow') ? 'arrow' : name.includes('whip') ? 'whip' : 'rune'))).toEqual([
        'arrow',
        'whip',
        'rune'
      ]);
    });
  });

  it('a failed pin is said as an error, and the row does not move', async () => {
    api.togglePin.mockRejectedValueOnce(new Error('Pin unavailable'));
    renderTable();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Pin Iron arrow' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Pin unavailable');
    expect(within(screen.getByRole('row', { name: /Iron arrow/ })).queryByText('Pinned')).not.toBeInTheDocument();
    // The load's Retry stays the load's: a failed pin carries no Retry of its
    // own, so a Retry never attaches to a failed mutation.
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('asks before removing, and only then drops the row', async () => {
    api.deleteFrequentItem.mockResolvedValue({ data: { message: 'Item deleted successfully', id: 2 } });
    renderTable();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Delete Nature rune from frequent items' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(api.deleteFrequentItem).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(api.deleteFrequentItem).toHaveBeenCalledWith(2));
    await waitFor(() => expect(screen.queryByRole('row', { name: /Nature rune/ })).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Removed Nature rune from frequent items.');
    // Nothing was asked again: the change is written into the list on screen.
    expect(api.getFrequentItems).toHaveBeenCalledTimes(1);
  });

  it('a cancelled removal drops nothing', async () => {
    renderTable();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Nature rune from frequent items' }));

    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));

    expect(api.deleteFrequentItem).not.toHaveBeenCalled();
    expect(screen.getByRole('row', { name: /Nature rune/ })).toBeInTheDocument();
  });

  it('clears the unpinned items only, after asking', async () => {
    api.clearUnpinnedFrequent.mockResolvedValue({ data: { message: 'Frequent items cleared successfully', deleted_count: 2 } });
    renderTable();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Clear unpinned' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/2 unpinned items drop off this list/)).toBeInTheDocument();
    expect(api.clearUnpinnedFrequent).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear items' }));

    await waitFor(() => expect(api.clearUnpinnedFrequent).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('row', { name: /Nature rune/ })).not.toBeInTheDocument());
    expect(screen.queryByRole('row', { name: /Iron arrow/ })).not.toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Cleared 2 items. Pinned items stay.');
    // With nothing left to clear, the header offers no Clear unpinned.
    expect(screen.queryByRole('button', { name: 'Clear unpinned' })).not.toBeInTheDocument();
  });

  it('offers Clear unpinned only while there are unpinned items', async () => {
    api.getFrequentItems.mockResolvedValue({ data: { items: [{ ...ITEMS[0] }, { ...ITEMS[1], is_pinned: true }] } });
    renderPage();
    await screen.findByText('Abyssal whip');

    expect(screen.queryByRole('button', { name: 'Clear unpinned' })).not.toBeInTheDocument();
  });
});
