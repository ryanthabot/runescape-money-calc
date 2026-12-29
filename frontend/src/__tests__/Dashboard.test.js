import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Dashboard from '../components/Dashboard';
import { ThemeProvider } from '../context/ThemeContext';

// The shell reads the app's data status for its footer chip: every api
// function is stubbed through the helper, so no test ever reaches a backend.
vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

// The chip tests pin the clock; every test starts and ends on real timers.
afterEach(() => {
  vi.useRealTimers();
});

const NAV_LINKS = [
  'Search', 'Saved', 'Watchlist', 'Alerts', 'Frequent', 'Collections', 'Trades',
  'Methods', 'Guides', 'Screener', 'High Alch', 'Shop Deals', 'News & updates', 'My Methods', 'Calculators',
];

// The navigation answers the vision's three questions, one group each
// (docs/design/direction.md): what is it worth, how do I make money, how am I doing.
const NAV_GROUPS = [
  ['Market', ['Search', 'Screener', 'High Alch', 'Shop Deals', 'News & updates']],
  ['Money making', ['Methods', 'Guides', 'Calculators', 'My Methods']],
  ['Yours', ['Saved', 'Watchlist', 'Alerts', 'Frequent', 'Collections', 'Trades']],
];

function renderDashboard(route = '/search') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[route]}>
        <Dashboard>
          <p>Page content</p>
        </Dashboard>
      </MemoryRouter>
    </ThemeProvider>
  );
}

