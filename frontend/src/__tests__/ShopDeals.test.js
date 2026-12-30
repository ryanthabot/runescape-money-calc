import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as api from '../api';
import { MockIntersectionObserver } from '../test/intersectionObserverMock';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import ShopDeals from '../pages/ShopDeals';

const WIKI_URL = 'https://runescape.wiki/w/Snape_grass';
const SHOP_URL = 'https://runescape.wiki/w/Nardah_Herbologist';

// The harvest stores a coin-priced line as currency "coins". The figures are
// the served after-tax shape (routes/shops.js): a 330 gp GE sale pays
// floor(330 * 0.02) = 6 tax per unit, so the profit is 330 - 6 - 2 = 322,
// never the untaxed 328 spread, and the margin and the full stock sit on it.
const SNAPE = {
  item_id: 231,
  name: 'Snape grass',
  icon: null,
  wiki_url: WIKI_URL,
  shop_wiki_url: SHOP_URL,
  shop_page: 'Nardah Herbologist',
  shop_price: 2,
  ge_price: 330,
  currency: 'coins',
  stock: 10,
  stock_infinite: false,
  tax_per_unit: 6,
  profit_per_unit: 322,
  margin_pct: 97.6,
  profit_per_stock: 3220
};

const WHIP = {
  ...SNAPE,
  item_id: 4151,
  name: 'Abyssal whip',
  wiki_url: 'https://runescape.wiki/w/Abyssal_whip',
  shop_page: 'Frenita Cooking Shop',
  shop_wiki_url: 'https://runescape.wiki/w/Frenita_Cooking_Shop',
  ge_price: 142350,
  profit_per_unit: 142000,
  profit_per_stock: 1420000
};

// The third deal: the chunk the sentinel's follow-up fetch appends.
const DRAGON_SCIMITAR = {
  ...SNAPE,
  item_id: 1305,
  name: 'Dragon scimitar',
  wiki_url: 'https://runescape.wiki/w/Dragon_scimitar',
  ge_price: 98000,
  profit_per_unit: 97000,
  profit_per_stock: 485000
};

