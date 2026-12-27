import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { MarketStatusProvider } from '../components/DataStatus';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import SavedItems from '../pages/SavedItems';

const ITEMS = [
  { id: 1, item_name: 'Abyssal whip', api_item_id: '4151', quantity: 2, group_name: null },
  { id: 2, item_name: 'Dragon bones', api_item_id: '536', quantity: 3, group_name: 'Gear' }
];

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

// The backend's answer shape: { prices: { [itemId]: { price, source, ... } } }.
function pricesAnswer(entries, source = 'latest') {
  const prices = {};
  entries.forEach(([id, price]) => {
    prices[id] = { price, source };
  });
  return { data: { prices } };
}

// The page reads the app layout for the arrangement it opens on; outside the
// shell (a page rendered on its own) that is the default, Cards. With
// `status` it also has the shell's data status to compare its own figures
// with, as the Dashboard wraps every page.
function renderPage(ui = <SavedItems />, { status = false } = {}) {
  const element = status ? <MarketStatusProvider>{ui}</MarketStatusProvider> : ui;
  return render(
    <MemoryRouter initialEntries={['/saved']}>
      <LayoutProvider>{element}</LayoutProvider>
    </MemoryRouter>
  );
}

// Ledger: every data page reads as a dense table, so rows can be checked.
function renderTable() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return renderPage();
}

const total = () => within(screen.getByRole('status'));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  // The auto-mock would otherwise return undefined for every error message.
  api.getApiErrorMessage.mockImplementation(
    (err, fallback) => err?.message || fallback
  );
  api.getSavedItems.mockResolvedValue({ data: { items: ITEMS } });
  api.getSavedGroups.mockResolvedValue({ data: { groups: ['Gear'] } });
  api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000], ['536', 5000]]));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('saved items prices', () => {
  it('asks once for every saved id', async () => {
    renderPage();

    await screen.findByText('Abyssal whip');
    // The list paints first; its prices are asked for in the effect that
    // follows that paint.
    await waitFor(() => expect(api.getPrices).toHaveBeenCalledTimes(1));
    expect(api.getPrices).toHaveBeenCalledWith(['4151', '536']);
  });

  it('splits more than 100 ids into requests of at most 100', async () => {
    const many = Array.from({ length: 101 }, (_, index) => ({
      id: index + 1,
      item_name: `Item ${index + 1}`,
      api_item_id: String(1000 + index),
      quantity: 1,
      group_name: null
    }));
    api.getSavedItems.mockResolvedValue({ data: { items: many } });
    api.getPrices.mockImplementation((ids) =>
      Promise.resolve(pricesAnswer(ids.map((id) => [id, 10])))
    );

    renderPage();

    await screen.findByText('Item 1');
    await waitFor(() => expect(api.getPrices).toHaveBeenCalledTimes(2));
    expect(api.getPrices.mock.calls[0][0]).toHaveLength(100);
    expect(api.getPrices.mock.calls[1][0]).toHaveLength(1);
    expect(api.getPrices.mock.calls[1][0][0]).toBe('1100');
  });

  it('shows each price with its kind, the line total and the header total', async () => {
    renderPage();

    // The unit is in each gp column's header, so a cell carries the bare figure.
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(screen.getAllByText('Guide price (gp)').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Line total (gp)').length).toBeGreaterThan(0);

    // Each price says its kind: the route answered `source: 'latest'` for both.
    expect(screen.getAllByText('Guide price (latest)')).toHaveLength(2);
    expect(screen.getByText('5,000')).toBeInTheDocument();
    expect(screen.getByText('3,200,000')).toBeInTheDocument();
    expect(screen.getByText('15,000')).toBeInTheDocument();
    // 3,200,000 (whip) + 15,000 (bones).
    expect(total().getByText('3,215,000 gp')).toBeInTheDocument();
  });

  it('follows the group filter with the prices already loaded', async () => {
    renderPage();
    await screen.findByText('1,600,000');

    // The filter is a row of chips, each with its count.
    await userEvent.click(screen.getByRole('button', { name: /^Gear/ }));
    expect(total().getByText('15,000 gp')).toBeInTheDocument();
    expect(screen.queryByText('Abyssal whip')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^Ungrouped/ }));
    expect(total().getByText('3,200,000 gp')).toBeInTheDocument();
    expect(screen.queryByText('Dragon bones')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^All/ }));
    expect(total().getByText('3,215,000 gp')).toBeInTheDocument();

    // Changing the filter never asks the catalogue again.
    expect(api.getPrices).toHaveBeenCalledTimes(1);
  });

  it('labels an id the catalogue no longer knows and leaves it out of the total', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000]]));

    renderPage();

    await screen.findByText('Dragon bones');
    expect(await screen.findByText('Not in the catalogue')).toBeInTheDocument();
    expect(screen.queryByText('5,000 gp')).not.toBeInTheDocument();
    expect(screen.queryByText('5,000')).not.toBeInTheDocument();
    expect(total().getByText('3,200,000 gp')).toBeInTheDocument();
  });

  it('renders a null price (source unknown) as the unknown marker, never 0 gp', async () => {
    // GET /api/prices answers price: null, source: 'unknown' when no source
    // has a number — the row must not read as a real 0 gp.
    api.getPrices.mockResolvedValue({
      data: {
        prices: {
          4151: { price: 1600000, source: 'latest' },
          536: { price: null, source: 'unknown' }
        }
      }
    });

    renderPage();

    await screen.findByText('Abyssal whip');
    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    // The unknown marker twice: Dragon bones' price cell and its line total.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    // The row says which unknown it is.
    expect(screen.getByText('No Grand Exchange price')).toBeInTheDocument();
    // Only the priced row counts toward the header total (1,600,000 × 2).
    expect(total().getByText('3,200,000 gp')).toBeInTheDocument();
  });

  it('shows a placeholder while prices load, never a fake 0', async () => {
    let resolvePrices;
    api.getPrices.mockImplementation(
      () => new Promise((resolve) => { resolvePrices = resolve; })
    );

    renderPage();
    await screen.findByText('Abyssal whip');

    await waitFor(() => expect(api.getPrices).toHaveBeenCalledTimes(1));
    // The summary strip and every figure cell wait: the strip says it is
    // loading the prices, and each price, kind and line total holds its shape.
    expect(screen.getByRole('status', { name: 'Loading prices' })).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: 'Loading' })).toHaveLength(6);
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();

    await act(async () => {
      resolvePrices(pricesAnswer([['4151', 1600000], ['536', 5000]]));
    });

    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading prices' })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Loading' })).not.toBeInTheDocument();
  });

  it('keeps the list on a failed price request and retries on demand', async () => {
    api.getPrices.mockRejectedValueOnce(new Error('Prices unavailable'));

    renderPage();

    expect(await screen.findByText('Prices unavailable')).toBeInTheDocument();
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
    // The figures it could not read are unknown, never 0 — and never "not in
    // the catalogue", which a failed read cannot know.
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.queryByText('Not in the catalogue')).not.toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('1,600,000')).toBeInTheDocument();
    expect(api.getPrices).toHaveBeenCalledTimes(2);
  });

  it('never asks again while the page stays mounted', async () => {
    renderPage();
    await screen.findByText('1,600,000');
    expect(api.getPrices).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    vi.advanceTimersByTime(60 * 60 * 1000);

    expect(api.getPrices).toHaveBeenCalledTimes(1);
  });
});

