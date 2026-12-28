import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as api from '../api';
import { MockIntersectionObserver } from '../test/intersectionObserverMock';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Trades from '../pages/Trades';

const WIKI_WHIP = 'https://runescape.wiki/w/Abyssal%20whip';

// Trades as GET /api/trades lists them: newest first, each with the server's
// own flags (traded_at_iso) and the catalogue link (wiki_url, null when the
// catalogue does not hold the id).
const WHIP_BUY = {
  id: 11,
  api_item_id: '4151',
  item_name: 'Abyssal whip',
  direction: 'buy',
  quantity: 1,
  price_each: 2000000,
  traded_at: '2026-12-20T14:30:00',
  note: 'first flip',
  wiki_url: WIKI_WHIP,
  traded_at_iso: true
};
const WHIP_SELL = {
  ...WHIP_BUY,
  id: 12,
  direction: 'sell',
  price_each: 2200000,
  traded_at: '2026-12-21',
  note: null
};
const COALS = {
  ...WHIP_BUY,
  id: 13,
  api_item_id: '453',
  item_name: 'Coal',
  quantity: 1000,
  price_each: 167,
  traded_at: '2026-12-19T09:00:00.000Z',
  note: 'bulk',
  wiki_url: null
};
// A row written before the strict date grammar: served, flagged, after the
// dated rows.
const LEGACY = {
  ...COALS,
  id: 14,
  direction: 'sell',
  quantity: 5,
  price_each: 200,
  traded_at: 'December 19, 2026',
  note: null,
  wiki_url: 'https://runescape.wiki/w/Coal',
  traded_at_iso: false
};
// The same, in the ambiguous numeric spelling the backend's comments name:
// what `new Date` makes of it depends on the host's locale (Jan 2 on en-US,
// Feb 1 on en-GB), so it is exactly the guess the dialog must never make.
const AMBIGUOUS = {
  ...LEGACY,
  id: 16,
  traded_at: '01/02/2026',
  note: 'ambiguous'
};
// A row whose quantity × price_each exceeds the safe integer (both fields are
// within the write caps; only the product is not): served with unsafe_product
// and the exact product as a decimal string, which no Number formatting can
// print without rounding first.
const FLAGGED = {
  ...COALS,
  id: 15,
  api_item_id: '7001',
  item_name: 'Legacy haul',
  direction: 'buy',
  quantity: 999999999,
  price_each: 999999999,
  traded_at: '2026-12-18T10:00:00',
  note: null,
  wiki_url: null,
  unsafe_product: true,
  quantity_times_price: '999999998000000001'
};
// The same flag with no exact product to serve (a stored field is not a whole
// number, the one case #1084 leaves the string out): the total is the unknown
// figure, and the page has to explain it.
const UNKNOWN_FLAGGED = {
  ...FLAGGED,
  id: 17,
  quantity: 1.5,
  quantity_times_price: undefined
};

const TRADES = [WHIP_SELL, WHIP_BUY, COALS, LEGACY];
const page = (trades = TRADES, extra = {}) => ({
  data: { count: trades.length, trades, non_iso_count: trades.some((t) => t.traded_at_iso === false) ? 1 : 0, ...extra }
});

const SEARCH_RESULT = {
  id: 4151,
  name: 'Abyssal whip',
  wiki_url: WIKI_WHIP,
  icon: null,
  current: { price: 0, trend: 'neutral' }
};

// The page reads the app layout, so it renders inside the provider. Ledger
// opens on the table; Cards (the app's default) on the card grid.
function renderPage(layout = 'ledger') {
  localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  return render(
    <LayoutProvider>
      <Trades />
    </LayoutProvider>
  );
}

const table = () => screen.getByRole('table', { name: 'Trades' });
const rowOf = (name) => within(table()).getByRole('row', { name: new RegExp(name) });
const lastListCall = () => api.getTrades.mock.calls[api.getTrades.mock.calls.length - 1][0];
// One stat of the strip ("Bought" or "Sold"), so a figure is pinned to its own
// side instead of matching anywhere in the strip.
const statTile = (label) =>
  within(screen.getByRole('list', { name: 'Trade totals' })).getByText(label).closest('.stat');

// The native date and time controls take their value whole.
const setControl = (element, value) => fireEvent.change(element, { target: { value } });

// jsdom has no object URLs, and a click on an anchor there is a navigation
// it does not implement: both are stood in for the export tests.
const originalClick = HTMLAnchorElement.prototype.click;
function stubDownload() {
  const createObjectURL = vi.fn(() => 'blob:trades');
  const revokeObjectURL = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true, writable: true });
  const click = vi.fn();
  HTMLAnchorElement.prototype.click = click;
  return { createObjectURL, revokeObjectURL, click };
}

let consoleError;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getTrades.mockResolvedValue(page());
  api.searchItems.mockResolvedValue({
    data: { query: 'whip', count: 1, items: [SEARCH_RESULT] }
  });
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  HTMLAnchorElement.prototype.click = originalClick;
  vi.unstubAllGlobals();
});

// Open the Add trade dialog from the header.
async function openAdd() {
  renderPage();
  await screen.findAllByRole('button', { name: 'Add trade' });
  await userEvent.click(screen.getAllByRole('button', { name: 'Add trade' })[0]);
  return screen.findByRole('dialog', { name: 'Add trade' });
}

// Choose the item through the shared picker inside the open dialog, from a
// trade with no item yet or one with an item to change. The picker's answers
// are the shared table beside its search field, inside the same dialog.
async function pickWhip(editor) {
  await userEvent.click(within(editor).getByRole('button', { name: /^(Choose…|Change)$/ }));
  const picker = within(editor).getByRole('search');
  await userEvent.type(within(picker).getByPlaceholderText('Search for an item…'), 'whip');
  await userEvent.click(within(picker).getByRole('button', { name: 'Search' }));
  await userEvent.click(await within(editor).findByRole('row', { name: /Abyssal whip/ }));
}

// Fill the dialog with a complete trade: the item, four at 2,500 gp each,
// on a fixed day and time, with a note.
async function fillTrade(editor) {
  await pickWhip(editor);
  await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
  await userEvent.type(within(editor).getByLabelText(/^Quantity/), '4');
  await userEvent.type(within(editor).getByLabelText(/^Price each/), '2500');
  setControl(within(editor).getByLabelText(/^Traded on/), '2026-01-15');
  setControl(within(editor).getByLabelText(/^Time/), '09:30');
  await userEvent.type(within(editor).getByLabelText(/^Note/), 'ge limit');
}