// The page reads the app layout, so it renders inside the provider. Ledger
// opens on the table; Cards (the app's default) on the card grid.
function renderPage(layout = 'ledger') {
  localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  return render(
    <LayoutProvider>
      <ShopDeals />
    </LayoutProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.getShopsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
  api.getItemHistory.mockResolvedValue({ data: { points: [] } });
  api.getShopDeals.mockResolvedValue({ data: { items: [SNAPE, WHIP], total: 2 } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Shop deals on the shared DataTable', () => {
  it('re-queries the server from the first chunk on every sort change', async () => {
    renderPage();
    await screen.findByText('Snape grass');
    expect(api.getShopDeals).toHaveBeenLastCalledWith({
      limit: 200,
      offset: 0,
      sort: 'profit_per_unit',
      direction: 'desc'
    });

    // The header button, scoped to the table: once sorted, a chip repeats it.
    const gePriceHeader = () =>
      within(screen.getByRole('table')).getByRole('button', { name: /^GE price \(gp\)/ });
    await userEvent.click(gePriceHeader());
    await waitFor(() =>
      expect(api.getShopDeals).toHaveBeenLastCalledWith({
        limit: 200,
        offset: 0,
        sort: 'ge_price',
        direction: 'desc'
      })
    );

    // A second click flips the direction; the stack's primary key is the query.
    await userEvent.click(gePriceHeader());
    await waitFor(() =>
      expect(api.getShopDeals).toHaveBeenLastCalledWith({
        limit: 200,
        offset: 0,
        sort: 'ge_price',
        direction: 'asc'
      })
    );
  });

  it('opens on the layout: Cards a card grid, Ledger a table; the switch flips it', async () => {
    const cards = renderPage('cards');
    expect(await screen.findAllByRole('article')).toHaveLength(2);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    let view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Cards' })).toBeChecked();

    // The card leads with the profit figure, labelled, then lists the rest.
    const card = screen.getAllByRole('article')[1];
    expect(within(card).getByRole('heading', { level: 3, name: 'Abyssal whip' })).toBeInTheDocument();
    expect(within(card).getByText('Profit per unit (gp)')).toBeInTheDocument();
    // The header names the unit, so the figure carries none.
    expect(within(card).getByText('+142k')).toHaveClass('rs-money', 'trend-positive');
    expect(within(card).getByText('Shop')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Frenita Cooking Shop' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/Frenita_Cooking_Shop'
    );

    await userEvent.click(within(view).getByRole('radio', { name: 'Table' }));
    screen.getByRole('table');
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    cards.unmount();

    renderPage('ledger');
    await screen.findByText('Snape grass');
    view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Table' })).toBeChecked();
  });

  it('writes a coin-priced shop line as gp, the currency the GE column counts', async () => {
    renderPage();
    await screen.findByText('Snape grass');
    const row = (await screen.findByText('Snape grass')).closest('tr');
    // Each gp column's header carries the unit, so the cell carries the bare
    // compact figure in the mono face.
    expect(screen.getByRole('columnheader', { name: 'Shop price (gp)' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'GE price (gp)' })).toBeInTheDocument();
    expect(within(row).getByText('2')).toHaveClass('rs-money');
    expect(within(row).getByText('330')).toHaveClass('rs-money');
    expect(within(row).queryByText(/ gp$/)).toBeNull();

    // The drawer's ledger column shows the figure in full, with its unit; only
    // a price in another currency gets a Currency row.
    await userEvent.click(within(row).getByRole('button', { name: 'View details' }));
    const drawer = screen.getByRole('dialog', { name: 'Snape grass shop deal' });
    expect(within(drawer).getByText('2 gp')).toBeInTheDocument();
    expect(within(drawer).getByText('330 gp')).toBeInTheDocument();
    expect(screen.queryByText('Currency')).not.toBeInTheDocument();
  });

  it('names another currency beside its figure, in the table and in the drawer', async () => {
    api.getShopDeals.mockResolvedValue({
      data: { items: [{ ...SNAPE, currency: 'tokkul', shop_price: 90000 }], total: 1 }
    });
    renderPage();
    const row = (await screen.findByText('Snape grass')).closest('tr');
    expect(within(row).getByText('90k tokkul')).toHaveClass('rs-money');
    // The GE price beside it is still counted in gp, bare under its header.
    expect(within(row).getByText('330')).toHaveClass('rs-money');

    await userEvent.click(within(row).getByRole('button', { name: 'View details' }));
    const drawer = screen.getByRole('dialog', { name: 'Snape grass shop deal' });
    expect(within(drawer).getByText('90,000 tokkul')).toBeInTheDocument();
    expect(within(drawer).getByText('Currency').nextElementSibling).toHaveTextContent('tokkul');
  });

  it('shows an unknown GE price as an em dash in the muted ink, never 0', async () => {
    api.getShopDeals.mockResolvedValue({
      data: {
        items: [
          {
            ...SNAPE,
            ge_price: 0,
            profit_per_unit: 0,
            margin_pct: null,
            stock_infinite: true,
            profit_per_stock: null
          }
        ],
        total: 1
      }
    });
    renderPage();
    const row = (await screen.findByText('Snape grass')).closest('tr');
    // The price, the margin it would give and the profit per stock: each unknown,
    // each the em dash, never a 0.
    const dashes = within(row).getAllByText('—');
    expect(dashes).toHaveLength(3);
    for (const dash of dashes) expect(dash.className).toMatch(/rs-figure--unknown|trend-neutral/);
    expect(within(row).getByText('2')).toHaveClass('rs-money'); // the shop price stands
    // A flat profit is a value: 0 in the neutral grey, not a dash and not green.
    const flat = within(row).getByText('0');
    expect(flat).toHaveClass('rs-money', 'trend-neutral');
    expect(within(row).queryByText(/^0 gp/)).toBeNull();
  });

  it('says it is loading instead of counting zero deals', () => {
    api.getShopDeals.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole('status', { name: 'Loading shop deals' })).toBeInTheDocument();
    expect(screen.getByText('Loading shop deals…')).toBeInTheDocument();
    expect(screen.queryByText('0 profitable shop deals')).not.toBeInTheDocument();
  });

  it('shows no matches as an empty state with nothing left to sort', async () => {
    api.getShopDeals.mockResolvedValue({ data: { items: [], total: 0 } });
    renderPage();
    // A read never starts the harvest, so an unfiltered empty list is the
    // on-demand plate (the next test); a filter that matches nothing says so.
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Search items or shops' }),
      'whip'
    );
    await screen.findByText('No shop deals match these filters');
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Cards' })).not.toBeInTheDocument();
    expect(screen.getByText('0 shop deals match the current filters')).toBeInTheDocument();
  });

  it('shows no shop prices yet as an empty state with its harvest button, and nothing to sort', async () => {
    api.getShopDeals.mockResolvedValue({ data: { items: [], total: 0 } });
    renderPage();
    await screen.findByText('No shop prices yet');
    expect(screen.queryByText('No shop deals match these filters')).not.toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Cards' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeInTheDocument();
    expect(screen.getByText('0 profitable shop deals')).toBeInTheDocument();
  });

  it('says how far the list has loaded only while more remains', async () => {
    api.getShopDeals.mockResolvedValue({ data: { items: [SNAPE], total: 2 } });
    const partial = renderPage();
    await screen.findByText('Snape grass');
    expect(screen.getByText('Showing 1 of 2 deals')).toBeInTheDocument();
    partial.unmount();

    api.getShopDeals.mockResolvedValue({ data: { items: [SNAPE, WHIP], total: 2 } });
    renderPage();
    await screen.findByText('Abyssal whip');
    expect(screen.queryByText(/^Showing /)).not.toBeInTheDocument();
  });

  it('shows a failed load as an error with a Retry, never as "no matches"', async () => {
    api.getShopDeals.mockRejectedValueOnce({
      response: { status: 502, data: { error: { message: 'Upstream unavailable' } } }
    });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Upstream unavailable');
    expect(screen.queryByText('No shop deals match these filters')).not.toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByText('0 profitable shop deals')).not.toBeInTheDocument();
    expect(screen.queryByText('0 shop deals match the current filters')).not.toBeInTheDocument();

    api.getShopDeals.mockResolvedValue({ data: { items: [SNAPE], total: 1 } });
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Snape grass');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('hides the count on a failed load with active filters, never saying "0 match"', async () => {
    // The unfiltered read succeeds; the filtered one fails. The count hides on
    // any error, so the old "0 shop deals match the current filters" cannot
    // come back unnoticed.
    api.getShopDeals.mockImplementation(({ search } = {}) =>
      search
        ? Promise.reject({
            response: { status: 502, data: { error: { message: 'Upstream unavailable' } } }
          })
        : Promise.resolve({ data: { items: [SNAPE, WHIP], total: 2 } })
    );
    renderPage();
    await screen.findByText('Snape grass');
    expect(screen.getByText('2 profitable shop deals')).toBeInTheDocument();

    await userEvent.type(screen.getByRole('textbox', { name: 'Search items or shops' }), 'whip');
    expect(await screen.findByRole('alert')).toHaveTextContent('Upstream unavailable');
    expect(api.getShopDeals).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'whip' }));

    // No count at all: neither the filtered wording nor a zero.
    expect(screen.queryByText(/shop deals? match(es)? the current filters/)).not.toBeInTheDocument();
    expect(screen.queryByText('0 shop deals match the current filters')).not.toBeInTheDocument();
    expect(document.querySelector('.deals-count')).toBeNull();
    // The way out of the filters is still offered beside the Retry.
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  });

  it('opens a deal from its details button, moves focus into the drawer and back', async () => {
    const user = userEvent.setup();
    renderPage();
    const row = (await screen.findByText('Snape grass')).closest('tr');
    const details = within(row).getByRole('button', { name: 'View details' });
    expect(details).toHaveAccessibleDescription('Snape grass');

    details.focus();
    await user.keyboard('{Enter}');
    const drawer = screen.getByRole('dialog', { name: 'Snape grass shop deal' });
    expect(within(drawer).getByRole('button', { name: 'Close details' })).toHaveFocus();
    expect(within(drawer).getByRole('link', { name: 'View on wiki' })).toHaveAttribute(
      'href',
      WIKI_URL
    );
    expect(within(drawer).getByRole('link', { name: 'View this shop on wiki' })).toHaveAttribute(
      'href',
      SHOP_URL
    );

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(details).toHaveFocus();
  });

  it('opens a deal from a click on the row itself, and marks the row open', async () => {
    const user = userEvent.setup();
    renderPage();
    const row = (await screen.findByText('Snape grass')).closest('tr');
    // A plain cell: the row is the target, not a link or a button.
    await user.click(within(row).getByText('+322'));
    const drawer = await screen.findByRole('dialog', { name: 'Snape grass shop deal' });
    expect(within(drawer).getByRole('button', { name: 'Close details' })).toHaveFocus();
    expect(row).toHaveAttribute('aria-current', 'true');

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

// The page in the design direction (docs/design/direction.md, section 6.14):
// the shared page header with the harvest's age as a chip and the count, the
// one harvest action, the filters as the shared toolbar, the figures as the
// shared Money and Change.
describe('Shop Deals in the design direction', () => {
  // A fixed local midday for the tests that assert the chip's words: the chip
  // ages its figures against the clock, so a harvest two hours earlier stays
  // on the same day and reads as a time only.
  const NOON = new Date(2026, 11, 20, 12, 0).getTime();
  // Pins only the Date (timers stay real, so the async waits keep working).
  const pinClock = (time = NOON) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(time);
  };

  // A harvest that finished two hours ago, so the chip reads live whatever the
  // clock says when the test runs.
  const harvestedAt = () => new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

  it('is the direction\'s page header: title, subtitle, licence line, the harvest chip and the count', async () => {
    pinClock();
    api.getShopsHarvestStatus.mockResolvedValue({
      data: {
        status: 'idle',
        last_success: { status: 'done', harvested_at: harvestedAt(), imported: 7 }
      }
    });
    renderPage();
    await screen.findByText('Snape grass');
    const title = screen.getByRole('heading', { level: 2, name: 'Shop Deals' });
    expect(title).toHaveClass('page-title');
    const header = title.closest('.page-header');
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    expect(within(header).getByText(/Buy from in-game shops, sell on the Grand Exchange/)).toHaveClass('page-lede');

    // The harvest's stamp ages the shop prices: the one age chip, named.
    const chip = header.querySelector('.page-meta .rs-data-status');
    expect(chip).toHaveTextContent(/^Shop pricesLive · updated \d{2}:\d{2}$/);
    expect(chip).toHaveAttribute('data-state', 'live');
    // The count is said in the header, as a live region.
    const count = within(header).getByText('2 profitable shop deals');
    expect(count).toHaveClass('deals-count');
    expect(count).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByText(/^Last harvested:/)).toBeNull();
  });

  // The regression pin for the chip's day prefix: the same harvest stamp reads
  // as a time at midday and as a day and time just after midnight, so the test
  // never depends on when it runs.
  it.each([
    ['midday of the harvest day', NOON, /^Shop pricesLive · updated 10:00$/],
    ['just after midnight', new Date(2026, 11, 21, 0, 30).getTime(), /^Shop pricesLive · updated 20 Dec, 22:30$/]
  ])('ages the harvest chip at %s independently of the wall clock', async (_name, now, text) => {
    pinClock(now);
    api.getShopsHarvestStatus.mockResolvedValue({
      data: {
        status: 'idle',
        last_success: { status: 'done', harvested_at: harvestedAt(), imported: 7 }
      }
    });
    renderPage();
    await screen.findByText('Snape grass');
    const chip = screen.getByText('2 profitable shop deals').closest('.page-meta').querySelector('.rs-data-status');
    expect(chip).toHaveTextContent(text);
  });

  it('offers the harvest once: the header\'s action while there are deals, nowhere twice', async () => {
    api.getShopsHarvestStatus.mockResolvedValue({
      data: {
        status: 'idle',
        last_success: { status: 'done', harvested_at: harvestedAt(), imported: 7 }
      }
    });
    renderPage();
    await screen.findByText('Snape grass');
    const harvest = screen.getAllByRole('button', { name: 'Harvest shop prices' });
    expect(harvest).toHaveLength(1);
    expect(harvest[0].closest('.page-actions')).not.toBeNull();
    expect(harvest[0]).toHaveClass('ds-btn');
  });

  it('carries no harvest action in the header when there is no stamp to sit beside', async () => {
    renderPage();
    await screen.findByText('Snape grass');
    // The status answer carried no last success: the chip says so, and the
    // action waits for one.
    const chip = screen.getByText('2 profitable shop deals').closest('.page-meta').querySelector('.rs-data-status');
    expect(chip).toHaveTextContent(/^Shop pricesNo data yet$/);
    expect(chip).toHaveAttribute('data-state', 'none');
    expect(screen.queryByRole('button', { name: 'Harvest shop prices' })).toBeNull();
  });

  // The regression pin for #812: the harvest-status read runs once on mount, so
  // one failure must not read as "no data" for the rest of the visit, nor hide
  // the Harvest action, which never needed the stamp in the first place.
  it('a failed harvest-status read is unknown status: the chip says unavailable and the harvest stays offered', async () => {
    api.getShopsHarvestStatus.mockRejectedValueOnce(new Error('Network Error'));
    renderPage();
    await screen.findByText('Snape grass');
    const chip = () =>
      screen.getByText('2 profitable shop deals').closest('.page-meta').querySelector('.rs-data-status');

    await waitFor(() => expect(chip()).toHaveAttribute('data-state', 'unavailable'));
    expect(chip()).toHaveTextContent(/^Shop pricesStatus unavailable$/);
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeInTheDocument();
  });

  it('a harvest that failed is the chip\'s warning and an error whose Retry starts the next one', async () => {
    pinClock();
    api.getShopsHarvestStatus
      // The last run's outcome is read on mount; the read after the Retry
      // follows the new run.
      .mockResolvedValueOnce({
        data: {
          status: 'error',
          failed_at: harvestedAt(),
          last_success: { status: 'done', harvested_at: harvestedAt(), imported: 3 }
        }
      })
      .mockResolvedValue({ data: { status: 'running', progress: { rows: 1 } } });
    api.harvestShops.mockResolvedValue({ data: { status: 'running' } });
    renderPage();
    await screen.findByText('Snape grass');
    const chip = screen.getByText('2 profitable shop deals').closest('.page-meta').querySelector('.rs-data-status');
    expect(chip).toHaveTextContent(/^Shop pricesRefresh failed · /);
    expect(chip).toHaveClass('rs-data-status', 'rs-data-status--warning');

    // The error says what failed and offers the Retry, which is the one way
    // to harvest: the header offers no second one while it stands.
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Shop price harvest failed — try again in a moment.');
    expect(screen.queryByRole('button', { name: 'Harvest shop prices' })).toBeNull();
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(api.harvestShops).toHaveBeenCalledTimes(1);
    await screen.findByText(/Harvesting shop prices/);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('2 profitable shop deals').closest('.page-meta').querySelector('.rs-data-status')).toHaveTextContent(
      /^Shop pricesLive · updated \d{2}:\d{2}$/
    );
  });

  it('follows a running harvest with a status line, then reloads the list once and drops the line', async () => {
    vi.useFakeTimers();
    api.getShopsHarvestStatus
      .mockResolvedValueOnce({ data: { status: 'running', progress: { rows: 1 } } })
      .mockResolvedValue({
        data: {
          status: 'done',
          last_success: { status: 'done', harvested_at: harvestedAt(), imported: 5 }
        }
      });
    api.getShopDeals.mockResolvedValue({ data: { items: [], total: 0 } });
    const { container } = renderPage();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    // An already-running harvest is picked up on mount: one status line.
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    const line = screen.getByText(/Harvesting shop prices/);
    expect(line.closest('.rs-note')).not.toBeNull();
    expect(screen.getByText(/1 shop rows read/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeDisabled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    // The list was read again, once; the line and the running state are gone.
    expect(api.getShopDeals).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Harvesting shop prices/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeEnabled();
  });

  // The regression pin for #851: every status poll can fail (the backend
  // restarted, a network error) while the harvest reads as running. The poll
  // used to swallow each failure, so nothing ever set running false: the Note
  // stayed, Harvest stayed disabled and the list never refreshed. After a
  // small bound of consecutive failures the page must stop polling and treat
  // the status as unknown - not absent - and offer the action again.
  it('stops following a harvest whose status polls keep failing: unknown status, Harvest offered again', async () => {
    vi.useFakeTimers();
    api.getShopsHarvestStatus
      // A harvest is running, with the previous run's stamp beside it.
      .mockResolvedValueOnce({ data: { status: 'running', imported: 1, last_harvest: harvestedAt() } })
      .mockRejectedValue(new Error('Network Error'));
    const { container } = renderPage();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(screen.getByText(/Harvesting shop prices/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeDisabled();

    // One failed poll is not fatal: the harvest is still followed.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(api.getShopsHarvestStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Harvesting shop prices/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeDisabled();

    // The bound: polling stops, the Note goes and the action is offered again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000 * 2);
    });
    expect(screen.queryByText(/Harvesting shop prices/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeEnabled();
    const chip = container.querySelector('.page-meta .rs-data-status');
    expect(chip).toHaveAttribute('data-state', 'unavailable');
    expect(chip).toHaveTextContent(/^Shop pricesStatus unavailable$/);

    // Nothing keeps polling in the background.
    const calls = api.getShopsHarvestStatus.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000 * 5);
    });
    expect(api.getShopsHarvestStatus).toHaveBeenCalledTimes(calls);
  });

  // The bound counts consecutive failures only: a success between them
  // resets it. And the action offered after giving up is the Retry - its
  // status read clears the unavailable state when it answers.
  it('a success between failed polls resets the bound, and the action resumes following', async () => {
    vi.useFakeTimers();
    api.getShopsHarvestStatus
      .mockResolvedValueOnce({ data: { status: 'running', imported: 1, last_harvest: harvestedAt() } })
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({ data: { status: 'running', imported: 2, last_harvest: harvestedAt() } })
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({ data: { status: 'running', imported: 3, last_harvest: harvestedAt() } });
    api.harvestShops.mockResolvedValue({ data: { status: 'running' } });
    const { container } = renderPage();
    const chip = () => container.querySelector('.page-meta .rs-data-status');

    // Two failures, a success, two more: still following - the total is four
    // but never three in a row.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000 * 5);
    });
    expect(screen.getByText(/Harvesting shop prices/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Harvest shop prices' })).toBeDisabled();
    expect(chip()).toHaveAttribute('data-state', 'live');

    // The third consecutive failure trips the bound: unknown status, the
    // action offered again as the way on.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByText(/Harvesting shop prices/)).not.toBeInTheDocument();
    expect(chip()).toHaveAttribute('data-state', 'unavailable');
    const action = screen.getByRole('button', { name: 'Harvest shop prices' });
    expect(action).toBeEnabled();

    // The action posts again and reads the status afresh; that answer clears
    // the unavailable state and the harvest is followed again.
    await act(async () => {
      fireEvent.click(action);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.harvestShops).toHaveBeenCalledTimes(1);
    expect(chip()).toHaveAttribute('data-state', 'live');
    expect(screen.getByText(/Harvesting shop prices/)).toBeInTheDocument();
  });

  it('lists the deal with every figure in the shared faces', async () => {
    const { container } = renderPage();
    await screen.findByText('Snape grass');
    const headers = [...container.querySelectorAll('thead th')].map((th) => th.textContent.replace(/[▼▲↕]/g, '').trim());
    expect(headers).toEqual([
      'Item',
      'Shop price (gp)',
      'GE price (gp)',
      'Profit per unit (gp)',
      'Margin',
      'Profit per stock (gp)',
      'Stock',
      'Shop',
      'Details'
    ]);
    const row = screen.getByText('Snape grass').closest('tr');
    expect(within(row).getByText('+322')).toHaveClass('rs-money', 'trend-positive');
    expect(within(row).getByText('+97.6%')).toHaveClass('rs-change', 'trend-positive');
    expect(within(row).getByText('+3.22k')).toHaveClass('rs-money', 'trend-positive');
    // The profit leads the table's emphasis and the card's figure.
    expect(within(row).getByText('+322').closest('td')).toHaveClass('data-table-emphasis');
  });

  it('draws the profit in the colour of a loss too', async () => {
    api.getShopDeals.mockResolvedValue({
      data: {
        items: [{ ...SNAPE, ge_price: 1, profit_per_unit: -1, margin_pct: -100, profit_per_stock: -10 }],
        total: 1
      }
    });
    renderPage();
    const row = (await screen.findByText('Snape grass')).closest('tr');
    expect(within(row).getByText('-1')).toHaveClass('rs-money', 'trend-negative');
    expect(within(row).getByText('-100.0%')).toHaveClass('rs-change', 'trend-negative');
  });

  it('filters on the shared toolbar: a panel of small shared controls', async () => {
    renderPage();
    await screen.findByText('Snape grass');
    const toolbar = screen.getByRole('region', { name: 'Filters' });
    expect(toolbar).toHaveClass('panel');
    expect(toolbar.querySelector('.ds-toolbar')).not.toBeNull();
    for (const label of ['Search items or shops', 'Min profit (gp)', 'Members']) {
      expect(screen.getByLabelText(label), label).toHaveClass('ds-sm');
    }
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('an empty screen with filters teaches the way out, and it is the one action', async () => {
    api.getShopDeals.mockResolvedValue({ data: { items: [], total: 0 } });
    renderPage();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Search items or shops' }), 'whip');
    const empty = (await screen.findByText('No shop deals match these filters')).closest('.empty-state');
    expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(1);
    expect(within(empty).getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();

    await userEvent.click(within(empty).getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Search items or shops' })).toHaveValue(''));
    await screen.findByText('No shop prices yet');
  });

  it('Clear filters in the toolbar empties every field and asks again', async () => {
    renderPage();
    await screen.findByText('Snape grass');
    await userEvent.type(screen.getByRole('textbox', { name: 'Search items or shops' }), 'nardah');
    await waitFor(() => expect(api.getShopDeals).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'nardah' })));
    await userEvent.selectOptions(screen.getByLabelText('Members'), 'f2p');
    await waitFor(() => expect(api.getShopDeals).toHaveBeenLastCalledWith(expect.objectContaining({ members: 'f2p' })));

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => {
      const params = api.getShopDeals.mock.calls[api.getShopDeals.mock.calls.length - 1][0];
      expect(params).not.toHaveProperty('search');
      expect(params).not.toHaveProperty('members');
    });
    expect(screen.getByRole('textbox', { name: 'Search items or shops' })).toHaveValue('');
    expect(screen.getByLabelText('Members')).toHaveValue('all');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull());
  });
});

