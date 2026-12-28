import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { MarketStatusProvider } from '../components/DataStatus';
import { formatTimestamp } from '../dateTime';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Alerts from '../pages/Alerts';

const WIKI = 'https://runescape.wiki/w/Abyssal%20whip';
const COINS_WIKI = 'https://runescape.wiki/w/Coins';
const DIAMOND_WIKI = 'https://runescape.wiki/w/Uncut_diamond';
const BONES_WIKI = 'https://runescape.wiki/w/Dragon_bones';
const SANTA_WIKI = 'https://runescape.wiki/w/Santa_hat';

// The picker's answer (GET /api/search): a catalogue item.
const WHIP = { id: 4151, name: 'Abyssal whip', icon: null, wiki_url: WIKI };

// The shell's status, for the chip that ages the page's guide prices.
const MINUTE = 60 * 1000;
const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const STATUS = Object.freeze({
  last_snapshot: new Date(NOW - 60 * MINUTE).toISOString(),
  last_live_prices: new Date(NOW - 5 * MINUTE).toISOString(),
  // The guide prices are the older figure: the chip has something to say.
  last_guide_prices: new Date(NOW - 70 * MINUTE).toISOString(),
  last_refresh_failed: false
});

// GET /api/price_alerts, newest first, exactly as the route answers it: the
// stored rule with the catalogue's name and wiki page beside it. One row per
// kind, so the wording test reads them all; the whip's has fired, and the
// rest wait in the active state.
const rowsNewestFirst = () => [
  {
    id: 21,
    item_id: 4151,
    item_name: 'Abyssal whip',
    wiki_url: WIKI,
    kind: 'above',
    threshold: 150000,
    direction: null,
    target_date: null,
    state: 'triggered',
    base_price: 152000,
    created_at: '2026-12-21 09:00:00',
    triggered_at: '2026-12-21T09:05:00.000Z',
    trigger_price: 160000
  },
  {
    id: 20,
    item_id: 995,
    item_name: 'Coins',
    wiki_url: COINS_WIKI,
    kind: 'below',
    threshold: 2,
    direction: null,
    target_date: null,
    state: 'active',
    base_price: 1,
    created_at: '2026-12-20 10:00:00',
    triggered_at: null,
    trigger_price: null
  },
  {
    id: 19,
    item_id: 1625,
    item_name: 'Uncut diamond',
    wiki_url: DIAMOND_WIKI,
    kind: 'percent_move',
    threshold: 5,
    direction: 'up',
    target_date: null,
    state: 'active',
    base_price: 200000,
    created_at: '2026-12-19 08:00:00',
    triggered_at: null,
    trigger_price: null
  },
  {
    id: 18,
    item_id: 10581,
    item_name: 'Dragon bones',
    wiki_url: BONES_WIKI,
    kind: 'stops_falling',
    threshold: 10,
    direction: null,
    target_date: null,
    state: 'active',
    base_price: 1200,
    created_at: '2026-12-18 07:00:00',
    triggered_at: null,
    trigger_price: null
  },
  {
    id: 17,
    item_id: 1050,
    item_name: 'Santa hat',
    wiki_url: SANTA_WIKI,
    kind: 'on_date',
    threshold: null,
    direction: null,
    target_date: '2027-01-15',
    state: 'active',
    base_price: 50000,
    created_at: '2026-12-17 06:00:00',
    triggered_at: null,
    trigger_price: null
  }
];

// The route as the app sees it: ?state= filters, everything else answers the
// whole list newest first.
const mockRoute = () =>
  api.getPriceAlerts.mockImplementation((params) => {
    const all = rowsNewestFirst();
    const alerts = params && params.state ? all.filter((row) => row.state === params.state) : all;
    return Promise.resolve({ data: { count: alerts.length, alerts } });
  });

