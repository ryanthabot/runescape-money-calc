import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { checkShareCodeLength } from '../shareCodeLimits';
import '../../../shared/methodCodec.js';
const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Methods from '../pages/Methods';

// The route's decorated method shape (backend/src/routes/methods.js). One
// shaft at 33 gp makes one headless shaft sold at 60 gp: the sale pays 1 gp
// of tax (floor(60 × 2%)), 3,000 times an hour.
function method(overrides = {}) {
  return {
    id: 1,
    name: 'Headless shafts',
    source: 'seed',
    skill: 'Fletching',
    category: 'production',
    members: false,
    description: '',
    requirements: [],
    wiki_url: null,
    intensity: null,
    stated_profit: null,
    inputs: [{ id: 52, name: 'Shaft', quantity: 1, price: 33, total: 33, wiki_url: null }],
    outputs: [
      { id: 53, name: 'Headless shaft', quantity: 1, price: 60, total: 60, wiki_url: null, tax: 1, totalAfterTax: 59 }
    ],
    prices_known: true,
    profitPerIteration: 27,
    taxPerIteration: 1,
    profitPerIterationAfterTax: 26,
    profitPerHour: 81000,
    profitPerHourAfterTax: 78000,
    xpPerHour: 3000,
    base_xp: 1,
    iterations_per_hour: 3000,
    ...overrides
  };
}

const METHODS = [
  method({ id: 1, name: 'Headless shafts' }),
  method({ id: 2, name: 'Iron arrows', profitPerHour: -69000, profitPerHourAfterTax: -69000 }),
  method({ id: 3, name: 'Iron darts', source: 'wiki-recipe', wiki_url: 'https://runescape.wiki/w/Fletching' })
];

const page = (methods, total = methods.length) => ({ data: { methods, total, limit: 20, offset: 0 } });

// The harvest status as the route serves it (#885): the run's lifecycle at the
// top, the last success's figures under `last_success`, live counters under
// `progress` only while running.
const IDLE_HARVEST = { data: { status: 'idle', stage: 'complete', last_success: null } };

// The page reads the app layout (Ledger: the table arrangement, so a header
// click and a row's cells are there). Outside the shell it has no data status
// to compare its own figures with.
function renderMethods() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <Methods />
      </LayoutProvider>
    </MemoryRouter>
  );
}

const openButtons = () => screen.findAllByRole('button', { name: 'Open this method' });
const lastCall = (mock) => mock.mock.calls[mock.mock.calls.length - 1][0];
// A column's sort control: once a key sorts, it is both the header button
// and the chip above the table; either flips it the same way.
const sortControl = (label) => screen.getAllByRole('button', { name: label })[0];