// The direction's page (docs/design/direction.md, section 6.19): the shared
// header, the shared DataTable in the layout's own arrangement, and the row's
// own actions in place.
describe('saved items in the direction', () => {
  it('is the direction’s page header: the title, a one-line subtitle and the wiki attribution line', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');

    const header = screen.getByRole('banner');
    expect(within(header).getByRole('heading', { level: 2, name: 'Saved Items' })).toBeInTheDocument();
    expect(
      within(header).getByText('What the items you saved are worth, side by side, at guide prices.')
    ).toBeInTheDocument();
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    // Export stays the header's action.
    expect(within(header).getByRole('button', { name: 'Export items' })).toBeInTheDocument();
  });

  // The header's chip (vision #51: the age of prices on every page), the pin
  // High Alch and the Screener already carry: a regression that empties or
  // mislabels it must not ship green.
  it("shows its own chip, naming its figures, when the shell's status is older than they are fresh", async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    const { container } = renderPage(<SavedItems />, { status: true });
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

  it('sums up the list in three Stats: the items, how many are priced and the guide price total', async () => {
    renderPage();
    await screen.findByText('1,600,000');

    const strip = screen.getByRole('list', { name: 'Saved items summary' });
    const stats = within(strip).getAllByRole('listitem');
    expect(stats).toHaveLength(3);
    expect(stats[0]).toHaveTextContent('Items2in every group');
    expect(stats[1]).toHaveTextContent('Priced2at guide prices');
    expect(stats[2]).toHaveTextContent('Guide price total3,215,000 gpevery item counted');
  });

  it('says how many rows have no price, and counts only the priced ones', async () => {
    api.getPrices.mockResolvedValue(pricesAnswer([['4151', 1600000]]));

    renderPage();
    await screen.findByText('Not in the catalogue');

    const strip = screen.getByRole('list', { name: 'Saved items summary' });
    const stats = within(strip).getAllByRole('listitem');
    expect(stats[1]).toHaveTextContent('Priced11 item has no price');
    expect(stats[2]).toHaveTextContent('Guide price total3,200,000 gpthe priced items only');
  });

  it.each([
    ['cards', 'card', 2],
    ['ledger', 'table', 2],
    ['panels', 'table', 2]
  ])('opens on the %s layout’s own arrangement', async (layout, kind, rows) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    renderPage();
    await screen.findByText('Abyssal whip');

    if (kind === 'card') {
      expect(document.querySelectorAll('.saved-page .data-table-card')).toHaveLength(rows);
      expect(screen.queryByRole('table', { name: 'Saved items' })).not.toBeInTheDocument();
    } else {
      expect(within(screen.getByRole('table', { name: 'Saved items' })).getAllByRole('row')).toHaveLength(rows + 1);
      expect(document.querySelector('.saved-page .data-table-card')).toBeNull();
    }
  });

  it('the Table | Cards switch flips the arrangement for this visit', async () => {
    renderPage();
    await screen.findByText('Abyssal whip');
    expect(document.querySelectorAll('.saved-page .data-table-card')).toHaveLength(2);

    await userEvent.click(screen.getByRole('radio', { name: 'Table' }));

    expect(screen.getByRole('table', { name: 'Saved items' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Cards' }));
    expect(document.querySelectorAll('.saved-page .data-table-card')).toHaveLength(2);
  });

  it('teaches the next action when nothing is saved', async () => {
    api.getSavedItems.mockResolvedValue({ data: { items: [] } });
    api.getSavedGroups.mockResolvedValue({ data: { groups: [] } });
    const { container } = renderPage(
      <Routes>
        <Route path="/saved" element={<SavedItems />} />
        <Route path="/search" element={<p>The Search page</p>} />
      </Routes>
    );
    // The router starts on the saved page (it defaulted to "/" before).
    expect(await screen.findByText('No saved items yet')).toBeInTheDocument();
    // With nothing to show, the header offers no export and the list asks
    // for no price.
    expect(screen.queryByRole('button', { name: 'Export items' })).not.toBeInTheDocument();
    expect(api.getPrices).not.toHaveBeenCalled();
    expect(container.querySelector('.saved-summary')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Search items' }));

    expect(await screen.findByText('The Search page')).toBeInTheDocument();
    expect(screen.queryByText('No saved items yet')).not.toBeInTheDocument();
  });

  it('a failed read is the red plate with Retry, never "no saved items"', async () => {
    api.getSavedItems.mockRejectedValueOnce(new Error('Saved items unavailable'));

    renderPage();

    expect(await screen.findByText('Saved items unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No saved items yet')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Abyssal whip')).toBeInTheDocument();
    expect(api.getSavedItems).toHaveBeenCalledTimes(2);
  });

  it('links each name to its wiki page; a name without one stays text', async () => {
    api.getSavedItems.mockResolvedValue({
      data: {
        items: [
          { ...ITEMS[0], wiki_url: 'https://runescape.wiki/w/Abyssal%20whip' },
          { ...ITEMS[1], wiki_url: null }
        ]
      }
    });
    renderTable();

    const row = (await screen.findByRole('row', { name: /Abyssal whip/ }));
    const link = within(row).getByRole('link', { name: 'Abyssal whip' });
    expect(link).toHaveAttribute('href', 'https://runescape.wiki/w/Abyssal%20whip');
    expect(link).toHaveAttribute('target', '_blank');
    const bones = screen.getByRole('row', { name: /Dragon bones/ });
    expect(within(bones).queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('saved items row actions', () => {
  it('edits a row’s quantity and group in place, and reads the list again', async () => {
    api.updateSavedItem.mockResolvedValue({
      data: { item: { ...ITEMS[0], quantity: 5, group_name: 'Flipping' } }
    });
    renderTable();

    await userEvent.click(await screen.findByRole('button', { name: 'Edit Abyssal whip' }));

    const quantity = screen.getByLabelText('Quantity');
    expect(quantity).toHaveValue('2');
    expect(screen.getByLabelText('Group')).toHaveValue('');
    // The row's other controls give way to Save and Cancel.
    expect(screen.queryByRole('button', { name: 'Edit Abyssal whip' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Abyssal whip' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    await userEvent.clear(quantity);
    await userEvent.type(quantity, '5');
    await userEvent.type(screen.getByLabelText('Group'), 'Flipping');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(api.updateSavedItem).toHaveBeenCalledWith(1, { quantity: 5, group_name: 'Flipping' })
    );
    expect(await screen.findByText('Saved changes to Abyssal whip.')).toBeInTheDocument();
    // The list is read again, and the edit is closed.
    await waitFor(() => expect(api.getSavedItems).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText('Quantity')).not.toBeInTheDocument();
  });

  it('refuses a quantity that is not a whole number of 1 or more, and sends nothing', async () => {
    renderTable();

    await userEvent.click(await screen.findByRole('button', { name: 'Edit Abyssal whip' }));
    const quantity = screen.getByLabelText('Quantity');
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '0');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Enter a quantity of 1 or more')).toBeInTheDocument();
    expect(api.updateSavedItem).not.toHaveBeenCalled();
    // The edit stays open.
    expect(screen.getByLabelText('Quantity')).toHaveValue('0');
  });

  it('an emptied group removes the row’s group', async () => {
    renderTable();

    await userEvent.click(await screen.findByRole('button', { name: 'Edit Dragon bones' }));
    await userEvent.clear(screen.getByLabelText('Group'));
    // Enter in either field saves.
    await userEvent.keyboard('{Enter}');

    await waitFor(() =>
      expect(api.updateSavedItem).toHaveBeenCalledWith(2, { quantity: 3, group_name: null })
    );
  });

  it('Escape leaves the row as it was, and the focus returns to its Edit button', async () => {
    renderTable();
    const edit = await screen.findByRole('button', { name: 'Edit Abyssal whip' });
    await userEvent.click(edit);

    const quantity = screen.getByLabelText('Quantity');
    expect(quantity).toHaveFocus();
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '9');
    await userEvent.keyboard('{Escape}');

    expect(api.updateSavedItem).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Quantity')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Abyssal whip' })).toHaveFocus();
    // The row still shows what was stored.
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toHaveTextContent('2');
  });

  it('a save the backend refuses is said in the row, and the edit is kept', async () => {
    api.getApiErrorMessage.mockImplementation(
      (err, fallback) => err?.response?.data?.error?.message || err?.message || fallback
    );
    api.updateSavedItem.mockRejectedValueOnce({
      response: { status: 422, data: { error: { message: 'group_name must be at most 200 characters' } } }
    });
    renderTable();

    await userEvent.click(await screen.findByRole('button', { name: 'Edit Abyssal whip' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText('group_name must be at most 200 characters')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Quantity')).toBeInTheDocument();
  });

  it('asks before deleting, and only then removes the row', async () => {
    api.deleteSavedItem.mockResolvedValue({ data: { message: 'Item deleted successfully', id: 1 } });
    // The first read holds both rows; after the delete the list reads one.
    api.getSavedItems.mockResolvedValueOnce({ data: { items: ITEMS } });
    api.getSavedItems.mockResolvedValue({ data: { items: [ITEMS[1]] } });
    renderTable();
    await screen.findByText('1,600,000');

    await userEvent.click(screen.getByRole('button', { name: 'Delete Abyssal whip' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/removes Abyssal whip from your saved list/)).toBeInTheDocument();
    expect(api.deleteSavedItem).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete item' }));

    await waitFor(() => expect(api.deleteSavedItem).toHaveBeenCalledWith(1));
    expect(await screen.findByText('Deleted Abyssal whip.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('row', { name: /Abyssal whip/ })).not.toBeInTheDocument());
  });

  it('a cancelled delete removes nothing', async () => {
    renderTable();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Abyssal whip' }));

    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));

    expect(api.deleteSavedItem).not.toHaveBeenCalled();
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toBeInTheDocument();
  });

  it('a failed delete is said as an error and the row stays', async () => {
    api.deleteSavedItem.mockRejectedValueOnce(new Error('Could not delete'));
    renderTable();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Abyssal whip' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete item' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not delete');
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toBeInTheDocument();
  });

  it('exports the saved rows as JSON', async () => {
    const createObjectURL = vi.fn(() => 'blob:saved');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPage();
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Export items' }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:saved');
    clicks.mockRestore();
  });
});
