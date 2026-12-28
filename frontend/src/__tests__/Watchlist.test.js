import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { MarketStatusProvider } from '../components/DataStatus';
import { formatDateLong } from '../dateTime';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Watchlist from '../pages/Watchlist';

const WIKI = 'https://runescape.wiki/w/Abyssal%20whip';
const GODSWORD_WIKI = 'https://runescape.wiki/w/Saradomin_godsword';

// The picker's answer (GET /api/search): a catalogue item.
const WHIP = { id: 4151, name: 'Abyssal whip', icon: null, wiki_url: WIKI };

const FETCHED = '2026-12-18T00:00:00.000Z';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// A fixed clock set twelve hours after the fixture prices were fetched: this
// page's chip ages the rows' own figures (the oldest fetched_at), not the
// shell's status, so the clock anchors on them.
const NOW = Date.parse(FETCHED) + 12 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
// The shell's status, every fetch newer than the rows' fetched_at.
const STATUS = Object.freeze({
  last_snapshot: ago(HOUR),
  last_live_prices: ago(5 * MINUTE),
  last_guide_prices: ago(70 * MINUTE),
  last_refresh_failed: false
});

// GET /api/watchlist: the player's order, a note each, and a price with its
// kind and age (null with kind unknown when nothing prices the item). A time
// SQLite stored is UTC with no zone marker.
const rowsInOrder = () => [
  {
    id: 11,
    item_name: 'Abyssal whip',
    api_item_id: '4151',
    note: 'Buy under 1.5m',
    position: 1,
    created_at: '2026-12-10 23:30:00',
    wiki_url: WIKI,
    price: { value: 1600000, kind: 'latest', fetched_at: FETCHED, age_seconds: 300 }
  },
  {
    id: 12,
    item_name: 'Saradomin godsword',
    api_item_id: '11698',
    note: null,
    position: 2,
    created_at: '2026-12-12 18:40:00',
    wiki_url: GODSWORD_WIKI,
    price: { value: 400000, kind: 'dump', fetched_at: FETCHED, age_seconds: 7200 }
  },
  {
    id: 13,
    item_name: 'Ancient statuette',
    api_item_id: '999999',
    note: 'Gone from the exchange?',
    position: 3,
    created_at: '2026-12-15 08:00:00',
    // Not a runescape.wiki page: the shared guard must render no link.
    wiki_url: 'https://example.com/ancient-statuette',
    price: { value: null, kind: 'unknown', fetched_at: FETCHED, age_seconds: 300 }
  }
];

// The page reads the app layout for the arrangement it opens on; outside the
// shell (a page rendered on its own) that is the default, Cards. With
// `status` it also has the shell's data status to compare its own figures
// with, as the Dashboard wraps every page.
function renderPage(ui = <Watchlist />, { status = false } = {}) {
  const element = status ? <MarketStatusProvider>{ui}</MarketStatusProvider> : ui;
  return render(
    <MemoryRouter initialEntries={['/watchlist']}>
      <LayoutProvider>{element}</LayoutProvider>
    </MemoryRouter>
  );
}

// Ledger: every data page reads as a dense table, so rows can be checked.
function renderTable() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return renderPage();
}

const rowsOf = (table) => within(table).getAllByRole('row').slice(1);
const names = (table) =>
  rowsOf(table).map((r) => (r.textContent.includes('Ancient statuette') ? 'statuette'
    : r.textContent.includes('Saradomin godsword') ? 'godsword' : 'whip'));