// The page reads the app layout for the arrangement it opens on; outside the
// shell (a page rendered on its own) that is the default, Cards. With
// `status` it also has the shell's data status to age its guide prices by,
// as the Dashboard wraps every page.
function renderPage(ui = <Alerts />, { status = false } = {}) {
  const element = status ? <MarketStatusProvider>{ui}</MarketStatusProvider> : ui;
  return render(
    <MemoryRouter initialEntries={['/alerts']}>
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

// Opens the add dialog, searches, and picks the whip.
async function pickWhip(user) {
  await user.click(screen.getByRole('button', { name: 'Add alert' }));
  const dialog = await screen.findByRole('dialog', { name: 'Set an alert' });
  await user.type(within(dialog).getByLabelText('Search items'), 'whip');
  await user.click(within(dialog).getByRole('button', { name: 'Search' }));
  await within(dialog).findByRole('button', { name: 'Alert on this item' });
  await user.click(within(dialog).getByRole('button', { name: 'Alert on this item' }));
  return dialog;
}

const setKind = (user, dialog, value) =>
  user.selectOptions(within(dialog).getByLabelText('Kind of alert'), value);

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.getApiErrorMessage.mockImplementation(
    (err, fallback) => err?.response?.data?.error?.message || err?.message || fallback
  );
  mockRoute();
  api.searchItems.mockResolvedValue({ data: { items: [WHIP] } });
});

afterEach(() => {
  vi.useRealTimers();
});

// The Alerts page in the direction (docs/design/direction.md, section 6.23).
describe('alerts page: the list', () => {
  it('is the direction’s page header, with Add alert as its one primary action', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const header = screen.getByRole('banner');
    expect(within(header).getByRole('heading', { level: 2, name: 'Alerts' })).toBeInTheDocument();
    expect(
      within(header).getByText(
        'The price rules you have armed. Each is checked against the guide price after every market snapshot.'
      )
    ).toBeInTheDocument();
    expect(within(header).getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Add alert' })).toHaveClass('ds-btn--primary');
    expect(within(header).getAllByRole('button')).toHaveLength(1);
  });

  it('lists every kind in words with its threshold, newest first as the route answers them', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const table = screen.getByRole('table', { name: 'Price alerts' });
    const rows = rowsOf(table);
    // The route's own order (created_at DESC), kept: the page does not sort.
    expect(rows).toHaveLength(5);
    expect(rows[0].textContent).toContain('Abyssal whip');
    expect(rows[4].textContent).toContain('Santa hat');

    // The five kinds in words with their thresholds — a gp threshold through
    // Money, a percent its own figure, a day the stored one.
    expect(rows[0].textContent).toContain('Above 150k gp');
    expect(rows[0].textContent).toContain('fired at 160k gp');
    expect(rows[1].textContent).toContain('Below 2 gp');
    expect(rows[2].textContent).toContain('Moves 5% up');
    expect(rows[3].textContent).toContain('Stops falling 10%');
    expect(rows[4].textContent).toContain('On 2027-01-15');
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('a triggered alert shows its state badge, the price it crossed at and when', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const table = screen.getByRole('table', { name: 'Price alerts' });
    const whip = within(table).getByRole('row', { name: /Abyssal whip/ });
    // Triggered is a meaning: the success badge. Active is a fact: neutral.
    const badge = within(whip).getByText('Triggered');
    expect(badge).toHaveClass('rs-badge--success');
    expect(within(whip).queryByText('Active')).not.toBeInTheDocument();
    // The trigger price rides beside the threshold it crossed, and the Fired
    // column says when (the shared clock; the expectation is computed with it).
    expect(within(whip).getByText('160k gp')).toBeInTheDocument();
    expect(within(whip).getByText(formatTimestamp('2026-12-21T09:05:00.000Z'))).toBeInTheDocument();
    // A waiting alert says it has not fired: no trigger price beside its rule.
    const coins = within(table).getByRole('row', { name: /Coins/ });
    expect(within(coins).getByText('Not yet')).toBeInTheDocument();
    expect(within(coins).queryByText(/fired at/)).not.toBeInTheDocument();
  });

  it('the base price is the bare figure under its own header', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    expect(screen.getByRole('columnheader', { name: 'Base price (gp)' })).toBeInTheDocument();
    const whip = screen.getByRole('row', { name: /Abyssal whip/ });
    // The unit is in the header; the cell carries the full figure.
    expect(within(whip).getByText('152,000')).toBeInTheDocument();
    expect(within(whip).queryByText('152,000 gp')).not.toBeInTheDocument();
  });

  it('an alert armed on an item nothing prices has no base: the em dash, never a 0', async () => {
    api.getPriceAlerts.mockResolvedValue({
      data: {
        count: 1,
        alerts: [
          {
            ...rowsNewestFirst()[0],
            id: 22,
            base_price: null,
            state: 'active',
            triggered_at: null,
            trigger_price: null
          }
        ]
      }
    });
    renderTable();
    await screen.findByText('Abyssal whip');

    const whip = screen.getByRole('row', { name: /Abyssal whip/ });
    expect(within(whip).getByText('—')).toHaveClass('rs-figure--unknown');
    expect(within(whip).getByText('Not yet')).toBeInTheDocument();
    expect(within(whip).queryByText(/fired at/)).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(screen.queryByText('0 gp')).not.toBeInTheDocument();
  });

  it('the item’s name opens its item page, and the glyph beside it the wiki page through the shared guard', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');

    const whip = screen.getByRole('row', { name: /Abyssal whip/ });
    expect(within(whip).getByRole('link', { name: 'Abyssal whip' })).toHaveAttribute(
      'href',
      '/search?item=4151'
    );
    const wiki = within(whip).getByRole('link', { name: 'Abyssal whip on the RuneScape Wiki' });
    expect(wiki).toHaveAttribute('href', WIKI);
    expect(wiki).toHaveAttribute('target', '_blank');
    expect(within(whip).getAllByRole('link')).toHaveLength(2);
  });

  it('opens on the layout’s own arrangement, with the Table | Cards switch, and does not sort', async () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'cards');
    renderPage();
    await screen.findByText('Abyssal whip');
    expect(document.querySelectorAll('.alerts-page .data-table-card')).toHaveLength(5);

    await userEvent.click(screen.getByRole('radio', { name: 'Table' }));
    expect(screen.getByRole('table', { name: 'Price alerts' })).toBeInTheDocument();
    expect(screen.queryByText('Sort by')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Base price/ })).not.toBeInTheDocument();
  });

  it('counts the rows the filter shows in the table’s own summary', async () => {
    renderTable();
    await screen.findByText('Abyssal whip');
    expect(screen.getByText('5 alerts')).toBeInTheDocument();
  });
});