describe('Methods page header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getMethodsHarvestStatus.mockResolvedValue(IDLE_HARVEST);
    api.getMethods.mockResolvedValue(page(METHODS));
  });

  it("is the direction's page header: the title, the wiki attribution line, a one-line subtitle, the harvest chip and the count", async () => {
    // The chip's state rides on the harvest-status fetch: hold its answer so
    // the wait below is what makes the test deterministic, not luck.
    let resolveStatus;
    api.getMethodsHarvestStatus.mockImplementation(
      () => new Promise((resolve) => { resolveStatus = resolve; })
    );
    renderMethods();
    const title = await screen.findByRole('heading', { level: 2, name: 'Methods' });
    const header = title.closest('.page-header');
    expect(within(header).getByText('Data from the RuneScape Wiki')).toHaveClass('wiki-attribution');
    expect(within(header).getByText("Every method's profit an hour after tax, beside the wiki's own figure.")).toHaveClass(
      'page-lede'
    );
    // The harvest's stamp ages the wiki methods, as the one chip. Its state
    // rides on the harvest-status fetch, so wait for that answer before
    // reading it: a bare read races the fetch under load.
    const chip = within(header).getByText('Wiki methods').closest('.rs-data-status');
    resolveStatus({ data: { status: 'done', last_success: { harvested_at: new Date().toISOString() } } });
    await waitFor(() => expect(chip).toHaveAttribute('data-state', 'live'));
    // The count says how wide the screen is.
    await openButtons();
    expect(within(header).getByText('3 methods')).toHaveAttribute('aria-live', 'polite');
  });

  it('carries the harvest chip as amber while the last attempt failed, with the red plate whose Retry harvests again', async () => {
    api.getMethodsHarvestStatus.mockResolvedValue({
      data: { status: 'error', last_success: { harvested_at: new Date().toISOString() } }
    });
    renderMethods();
    const plate = await screen.findByRole('alert');
    expect(plate).toHaveTextContent('Wiki method harvest failed — try again in a moment.');
    const chip = screen.getByText('Wiki methods').closest('.rs-data-status');
    expect(chip).toHaveAttribute('data-state', 'failed');
    // After a failed harvest the Retry is the one way: the header offers no second.
    const header = screen.getByRole('heading', { level: 2, name: 'Methods' }).closest('.page-header');
    expect(within(header).queryByRole('button', { name: 'Harvest from wiki' })).toBeNull();
    await openButtons();
    await userEvent.click(within(plate).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.harvestMethods).toHaveBeenCalledTimes(1));
  });

  it('offers the harvest once on a screen: in the header while there are methods, in the empty state when there are none', async () => {
    const { unmount } = renderMethods();
    await openButtons();
    expect(screen.getAllByRole('button', { name: 'Harvest from wiki' })).toHaveLength(1);
    unmount();

    api.getMethods.mockResolvedValue(page([], 0));
    renderMethods();
    await screen.findByText('No methods yet');
    expect(screen.getAllByRole('button', { name: 'Harvest from wiki' })).toHaveLength(1);
    // The compare region waits for something to open.
    expect(screen.queryByText('Nothing open yet')).toBeNull();
  });
});