describe('Trades list', () => {
  it('asks for the first chunk of 200, newest first, in the log’s own order (no sort)', async () => {
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    expect(api.getTrades).toHaveBeenCalledTimes(1);
    expect(api.getTrades).toHaveBeenCalledWith({ limit: 200, offset: 0 });
    // A ledger keeps its order: no sort controls, no header buttons, and the
    // order said beside the switch.
    expect(screen.getByText('Newest first')).toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).toBeNull();
    expect(within(table()).queryAllByRole('button', { name: /^(Item|Side|Quantity|Traded)/ })).toHaveLength(0);
    expect(screen.getByRole('group', { name: 'View' })).toBeInTheDocument();
    // No flagged row, nothing to explain.
    expect(screen.queryByText(/too large to show exactly/)).toBeNull();
  });

  it('says how many trades the log holds, and shows the skeleton until it knows', async () => {
    api.getTrades.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole('status', { name: 'Loading trades' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading trade totals' })).toBeInTheDocument();
    expect(screen.getByText('Loading trades…')).toBeInTheDocument();
  });

  it('lists each trade as a row: the item, linked when the catalogue holds it', async () => {
    renderPage();
    const buy = await screen.findByRole('row', { name: /first flip/ });
    expect(within(buy).getByRole('link', { name: 'Abyssal whip' })).toHaveAttribute('href', WIKI_WHIP);
    // An id the catalogue does not hold stays plain text: never a guessed link.
    const coals = rowOf('bulk');
    expect(within(coals).getByText('Coal')).not.toHaveAttribute('href');
    expect(within(coals).queryByRole('link')).toBeNull();
  });

  it('carries the figures in the shared faces: the side as a badge, the quantity, the bare price and total, the day, the note', async () => {
    renderPage();
    const buy = await screen.findByRole('row', { name: /first flip/ });
    expect(within(buy).getByText('Buy')).toHaveClass('rs-badge');
    expect(within(buy).getByText('1')).toHaveClass('data-table-num');
    // Each gp header carries the unit, so the cells carry the bare compact
    // figure in the mono face.
    expect(screen.getByRole('columnheader', { name: 'Price each (gp)' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Total (gp)' })).toBeInTheDocument();
    expect(within(buy).getAllByText('2m')).toHaveLength(2);
    expect(within(buy).getAllByText('2m')[0]).toHaveClass('rs-money');
    expect(within(buy).queryByText(/ gp$/)).toBeNull();
    // A zoneless instant is the local time it was written as.
    expect(within(buy).getByText('Dec 20, 2026, 2:30 PM')).toBeInTheDocument();
    expect(within(buy).getByText('first flip')).toBeInTheDocument();

    // A day with no time says the day alone; a trade with no note says so
    // with a dash, never an empty cell.
    const sell = rowOf('Dec 21, 2026');
    expect(within(sell).getByText('Sell')).toBeInTheDocument();
    expect(within(sell).getByText('Dec 21, 2026')).toBeInTheDocument();
    expect(within(sell).getByText('—')).toHaveClass('rs-figure--unknown');
  });

  it('names each row’s buttons for the trade, so same-named trades are told apart', async () => {
    renderPage();
    const buy = await screen.findByRole('row', { name: /first flip/ });
    expect(within(buy).getByRole('button', { name: 'Edit the buy of 1 × Abyssal whip on Dec 20, 2026, 2:30 PM' })).toBeInTheDocument();
    expect(within(buy).getByRole('button', { name: 'Delete the buy of 1 × Abyssal whip on Dec 20, 2026, 2:30 PM' })).toBeInTheDocument();
  });

  it('shows a row whose stored date the app cannot read as what is stored, flagged, and says what that means', async () => {
    renderPage();
    const legacy = await screen.findByRole('row', { name: /December 19, 2026/ });
    expect(within(legacy).getByText('December 19, 2026')).toBeInTheDocument();
    expect(within(legacy).getByText('Unreadable date')).toHaveClass('rs-badge--warning');
    expect(screen.getByText(/1 trade sits at the end of this list with a date the app cannot read/)).toBeInTheDocument();
  });

  it('a flagged trade shows its exact total through the shared figure, never the rounded float', async () => {
    api.getTrades.mockResolvedValue(page([FLAGGED, WHIP_BUY]));
    renderPage();
    const row = await screen.findByRole('row', { name: /Legacy haul/ });
    // quantity × price_each is past what a whole number holds exactly: the
    // server's exact digits, grouped by Money, never the float's rounded ones.
    const total = row.querySelector('.data-table-emphasis');
    expect(total).toHaveTextContent('999,999,998,000,000,001');
    expect(total.querySelector('.rs-money')).not.toHaveClass('rs-figure--unknown');
    expect(within(row).queryByText('Unsafe product')).toBeNull();
    // The unflagged row keeps its compact Money total, untouched.
    const buy = rowOf(/first flip/);
    expect(within(buy).getAllByText('2m')).toHaveLength(2);
  });

  it('the flagged row keeps its exact total in the Cards arrangement too', async () => {
    api.getTrades.mockResolvedValue(page([FLAGGED]));
    renderPage('cards');
    const card = await screen.findByRole('article');
    const total = card.querySelector('.data-table-card-emphasis .rs-money');
    expect(total).toHaveTextContent('999,999,998,000,000,001');
    expect(total).not.toHaveClass('rs-figure--unknown');
    expect(within(card).queryByText('Unsafe product')).toBeNull();
  });

  it('explains a flagged trade’s unknown total as text in the page, not a pointer-only title', async () => {
    api.getTrades.mockResolvedValue(page([UNKNOWN_FLAGGED, WHIP_BUY]));
    renderPage();
    const row = await screen.findByRole('row', { name: /Legacy haul/ });

    // A short flag in the row, and one sentence for the page: what the dash
    // means for the trade and the portfolio.
    const flag = within(row).getByText('Too large to show');
    expect(flag).toHaveClass('rs-badge--warning');
    const note = screen.getByText(
      'One trade’s total cannot be shown exactly: its stored quantity or price is not a whole number. Your portfolio uses the rounded total instead.'
    );
    // Note renders the sentence in a span inside its paragraph, which carries
    // the id the descriptions point at.
    expect(note.closest('p')).toHaveAttribute('id', 'trades-unsafe-total');
    expect(flag).toHaveAttribute('aria-describedby', 'trades-unsafe-total');
    // The badge itself carries the accessible description - real text, never
    // the title attribute.
    expect(flag).toHaveAccessibleDescription(/cannot be shown exactly/);
    expect(flag).not.toHaveAttribute('title');
    // The figure itself points at the same sentence.
    const total = row.querySelector('.data-table-emphasis .rs-money');
    expect(total).toHaveAccessibleDescription(/cannot be shown exactly/);
    expect(total).not.toHaveAttribute('title');
  });

  it('counts every unexplained flagged trade, and flags none whose exact total is shown', async () => {
    api.getTrades.mockResolvedValue(
      page([
        UNKNOWN_FLAGGED,
        { ...UNKNOWN_FLAGGED, id: 18, item_name: 'Other legacy haul' },
        FLAGGED,
        WHIP_BUY
      ])
    );
    renderPage();
    // The exact-total row shares the name: both are on the page.
    await screen.findAllByRole('row', { name: /Legacy haul/ });
    expect(screen.getByText(/^2 trades’ totals cannot be shown exactly:/)).toBeInTheDocument();
    expect(screen.getAllByText('Too large to show')).toHaveLength(2);
  });

  it('the flagged unknown total keeps its explanation in the Cards arrangement too', async () => {
    api.getTrades.mockResolvedValue(page([UNKNOWN_FLAGGED]));
    renderPage('cards');
    const card = await screen.findByRole('article');
    const total = card.querySelector('.data-table-card-emphasis .rs-money');
    expect(total).toHaveClass('rs-figure--unknown');
    expect(total).toHaveAccessibleDescription(/cannot be shown exactly/);
  });

  it('sums the loaded trades in the strip: what buys took out, what sells brought in, and how many of each', async () => {
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    const strip = screen.getByRole('list', { name: 'Trade totals' });
    expect(within(strip).getByText('2,167,000 gp')).toHaveClass('rs-money');
    expect(within(strip).getByText('2 buys')).toBeInTheDocument();
    expect(within(strip).getByText('2,201,000 gp')).toHaveClass('rs-money');
    expect(within(strip).getByText('2 sells')).toBeInTheDocument();
    // Cash moved is not profit: no figure in the strip wears a colour.
    expect(strip.querySelector('.trend-positive, .trend-negative')).toBeNull();
  });

  it('sums a flagged trade from its served exact product, so the strip stays known', async () => {
    api.getTrades.mockResolvedValue(page([FLAGGED, WHIP_BUY, WHIP_SELL]));
    renderPage();
    await screen.findByRole('row', { name: /Legacy haul/ });
    const strip = screen.getByRole('list', { name: 'Trade totals' });
    // The flagged row's exact product is 999,999,998,000,000,001: the float
    // product rounds it and a float sum is past the safe integer, which used
    // to make the strip give up. With the exact totals it is known:
    // 999,999,998,000,000,001 + 2,000,000.
    expect(within(strip).getByText('999,999,998,002,000,001 gp')).toBeInTheDocument();
    expect(within(strip).getByText('2,200,000 gp')).toBeInTheDocument();
  });

  it('keeps the buy side unknown when a flagged row’s exact product was not served', async () => {
    // Non-whole fields have no exact product to derive: the old unknown rule
    // stands rather than a rounded sum, on the side that holds the row.
    api.getTrades.mockResolvedValue(
      page([{ ...FLAGGED, id: 17, quantity: 1.5, quantity_times_price: undefined }, WHIP_BUY])
    );
    renderPage();
    await screen.findByRole('row', { name: /Legacy haul/ });
    const bought = statTile('Bought');
    expect(within(bought).getByText('—')).toBeInTheDocument();
    expect(within(bought).getByText('2 buys')).toBeInTheDocument();
    // The sell side has no trade at all: it reads its own figure, not the dash.
    const sold = statTile('Sold');
    expect(within(sold).getByText('0 gp')).toBeInTheDocument();
    expect(within(sold).getByText('0 sells')).toBeInTheDocument();
  });

  it('pins the dash to the buy side: with one trade each way, the sell side still sums', async () => {
    // One trade on each side, the buy's exact product not served: Bought is
    // the unknown figure - never a partial sum of its known rows - and Sold is
    // its own sum.
    api.getTrades.mockResolvedValue(
      page([{ ...FLAGGED, id: 17, quantity: 1.5, quantity_times_price: undefined }, WHIP_SELL])
    );
    renderPage();
    await screen.findByRole('row', { name: /Legacy haul/ });
    expect(within(statTile('Bought')).getByText('—')).toBeInTheDocument();
    expect(within(statTile('Bought')).getByText('1 buy')).toBeInTheDocument();
    expect(within(statTile('Sold')).getByText('2,200,000 gp')).toBeInTheDocument();
    expect(within(statTile('Sold')).getByText('1 sell')).toBeInTheDocument();
  });

  it('pins the dash to the sell side: with one trade each way, the buy side still sums', async () => {
    api.getTrades.mockResolvedValue(
      page([WHIP_BUY, { ...FLAGGED, id: 17, direction: 'sell', quantity: 1.5, quantity_times_price: undefined }])
    );
    renderPage();
    await screen.findByRole('row', { name: /Legacy haul/ });
    expect(within(statTile('Bought')).getByText('2,000,000 gp')).toBeInTheDocument();
    expect(within(statTile('Bought')).getByText('1 buy')).toBeInTheDocument();
    expect(within(statTile('Sold')).getByText('—')).toBeInTheDocument();
    expect(within(statTile('Sold')).getByText('1 sell')).toBeInTheDocument();
  });

  it('keeps a side unknown when a trade’s price is unknown, never summing it as 0', async () => {
    // A stored 0 (and no price at all) is an unknown, as the row's dash says:
    // the strip must not show a confident sum that silently omits the trade.
    // Each side's dash and count are pinned to their own tile, and the sides
    // count differently (2 buys, 3 sells), so a page that swapped which trades
    // each side sums fails here, as the flagged-row tests above it do.
    api.getTrades.mockResolvedValue(
      page([
        { ...WHIP_BUY, id: 21, item_name: 'Zero-priced buy', price_each: 0 },
        WHIP_BUY,
        { ...WHIP_SELL, id: 22, item_name: 'Null-priced sell', price_each: null },
        WHIP_SELL,
        // A third known sell: the sides' counts differ, so each tile's texts
        // can only come from that side's own trades.
        {
          ...WHIP_SELL,
          id: 23,
          api_item_id: '1333',
          item_name: 'Rune scimitar',
          price_each: 101000,
          traded_at: '2026-12-22',
          wiki_url: null
        }
      ])
    );
    renderPage();
    await screen.findByRole('row', { name: /Zero-priced buy/ });
    expect(within(statTile('Bought')).getByText('—')).toBeInTheDocument();
    expect(within(statTile('Bought')).getByText('2 buys')).toBeInTheDocument();
    expect(within(statTile('Sold')).getByText('—')).toBeInTheDocument();
    expect(within(statTile('Sold')).getByText('3 sells')).toBeInTheDocument();
  });

  it('says which trades the strip summed when more of the log remains to load', async () => {
    api.getTrades.mockResolvedValue(page(TRADES, { count: 10 }));
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    expect(screen.getByText('2 buys in the 4 newest trades')).toBeInTheDocument();
    expect(screen.getByText('2 sells in the 4 newest trades')).toBeInTheDocument();
    expect(screen.getByText('Showing 4 of 10 trades')).toBeInTheDocument();
  });

  it('opens on the layout: Cards a card grid with the total leading, Ledger a table; the switch flips it', async () => {
    const cards = renderPage('cards');
    expect(await screen.findAllByRole('article')).toHaveLength(4);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Cards' })).toBeChecked();
    const card = screen.getAllByRole('article')[1];
    expect(within(card).getByRole('heading', { level: 3, name: /Abyssal whip/ })).toBeInTheDocument();
    expect(within(card).getByText('Total (gp)')).toBeInTheDocument();
    // The total leads as the card's figure; the price is a line below it.
    expect(within(card).getAllByText('2m')).toHaveLength(2);
    expect(within(card).getAllByText('2m').every((node) => node.classList.contains('rs-money'))).toBe(true);
    expect(within(card).getByText('Side')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /^Edit the buy/ })).toBeInTheDocument();

    await userEvent.click(within(view).getByRole('radio', { name: 'Table' }));
    expect(screen.getByRole('table')).toBeInTheDocument();
    cards.unmount();

    renderPage('ledger');
    await screen.findByRole('row', { name: /first flip/ });
    expect(within(screen.getByRole('group', { name: 'View' })).getByRole('radio', { name: 'Table' })).toBeChecked();
  });

  it('a failed load shows the error state with Retry, and the strip says it is not loaded', async () => {
    api.getTrades.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('boom')).toBeInTheDocument();
    const strip = screen.getByRole('list', { name: 'Trade totals' });
    expect(within(strip).getAllByText('—')).toHaveLength(2);
    expect(within(strip).getAllByText('Not loaded')).toHaveLength(2);
    // An error is not "0 trades".
    expect(screen.queryByText(/0 trades/)).toBeNull();

    await userEvent.click(retry);
    await screen.findByRole('row', { name: /first flip/ });
    expect(api.getTrades).toHaveBeenCalledTimes(2);
    expect(screen.getByText('4 trades')).toBeInTheDocument();
  });
});

describe('Trades filters', () => {
  it('filters by the item chosen through the shared picker', async () => {
    api.getTrades.mockResolvedValue(page([WHIP_BUY, WHIP_SELL]));
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });

    await userEvent.click(screen.getByRole('button', { name: 'Choose…' }));
    const pickerDialog = await screen.findByRole('dialog', { name: 'Show one item’s trades' });
    const picker = within(pickerDialog).getByRole('search');
    // The picker's search field holds the focus when the dialog opens.
    expect(within(picker).getByPlaceholderText('Search for an item…')).toHaveFocus();
    await userEvent.type(within(picker).getByPlaceholderText('Search for an item…'), 'whip');
    await userEvent.click(within(picker).getByRole('button', { name: 'Search' }));
    expect(api.searchItems).toHaveBeenCalledWith('whip');
    await userEvent.click(await within(pickerDialog).findByRole('row', { name: /Abyssal whip/ }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(lastListCall()).toEqual({ limit: 200, offset: 0, api_item_id: 4151 });
    expect(screen.getByLabelText('Item')).toHaveValue('Abyssal whip');
    expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument();
    expect(screen.getByText('2 trades match the current filters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  });

  it('the picker’s Cancel closes it without filtering', async () => {
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    await userEvent.click(screen.getByRole('button', { name: 'Choose…' }));
    const pickerDialog = await screen.findByRole('dialog', { name: 'Show one item’s trades' });
    await userEvent.click(within(within(pickerDialog).getByRole('search')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.searchItems).not.toHaveBeenCalled();
    expect(api.getTrades).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Item')).toHaveValue('');
  });

  it('filters by a From/To range of days, inclusive', async () => {
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    setControl(screen.getByLabelText('From'), '2026-12-01');
    await waitFor(() => expect(lastListCall()).toEqual({ limit: 200, offset: 0, from: '2026-12-01' }));
    setControl(screen.getByLabelText('To'), '2026-12-20');
    await waitFor(() =>
      expect(lastListCall()).toEqual({ limit: 200, offset: 0, from: '2026-12-01', to: '2026-12-20' })
    );
  });

  it('a range that reads backwards stays in its field with its error and is never sent', async () => {
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    setControl(screen.getByLabelText('From'), '2026-12-20');
    await waitFor(() => expect(api.getTrades).toHaveBeenCalledTimes(2));
    setControl(screen.getByLabelText('To'), '2026-12-01');

    expect(screen.getByText('To must be on or after From.')).toBeInTheDocument();
    expect(screen.getByLabelText('To')).toHaveAttribute('aria-invalid', 'true');
    expect(api.getTrades).toHaveBeenCalledTimes(2);
    expect(lastListCall()).toEqual({ limit: 200, offset: 0, from: '2026-12-20' });

    setControl(screen.getByLabelText('To'), '2026-12-25');
    await waitFor(() => expect(api.getTrades).toHaveBeenCalledTimes(3));
    expect(lastListCall()).toEqual({ limit: 200, offset: 0, from: '2026-12-20', to: '2026-12-25' });
    expect(screen.queryByText('To must be on or after From.')).toBeNull();
  });

  it('under a date filter, says how many unreadable dates were left out of the list and the CSV', async () => {
    api.getTrades.mockResolvedValue({ data: { count: 1, trades: [WHIP_BUY], non_iso_count: 2 } });
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    setControl(screen.getByLabelText('From'), '2026-12-01');
    expect(
      await screen.findByText(/2 trades have a date the app cannot read, so they are left out of this list and of the CSV/)
    ).toBeInTheDocument();
  });

  it('Clear filters empties the fields and asks again with none', async () => {
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    setControl(screen.getByLabelText('From'), '2026-12-01');
    await screen.findByRole('button', { name: 'Clear filters' });
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(lastListCall()).toEqual({ limit: 200, offset: 0 }));
    expect(screen.getByLabelText('From')).toHaveValue('');
    expect(screen.getByText('4 trades')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('with filters that match nothing, the empty state carries Clear filters and the toolbar does not repeat it', async () => {
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    api.getTrades.mockResolvedValue({ data: { count: 0, trades: [], non_iso_count: 0 } });
    setControl(screen.getByLabelText('From'), '2027-01-01');

    expect(await screen.findByText('No trades match these filters')).toBeInTheDocument();
    expect(screen.getByText('Widen the dates, choose another item, or clear the filters.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(1);
    // The actions stay on the header: a player may still record a trade.
    expect(screen.getByRole('button', { name: 'Add trade' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
  });
});

describe('Trades empty state', () => {
  it('with nothing yet, the empty state teaches the first trade and carries the page’s one Add button; the header offers only the offer reader', async () => {
    api.getTrades.mockResolvedValue({ data: { count: 0, trades: [], non_iso_count: 0 } });
    renderPage();
    expect(await screen.findByText('No trades yet')).toBeInTheDocument();
    expect(screen.getByText(/Record a buy or a sell to start your log/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add trade' })).toHaveLength(1);
    // The offer flow is reachable from the first minute: the header's one
    // action on an empty log is the reader's entry (issue #1355).
    expect(screen.getByRole('button', { name: 'Read an offer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Trade totals' })).toBeNull();
    expect(screen.getByText('0 trades')).toBeInTheDocument();
  });

  it('recording the first trade from the empty state fills the page: the header’s actions come back', async () => {
    api.getTrades.mockResolvedValue({ data: { count: 0, trades: [], non_iso_count: 0 } });
    api.createTrade.mockResolvedValue({ data: { trade: WHIP_BUY } });
    renderPage();
    await screen.findByText('No trades yet');
    api.getTrades.mockResolvedValue(page([WHIP_BUY]));

    const editorNode = screen.getByRole('button', { name: 'Add trade' });
    await userEvent.click(editorNode);
    const editor = await screen.findByRole('dialog', { name: 'Add trade' });
    await fillTrade(editor);
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));

    await screen.findByRole('row', { name: /first flip/ });
    expect(screen.getAllByRole('button', { name: 'Add trade' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    expect(screen.queryByText('No trades yet')).toBeNull();
  });

  it('the header’s Read an offer opens the offer reader, which stands on the file path without the bridge', async () => {
    api.getTrades.mockResolvedValue(page([WHIP_BUY]));
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    expect(screen.getByRole('button', { name: 'Read an offer' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Read an offer' }));

    const reader = await screen.findByRole('dialog', { name: 'Read an offer' });
    // jsdom has no desktop bridge: the file path is the flow (issue #1355).
    expect(within(reader).getByLabelText(/Screenshot file/)).toBeInTheDocument();
  });
});

describe('Trades add dialog', () => {
  it('opens as a dialog named for what it does, its fields on the shared controls and dated now', async () => {
    const editor = await openAdd();
    expect(editor).toHaveAttribute('aria-modal', 'true');
    expect(within(editor).getByLabelText(/^Item/)).toHaveClass('ds-input');
    expect(within(editor).getByLabelText(/^Quantity/)).toHaveClass('ds-input');
    expect(within(editor).getByLabelText(/^Price each/)).toHaveClass('ds-input');
    expect(within(editor).getByLabelText(/^Time/)).toHaveClass('ds-input');
    expect(within(editor).getByRole('button', { name: 'Add trade' })).toHaveClass('ds-btn--primary');
    expect(within(editor).getAllByRole('button', { name: /.*/ }).filter((b) => b.className.includes('ds-btn--primary'))).toHaveLength(1);

    // A new trade starts at now on the player's clock, buying one, and knows
    // no total until a price is entered.
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    expect(within(editor).getByLabelText(/^Traded on/)).toHaveValue(today);
    expect(within(editor).getByLabelText(/^Time/).value).toMatch(/^\d{2}:\d{2}$/);
    expect(within(editor).getByLabelText(/^Quantity/)).toHaveValue(1);
    expect(within(editor).getByLabelText(/^Side/)).toHaveValue('buy');
    expect(within(editor).getByText('—')).toHaveClass('rs-figure--unknown');
    // The item is chosen through the catalogue, never typed.
    expect(within(editor).getByLabelText(/^Item/)).toHaveAttribute('readonly');
    expect(within(editor).queryByRole('link')).toBeNull();
  });

  it('refuses to save without an item, a quantity, a price or a day, naming each under its field, and sends nothing', async () => {
    const editor = await openAdd();
    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    setControl(within(editor).getByLabelText(/^Traded on/), '');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));

    expect(await within(editor).findByText('Choose an item from the catalogue.')).toBeInTheDocument();
    expect(within(editor).getByText('Enter how many were traded.')).toBeInTheDocument();
    expect(within(editor).getByText('Enter the price paid for each one.')).toBeInTheDocument();
    expect(within(editor).getByText('Choose the day the trade happened.')).toBeInTheDocument();
    expect(within(editor).getByLabelText(/^Quantity/)).toHaveAttribute('aria-invalid', 'true');
    expect(within(editor).getByLabelText(/^Traded on/)).toHaveAttribute('aria-invalid', 'true');
    expect(api.createTrade).not.toHaveBeenCalled();
    // The first field to fix takes the focus.
    await waitFor(() => expect(within(editor).getByLabelText(/^Item/)).toHaveFocus());
    expect(editor).toBeInTheDocument();
  });

  it('each field has its own message for a value the server would refuse', async () => {
    const editor = await openAdd();

    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    await userEvent.type(within(editor).getByLabelText(/^Quantity/), '2.5');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));
    expect(within(editor).getByText('Quantity must be a whole number.')).toBeInTheDocument();

    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    await userEvent.type(within(editor).getByLabelText(/^Quantity/), '0');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));
    expect(within(editor).getByText('Quantity must be 1 or more.')).toBeInTheDocument();
    // A fixed field's message goes with its fix.
    expect(within(editor).queryByText('Quantity must be a whole number.')).toBeNull();

    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    await userEvent.type(within(editor).getByLabelText(/^Quantity/), '2000000000');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));
    expect(within(editor).getByText('Quantity must be at most 1,000,000,000.')).toBeInTheDocument();

    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    await userEvent.type(within(editor).getByLabelText(/^Quantity/), '1');
    await userEvent.type(within(editor).getByLabelText(/^Price each/), '0');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));
    expect(within(editor).getByText('The price must be more than 0 gp.')).toBeInTheDocument();

    await userEvent.clear(within(editor).getByLabelText(/^Price each/));
    await userEvent.type(within(editor).getByLabelText(/^Price each/), '3b');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));
    expect(within(editor).getByText('The price must be at most 1,000,000,000 gp.')).toBeInTheDocument();

    // The pair is checked together: each may be within its cap while their
    // product is more than the log can hold exactly.
    await userEvent.clear(within(editor).getByLabelText(/^Price each/));
    await userEvent.type(within(editor).getByLabelText(/^Price each/), '1000000000');
    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    await userEvent.type(within(editor).getByLabelText(/^Quantity/), '1000000000');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));
    expect(within(editor).getByText('Quantity × price is too large a total.')).toBeInTheDocument();

    // Text that is not money is the control's own message, in the control.
    await userEvent.clear(within(editor).getByLabelText(/^Price each/));
    await userEvent.type(within(editor).getByLabelText(/^Price each/), 'free');
    expect(within(editor).getByText('Enter gp as a number, like 500, 500k or 2.5m')).toBeInTheDocument();

    expect(api.createTrade).not.toHaveBeenCalled();
  });

  it('picks the item through the shared picker without saving anything, and shows the live total', async () => {
    const editor = await openAdd();
    expect(document.querySelectorAll('form form')).toHaveLength(0);
    await pickWhip(editor);

    expect(within(editor).getByLabelText(/^Item/)).toHaveValue('Abyssal whip');
    expect(within(editor).getByRole('button', { name: 'Change' })).toBeInTheDocument();
    expect(within(editor).queryByRole('search')).toBeNull();
    expect(api.createTrade).not.toHaveBeenCalled();
    expect(document.querySelectorAll('form form')).toHaveLength(0);
    // The quantity follows the pick: the focus lands on the next field.
    await waitFor(() => expect(within(editor).getByLabelText(/^Quantity/)).toHaveFocus());

    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    await userEvent.type(within(editor).getByLabelText(/^Quantity/), '4');
    await userEvent.type(within(editor).getByLabelText(/^Price each/), '2.5m');
    expect(within(editor).getByText('10,000,000 gp')).toHaveClass('rs-money');
    expect(within(editor).getByText('user-entered')).toHaveClass('rs-badge--gold');
    expect(api.createTrade).not.toHaveBeenCalled();
  });

  it('the picker’s Cancel keeps the trade as it was and hands the focus back', async () => {
    const editor = await openAdd();
    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    await userEvent.type(within(editor).getByLabelText(/^Quantity/), '5');
    await userEvent.click(within(editor).getByRole('button', { name: 'Choose…' }));
    const picker = within(editor).getByRole('search');
    await userEvent.click(within(picker).getByRole('button', { name: 'Cancel' }));

    expect(within(editor).queryByRole('search')).toBeNull();
    expect(within(editor).getByLabelText(/^Quantity/)).toHaveValue(5);
    expect(within(editor).getByLabelText(/^Item/)).toHaveFocus();
    expect(api.createTrade).not.toHaveBeenCalled();
  });

  it('sends the trade in the server’s shape, closes, reports it and reads the list again', async () => {
    api.createTrade.mockResolvedValue({
      data: {
        trade: { id: 15, api_item_id: '4151', item_name: 'Abyssal whip', direction: 'buy', quantity: 4, price_each: 2500, traded_at: '2026-01-15T09:30:00', note: 'ge limit' }
      }
    });
    const editor = await openAdd();
    await fillTrade(editor);
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));

    await waitFor(() =>
      expect(api.createTrade).toHaveBeenCalledWith({
        item_name: 'Abyssal whip',
        api_item_id: 4151,
        direction: 'buy',
        quantity: 4,
        price_each: 2500,
        traded_at: '2026-01-15T09:30:00',
        note: 'ge limit'
      })
    );
    await screen.findByText('Recorded the buy of 4 × Abyssal whip on Jan 15, 2026, 9:30 AM.');
    expect(screen.getByRole('status')).toHaveTextContent('Recorded the buy of 4 × Abyssal whip on Jan 15, 2026, 9:30 AM.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.getTrades).toHaveBeenCalledTimes(2);
  });

  it('sends the day alone when the time is cleared', async () => {
    api.createTrade.mockResolvedValue({ data: { trade: { ...WHIP_BUY, quantity: 4, traded_at: '2026-01-15' } } });
    const editor = await openAdd();
    await fillTrade(editor);
    setControl(within(editor).getByLabelText(/^Time/), '');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));

    await waitFor(() => expect(api.createTrade).toHaveBeenCalledWith(expect.objectContaining({ traded_at: '2026-01-15' })));
    await screen.findByText('Recorded the buy of 4 × Abyssal whip on Jan 15, 2026.');
  });

  it('records a sell when the side says so', async () => {
    api.createTrade.mockResolvedValue({
      data: { trade: { id: 16, api_item_id: '4151', item_name: 'Abyssal whip', direction: 'sell', quantity: 4, price_each: 2500, traded_at: '2026-01-15T09:30:00' } }
    });
    const editor = await openAdd();
    await fillTrade(editor);
    await userEvent.selectOptions(within(editor).getByLabelText(/^Side/), 'sell');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));

    await waitFor(() => expect(api.createTrade).toHaveBeenCalledWith(expect.objectContaining({ direction: 'sell' })));
    await screen.findByText('Recorded the sell of 4 × Abyssal whip on Jan 15, 2026, 9:30 AM.');
  });

  it('Enter in a single-line field saves; Enter in the item field opens the picker instead', async () => {
    api.createTrade.mockResolvedValue({ data: { trade: WHIP_BUY } });
    const editor = await openAdd();
    await fillTrade(editor);
    await userEvent.type(within(editor).getByLabelText(/^Price each/), '{Enter}');
    await waitFor(() => expect(api.createTrade).toHaveBeenCalledTimes(1));
  });

  it('Enter in the item field opens the picker and saves nothing', async () => {
    const editor = await openAdd();
    await userEvent.type(within(editor).getByLabelText(/^Item/), '{Enter}');
    expect(within(editor).getByRole('search')).toBeInTheDocument();
    expect(api.createTrade).not.toHaveBeenCalled();
  });

  it('a failed save stays in the dialog with the server’s message and a Retry that saves again, the edit kept', async () => {
    api.createTrade.mockRejectedValue({
      response: { status: 422, data: { error: { message: 'price_each must be between 1 and 1000000000' } } }
    });
    const editor = await openAdd();
    await fillTrade(editor);
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trade' }));

    const alert = await within(editor).findByRole('alert');
    expect(alert).toHaveTextContent('price_each must be between 1 and 1000000000');
    expect(within(editor).getByLabelText(/^Note/)).toHaveValue('ge limit');

    api.createTrade.mockResolvedValue({ data: { trade: WHIP_BUY } });
    await userEvent.click(within(editor).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.createTrade).toHaveBeenCalledTimes(2));
  });

  it('cancels without saving: the Cancel button, Escape and the close button all close it', async () => {
    const { unmount } = renderPage();
    await screen.findByRole('row', { name: /first flip/ });

    for (const close of [
      (editor) => within(editor).getByRole('button', { name: 'Cancel' }),
      (editor) => within(editor).getByRole('button', { name: 'Close' }),
      () => null // Escape
    ]) {
      await userEvent.click(screen.getByRole('button', { name: 'Add trade' }));
      const editor = await screen.findByRole('dialog', { name: 'Add trade' });
      await userEvent.type(within(editor).getByLabelText(/^Quantity/), '9');
      if (close(editor)) {
        await userEvent.click(close(editor));
      } else {
        await userEvent.keyboard('{Escape}');
      }
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }

    expect(api.createTrade).not.toHaveBeenCalled();
    unmount();
  });
});

