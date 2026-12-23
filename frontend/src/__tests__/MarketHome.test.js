import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Search from '../pages/Search';
import { MockIntersectionObserver } from '../test/intersectionObserverMock';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';

const ITEM = { id: 4151, name: 'Abyssal whip', description: '', members: true, icon: null, wiki_url: WIKI_URL, current: { price: 1600000 }, highAlch: 72000, buyLimit: 4 };

// What GET /api/market/tables answers: Jagex's categories, then the curated
// tables. A category with no members yet is one the walk has not reached.
const TABLES = {
  tables: [
    { id: 1, name: 'Ammo', item_count: 3 },
    { id: 2, name: 'Arrows', item_count: 0 },
    { id: 'rares', name: 'Rares', item_count: 8 },
    { id: 'dyes', name: 'Dyes', item_count: 6 },
    { id: 'boss:nex', name: 'Nex', item_count: 40 }
  ],
  harvest: { status: 'idle', failed_at: null, last_success: null }
};

const RARES = [
  { item_id: 1038, name: 'Red partyhat', icon: null, wiki_url: WIKI_URL, members: true, price: 2000000000, prices_known: true },
  { item_id: 1040, name: 'Yellow partyhat', icon: null, wiki_url: WIKI_URL, members: true, price: null, prices_known: false }
];

function tableAnswer(name, items, { total, kind = 'rares', id = 'rares' } = {}) {
  return {
    data: {
      table: { id, name, kind },
      category: { id, name },
      total: total ?? items.length,
      limit: 200,
      offset: 0,
      price_meta: { kind: 'guide price (daily)', fetched_at: '2026-12-20T11:00:00Z', age_seconds: 3600 },
      items
    }
  };
}

function renderAt(path = '/search') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Search />
    </MemoryRouter>
  );
}

const chip = (name) => screen.getByRole('button', { name: new RegExp(name) });