describe('Methods compare panel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getMethodsHarvestStatus.mockResolvedValue(IDLE_HARVEST);
    api.getMethods.mockResolvedValue(page(METHODS));
  });

  it('opens methods as tabs, keeps one active, and pins to the foot of the window while any is open', async () => {
    const { container } = renderMethods();
    const buttons = await openButtons();
    expect(container.querySelector('.methods-compare.is-open')).toBeNull();
    expect(screen.getByText('Nothing open yet')).toBeInTheDocument();

    await userEvent.click(buttons[0]);
    await userEvent.click(buttons[1]);
    const region = container.querySelector('.methods-compare');
    expect(region).toHaveClass('is-open');
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getByRole('tab', { name: 'Iron arrows' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Headless shafts' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('2 open')).toHaveClass('rs-badge');
    // The active method's detail is under the tabs, named by its tab.
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAccessibleName('Iron arrows');
    expect(within(panel).getByRole('heading', { name: 'Iron arrows' })).toBeInTheDocument();
    expect(within(panel).queryByRole('heading', { name: 'Headless shafts' })).toBeNull();
    // The open row is the table's selected row.
    expect(screen.getByRole('row', { name: /Iron arrows/ })).toHaveAttribute('aria-current', 'true');
  });

  it('Close tab closes the active tab and hands the seat to its neighbour; the last one unpins the region', async () => {
    const { container } = renderMethods();
    const buttons = await openButtons();
    await userEvent.click(buttons[0]);
    await userEvent.click(buttons[1]);
    await userEvent.click(buttons[2]);

    await userEvent.click(screen.getByRole('button', { name: 'Close tab' }));
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.queryByRole('tab', { name: 'Iron darts' })).toBeNull();
    expect(screen.getByText('2 open')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close tab' }));
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'Headless shafts' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Close tab' }));
    expect(screen.queryByRole('tab')).toBeNull();
    expect(container.querySelector('.methods-compare')).not.toHaveClass('is-open');
    expect(screen.getByText('Nothing open yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close tab' })).toBeNull();
  });

  it("the arrow keys roam the tabs, and Escape inside the panel closes the active tab and moves the focus to the one that took its place", async () => {
    const user = userEvent.setup();
    renderMethods();
    const buttons = await openButtons();
    await user.click(buttons[0]);
    await user.click(buttons[1]);

    const [first, second] = screen.getAllByRole('tab');
    first.focus();
    await user.keyboard('{ArrowRight}');
    expect(second).toHaveAttribute('aria-selected', 'true');
    expect(second).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(first).toHaveFocus();

    // Escape with the focus outside the panel leaves the tabs alone.
    await user.click(document.body);
    await user.keyboard('{Escape}');
    expect(screen.getAllByRole('tab')).toHaveLength(2);

    // The share dialog takes Escape first, and the tabs stay.
    await user.click(screen.getByRole('button', { name: 'Share' }));
    await screen.findByRole('dialog', { name: 'Share "Headless shafts"' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getAllByRole('tab')).toHaveLength(2);

    // Escape inside the panel's content closes the active tab; the neighbour
    // takes the seat and the focus.
    screen.getByRole('button', { name: 'Duplicate to My Methods' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    const remaining = screen.getByRole('tab');
    expect(remaining).toHaveAttribute('aria-selected', 'true');
    expect(remaining).toHaveFocus();
  });

  it('caps the open tabs at eight, dropping the least recently activated', async () => {
    const many = Array.from({ length: 10 }, (_, index) =>
      method({ id: index + 1, name: `Method ${index + 1}` })
    );
    api.getMethods.mockResolvedValue(page(many));
    renderMethods();
    const buttons = await openButtons();
    for (const button of buttons) {
      await userEvent.click(button);
    }
    expect(screen.getAllByRole('tab')).toHaveLength(8);
    expect(screen.getByText('8 open')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Method 1' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Method 2' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Method 10' })).toHaveAttribute('aria-selected', 'true');
  });

  it('refreshes the open tabs in place when the list is read again, keeping the last copy of one no longer listed', async () => {
    const { container } = renderMethods();
    const buttons = await openButtons();
    await userEvent.click(buttons[0]);
    expect(screen.getByText('+78,000 gp')).toBeInTheDocument();

    // A new answer carries new prices for the open method.
    api.getMethods.mockResolvedValue(page([method({ id: 1, name: 'Headless shafts', profitPerHourAfterTax: 90000 })]));
    await userEvent.click(sortControl(/XP \/ hour/));
    await waitFor(() => expect(screen.getByText('+90,000 gp')).toBeInTheDocument());
    expect(api.getMethods).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'xp_hr', direction: 'desc' }));

    // The method drops off the page: its tab keeps what was last known.
    api.getMethods.mockResolvedValue(page([method({ id: 9, name: 'Another one' })]));
    await userEvent.click(sortControl(/XP \/ hour/));
    await screen.findByText('Another one');
    await userEvent.click(screen.getByRole('button', { name: 'Open this method' }));
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
    await userEvent.click(screen.getByRole('tab', { name: 'Headless shafts' }));
    const detail = container.querySelector('.method-detail');
    expect(within(detail).getByRole('heading', { name: 'Headless shafts' })).toBeInTheDocument();
    expect(within(detail).getByText('+90,000 gp')).toBeInTheDocument();
  });
});

describe('Methods share link', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getMethodsHarvestStatus.mockResolvedValue(IDLE_HARVEST);
    api.getMethods.mockResolvedValue(page(METHODS));
  });

  it('a method whose text carries control characters shares a link the import admits', async () => {
    // #1160: a description with a pasted control character used to encode
    // into a link the app's own import refuses with "Share code is too long".
    // The builder strips them from the payload before encoding.
    api.getMethods.mockResolvedValue(
      page([method({ id: 4, name: 'Noisy', description: 'Step one' + String.fromCharCode(1) + 'step two' })])
    );
    renderMethods();
    await userEvent.click((await openButtons())[0]);
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));

    const share = await screen.findByRole('dialog', { name: 'Share "Noisy"' });
    const url = within(share).getByLabelText('Share link').value;
    expect(() => checkShareCodeLength(url)).not.toThrow();
    expect(MethodCodec.decodeMethod(url).description).toBe('Step onestep two');
  });
});