function getNav() {
  return screen.getByRole('navigation', { name: 'Main navigation' });
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
// A fixed midday moment for the tests that pin the clock (19 Dec 2026, 14:05).
const NOON = new Date(2026, 11, 19, 14, 5).getTime();

// The backend's answer (GET /api/market/status): four facts, null or true.
const STATUS = Object.freeze({
  last_snapshot: ago(HOUR),
  last_live_prices: ago(5 * MINUTE),
  last_guide_prices: ago(70 * MINUTE),
  last_refresh_failed: false
});

const footerChips = () => Array.from(document.querySelectorAll('.sidebar-footer .rs-data-status'));
const footerChip = () => footerChips()[0];
const archiveChip = () => footerChips()[1];

describe('the footer data-status chip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('keeps its shape until the status is read', () => {
    api.getMarketStatus.mockReturnValue(new Promise(() => {}));
    renderDashboard();
    expect(footerChip()).toHaveAttribute('aria-label', 'Checking data status');
    expect(footerChip().querySelector('.skeleton-line')).toBeInTheDocument();
    expect(api.getMarketStatus).toHaveBeenCalledTimes(1);
  });

  it('says the app is live, aged by its newest successful refresh of either kind', async () => {
    // The footer chip reads the clock itself, so this test pins the system
    // time and builds the fixtures from it: a 5-minute-old fetch computed from
    // the real clock would fall on the previous day (and gain a day prefix)
    // whenever the suite runs just after midnight.
    vi.useFakeTimers({ now: NOON, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        last_snapshot: new Date(NOON - HOUR).toISOString(),
        last_live_prices: new Date(NOON - 5 * MINUTE).toISOString(),
        last_guide_prices: new Date(NOON - 70 * MINUTE).toISOString()
      }
    });
    renderDashboard();
    await waitFor(() => expect(footerChip()).toHaveAttribute('data-state', 'live'));
    expect(footerChip()).toHaveTextContent(/^Live · updated \d{2}:\d{2}$/);
    expect(footerChip()).toHaveClass('rs-data-status--neutral');
    expect(footerChip().querySelector('.rs-data-status-dot')).toHaveAttribute('aria-hidden', 'true');
    vi.useRealTimers();
  });

  it('turns amber with the stale word once 48 hours have passed', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        last_snapshot: ago(3 * DAY + HOUR),
        last_live_prices: ago(3 * DAY),
        last_guide_prices: ago(3 * DAY)
      }
    });
    renderDashboard();
    await waitFor(() => expect(footerChip()).toHaveTextContent('Stale · 3 days'));
    expect(footerChip()).toHaveAttribute('data-state', 'stale');
    expect(footerChip()).toHaveClass('rs-data-status--warning');
  });

  it('turns amber and says the refresh failed while keeping the figures their age', async () => {
    api.getMarketStatus.mockResolvedValue({ data: { ...STATUS, last_refresh_failed: true } });
    renderDashboard();
    await waitFor(() => expect(footerChip()).toHaveAttribute('data-state', 'failed'));
    expect(footerChip()).toHaveTextContent(/^Refresh failed · \d+ min old$/);
    expect(footerChip()).toHaveClass('rs-data-status--warning');
  });

  it('shows the archive capture’s own age beside the price chip', async () => {
    vi.useFakeTimers({ now: NOON, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        last_snapshot: new Date(NOON - HOUR).toISOString(),
        last_live_prices: new Date(NOON - 5 * MINUTE).toISOString(),
        last_archive_capture_attempt: new Date(NOON - 65 * MINUTE).toISOString(),
        last_archive_capture: new Date(NOON - 70 * MINUTE).toISOString(),
        archive_capture_failed_at: null
      }
    });
    renderDashboard();
    await waitFor(() => expect(archiveChip()).toHaveAttribute('data-state', 'live'));
    expect(archiveChip()).toHaveTextContent('Archive');
    expect(archiveChip()).toHaveTextContent('Live · updated 12:55');
    expect(archiveChip()).toHaveClass('rs-data-status--neutral');
    vi.useRealTimers();
  });

  it('carries the archive’s coverage in words as the archive chip’s tooltip', async () => {
    vi.useFakeTimers({ now: NOON, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        last_archive_capture: new Date(NOON - HOUR).toISOString(),
        archive_capture_failed_at: null,
        archive: {
          rows: 1234,
          items: 3410,
          first_captured_at: new Date(NOON - 12 * DAY).toISOString(),
          last_captured_at: new Date(NOON).toISOString(),
          span_days: 12
        }
      }
    });
    renderDashboard();
    await waitFor(() => expect(archiveChip()).toHaveAttribute('data-state', 'live'));
    expect(archiveChip()).toHaveAttribute('title', 'Archive covers 12 days · 3,410 items');
    // The words live on the tooltip; the chip's own text stays the age.
    expect(archiveChip()).toHaveTextContent(/^ArchiveLive · updated/);
    vi.useRealTimers();
  });

  it('reads an empty archive in the tooltip, not a made-up span', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        last_archive_capture: ago(HOUR),
        archive_capture_failed_at: null,
        archive: { rows: 0, items: 0, first_captured_at: null, last_captured_at: null, span_days: 0 }
      }
    });
    renderDashboard();
    await waitFor(() => expect(archiveChip()).toHaveAttribute('title', 'Archive is empty'));
  });

  it('gives the archive chip no tooltip when the status carries no coverage (an older backend)', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: { ...STATUS, last_archive_capture: ago(HOUR), archive_capture_failed_at: null }
    });
    renderDashboard();
    await waitFor(() => expect(archiveChip()).toHaveAttribute('data-state', 'live'));
    expect(archiveChip()).not.toHaveAttribute('title');
  });

  it('warns on the archive chip when its last failure is newer than its last success, leaving the price chip alone', async () => {
    vi.useFakeTimers({ now: NOON, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        last_snapshot: new Date(NOON - HOUR).toISOString(),
        last_live_prices: new Date(NOON - 5 * MINUTE).toISOString(),
        last_archive_capture: new Date(NOON - 3 * HOUR).toISOString(),
        archive_capture_failed_at: new Date(NOON - HOUR).toISOString(),
        last_refresh_failed: false
      }
    });
    renderDashboard();
    await waitFor(() => expect(archiveChip()).toHaveAttribute('data-state', 'failed'));
    expect(archiveChip()).toHaveTextContent('Refresh failed · 3 hr old');
    expect(archiveChip()).toHaveClass('rs-data-status--warning');
    // The price chip keeps meaning how fresh the prices are.
    expect(footerChip()).toHaveAttribute('data-state', 'live');
    vi.useRealTimers();
  });

  it('ages the archive chip stale on its own 48 hours, whatever the prices say', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: { ...STATUS, last_archive_capture: ago(3 * DAY), archive_capture_failed_at: null }
    });
    renderDashboard();
    await waitFor(() => expect(archiveChip()).toHaveAttribute('data-state', 'stale'));
    expect(archiveChip()).toHaveTextContent('Stale · 3 days');
    expect(footerChip()).toHaveAttribute('data-state', 'live');
  });

  it('adds no archive chip when the status does not carry the archive fields (an older backend)', async () => {
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    renderDashboard();
    await waitFor(() => expect(footerChip()).toHaveAttribute('data-state', 'live'));
    expect(footerChips()).toHaveLength(1);
  });

  it('shows no archive chip before the archive has an outcome', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: { ...STATUS, last_archive_capture_attempt: null, last_archive_capture: null, archive_capture_failed_at: null }
    });
    renderDashboard();
    await waitFor(() => expect(footerChip()).toHaveAttribute('data-state', 'live'));
    expect(footerChips()).toHaveLength(1);
  });

  it('says so, and makes no age up, before anything was ever fetched', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: { last_snapshot: null, last_live_prices: null, last_guide_prices: null, last_refresh_failed: false }
    });
    renderDashboard();
    await waitFor(() => expect(footerChip()).toHaveAttribute('data-state', 'none'));
    expect(footerChip()).toHaveTextContent(/^No data yet$/);
  });

  it('says the status could not be read when the request fails', async () => {
    api.getMarketStatus.mockRejectedValue(new Error('backend down'));
    renderDashboard();
    await waitFor(() => expect(footerChip()).toHaveAttribute('data-state', 'unavailable'));
    expect(footerChip()).toHaveTextContent(/^Status unavailable$/);
    expect(footerChip()).not.toHaveClass('rs-data-status--warning');
  });

  it('is not a control: the chip informs, it does nothing when clicked', async () => {
    api.getMarketStatus.mockResolvedValue({ data: STATUS });
    renderDashboard();
    await waitFor(() => footerChip());
    expect(within(footerChip()).queryByRole('button')).toBeNull();
    expect(within(footerChip()).queryByRole('link')).toBeNull();
  });
});