// Opens the add dialog, searches, and picks the whip.
async function pickWhip(user) {
  await user.click(screen.getByRole('button', { name: 'Add item' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add to watchlist' });
  await user.type(within(dialog).getByLabelText('Search items'), 'whip');
  await user.click(within(dialog).getByRole('button', { name: 'Search' }));
  const pick = await within(dialog).findByRole('button', { name: 'Watch this item' });
  expect(pick).toHaveAccessibleDescription('Abyssal whip');
  return { dialog, pick };
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.getApiErrorMessage.mockImplementation(
    (err, fallback) => err?.response?.data?.error?.message || err?.message || fallback
  );
  api.getWatchlist.mockResolvedValue({ data: { count: 3, items: rowsInOrder() } });
  api.searchItems.mockResolvedValue({ data: { items: [WHIP] } });
});

afterEach(() => {
  vi.useRealTimers();
});

// The Watchlist in the direction (docs/design/direction.md, section 6.19).
describe('watchlist', () => {
  it('is the direction’s page header, with Add item as its one primary action', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');

    const header = screen.getByRole('banner');
    expect(within(header).getByRole('heading', { level: 2, name: 'Watchlist' })).toBeInTheDocument();
    expect(
      within(header).getByText('The items you are tracking, in your order, each with a note and its price right now.')
    ).toBeInTheDocument();
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Add item' })).toHaveClass('ds-btn--primary');
    expect(within(header).getAllByRole('button')).toHaveLength(1);
  });

  // The header's chip (vision #51: the age of prices on every page), the pin
  // High Alch and the Screener already carry: a regression that empties or
  // mislabels it must not ship green. This page's figures are the rows'
  // prices, so the chip ages by the oldest fetched_at among them.
  it("shows its own chip, naming its figures, when the shell's status is older than they are fresh", async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    const { container } = renderPage(<Watchlist />, { status: true });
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

  // A priced figure whose feed entry carried no readable instant — the
  // route's honest null/null meta (routes/watchlist.js NO_INSTANT_META) —
  // makes the list's oldest instant unknown, so the chip must claim no age
  // at all rather than one the figures do not hold (#1281). The rows stay,
  // the one figure stating itself with no age (watchlistPrice).
  it('shows no page chip when a priced figure carries no readable instant', async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    const rows = rowsInOrder();
    rows[0] = { ...rows[0], price: { value: 1600000, kind: 'latest', fetched_at: null, age_seconds: null } };
    api.getWatchlist.mockResolvedValue({ data: { count: 3, items: rows } });
    const { container } = renderPage(<Watchlist />, { status: true });
    await screen.findByText('Abyssal whip');
    // The provider has answered by now (the status read is resolved before
    // the rows' own figures land); give the chip every chance to appear
    // before holding it to nothing.
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector('.page-heading .rs-data-status')).toBeNull();
    // The priced figure itself is still stated honestly, with no age.
    expect(screen.getByText('Guide price (latest)')).toBeInTheDocument();
  });

  it('loads the rows in the player’s order, each with its number, its note and its price', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    expect(api.getWatchlist).toHaveBeenCalledTimes(1);
    const table = screen.getByRole('table', { name: 'Watchlist' });
    expect(names(table)).toEqual(['whip', 'godsword', 'statuette']);
    const whip = within(table).getByRole('row', { name: /Abyssal whip/ });
    expect(within(whip).getByText('Buy under 1.5m')).toBeInTheDocument();
    // The unit is in the price header; the cell carries the bare figure.
    expect(within(whip).getByText('1,600,000')).toBeInTheDocument();
    expect(within(whip).queryByText('1,600,000 gp')).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Price (gp)' })).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /Saradomin godsword/ })).toHaveTextContent('No note');
  });

  it('every price says its kind and its age, in the working line’s grammar', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const table = screen.getByRole('table', { name: 'Watchlist' });
    expect(within(table).getByRole('row', { name: /Abyssal whip/ })).toHaveTextContent(
      'Guide price (latest) · 5 min ago'
    );
    expect(within(table).getByRole('row', { name: /Saradomin godsword/ })).toHaveTextContent(
      'Guide price (daily) · 2 hr ago'
    );
    // The label keeps to one line in a card's receipt: its spaces do not
    // break, which a name query tolerates as any whitespace.
    expect(screen.getByRole('columnheader', { name: /Kind\s·\sage/ })).toBeInTheDocument();
  });

  it('an unknown price is the em dash saying why, never a fabricated 0', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const statuette = screen.getByRole('row', { name: /Ancient statuette/ });
    expect(within(statuette).getByText('—')).toHaveClass('rs-figure--unknown');
    expect(within(statuette).getByText('No Grand Exchange price')).toBeInTheDocument();
    expect(within(statuette).queryByText(/ago/)).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('says when each item was added, reading the stored UTC time as the instant it names', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    // 2026-12-10 23:30 UTC is one instant; the day it falls on is the
    // player's own, wherever they are. The stored time is read as that
    // instant (not as 23:30 local time, an instant further west or east).
    const whip = screen.getByRole('row', { name: /Abyssal whip/ });
    expect(within(whip).getByText(formatDateLong('2026-12-10T23:30:00Z'))).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Added' })).toBeInTheDocument();
  });

  it('the item’s name opens its item page, and the glyph beside it the wiki page through the shared guard', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const whip = screen.getByRole('row', { name: /Abyssal whip/ });
    const name = within(whip).getByRole('link', { name: 'Abyssal whip' });
    expect(name).toHaveAttribute('href', '/search?item=4151');
    const wiki = within(whip).getByRole('link', { name: 'Abyssal whip on the RuneScape Wiki' });
    expect(wiki).toHaveAttribute('href', WIKI);
    expect(wiki).toHaveAttribute('target', '_blank');
    expect(wiki).toHaveAttribute('rel', 'noopener noreferrer');
    expect(wiki).toHaveClass('rs-icon-link');
    expect(within(whip).getAllByRole('link')).toHaveLength(2);

    // A href that is not a runescape.wiki page renders no wiki link.
    const statuette = screen.getByRole('row', { name: /Ancient statuette/ });
    expect(within(statuette).getByRole('link', { name: 'Ancient statuette' })).toHaveAttribute(
      'href',
      '/search?item=999999'
    );
    expect(within(statuette).getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: /Ancient statuette on the RuneScape Wiki/ })).not.toBeInTheDocument();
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
      const cards = document.querySelectorAll('.watchlist-page .data-table-card');
      expect(cards).toHaveLength(count);
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      // A card carries the order controls in its head and its buttons at its foot.
      expect(within(cards[0]).getAllByRole('button', { name: /^Move Abyssal whip/ })).toHaveLength(2);
      expect(cards[0].querySelector('.data-table-card-actions')).not.toBeNull();
    } else {
      expect(within(screen.getByRole('table', { name: 'Watchlist' })).getAllByRole('row')).toHaveLength(count + 1);
      expect(document.querySelector('.watchlist-page .data-table-card')).toBeNull();
    }
  });

  it('the Table | Cards switch flips the arrangement for this visit, and the table does not sort', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');
    expect(screen.queryByText('Sort by')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'Table' }));

    expect(screen.getByRole('table', { name: 'Watchlist' })).toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Price/ })).not.toBeInTheDocument();
  });

  it('teaches the next action when nothing is watched, and offers Add item once', async () => {
    api.getWatchlist.mockResolvedValue({ data: { count: 0, items: [] } });
    renderPage();

    expect(await screen.findByText('Nothing watched yet')).toBeInTheDocument();
    // With nothing yet the empty state carries Add item; the header does not
    // offer a second.
    expect(screen.getAllByRole('button', { name: 'Add item' })).toHaveLength(1);
    expect(within(screen.getByRole('banner')).queryByRole('button')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    expect(await screen.findByRole('dialog', { name: 'Add to watchlist' })).toBeInTheDocument();
  });

  it('a failed read is the red plate with Retry, never "nothing watched"', async () => {
    api.getWatchlist.mockRejectedValueOnce(new Error('Watchlist unavailable'));
    renderPage();

    expect(await screen.findByText('Watchlist unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Nothing watched yet')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Abyssal whip')).toBeInTheDocument();
    expect(api.getWatchlist).toHaveBeenCalledTimes(2);
  });
});