describe('Methods list: the shared table over the route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getMethodsHarvestStatus.mockResolvedValue(IDLE_HARVEST);
    api.getMethods.mockResolvedValue(page(METHODS));
  });

  it('opens on the route ranking and sorts by one key at a time, as the route does', async () => {
    renderMethods();
    await openButtons();
    expect(api.getMethods).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: 'profit_hr', direction: 'desc', limit: 20, offset: 0 })
    );
    expect(screen.getByText('Click a column to sort — click again to reverse')).toBeInTheDocument();

    await userEvent.click(sortControl(/XP \/ hour/));
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ sort: 'xp_hr', direction: 'desc' }));
    await userEvent.click(sortControl(/XP \/ hour/));
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ sort: 'xp_hr', direction: 'asc' }));
    // A third click drops the key: the route's own ranking again.
    await userEvent.click(sortControl(/XP \/ hour/));
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ sort: 'profit_hr', direction: 'desc' }));
    // Another header replaces the key rather than joining a stack.
    await userEvent.click(sortControl(/^Method/));
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ sort: 'name', direction: 'desc' }));
    expect(screen.getByRole('columnheader', { name: /^Method/ })).toHaveAttribute('aria-sort', 'descending');
  });

  it('sends the filters as the route spells them, every change landing on the first page', async () => {
    api.getMethods.mockResolvedValue(page(METHODS, 45));
    renderMethods();
    await openButtons();
    expect(screen.getByText('Showing 1–20 of 45 methods')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ offset: 20 }));
    expect(await screen.findByText('Showing 21–40 of 45 methods')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Skill'), 'Fletching');
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ skill: 'Fletching', offset: 0 }));
    await userEvent.selectOptions(screen.getByLabelText('Skill'), 'category:gathering');
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ category: 'gathering' }));
    expect(lastCall(api.getMethods).skill).toBeUndefined();
    await userEvent.selectOptions(screen.getByLabelText('Source'), 'wiki');
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ origin: 'wiki' }));
    await userEvent.selectOptions(screen.getByLabelText('Members'), 'f2p');
    expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ members: 'f2p' }));

    await userEvent.type(screen.getByLabelText('Search methods'), 'arrow');
    expect(lastCall(api.getMethods).search).toBeUndefined();
    await waitFor(() => expect(lastCall(api.getMethods)).toEqual(expect.objectContaining({ search: 'arrow', offset: 0 })));
    expect(screen.getByText('45 methods match the current filters')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(lastCall(api.getMethods)).toEqual(
      expect.objectContaining({ sort: 'profit_hr', direction: 'desc', offset: 0 })
    );
    expect(lastCall(api.getMethods).search).toBeUndefined();
    expect(lastCall(api.getMethods).skill).toBeUndefined();
  });

  it('an empty screen with filters teaches Clear filters; a failed read is the red plate with Retry, never "no methods"', async () => {
    renderMethods();
    await openButtons();
    // A filter that hides everything: the empty state carries Clear filters.
    api.getMethods.mockResolvedValue(page([], 0));
    await userEvent.selectOptions(screen.getByLabelText('Skill'), 'Herblore');
    expect(await screen.findByText('No methods match these filters')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('No methods yet')).toBeInTheDocument();

    // A failed read is the red plate with Retry, never "no methods".
    api.getMethods.mockRejectedValue({ response: { status: 502, data: { error: { message: 'The wiki did not answer' } } } });
    await userEvent.selectOptions(screen.getByLabelText('Skill'), 'Herblore');
    const plate = await screen.findByRole('alert');
    expect(plate).toHaveTextContent('The wiki did not answer');
    expect(screen.queryByText('No methods match these filters')).toBeNull();
    expect(screen.queryByText('Nothing open yet')).toBeNull();
    api.getMethods.mockResolvedValue(page(METHODS));
    await userEvent.click(within(plate).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await openButtons();
  });

  it('follows a running harvest, and reloads the list once when it ends', async () => {
    vi.useFakeTimers();
    try {
      api.getMethodsHarvestStatus.mockResolvedValue({
        data: { status: 'running', stage: 'recipes', progress: { imported_recipes: 12 } }
      });
      renderMethods();
      await act(async () => {});
      // A harvest already running is followed, never started.
      expect(api.harvestMethods).not.toHaveBeenCalled();
      expect(screen.getByRole('status')).toHaveTextContent('Harvesting wiki methods');
      expect(screen.getByRole('status')).toHaveTextContent('wiki recipes (12 imported)');

      api.getMethodsHarvestStatus.mockResolvedValue({
        data: { status: 'done', stage: 'complete', last_success: { harvested_at: '2026-12-18T10:00:00Z' } }
      });
      const before = api.getMethods.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      await act(async () => {});
      expect(api.getMethods.mock.calls.length).toBe(before + 1);
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