describe('Trades edit dialog', () => {
  const openEdit = async (rowName) => {
    renderPage();
    const row = await screen.findByRole('row', { name: rowName });
    await userEvent.click(within(row).getByRole('button', { name: /^Edit the / }));
    return screen.findByRole('dialog', { name: 'Edit trade' });
  };

  it('opens with the trade’s own values and sends the whole record with the change', async () => {
    api.updateTrade.mockResolvedValue({ data: { trade: { ...WHIP_BUY, quantity: 2 } } });
    const editor = await openEdit(/first flip/);

    expect(within(editor).getByLabelText(/^Item/)).toHaveValue('Abyssal whip');
    expect(within(editor).getByLabelText(/^Quantity/)).toHaveValue(1);
    expect(within(editor).getByLabelText(/^Price each/)).toHaveValue('2,000,000');
    expect(within(editor).getByLabelText(/^Side/)).toHaveValue('buy');
    expect(within(editor).getByLabelText(/^Traded on/)).toHaveValue('2026-12-20');
    expect(within(editor).getByLabelText(/^Time/)).toHaveValue('14:30');
    expect(within(editor).getByLabelText(/^Note/)).toHaveValue('first flip');
    expect(within(editor).getByText('2,000,000 gp')).toHaveClass('rs-money');
    expect(within(editor).getByRole('button', { name: 'Save changes' })).toHaveClass('ds-btn--primary');

    await userEvent.clear(within(editor).getByLabelText(/^Quantity/));
    await userEvent.type(within(editor).getByLabelText(/^Quantity/), '2');
    await userEvent.click(within(editor).getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(api.updateTrade).toHaveBeenCalledWith(11, {
        item_name: 'Abyssal whip',
        api_item_id: 4151,
        direction: 'buy',
        quantity: 2,
        price_each: 2000000,
        traded_at: '2026-12-20T14:30:00',
        note: 'first flip'
      })
    );
    await screen.findByText('Saved changes to the buy of 2 × Abyssal whip on Dec 20, 2026, 2:30 PM.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.getTrades).toHaveBeenCalledTimes(2);
  });

  it('a day recorded without a time stays the day alone', async () => {
    api.updateTrade.mockResolvedValue({ data: { trade: { ...WHIP_SELL, note: 'sold' } } });
    const editor = await openEdit(/Dec 21, 2026/);
    expect(within(editor).getByLabelText(/^Traded on/)).toHaveValue('2026-12-21');
    expect(within(editor).getByLabelText(/^Time/)).toHaveValue('');
    expect(within(editor).getByLabelText(/^Side/)).toHaveValue('sell');

    await userEvent.type(within(editor).getByLabelText(/^Note/), 'sold');
    await userEvent.click(within(editor).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.updateTrade).toHaveBeenCalledWith(12, expect.objectContaining({ traded_at: '2026-12-21', note: 'sold' })));
  });

  it('a flagged trade opens with no day prefilled, never a locale guess', async () => {
    api.getTrades.mockResolvedValue(page([AMBIGUOUS]));
    const editor = await openEdit(/ambiguous/);
    const date = within(editor).getByLabelText(/^Traded on/);
    // '01/02/2026' is Jan 2 to an en-US browser and Feb 1 to an en-GB one:
    // neither guess belongs in the field of a date the app cannot read.
    expect(date).toHaveValue('');
    expect(date).toBeRequired();
    expect(within(editor).getByText('Stored as “01/02/2026”, which the app cannot read.')).toBeInTheDocument();
  });

  it('a flagged trade is not rewritten by an untouched save, and saves once a day is chosen', async () => {
    api.updateTrade.mockResolvedValue({ data: { trade: { ...LEGACY, traded_at: '2026-12-19', traded_at_iso: true } } });
    const editor = await openEdit(/December 19, 2026/);
    const date = within(editor).getByLabelText(/^Traded on/);
    expect(within(editor).getByText('Stored as “December 19, 2026”, which the app cannot read.')).toBeInTheDocument();
    // The time belongs to the same unreadable spelling: it is not guessed either.
    expect(within(editor).getByLabelText(/^Time/)).toHaveValue('');

    await userEvent.click(within(editor).getByRole('button', { name: 'Save changes' }));
    expect(
      await within(editor).findByText('The stored date “December 19, 2026” cannot be read. Choose the day the trade happened.')
    ).toBeInTheDocument();
    expect(api.updateTrade).not.toHaveBeenCalled();

    // A day the player chooses is what is sent, in the server's grammar.
    setControl(date, '2026-12-19');
    await userEvent.click(within(editor).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.updateTrade).toHaveBeenCalledWith(14, expect.objectContaining({ traded_at: '2026-12-19' })));
  });

  it('changes the item through the picker, and sends the new item’s id', async () => {
    api.updateTrade.mockResolvedValue({ data: { trade: { ...COALS, item_name: 'Abyssal whip', api_item_id: '4151' } } });
    const editor = await openEdit(/bulk/);
    expect(within(editor).getByLabelText(/^Item/)).toHaveValue('Coal');
    await pickWhip(editor);
    expect(within(editor).getByLabelText(/^Item/)).toHaveValue('Abyssal whip');

    await userEvent.click(within(editor).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.updateTrade).toHaveBeenCalledWith(13, expect.objectContaining({ item_name: 'Abyssal whip', api_item_id: 4151, quantity: 1000 }))
    );
  });

  it('a trade whose stored id is not a number asks for the item before it saves', async () => {
    api.getTrades.mockResolvedValue(page([{ ...COALS, api_item_id: 'abc', wiki_url: null }]));
    const editor = await openEdit(/bulk/);
    await userEvent.click(within(editor).getByRole('button', { name: 'Save changes' }));
    expect(await within(editor).findByText('Choose an item from the catalogue.')).toBeInTheDocument();
    expect(api.updateTrade).not.toHaveBeenCalled();
  });

  it('a failed save is answered inside the dialog, which stays open', async () => {
    api.updateTrade.mockRejectedValue({ response: { status: 404, data: { error: { message: 'Trade not found' } } } });
    const editor = await openEdit(/first flip/);
    await userEvent.click(within(editor).getByRole('button', { name: 'Save changes' }));
    expect(await within(editor).findByText('Trade not found')).toBeInTheDocument();
    expect(within(editor).getByLabelText(/^Note/)).toHaveValue('first flip');
  });
});