describe('watchlist: adding through the shared picker', () => {
  it('adds the picked item, closes the dialog, says so and reads the list again', async () => {
    api.addToWatchlist.mockResolvedValue({ status: 201, data: { message: 'Item added to watchlist' } });
    renderTable();
    await screen.findByText('Abyssal whip');

    const { pick } = await pickWhip(userEvent.setup());
    await userEvent.click(pick);

    await waitFor(() => expect(api.addToWatchlist).toHaveBeenCalledWith({ api_item_id: 4151 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Added Abyssal whip to your watchlist.');
    // The new row arrives with its price and its wiki page from the list.
    await waitFor(() => expect(api.getWatchlist).toHaveBeenCalledTimes(2));
  });

  it('a 409 duplicate answer is a friendly inline message, and the dialog stays', async () => {
    api.addToWatchlist.mockRejectedValue({
      response: { status: 409, data: { error: { message: 'Item is already in watchlist', status: 409 } } }
    });
    renderTable();
    await screen.findByText('Abyssal whip');

    const { dialog, pick } = await pickWhip(userEvent.setup());
    await userEvent.click(pick);

    const message = await within(dialog).findByText('Abyssal whip is already on your watchlist.');
    // Said as a fact, in a status line: not an error, and no Retry.
    expect(message.closest('[role="status"]')).not.toBeNull();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Add to watchlist' })).toBeInTheDocument();
    expect(api.getWatchlist).toHaveBeenCalledTimes(1);
  });

  it('an item the catalogue does not know surfaces the API’s 404, and the dialog stays', async () => {
    api.addToWatchlist.mockRejectedValue({
      response: { status: 404, data: { error: { message: 'Item not found', status: 404 } } }
    });
    renderTable();
    await screen.findByText('Abyssal whip');

    const { dialog, pick } = await pickWhip(userEvent.setup());
    await userEvent.click(pick);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Item not found');
    expect(screen.getByRole('dialog', { name: 'Add to watchlist' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('any other failure is the red plate inside the dialog, with a Retry that asks again', async () => {
    api.addToWatchlist.mockRejectedValueOnce(new Error('Backend unavailable'));
    renderTable();
    await screen.findByText('Abyssal whip');

    const { dialog, pick } = await pickWhip(userEvent.setup());
    await userEvent.click(pick);

    const retry = await within(dialog).findByRole('button', { name: 'Retry' });
    expect(within(dialog).getByText('Backend unavailable')).toBeInTheDocument();

    api.addToWatchlist.mockResolvedValue({ status: 201, data: {} });
    await userEvent.click(retry);

    await waitFor(() => expect(api.addToWatchlist).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Cancel closes the dialog and adds nothing', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add to watchlist' });

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.addToWatchlist).not.toHaveBeenCalled();
    // The focus comes back to the button that opened it.
    expect(screen.getByRole('button', { name: 'Add item' })).toHaveFocus();
  });
});

describe('watchlist: the note, edited in place', () => {
  it('edits a note in place, saves it, says so and reads the list again', async () => {
    api.updateWatchlistItem.mockResolvedValue({ status: 200, data: { message: 'Watchlist item updated' } });
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Edit note for Abyssal whip' }));

    const note = screen.getByLabelText('Note');
    expect(note).toHaveValue('Buy under 1.5m');
    expect(note).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit note for Abyssal whip' })).not.toBeInTheDocument();

    await user.clear(note);
    await user.type(note, 'Buy under 1.4m');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.updateWatchlistItem).toHaveBeenCalledWith(11, { note: 'Buy under 1.4m' }));
    expect(screen.getByRole('status')).toHaveTextContent('Note saved for Abyssal whip.');
    await waitFor(() => expect(api.getWatchlist).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText('Note')).not.toBeInTheDocument();
  });

  it('an emptied note is saved as none', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Edit note for Abyssal whip' }));
    await user.clear(screen.getByLabelText('Note'));
    // Enter in the field saves.
    await user.keyboard('{Enter}');

    await waitFor(() => expect(api.updateWatchlistItem).toHaveBeenCalledWith(11, { note: null }));
  });

  it('a note that did not change is not sent', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();

    // A row without a note offers Add note; saving it empty adds nothing.
    await user.click(screen.getByRole('button', { name: 'Add note for Saradomin godsword' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.queryByLabelText('Note')).not.toBeInTheDocument();
    expect(api.updateWatchlistItem).not.toHaveBeenCalled();
  });

  it('offers Add note on a row without one', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    expect(screen.getByRole('button', { name: 'Add note for Saradomin godsword' })).toHaveTextContent('Add note');
  });

  it('Escape leaves the note as it was, and the focus returns to the row’s button', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Edit note for Abyssal whip' }));
    const note = screen.getByLabelText('Note');
    await user.type(note, '!');
    await user.keyboard('{Escape}');

    expect(api.updateWatchlistItem).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Note')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit note for Abyssal whip' })).toHaveFocus();
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toHaveTextContent('Buy under 1.5m');
  });

  it('a save the backend refuses is said in the field, and the edit is kept', async () => {
    api.updateWatchlistItem.mockRejectedValue({
      response: { status: 422, data: { error: { message: 'note must be a string' } } }
    });
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Edit note for Abyssal whip' }));
    await user.type(screen.getByLabelText('Note'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('note must be a string')).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Buy under 1.5m!');
    expect(api.getWatchlist).toHaveBeenCalledTimes(1);
  });
});