describe('alerts page: the state filter', () => {
  it('narrows the list through the route’s state param, and counts what it shows', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');
    // All asks for everything.
    expect(api.getPriceAlerts).toHaveBeenNthCalledWith(1, undefined);

    await user.click(screen.getByRole('button', { name: 'Triggered' }));
    await waitFor(() => expect(api.getPriceAlerts).toHaveBeenNthCalledWith(2, { state: 'triggered' }));
    await waitFor(() => expect(screen.getByText('1 alert')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Active' }));
    await waitFor(() => expect(api.getPriceAlerts).toHaveBeenNthCalledWith(3, { state: 'active' }));
    await waitFor(() => expect(screen.getByText('4 alerts')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(api.getPriceAlerts).toHaveBeenNthCalledWith(4, undefined));
    await waitFor(() => expect(screen.getByText('5 alerts')).toBeInTheDocument());
  });

  it('says what an empty filtered state means, and keeps Add alert in the header', async () => {
    const user = userEvent.setup();
    // The route param-aware: triggered answers nothing, everything else the
    // full list — so the empty filtered state can be reached with the chips
    // still on screen.
    api.getPriceAlerts.mockImplementation((params) => {
      if (params && params.state === 'triggered') {
        return Promise.resolve({ data: { count: 0, alerts: [] } });
      }
      return Promise.resolve({ data: { count: 5, alerts: rowsNewestFirst() } });
    });
    renderTable();
    await screen.findByText('Abyssal whip');

    await user.click(screen.getByRole('button', { name: 'Triggered' }));

    expect(await screen.findByText('Nothing has fired yet')).toBeInTheDocument();
    // The page is not empty — the filter is. The header's action stays; the
    // empty state offers no second.
    expect(screen.getByRole('button', { name: 'Add alert' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add alert' })).toHaveLength(1);
    expect(screen.getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
  });

  it('hides the filter while nothing is armed at all', async () => {
    api.getPriceAlerts.mockResolvedValue({ data: { count: 0, alerts: [] } });
    renderPage();

    expect(await screen.findByText('No alerts yet')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Filter by state' })).not.toBeInTheDocument();
    // With nothing armed the empty state carries Add alert; the header does
    // not offer a second.
    expect(screen.getAllByRole('button', { name: 'Add alert' })).toHaveLength(1);
    expect(within(screen.getByRole('banner')).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('alerts page: re-arming', () => {
  it('sends the row to the re-arm route, says so and reads the list again', async () => {
    const user = userEvent.setup();
    api.rearmPriceAlert.mockResolvedValue({ data: { message: 'Price alert re-armed' } });
    renderTable();
    await screen.findByText('Abyssal whip');

    await user.click(screen.getByRole('button', { name: 'Re-arm the alert for Abyssal whip' }));

    await waitFor(() => expect(api.rearmPriceAlert).toHaveBeenCalledWith(21));
    expect(screen.getByRole('status')).toHaveTextContent(
      "Alert re-armed — Abyssal whip watches from today's guide price."
    );
    await waitFor(() => expect(api.getPriceAlerts).toHaveBeenCalledTimes(2));
  });

  it('a failed re-arm is the red plate with Retry, and Retry asks again', async () => {
    const user = userEvent.setup();
    api.rearmPriceAlert.mockRejectedValueOnce(new Error('Re-arm unavailable'));
    renderTable();
    await screen.findByText('Abyssal whip');

    await user.click(screen.getByRole('button', { name: 'Re-arm the alert for Coins' }));

    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('Re-arm unavailable')).toBeInTheDocument();
    // The list is read again after a failure too.
    await waitFor(() => expect(api.getPriceAlerts).toHaveBeenCalledTimes(2));

    api.rearmPriceAlert.mockResolvedValue({ data: {} });
    await user.click(retry);

    await waitFor(() => expect(api.rearmPriceAlert).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('status')).toHaveTextContent(/watches from today's guide price/);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    );
  });
});

describe('alerts page: deleting', () => {
  it('asks first, and only then removes the row and reads the list again', async () => {
    const user = userEvent.setup();
    api.deletePriceAlert.mockResolvedValue({ data: { message: 'Price alert deleted', id: 21 } });
    // After the removal the list answers without the row.
    api.getPriceAlerts.mockResolvedValueOnce({ data: { count: 5, alerts: rowsNewestFirst() } });
    api.getPriceAlerts.mockResolvedValue({ data: { count: 4, alerts: rowsNewestFirst().slice(1) } });
    renderTable();
    await screen.findByText('Abyssal whip');

    await user.click(screen.getByRole('button', { name: 'Delete the alert for Abyssal whip' }));

    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/The alert for Abyssal whip leaves the list/)).toBeInTheDocument();
    expect(api.deletePriceAlert).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.deletePriceAlert).toHaveBeenCalledWith(21));
    expect(screen.getByRole('status')).toHaveTextContent('Deleted the alert for Abyssal whip.');
    await waitFor(() =>
      expect(screen.queryByRole('row', { name: /Abyssal whip/ })).not.toBeInTheDocument()
    );
    await waitFor(() => expect(api.getPriceAlerts).toHaveBeenCalledTimes(2));
  });

  it('a cancelled removal removes nothing', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');

    await user.click(screen.getByRole('button', { name: 'Delete the alert for Abyssal whip' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' })
    );

    expect(api.deletePriceAlert).not.toHaveBeenCalled();
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toBeInTheDocument();
  });

  it('a failed removal is said as an error, and the row stays', async () => {
    const user = userEvent.setup();
    api.deletePriceAlert.mockRejectedValueOnce(new Error('Could not delete'));
    renderTable();
    await screen.findByText('Abyssal whip');

    await user.click(screen.getByRole('button', { name: 'Delete the alert for Coins' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not delete');
    expect(screen.getByRole('row', { name: /Coins/ })).toBeInTheDocument();
  });
});

describe('alerts page: the add dialog', () => {
  it('asks for the item first, and only the fields the chosen kind needs', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');
    const dialog = await pickWhip(user);

    // The default kind needs a gp threshold and nothing else.
    expect(within(dialog).getByLabelText('Alert me above (gp)')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Alert me below (gp)')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Move (%)')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Fall (%)')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Date')).not.toBeInTheDocument();

    // percent_move: a percent and a direction, no MoneyInput, no date.
    await setKind(user, dialog, 'percent_move');
    expect(within(dialog).getByLabelText('Move (%)')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Direction')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Alert me above (gp)')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Date')).not.toBeInTheDocument();

    // stops_falling: only a percent.
    await setKind(user, dialog, 'stops_falling');
    expect(within(dialog).getByLabelText('Fall (%)')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Direction')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Move (%)')).not.toBeInTheDocument();

    // on_date: only a day.
    await setKind(user, dialog, 'on_date');
    expect(within(dialog).getByLabelText('Date')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Fall (%)')).not.toBeInTheDocument();

    // below: its own MoneyInput again.
    await setKind(user, dialog, 'below');
    expect(within(dialog).getByLabelText('Alert me below (gp)')).toBeInTheDocument();
  });

  it('arms an above alert with the parsed gp threshold, closes, says so and reads the list again', async () => {
    const user = userEvent.setup();
    api.createPriceAlert.mockResolvedValue({
      status: 201,
      data: {
        message: 'Price alert created',
        alert: { ...rowsNewestFirst()[0], id: 30, state: 'active' }
      }
    });
    renderTable();
    await screen.findByText('Abyssal whip');

    const dialog = await pickWhip(user);
    await user.type(within(dialog).getByLabelText('Alert me above (gp)'), '150k');
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));

    await waitFor(() =>
      expect(api.createPriceAlert).toHaveBeenCalledWith({
        item_id: 4151,
        kind: 'above',
        threshold: 150000
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Alert armed for Abyssal whip.');
    await waitFor(() => expect(api.getPriceAlerts).toHaveBeenCalledTimes(2));
  });

  it('arms each of the other kinds with exactly the fields it needs', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');

    // percent_move, falling: the percent as a number and the direction.
    let dialog = await pickWhip(user);
    await setKind(user, dialog, 'percent_move');
    await user.type(within(dialog).getByLabelText('Move (%)'), '5');
    await user.selectOptions(within(dialog).getByLabelText('Direction'), 'down');
    api.createPriceAlert.mockResolvedValueOnce({ status: 201, data: { alert: { id: 1 } } });
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));
    await waitFor(() =>
      expect(api.createPriceAlert).toHaveBeenLastCalledWith({
        item_id: 4151,
        kind: 'percent_move',
        threshold: 5,
        direction: 'down'
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // stops_falling: the percent only.
    dialog = await pickWhip(user);
    await setKind(user, dialog, 'stops_falling');
    await user.type(within(dialog).getByLabelText('Fall (%)'), '10');
    api.createPriceAlert.mockResolvedValueOnce({ status: 201, data: { alert: { id: 2 } } });
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));
    await waitFor(() =>
      expect(api.createPriceAlert).toHaveBeenLastCalledWith({
        item_id: 4151,
        kind: 'stops_falling',
        threshold: 10
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // on_date: the day, as the date input carries it.
    dialog = await pickWhip(user);
    await setKind(user, dialog, 'on_date');
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2027-01-15' } });
    api.createPriceAlert.mockResolvedValueOnce({ status: 201, data: { alert: { id: 3 } } });
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));
    await waitFor(() =>
      expect(api.createPriceAlert).toHaveBeenLastCalledWith({
        item_id: 4151,
        kind: 'on_date',
        target_date: '2027-01-15'
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('says a cleared or out-of-bound field where it is, and sends nothing', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');

    const dialog = await pickWhip(user);
    // A cleared threshold is required, said in the field.
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));
    expect(await within(dialog).findByText('Enter a price to alert on.')).toBeInTheDocument();
    expect(api.createPriceAlert).not.toHaveBeenCalled();

    // The Grand Exchange's highest price is the cap; the field says so.
    await user.type(within(dialog).getByLabelText('Alert me above (gp)'), '3b');
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));
    expect(
      await within(dialog).findByText('The Grand Exchange prices run from 1 gp to 2,147,483,647 gp.')
    ).toBeInTheDocument();
    expect(api.createPriceAlert).not.toHaveBeenCalled();
  });

  it('the route’s 422 lands on the field it names, and the dialog stays', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');

    const dialog = await pickWhip(user);
    await user.type(within(dialog).getByLabelText('Alert me above (gp)'), '150k');
    api.createPriceAlert.mockRejectedValueOnce({
      response: {
        status: 422,
        data: { error: { message: 'threshold must be a number above 0 and at most 2147483647', status: 422 } }
      }
    });
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));

    expect(
      await within(dialog).findByText('threshold must be a number above 0 and at most 2147483647')
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Set an alert' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(api.getPriceAlerts).toHaveBeenCalledTimes(1);

    // A save that succeeds after the refusal closes the dialog.
    api.createPriceAlert.mockResolvedValueOnce({ status: 201, data: { alert: { id: 9 } } });
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.createPriceAlert).toHaveBeenCalledTimes(2);
  });

  it('a direction refusal lands on the direction field', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');

    const dialog = await pickWhip(user);
    await setKind(user, dialog, 'percent_move');
    await user.type(within(dialog).getByLabelText('Move (%)'), '5');
    api.createPriceAlert.mockRejectedValueOnce({
      response: {
        status: 422,
        data: { error: { message: 'direction must be one of up|down', status: 422 } }
      }
    });
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));

    expect(await within(dialog).findByText('direction must be one of up|down')).toBeInTheDocument();
  });

  it('any other failure is the red plate inside the dialog, and Retry sends what the form says now', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');

    const dialog = await pickWhip(user);
    await user.type(within(dialog).getByLabelText('Alert me above (gp)'), '150k');
    api.createPriceAlert.mockRejectedValueOnce(new Error('Backend unavailable'));
    await user.click(within(dialog).getByRole('button', { name: 'Set alert' }));

    const retry = await within(dialog).findByRole('button', { name: 'Retry' });
    expect(within(dialog).getByText('Backend unavailable')).toBeInTheDocument();
    expect(api.createPriceAlert).toHaveBeenLastCalledWith({
      item_id: 4151,
      kind: 'above',
      threshold: 150000
    });

    // The player may edit the form before asking again: the red plate's Retry
    // is the current render's save, not the failed attempt's, so the second
    // call carries the edited value.
    const field = within(dialog).getByLabelText('Alert me above (gp)');
    await user.clear(field);
    await user.type(field, '2m');
    api.createPriceAlert.mockResolvedValueOnce({ status: 201, data: { alert: { id: 9 } } });
    await user.click(retry);

    await waitFor(() =>
      expect(api.createPriceAlert).toHaveBeenLastCalledWith({
        item_id: 4151,
        kind: 'above',
        threshold: 2000000
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Cancel closes the dialog and arms nothing', async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText('Abyssal whip');

    await user.click(screen.getByRole('button', { name: 'Add alert' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set an alert' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.createPriceAlert).not.toHaveBeenCalled();
    // The focus comes back to the button that opened it.
    expect(screen.getByRole('button', { name: 'Add alert' })).toHaveFocus();
  });
});

describe('alerts page: the states', () => {
  it('teaches the next action when nothing is armed yet', async () => {
    api.getPriceAlerts.mockResolvedValue({ data: { count: 0, alerts: [] } });
    renderPage();

    expect(await screen.findByText('No alerts yet')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Set one from any item — it checks the guide price after every market snapshot.'
      )
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add alert' }));
    expect(await screen.findByRole('dialog', { name: 'Set an alert' })).toBeInTheDocument();
  });

  it('a failed read is the red plate with Retry, never "No alerts yet"', async () => {
    api.getPriceAlerts.mockRejectedValueOnce(new Error('Alerts unavailable'));
    renderPage();

    expect(await screen.findByText('Alerts unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No alerts yet')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Abyssal whip')).toBeInTheDocument();
    expect(api.getPriceAlerts).toHaveBeenCalledTimes(2);
  });

  it("ages the page's guide prices by the shell's own chip, naming the kind the base price is", async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    const { container } = renderPage(<Alerts />, { status: true });
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalled());
    const chip = await waitFor(() => {
      const node = container.querySelector('.page-heading .rs-data-status');
      expect(node).not.toBeNull();
      return node;
    });
    expect(chip).toHaveTextContent(/^Guide prices/);
    expect(container.querySelectorAll('.rs-data-status')).toHaveLength(1);
  });
});