describe('Dashboard', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('renders every navigation link and the page content', () => {
    renderDashboard();
    const nav = getNav();
    NAV_LINKS.forEach((link) => {
      expect(within(nav).getByRole('link', { name: link })).toBeInTheDocument();
    });
    expect(screen.getByRole('main')).toHaveTextContent('Page content');
  });

  it('marks the current route link as active and the others not', () => {
    renderDashboard('/search');
    const nav = getNav();
    expect(within(nav).getByRole('link', { name: 'Search' })).toHaveClass('active');
    expect(within(nav).getByRole('link', { name: 'Saved' })).not.toHaveClass('active');
  });

  it('groups the navigation by the question it answers, in that order', () => {
    renderDashboard();
    const nav = getNav();
    const labels = within(nav)
      .getAllByText(/^(Market|Money making|Yours)$/)
      .map((label) => label.textContent);
    expect(labels).toEqual(NAV_GROUPS.map(([label]) => label));
    for (const [label, links] of NAV_GROUPS) {
      const group = within(nav).getByText(label).closest('.nav-group');
      expect(group, `group ${label}`).not.toBeNull();
      for (const link of links) {
        expect(within(group).getByRole('link', { name: link })).toBeInTheDocument();
      }
    }
  });

  it('names Quick find from its visible text, so the name always matches what is on screen', () => {
    renderDashboard();
    const trigger = screen.getByRole('button', { name: 'Quick find' });
    // An aria-label that left out the visible "Ctrl K" failed axe's
    // label-content-name-mismatch on every page.
    expect(trigger).not.toHaveAttribute('aria-label');
    expect(trigger).toHaveTextContent('Quick find');
    expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Control+K');
    expect(within(trigger).getByText('Ctrl K')).toHaveAttribute('aria-hidden', 'true');
  });

  it('offers a skip link whose target is the page content', () => {
    renderDashboard();
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveAttribute('href', '#main-content');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '-1');
  });

  it('marks exactly one item active in the whole shell, footer included', () => {
    renderDashboard('/settings');
    const active = document.querySelectorAll('.sidebar .nav-item.active');
    expect(active).toHaveLength(1);
    expect(active[0]).toHaveTextContent('Settings');
    expect(active[0]).toHaveAttribute('href', '/settings');
  });

  it('opens the drawer from the menu toggle and closes it on Escape', async () => {
    renderDashboard();
    const toggle = screen.getByRole('button', { name: 'Open navigation menu' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(toggle);
    const closeToggle = screen.getByRole('button', { name: 'Close navigation menu' });
    expect(closeToggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('.sidebar-backdrop')).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Open navigation menu' })).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('.sidebar-backdrop')).not.toBeInTheDocument();
  });

  it('closes the drawer when the backdrop is pressed', async () => {
    renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    expect(screen.getByRole('button', { name: 'Close navigation menu' })).toHaveAttribute('aria-expanded', 'true');
    const backdrop = document.querySelector('.sidebar-backdrop');
    expect(backdrop).toBeInTheDocument();

    // The backdrop closes the drawer on mouse down, not on click.
    fireEvent.mouseDown(backdrop);

    expect(document.querySelector('.sidebar-backdrop')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open navigation menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the drawer when a navigation link is clicked', async () => {
    renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    expect(screen.getByRole('button', { name: 'Close navigation menu' })).toBeInTheDocument();

    await userEvent.click(within(getNav()).getByRole('link', { name: 'Saved' }));
    expect(screen.getByRole('button', { name: 'Open navigation menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps Settings first among the footer links, above the theme toggle, under the data status', () => {
    renderDashboard();
    const footer = document.querySelector('.sidebar-footer');
    const settingsLink = within(footer).getByRole('link', { name: 'Settings' });
    expect(settingsLink).toHaveAttribute('href', '/settings');
    // The footer reads top to bottom: how fresh the data is, where to change
    // things, how it looks.
    const [status, ...linksAndToggles] = footer.children;
    expect(status).toHaveClass('sidebar-status');
    expect(linksAndToggles[0]).toBe(settingsLink);
    expect(within(footer).getByRole('button', { name: 'Switch to light mode' })).toBeInTheDocument();
  });

  it('carries the data status once in the footer, on every route', async () => {
    // The chip reads the clock itself: pin it, and build the status from the
    // same moment, so the fixture is "today" whenever the suite runs.
    vi.useFakeTimers({ now: NOON, shouldAdvanceTime: true });
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        last_snapshot: new Date(NOON - HOUR).toISOString(),
        last_live_prices: new Date(NOON - 5 * MINUTE).toISOString(),
        last_guide_prices: new Date(NOON - 70 * MINUTE).toISOString()
      }
    });
    const { rerender } = renderDashboard('/search');
    const chip = await screen.findByText(/Live · updated \d{2}:\d{2}/);
    expect(chip.closest('.sidebar-footer')).not.toBeNull();
    expect(chip.closest('.rs-data-status')).toHaveAttribute('data-state', 'live');
    expect(within(document.querySelector('.sidebar-footer')).getAllByText(/Live · updated/)).toHaveLength(1);

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <Dashboard>
            <p>Another page</p>
          </Dashboard>
        </MemoryRouter>
      </ThemeProvider>
    );
    expect(screen.getByText('Another page')).toBeInTheDocument();
    expect(document.querySelector('.sidebar-footer .rs-data-status')).toHaveAttribute('data-state', 'live');
    // One shell, one status: the route did not read it again.
    expect(api.getMarketStatus).toHaveBeenCalledTimes(1);
  });

  it('toggles the theme and its label', async () => {
    renderDashboard();
    // ThemeProvider defaults to dark, so the toggle offers switching to light.
    const toggle = screen.getByRole('button', { name: 'Switch to light mode' });
    expect(toggle).toHaveTextContent('Light Mode');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');

    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toHaveTextContent('Dark Mode');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });
});