describe('watchlist: the order', () => {
  it('moves a row up by swapping it with its neighbour, and reads the list again', async () => {
    api.updateWatchlistItem.mockResolvedValue({ status: 200, data: { message: 'Watchlist item updated' } });
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Move Saradomin godsword up' }));

    // Positions are 1 to n in the new order: only the two rows that changed
    // are written, each with its new number.
    await waitFor(() => expect(api.updateWatchlistItem).toHaveBeenCalledTimes(2));
    expect(api.updateWatchlistItem).toHaveBeenNthCalledWith(1, 12, { position: 1 });
    expect(api.updateWatchlistItem).toHaveBeenNthCalledWith(2, 11, { position: 2 });
    expect(screen.getByRole('status')).toHaveTextContent('Saradomin godsword moved up.');
    await waitFor(() => expect(api.getWatchlist).toHaveBeenCalledTimes(2));
  });

  it('reads the list again after a move, so the screen never disagrees with the store', async () => {
    let stored = rowsInOrder();
    api.getWatchlist.mockImplementation(() => Promise.resolve({ data: { count: stored.length, items: stored } }));
    api.updateWatchlistItem.mockImplementation((id, { position }) => {
      stored = stored.map((item) => (item.id === id ? { ...item, position } : item)).sort((a, b) => a.position - b.position);
      return Promise.resolve({ status: 200, data: {} });
    });
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();
    const table = () => screen.getByRole('table', { name: 'Watchlist' });

    expect(names(table())).toEqual(['whip', 'godsword', 'statuette']);
    await user.click(screen.getByRole('button', { name: 'Move Ancient statuette up' }));
    await waitFor(() => expect(names(table())).toEqual(['whip', 'statuette', 'godsword']));
    expect(api.updateWatchlistItem).toHaveBeenNthCalledWith(1, 13, { position: 2 });
    expect(api.updateWatchlistItem).toHaveBeenNthCalledWith(2, 12, { position: 3 });
  });

  it('the first row cannot move up and the last cannot move down', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    expect(screen.getByRole('button', { name: 'Move Abyssal whip up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Abyssal whip down' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Ancient statuette down' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Ancient statuette up' })).not.toBeDisabled();
    // A click on a disabled control sends nothing.
    expect(api.updateWatchlistItem).not.toHaveBeenCalled();
  });

  it('a failed move is the red plate with Retry, the list is read again, and Retry asks again', async () => {
    api.updateWatchlistItem.mockRejectedValueOnce(new Error('Move unavailable'));
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Move Saradomin godsword up' }));

    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('Move unavailable')).toBeInTheDocument();
    // The list is read again after a failure too.
    await waitFor(() => expect(api.getWatchlist).toHaveBeenCalledTimes(2));

    api.updateWatchlistItem.mockResolvedValue({ status: 200, data: {} });
    await user.click(retry);

    await waitFor(() => expect(api.updateWatchlistItem).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument());
  });
});