describe('the market home (/search)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApiErrorMessage.mockImplementation(
      (err, fallback) => err?.response?.data?.error?.message || err?.message || fallback
    );
    api.searchItems.mockResolvedValue({ data: { items: [ITEM] } });
    api.getSearchItem.mockResolvedValue({ data: ITEM });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // Flush the promise chains (the mount reads, a poll tick's read) under fake timers.
  async function flush() {
    await act(async () => {});
  }

  it('before any search it teaches the search and asks for no item; the tables are read once', async () => {
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    renderAt();
    expect(screen.getByRole('heading', { level: 2, name: 'Search' })).toBeInTheDocument();
    expect(screen.getByText('Search the Grand Exchange')).toBeInTheDocument();
    expect(screen.getAllByText('Data from the RuneScape Wiki').length).toBeGreaterThan(0);
    expect(api.searchItems).not.toHaveBeenCalled();
    await waitFor(() => expect(api.getMarketTables).toHaveBeenCalledTimes(1));
  });

  it('the results are the shared table: the guide price leads a card, unknowns are dashes, and a row opens its item', async () => {
    const user = userEvent.setup();
    api.searchItems.mockResolvedValue({ data: { items: [ITEM, { ...ITEM, id: 53, name: 'Headless shaft', current: { price: 0 }, highAlch: 0, buyLimit: null, members: false }] } });
    renderAt();
    await user.type(screen.getByLabelText('Search items'), 'arrow');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('list', { name: 'Search results' })).toBeInTheDocument();
    expect(api.searchItems).toHaveBeenCalledWith('arrow');

    const whip = screen.getByText('Abyssal whip').closest('article');
    expect(within(whip).getByText('Guide price (gp)')).toBeInTheDocument();
    expect(within(whip).getByText('1.6m')).toBeInTheDocument();
    const shaft = screen.getByText('Headless shaft').closest('article');
    // The catalogue's 0 is an unknown price, and so are a missing limit and
    // no alch value.
    expect(within(shaft).getAllByText('—')).toHaveLength(3);
    expect(within(shaft).queryByText('0')).not.toBeInTheDocument();

    await user.click(within(whip).getByRole('button', { name: 'Open this item' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Abyssal whip' })).toBeInTheDocument();
  });

  it('the curated tables are chips, the first with members is open, and the categories are one select', async () => {
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();

    expect(await screen.findByRole('table', { name: 'Rares price table' })).toBeInTheDocument();
    expect(chip('Rares')).toHaveAttribute('aria-pressed', 'true');
    expect(chip('Rares')).toHaveTextContent('Rares 8');
    expect(chip('Dyes')).toHaveAttribute('aria-pressed', 'false');
    expect(chip('Nex')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Rares and dyes')).toBeInTheDocument();
    expect(screen.getByText('Boss drops')).toBeInTheDocument();
    expect(screen.queryByText('Collections')).not.toBeInTheDocument();
    expect(api.getMarketTable).toHaveBeenCalledWith('rares', 0);

    // A category the walk has not reached is not offered; one it has is.
    const select = screen.getByRole('combobox', { name: "Jagex's category" });
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Pick a category',
      'Ammo (3)'
    ]);

    // The table says what its prices are, how old they are, and how many rows it holds.
    const region = screen.getByRole('region', { name: 'Rares' });
    expect(within(region).getByText('guide price (daily)')).toHaveClass('rs-badge');
    expect(within(region).getByText('2 items')).toBeInTheDocument();
    // A member the catalogue cannot price is listed as unknown, never as 0.
    const yellow = screen.getByText('Yellow partyhat').closest('tr');
    expect(within(yellow).getByText('—')).toBeInTheDocument();
    expect(within(screen.getByText('Red partyhat').closest('tr')).getByText('2b')).toBeInTheDocument();
  });

  // The route answers the table's price meta under `price_meta` — each member
  // row's price is a bare number, so `price` one level up would name two
  // things (backend/src/routes/market.js). A real-shaped answer must give the
  // region its kind badge and its age chip (#965): the vision carries the age
  // of every price.
  it('the table says what its prices are and how old they are, from the answer price_meta', async () => {
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue({
      data: {
        table: { id: 'rares', name: 'Rares', kind: 'rares' },
        category: { id: 'rares', name: 'Rares' },
        total: RARES.length,
        limit: 200,
        offset: 0,
        price_meta: { kind: 'guide price (daily)', fetched_at: new Date().toISOString(), age_seconds: 30 },
        items: RARES
      }
    });
    renderAt();

    await screen.findByRole('table', { name: 'Rares price table' });
    const region = screen.getByRole('region', { name: 'Rares' });
    expect(within(region).getByText('guide price (daily)')).toHaveClass('rs-badge');
    const ageChip = within(region).getByText(/Live · updated/).closest('.rs-data-status');
    expect(ageChip).toHaveAttribute('data-state', 'live');
  });

  // An answer without the meta (an older backend) fabricates neither: no
  // badge, and the chip reads No data yet rather than an invented age.
  it('a table answer without price_meta shows neither a kind badge nor an age', async () => {
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue({
      data: {
        table: { id: 'rares', name: 'Rares', kind: 'rares' },
        category: { id: 'rares', name: 'Rares' },
        total: RARES.length,
        limit: 200,
        offset: 0,
        items: RARES
      }
    });
    renderAt();

    await screen.findByRole('table', { name: 'Rares price table' });
    const region = screen.getByRole('region', { name: 'Rares' });
    expect(within(region).queryByText('guide price (daily)')).not.toBeInTheDocument();
    expect(within(region).queryByText(/Live · updated/)).not.toBeInTheDocument();
    expect(within(region).getByText('No data yet').closest('.rs-data-status')).toHaveAttribute(
      'data-state',
      'none'
    );
  });

  it('a chip opens its table and becomes the pressed one; a category is asked for by its id', async () => {
    const user = userEvent.setup();
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockImplementation((id) => Promise.resolve(tableAnswer(id === 'dyes' ? 'Dyes' : id === 1 ? 'Ammo' : 'Rares', RARES, { id })));
    renderAt();
    await screen.findByRole('table', { name: 'Rares price table' });

    await user.click(chip('Dyes'));
    expect(await screen.findByRole('table', { name: 'Dyes price table' })).toBeInTheDocument();
    expect(api.getMarketTable).toHaveBeenCalledWith('dyes', 0);
    expect(chip('Dyes')).toHaveAttribute('aria-pressed', 'true');
    expect(chip('Rares')).toHaveAttribute('aria-pressed', 'false');

    await user.selectOptions(screen.getByRole('combobox', { name: "Jagex's category" }), '1');
    expect(await screen.findByRole('table', { name: 'Ammo price table' })).toBeInTheDocument();
    expect(api.getMarketTable).toHaveBeenCalledWith(1, 0);
    expect(chip('Dyes')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('combobox', { name: "Jagex's category" })).toHaveValue('1');

    // A boss's table is asked for by the id the route spells it with.
    await user.click(chip('Nex'));
    await waitFor(() => expect(api.getMarketTable).toHaveBeenCalledWith('boss:nex', 0));
  });

  it('a price table is the table, whatever arrangement the layout gives the results beside it', async () => {
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    await screen.findByRole('table', { name: 'Rares price table' });
    // Outside the shell the layout is Cards, where the results are a card
    // grid with the Table | Cards switch; the reference table offers none.
    const region = screen.getByRole('region', { name: 'Rares' });
    expect(within(region).queryByRole('radio', { name: 'Cards' })).not.toBeInTheDocument();
    expect(within(region).getAllByRole('row')).toHaveLength(3);
  });

  it('a price table row opens the item page, which reads the item in full', async () => {
    const user = userEvent.setup();
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue(
      tableAnswer('Rares', [{ item_id: 4151, name: 'Abyssal whip', icon: null, wiki_url: WIKI_URL, members: true, price: 5, prices_known: true }])
    );
    renderAt();
    await screen.findByRole('table', { name: 'Rares price table' });

    await user.click(screen.getByRole('button', { name: 'Open this item' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Abyssal whip' })).toBeInTheDocument();
    // A table row carries only a name and a price: the item is read in full,
    // and its facts are on the page.
    expect(api.getSearchItem).toHaveBeenCalledWith(4151);
    expect(screen.getAllByText('72k gp').length).toBeGreaterThan(0);
  });

  // The drop harvest stores NULL item_id for names the catalogue cannot
  // resolve, and the collection's unjoined artefacts join the same way: the
  // row still lists (its name, unpriced), but nothing can open it — so it
  // must not look, announce or stop the keyboard as openable (#897).
  it('a price table row without an item id is listed but not offered as openable', async () => {
    const user = userEvent.setup();
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockImplementation(() =>
      Promise.resolve(
        tableAnswer(
          'Nex',
          [
            { item_id: 20138, name: 'Ancient ceremonial helm', icon: null, wiki_url: WIKI_URL, members: true, price: 1200, prices_known: true },
            { item_id: null, name: 'Ancient gem', icon: null, wiki_url: WIKI_URL, members: true, price: null, prices_known: false }
          ],
          { id: 'boss:nex', kind: 'boss' }
        )
      )
    );
    renderAt();
    await user.click(await screen.findByRole('button', { name: /Nex/ }));
    await screen.findByRole('table', { name: 'Nex price table' });

    // The resolvable row keeps its way in.
    const openable = screen.getByText('Ancient ceremonial helm').closest('tr');
    expect(openable).toHaveClass('is-clickable');
    expect(within(openable).getByRole('button', { name: 'Open this item' })).toBeInTheDocument();

    // The unresolved row is offered as nothing: not clickable, no action
    // button, and clicking it leaves the table on screen.
    const unresolved = screen.getByText('Ancient gem').closest('tr');
    expect(unresolved).not.toHaveClass('is-clickable');
    expect(within(unresolved).queryByRole('button', { name: 'Open this item' })).not.toBeInTheDocument();
    await user.click(unresolved);
    expect(screen.getByRole('table', { name: 'Nex price table' })).toBeInTheDocument();
  });

  it('a collection table states each artefact’s chronotes', async () => {
    api.getMarketTables.mockResolvedValue({
      data: {
        tables: [{ id: 'collection:senntisten', name: 'Senntisten', item_count: 1 }],
        harvest: { status: 'idle', failed_at: null, last_success: null }
      }
    });
    api.getMarketTable.mockResolvedValue(
      tableAnswer('Senntisten', [{ item_id: 49530, name: 'Tetracompass piece', wiki_url: WIKI_URL, members: true, price: null, prices_known: false, chronotes: 920 }], { id: 'collection:senntisten', kind: 'collection' })
    );
    renderAt();
    expect(await screen.findByRole('columnheader', { name: 'Chronotes' })).toBeInTheDocument();
    expect(screen.getByText('920')).toBeInTheDocument();
    expect(screen.getByText('Collections')).toBeInTheDocument();
    expect(api.getMarketTable).toHaveBeenCalledWith('collection:senntisten', 0);
  });

  it('a failed tables read is the error state with a Retry that asks again', async () => {
    api.getMarketTables.mockRejectedValueOnce({ response: { data: { error: { message: 'The catalogue could not be read.' } } } });
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('The catalogue could not be read.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: "Jagex's category" })).not.toBeInTheDocument();

    fireEvent.click(retry);
    expect(await screen.findByRole('table', { name: 'Rares price table' })).toBeInTheDocument();
    expect(api.getMarketTables).toHaveBeenCalledTimes(2);
  });

  it('an empty table teaches, and a table-less home says so', async () => {
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', []));
    const first = renderAt();
    expect(await screen.findByText('Nothing in Rares yet')).toBeInTheDocument();
    expect(screen.getByText(/Tables fill in from the app's wiki harvests/)).toBeInTheDocument();
    first.unmount();

    // With no table to open, none is asked for.
    api.getMarketTable.mockClear();
    api.getMarketTables.mockResolvedValue({ data: { tables: [], harvest: { status: 'idle', failed_at: null, last_success: null } } });
    renderAt();
    expect(await screen.findByText('No price tables yet')).toBeInTheDocument();
    expect(api.getMarketTable).not.toHaveBeenCalled();
  });

  it('says when the catalogue walk is running, and teaches it while no category is filled in', async () => {
    api.getMarketTables.mockResolvedValue({
      data: {
        tables: [{ id: 'rares', name: 'Rares', item_count: 8 }],
        harvest: { status: 'running', failed_at: null, last_success: null }
      }
    });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    const first = renderAt();
    const walking = await screen.findByText(/Walking Jagex's Grand Exchange catalogue/);
    expect(walking.closest('.rs-note')).toHaveAttribute('role', 'status');
    first.unmount();

    api.getMarketTables.mockResolvedValue({
      data: {
        tables: [{ id: 'rares', name: 'Rares', item_count: 8 }],
        harvest: {
          status: 'done',
          failed_at: null,
          last_success: { status: 'done', harvested_at: '2026-12-20T11:00:00Z', items: 8 }
        }
      }
    });
    renderAt();
    expect(await screen.findByText(/category tables fill in while the app is open/)).toBeInTheDocument();
    expect(screen.queryByText(/Walking Jagex's Grand Exchange catalogue/)).not.toBeInTheDocument();
  });

  // The walking note promises the category tables "fill in as it goes", but
  // the list was read once on mount: a walk that fills a category in after
  // that read left the home unchanged — no chip, no count, no select option —
  // until the player left the page and came back (#899).
  it('while the catalogue walk runs the list is read again, so a category the walk has filled in appears without leaving the page', async () => {
    vi.useFakeTimers();
    // The first read: the walk is running and no category holds members yet.
    // Every later read: the walk has filled Ammo in, and is still going.
    api.getMarketTables
      .mockResolvedValueOnce({
        data: {
          tables: [{ id: 'rares', name: 'Rares', item_count: 8 }],
          harvest: { status: 'running', failed_at: null, last_success: null }
        }
      })
      .mockResolvedValue({
        data: {
          tables: [
            { id: 1, name: 'Ammo', item_count: 3 },
            { id: 'rares', name: 'Rares', item_count: 8 }
          ],
          harvest: { status: 'running', failed_at: null, last_success: null }
        }
      });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    await flush();

    expect(screen.getByText(/Walking Jagex's Grand Exchange catalogue/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: "Jagex's category" })).not.toBeInTheDocument();

    // The walk goes on; the home follows it while the player watches.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(api.getMarketTables).toHaveBeenCalledTimes(2);
    const select = screen.getByRole('combobox', { name: "Jagex's category" });
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Pick a category',
      'Ammo (3)'
    ]);
    // The open table keeps its rows: the poll re-reads the list, not the
    // table under it, so it never flashes back to loading.
    expect(api.getMarketTable).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('table', { name: 'Rares price table' })).toBeInTheDocument();
  });

  it('when the walk ends the poll stops itself and the walking note drops, the filled-in list staying on screen', async () => {
    vi.useFakeTimers();
    // The first read: the walk is running, no category yet. The poll's first
    // tick: the walk has ended and Ammo has filled in.
    api.getMarketTables
      .mockResolvedValueOnce({
        data: {
          tables: [{ id: 'rares', name: 'Rares', item_count: 8 }],
          harvest: { status: 'running', failed_at: null, last_success: null }
        }
      })
      .mockResolvedValue({
        data: {
          tables: [
            { id: 1, name: 'Ammo', item_count: 3 },
            { id: 'rares', name: 'Rares', item_count: 8 }
          ],
          harvest: {
            status: 'done',
            failed_at: null,
            last_success: { status: 'done', harvested_at: '2026-12-21T09:00:00Z', items: 9 }
          }
        }
      });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000); // first poll tick, walk done
    });

    expect(api.getMarketTables).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Walking Jagex's Grand Exchange catalogue/)).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: "Jagex's category" })).toBeInTheDocument();

    // The walk is over: no further reads, no loop.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(api.getMarketTables).toHaveBeenCalledTimes(2);
  });

  it('with the walk idle the list is read once and no poll loops', async () => {
    vi.useFakeTimers();
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    await flush();
    expect(api.getMarketTables).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(api.getMarketTables).toHaveBeenCalledTimes(1); // the mount read only
  });

  it('a failed poll read keeps the list on screen, and the next tick recovers', async () => {
    vi.useFakeTimers();
    api.getMarketTables
      .mockResolvedValueOnce({
        data: {
          tables: [{ id: 'rares', name: 'Rares', item_count: 8 }],
          harvest: { status: 'running', failed_at: null, last_success: null }
        }
      })
      // First tick fails; the second answers with Ammo filled in.
      .mockRejectedValueOnce({ response: { data: { error: { message: 'The catalogue could not be read.' } } } })
      .mockResolvedValue({
        data: {
          tables: [
            { id: 1, name: 'Ammo', item_count: 3 },
            { id: 'rares', name: 'Rares', item_count: 8 }
          ],
          harvest: { status: 'running', failed_at: null, last_success: null }
        }
      });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    await flush();
    expect(screen.getByText(/Walking Jagex's Grand Exchange catalogue/)).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000); // the failed tick
    });
    // The last good answer is still the home: the list stays, no error plate.
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.getByText(/Walking Jagex's Grand Exchange catalogue/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: "Jagex's category" })).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000); // the recovering tick
    });
    expect(api.getMarketTables).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('combobox', { name: "Jagex's category" })).toBeInTheDocument();
    expect(screen.getByText(/Walking Jagex's Grand Exchange catalogue/)).toBeInTheDocument();
  });

  it('a failed first read is the error plate with a Retry that asks for the table again', async () => {
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockRejectedValueOnce({ response: { data: { error: { message: 'The table could not be read.' } } } });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('The table could not be read.')).toBeInTheDocument();

    fireEvent.click(retry);
    expect(await screen.findByRole('table', { name: 'Rares price table' })).toBeInTheDocument();
    expect(api.getMarketTable).toHaveBeenNthCalledWith(2, 'rares', 0);
  });

  it('a long table asks for its next chunk when its end is reached, and joins it to the rows on screen', async () => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const chunk = Array.from({ length: 200 }, (_, index) => ({
      item_id: 1000 + index,
      name: `Artefact ${index}`,
      wiki_url: WIKI_URL,
      members: true,
      price: index + 1,
      prices_known: true
    }));
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockImplementation((id, offset) =>
      Promise.resolve(
        offset === 0
          ? tableAnswer('Rares', chunk, { total: 203 })
          : tableAnswer('Rares', [{ item_id: 5000, name: 'Last one', wiki_url: WIKI_URL, members: true, price: 1, prices_known: true }], { total: 203 })
      )
    );
    renderAt();
    await screen.findByRole('table', { name: 'Rares price table' });
    expect(screen.getByText('Showing 200 of 203 items')).toBeInTheDocument();

    act(() => MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]));
    await waitFor(() => expect(api.getMarketTable).toHaveBeenCalledWith('rares', 200));
    expect(await screen.findByText('Last one')).toBeInTheDocument();
    // The next chunk joins the rows on screen, and the count follows.
    expect(screen.getByText('Showing 201 of 203 items')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(202);
  });

  it('a failed later chunk keeps the loaded rows, the sort and the count, and its Retry asks for that chunk again', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    MockIntersectionObserver.instances.length = 0;
    const chunk = Array.from({ length: 200 }, (_, index) => ({
      item_id: 1000 + index,
      name: `Artefact ${index}`,
      wiki_url: WIKI_URL,
      members: true,
      price: index + 1,
      prices_known: true
    }));
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockImplementation((id, offset) =>
      offset === 0
        ? Promise.resolve(tableAnswer('Rares', chunk, { total: 400 }))
        : Promise.reject({ response: { data: { error: { message: 'The next chunk failed.' } } } })
    );
    renderAt();
    await screen.findByRole('table', { name: 'Rares price table' });
    expect(screen.getByText('Showing 200 of 400 items')).toBeInTheDocument();

    act(() => MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]));
    await waitFor(() => expect(api.getMarketTable).toHaveBeenCalledWith('rares', 200));

    // The failure belongs to the chunk, not the table: the 200 rows stay,
    // with the sort chips and the count over them, and the failure sits where
    // the chunk would have landed.
    expect(await screen.findByText('The next chunk failed.')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Rares price table' })).toBeInTheDocument();
    expect(screen.getByText('Artefact 0')).toBeInTheDocument();
    expect(screen.getByText('Sorted by')).toBeInTheDocument();
    expect(screen.getByText('Showing 200 of 400 items')).toBeInTheDocument();

    // Its Retry asks for the failed chunk again — never the top.
    api.getMarketTable.mockImplementation((id, offset) =>
      Promise.resolve(
        offset === 0
          ? tableAnswer('Rares', chunk, { total: 400 })
          : tableAnswer('Rares', [{ item_id: 5000, name: 'Last one', wiki_url: WIKI_URL, members: true, price: 1, prices_known: true }], { total: 400 })
      )
    );
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Last one')).toBeInTheDocument();
    // The third read is the failed chunk's offset, not the first.
    expect(api.getMarketTable).toHaveBeenNthCalledWith(3, 'rares', 200);
    expect(api.getMarketTable).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Showing 201 of 400 items')).toBeInTheDocument();
  });

  // The walk holds every row in memory and lands them in one transaction at
  // the end, so the walking note must promise the tables at the end, not
  // "as it goes" (#1027).
  it('the walking note says the tables appear when the walk finishes, not that they fill in as it goes', async () => {
    api.getMarketTables.mockResolvedValue({
      data: {
        tables: [{ id: 'rares', name: 'Rares', item_count: 8 }],
        harvest: { status: 'running', failed_at: null, last_success: null }
      }
    });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    const walking = await screen.findByText(/Walking Jagex's Grand Exchange catalogue/);
    expect(walking).toHaveTextContent('when the walk finishes');
    expect(walking).not.toHaveTextContent('as it goes');
  });

  // The same one-transaction landing leaves the open table stale: its rows
  // were read before the walk wrote them, and re-picking the same category is
  // a no-op (same id, same key). The walk's completion is part of the key, so
  // the table is read again when a walk lands (#1027).
  it('when the walk lands the open table is read again and shows its new rows', async () => {
    vi.useFakeTimers();
    api.getMarketTables
      .mockResolvedValueOnce({
        data: {
          tables: [{ id: 'rares', name: 'Rares', item_count: 8 }],
          harvest: { status: 'running', failed_at: null, last_success: null }
        }
      })
      .mockResolvedValue({
        data: {
          tables: [{ id: 'rares', name: 'Rares', item_count: 9 }],
          harvest: {
            status: 'done',
            failed_at: null,
            last_success: { status: 'done', harvested_at: '2026-12-21T09:00:00Z', items: 9 }
          }
        }
      });
    api.getMarketTable
      .mockResolvedValueOnce(tableAnswer('Rares', RARES))
      .mockResolvedValue(
        tableAnswer('Rares', [
          ...RARES,
          { item_id: 1042, name: 'Blue partyhat', icon: null, wiki_url: WIKI_URL, members: true, price: 500, prices_known: true }
        ])
      );
    renderAt();
    await flush();
    expect(screen.getByRole('table', { name: 'Rares price table' })).toBeInTheDocument();
    expect(api.getMarketTable).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Blue partyhat')).not.toBeInTheDocument();

    // The poll tick that sees the walk done brings its list: the open table
    // must follow it, not keep the rows read before the walk wrote them.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await flush();
    expect(api.getMarketTable).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Blue partyhat')).toBeInTheDocument();
  });

  // Picking the open table again is the refresh gesture: the key moves even
  // though the id does not, so the rows are read again (#1027).
  it('re-picking the open table reads its rows again', async () => {
    const user = userEvent.setup();
    api.getMarketTables.mockResolvedValue({ data: TABLES });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    renderAt();
    await screen.findByRole('table', { name: 'Rares price table' });
    expect(api.getMarketTable).toHaveBeenCalledTimes(1);

    await user.click(chip('Rares'));
    await waitFor(() => expect(api.getMarketTable).toHaveBeenCalledTimes(2));
    expect(api.getMarketTable).toHaveBeenLastCalledWith('rares', 0);
  });

  // The poll is an interval: unmounting must tear it down, or every visit
  // leaves one running for the life of the app (#1027).
  it('unmounting the home stops the poll', async () => {
    vi.useFakeTimers();
    api.getMarketTables.mockResolvedValue({
      data: {
        tables: [{ id: 'rares', name: 'Rares', item_count: 8 }],
        harvest: { status: 'running', failed_at: null, last_success: null }
      }
    });
    api.getMarketTable.mockResolvedValue(tableAnswer('Rares', RARES));
    const view = renderAt();
    await flush();
    expect(api.getMarketTables).toHaveBeenCalledTimes(1);

    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(api.getMarketTables).toHaveBeenCalledTimes(1);
  });
});