describe('Trades delete', () => {
  it('asks for confirmation naming the trade, then deletes it and reads the list again', async () => {
    api.deleteTrade.mockResolvedValue({ data: { id: 11 } });
    renderPage();
    const row = await screen.findByRole('row', { name: /first flip/ });
    await userEvent.click(within(row).getByRole('button', { name: /^Delete the buy of 1 × Abyssal whip/ }));

    const confirm = screen.getByRole('alertdialog', { name: 'Delete this trade?' });
    expect(confirm).toHaveTextContent(
      'Buy 1 × Abyssal whip for 2,000,000 gp on Dec 20, 2026, 2:30 PM. This cannot be undone.'
    );
    // Focus lands on Cancel, so an accidental Enter deletes nothing.
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(within(confirm).getByRole('button', { name: 'Delete trade' })).toHaveClass('ds-btn--danger');

    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete trade' }));
    await waitFor(() => expect(api.deleteTrade).toHaveBeenCalledWith(11));
    await screen.findByText('Deleted the buy of 1 × Abyssal whip on Dec 20, 2026, 2:30 PM.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.getTrades).toHaveBeenCalledTimes(2);
  });

  it('names a flagged trade by its exact total in the delete confirmation', async () => {
    api.deleteTrade.mockResolvedValue({ data: { id: 15 } });
    api.getTrades.mockResolvedValue(page([FLAGGED]));
    renderPage();
    const row = await screen.findByRole('row', { name: /Legacy haul/ });
    await userEvent.click(within(row).getByRole('button', { name: /^Delete the buy of 999,999,999 × Legacy haul/ }));

    const confirm = screen.getByRole('alertdialog', { name: 'Delete this trade?' });
    // The exact digits the server served, not the float total one unit off
    // the row the player is about to delete.
    expect(confirm).toHaveTextContent(
      'Buy 999,999,999 × Legacy haul for 999,999,998,000,000,001 gp on Dec 18, 2026, 10:00 AM. This cannot be undone.'
    );
    expect(confirm).not.toHaveTextContent('999,999,998,000,000,000');
  });

  it('Cancel and Escape leave the trade alone', async () => {
    renderPage();
    const row = await screen.findByRole('row', { name: /first flip/ });
    await userEvent.click(within(row).getByRole('button', { name: /^Delete the buy of 1 × Abyssal whip/ }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await userEvent.click(within(row).getByRole('button', { name: /^Delete the buy of 1 × Abyssal whip/ }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.deleteTrade).not.toHaveBeenCalled();
  });

  it('a failed delete says so, with the server’s message', async () => {
    api.deleteTrade.mockRejectedValue({ response: { status: 500, data: { error: { message: 'Internal server error' } } } });
    renderPage();
    const row = await screen.findByRole('row', { name: /first flip/ });
    await userEvent.click(within(row).getByRole('button', { name: /^Delete the buy of 1 × Abyssal whip/ }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete trade' }));

    await screen.findByText('Internal server error');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('row', { name: /first flip/ })).toBeInTheDocument();
  });
});

describe('Trades export', () => {
  it('exports the server’s CSV of the whole log as trades.csv', async () => {
    const stubs = stubDownload();
    const blob = new Blob(['id,direction\n'], { type: 'text/csv' });
    api.exportTrades.mockResolvedValue({ data: blob, headers: { 'x-trades-excluded-non-iso': '0' } });
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });

    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await screen.findByText('Exported your trades to trades.csv.');
    expect(api.exportTrades).toHaveBeenCalledWith({});
    expect(stubs.createObjectURL).toHaveBeenCalledWith(blob);
    expect(stubs.click.mock.instances[0]).toHaveAttribute('download', 'trades.csv');
    expect(stubs.click.mock.instances[0].isConnected).toBe(false);
    expect(stubs.revokeObjectURL).toHaveBeenCalledWith('blob:trades');
  });

  it('exports what the filters match, and says when a date filter left trades out', async () => {
    stubDownload();
    api.exportTrades.mockResolvedValue({ data: new Blob(['']), headers: { 'x-trades-excluded-non-iso': '2' } });
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    setControl(screen.getByLabelText('From'), '2026-12-01');
    await screen.findByText('4 trades match the current filters');

    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await screen.findByText(/Exported the matching trades to trades\.csv; 2 trades have a date the app cannot read and are not in it\./);
    expect(api.exportTrades).toHaveBeenCalledWith({ from: '2026-12-01' });
  });

  it('a failed export is an error, never a silent nothing', async () => {
    const stubs = stubDownload();
    api.exportTrades.mockRejectedValue(new Error('Network Error'));
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Network Error');
    expect(stubs.createObjectURL).not.toHaveBeenCalled();
  });
});

describe('Trades next chunk', () => {
  it('loads the next chunk as the sentinel comes into view; a failed later chunk leaves the rows with its own Retry', async () => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    MockIntersectionObserver.instances.length = 0;
    api.getTrades
      .mockResolvedValueOnce(page(TRADES, { count: 6 }))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(
        page([
          { ...COALS, id: 15, note: 'second load' },
          { ...COALS, id: 16, note: 'third load' }
        ], { count: 6 })
      );
    renderPage();
    await screen.findByRole('row', { name: /first flip/ });
    expect(screen.getByText('Showing 4 of 6 trades')).toBeInTheDocument();

    expect(MockIntersectionObserver.instances).toHaveLength(1);
    await act(async () => {
      MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]);
    });
    await waitFor(() => expect(lastListCall()).toEqual({ limit: 200, offset: 4 }));

    // The rows stay; the plate under them names the chunk's own failure and
    // its cause, and offers that chunk's Retry.
    expect(await screen.findByText('The rest of this list did not load.')).toBeInTheDocument();
    expect(screen.getByText('boom')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(5); // the four rows and the header
    expect(screen.getByText('Showing 4 of 6 trades')).toBeInTheDocument();
    // The sentinel waits for that Retry: still in view, it asks for nothing.
    await act(async () => {
      MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]);
    });
    expect(api.getTrades).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.getTrades).toHaveBeenCalledTimes(3));
    expect(lastListCall()).toEqual({ limit: 200, offset: 4 });
    // The chunk lands under the rows that stayed, and the whole set being on
    // screen, the loaded count goes.
    expect(await screen.findByRole('row', { name: /third load/ })).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(7); // six rows and the header
    expect(screen.queryByText('The rest of this list did not load.')).toBeNull();
    expect(screen.queryByText(/Showing \d+ of \d+ trades/)).toBeNull();
  });
});