describe('watchlist: removing', () => {
  it('asks before removing, and only then removes the row and reads the list again', async () => {
    api.removeFromWatchlist.mockResolvedValue({ status: 200, data: { message: 'Item removed from watchlist', id: 11 } });
    // After the removal the list answers without the row.
    api.getWatchlist.mockResolvedValueOnce({ data: { count: 3, items: rowsInOrder() } });
    api.getWatchlist.mockResolvedValue({ data: { count: 2, items: rowsInOrder().slice(1) } });
    renderTable();
    await screen.findByText('Abyssal whip');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Remove Abyssal whip from the watchlist' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Abyssal whip and its note leave your watchlist/)).toBeInTheDocument();
    expect(api.removeFromWatchlist).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(api.removeFromWatchlist).toHaveBeenCalledWith(11));
    expect(screen.getByRole('status')).toHaveTextContent('Removed Abyssal whip from your watchlist.');
    await waitFor(() => expect(screen.queryByRole('row', { name: /Abyssal whip/ })).not.toBeInTheDocument());
    await waitFor(() => expect(api.getWatchlist).toHaveBeenCalledTimes(2));
  });

  it('a cancelled removal removes nothing', async () => {
    renderTable();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Abyssal whip from the watchlist' }));

    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));

    expect(api.removeFromWatchlist).not.toHaveBeenCalled();
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toBeInTheDocument();
  });

  it('a failed removal is said as an error, and the row stays', async () => {
    api.removeFromWatchlist.mockRejectedValueOnce(new Error('Could not remove'));
    renderTable();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Abyssal whip from the watchlist' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not remove');
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toBeInTheDocument();
  });
});

describe('watchlist: the route', () => {
  it('is a page of its own at /watchlist', async () => {
    renderPage(
      <Routes>
        <Route path="/watchlist" element={<Watchlist />} />
        <Route path="/search" element={<p>The item page</p>} />
      </Routes>
    );
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('link', { name: 'Abyssal whip' }));

    expect(await screen.findByText('The item page')).toBeInTheDocument();
    expect(api.getWatchlist).toHaveBeenCalledTimes(1);
  });
});