// The page's half of the infinite-scroll contract (DataTable's own is pinned
// in its test): onEndReached fetches the next chunk at offset = items.length,
// appends it, holds to one fetch while a chunk loads and stops at total.
describe('Shop deals load more', () => {
  beforeEach(() => {
    // jsdom has no IntersectionObserver: stand the mock in, then fire the
    // sentinel the way a real scroll would deliver it.
    MockIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    api.getShopDeals.mockImplementation(({ offset } = {}) =>
      Promise.resolve({
        data: {
          items: offset === 0 ? [SNAPE, WHIP] : [DRAGON_SCIMITAR],
          total: 3
        }
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('appends the next chunk through one follow-up fetch at offset = items.length', async () => {
    renderPage();
    await screen.findByText('Snape grass');
    // The page hands DataTable a handler, so the sentinel under the first
    // chunk is observed.
    expect(MockIntersectionObserver.instances).toHaveLength(1);
    expect(screen.getByText('Showing 2 of 3 deals')).toBeInTheDocument();

    act(() => MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]));

    await screen.findByText('Dragon scimitar');
    expect(api.getShopDeals).toHaveBeenCalledTimes(2);
    expect(api.getShopDeals).toHaveBeenLastCalledWith({
      limit: 200,
      offset: 2,
      sort: 'profit_per_unit',
      direction: 'desc'
    });
    // Appended, never replacing the first chunk.
    expect(screen.getByText('Snape grass')).toBeInTheDocument();
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
    // The whole list is on screen: nothing left to load or announce.
    expect(screen.queryByText(/^Showing /)).not.toBeInTheDocument();
  });

  it('fetches one chunk at a time: sentinel hits while loadingMore load nothing', async () => {
    let releaseAppend = () => {};
    api.getShopDeals.mockImplementation(({ offset } = {}) => {
      if (offset === 0) {
        return Promise.resolve({ data: { items: [SNAPE, WHIP], total: 3 } });
      }
      // The append hangs until the test releases it.
      return new Promise((resolve) => {
        releaseAppend = () => resolve({ data: { items: [DRAGON_SCIMITAR], total: 3 } });
      });
    });
    renderPage();
    await screen.findByText('Snape grass');
    const observer = MockIntersectionObserver.instances[0];

    act(() => observer.callback([{ isIntersecting: true }]));
    // The append is in flight: its status shows and the fraction line stays.
    expect(screen.getByRole('status')).toHaveTextContent('Loading more');
    expect(screen.getByText('Showing 2 of 3 deals')).toBeInTheDocument();

    // The sentinel is still on screen while the chunk loads — a real scroll
    // keeps reporting it. The loadingMore guard must hold that to one fetch.
    act(() => observer.callback([{ isIntersecting: true }]));
    act(() => observer.callback([{ isIntersecting: true }]));

    releaseAppend();
    await screen.findByText('Dragon scimitar');
    expect(api.getShopDeals).toHaveBeenCalledTimes(2);
    expect(api.getShopDeals).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 2 }));
    expect(screen.queryByText(/^Showing /)).not.toBeInTheDocument();
  });

  it('gives the sentinel nothing to fire while the first chunk loads', async () => {
    let releaseFirst = () => {};
    api.getShopDeals.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseFirst = () => resolve({ data: { items: [SNAPE, WHIP], total: 3 } });
        })
    );
    renderPage();
    expect(screen.getByRole('status', { name: 'Loading shop deals' })).toBeInTheDocument();
    // While loading, DataTable renders the skeleton and no sentinel exists:
    // nothing can call onEndReached, so the loading guard is never needed.
    expect(MockIntersectionObserver.instances).toHaveLength(0);

    releaseFirst();
    await screen.findByText('Snape grass');
    // Rows in: the sentinel is observed and the load-more path is live.
    expect(MockIntersectionObserver.instances).toHaveLength(1);
    expect(api.getShopDeals).toHaveBeenCalledTimes(1);
  });

  it('loads nothing once every deal is on screen', async () => {
    renderPage();
    await screen.findByText('Snape grass');
    const observer = MockIntersectionObserver.instances[0];

    act(() => observer.callback([{ isIntersecting: true }]));
    await screen.findByText('Dragon scimitar');
    expect(api.getShopDeals).toHaveBeenCalledTimes(2);

    // All three deals are loaded: further sentinel hits fetch nothing.
    act(() => observer.callback([{ isIntersecting: true }]));
    act(() => observer.callback([{ isIntersecting: true }]));
    expect(api.getShopDeals).toHaveBeenCalledTimes(2);
  });

  // The regression pin for a failed next chunk (#698): the sentinel's request
  // for chunk 2 can fail like any other (a 502, a dropped connection). That is
  // the list's own failure — the rows, the count and the loaded count stay,
  // and the chunk gets its own Retry at its own offset — never the page's
  // error, which only a failed first chunk is.
  it('a failed first chunk is the page error; a failed later chunk keeps the rows and retries that chunk at its offset', async () => {
    const user = userEvent.setup();
    let releaseRetry;
    api.getShopDeals
      .mockRejectedValueOnce(new Error('Connection dropped'))
      .mockResolvedValueOnce({ data: { items: [SNAPE, WHIP], total: 3 } })
      // The sentinel's chunk: the connection drops.
      .mockRejectedValueOnce(new Error('Network Error'))
      // Its Retry hangs until the test releases it.
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseRetry = () => resolve({ data: { items: [DRAGON_SCIMITAR], total: 3 } });
          })
      );
    renderPage();

    // A failed first chunk is still the page's error, with its Retry.
    const pageError = await screen.findByRole('alert');
    expect(pageError).toHaveTextContent('Connection dropped');
    expect(screen.queryByRole('table')).toBeNull();
    await user.click(within(pageError).getByRole('button', { name: 'Retry' }));
    await screen.findByText('Snape grass');
    expect(api.getShopDeals).toHaveBeenCalledTimes(2);
    expect(api.getShopDeals).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }));
    expect(screen.getByText('Showing 2 of 3 deals')).toHaveClass('list-progress');

    // The sentinel asks for chunk 2, and that one request fails.
    act(() => MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]));
    const chunkError = await screen.findByRole('alert');
    expect(chunkError).toHaveTextContent('Network Error');
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    // The rows, the count and the loaded count stay: the table is still the
    // table.
    expect(screen.getByText('Snape grass')).toBeInTheDocument();
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
    expect(screen.getByText('3 profitable shop deals')).toHaveClass('deals-count');
    expect(screen.getByText('Showing 2 of 3 deals')).toHaveClass('list-progress');
    // The failure sits where the chunk would have landed — under the rows,
    // inside the table's own scroll frame — as the shared ErrorState with the
    // shared small Retry.
    expect(chunkError).toHaveClass('error-state');
    expect(chunkError.closest('.data-table-scroll')).not.toBeNull();
    expect(within(chunkError).getByRole('button', { name: 'Retry' })).toHaveClass('ds-btn', 'ds-btn--sm');

    // The sentinel is still in view and keeps reporting it: nothing is asked
    // again until Retry — no retry storm.
    const observer = MockIntersectionObserver.instances[0];
    act(() => observer.callback([{ isIntersecting: true }]));
    act(() => observer.callback([{ isIntersecting: true }]));
    expect(api.getShopDeals).toHaveBeenCalledTimes(3);

    // Retry asks for the same chunk, never from the first: the plate gives
    // way to the loading line and the rows stay while it is out.
    await user.click(within(chunkError).getByRole('button', { name: 'Retry' }));
    expect(api.getShopDeals).toHaveBeenCalledTimes(4);
    expect(api.getShopDeals).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 200, offset: 2, sort: 'profit_per_unit', direction: 'desc' })
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Loading more');
    expect(screen.getByText('Snape grass')).toBeInTheDocument();
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
    expect(screen.getByText('Showing 2 of 3 deals')).toHaveClass('list-progress');

    // A success appends its rows and clears the failure.
    releaseRetry();
    await screen.findByText('Dragon scimitar');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/^Showing /)).toBeNull(); // the whole list is on screen
  });
});
