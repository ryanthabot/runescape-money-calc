import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as api from '../api';
import { copyText } from '../clipboard';
import { formatDateLong, fromStoredUtc } from '../dateTime';
import { MarketStatusProvider } from '../components/DataStatus';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { ThemeProvider } from '../context/ThemeContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});
// The clipboard is the browser's: a test decides whether it answers.
vi.mock('../clipboard', () => ({ copyText: vi.fn() }));

import Settings from '../pages/Settings';

const THEME_KEY = 'runescape-calc-theme';
const DATA_DIR = 'C:\\Users\\Player\\AppData\\Roaming\\runescape-calc\\data';
const SUBTITLE =
  'How the app looks, how fresh its prices are, the names you search by, and where your data lives.';
const COPY_FAILED = 'Could not access the clipboard — select the folder and copy it manually.';

// A fixed local clock: 20 Dec 2026, 12:00. The chips age their figures
// against the clock (the page takes no `now`), so every test pins the system
// time to this moment and builds its statuses from it: the chip's words never
// depend on when the suite runs.
const NOON = new Date(2026, 11, 20, 12, 0).getTime();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(NOON - ms).toISOString();

// The status route's answer for an app whose prices are all fresh today.
const STATUS = Object.freeze({
  last_snapshot: ago(4 * MINUTE),
  last_live_prices: ago(2 * MINUTE),
  last_guide_prices: ago(9 * MINUTE),
  last_refresh_failed: false
});

// Pins only the Date (timers stay real, so the async waits keep working).
const pinClock = (time = NOON) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(time);
};

// The page reads the app layout and the theme, and the shell's data status;
// it renders inside all three providers.
function renderSettings({ layout = 'cards', theme = 'light' } = {}) {
  localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  localStorage.setItem(THEME_KEY, theme);
  return render(
    <LayoutProvider>
      <ThemeProvider>
        <MarketStatusProvider>
          <Settings />
        </MarketStatusProvider>
      </ThemeProvider>
    </LayoutProvider>
  );
}

const header = () => screen.getByRole('heading', { level: 2, name: 'Settings' }).closest('.page-header');
const headerChip = () => header().querySelector('.page-meta .rs-data-status');
const strip = () => screen.getByRole('list', { name: 'The status of each kind of price' });
const tile = (label) => within(strip()).getByText(label).closest('.stat');
const tileChip = (label) => tile(label).querySelector('.rs-data-status');
const region = (className) => document.querySelector(`.settings-page > .${className}`);

// The strip renders once the status has been read (its skeleton before), so
// waiting for it is waiting for the tiles' chips.
const settled = () => waitFor(() => expect(strip()).toBeInTheDocument());

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.documentElement.removeAttribute('data-layout');
  document.documentElement.removeAttribute('data-theme');
  pinClock();
  api.getMarketStatus.mockResolvedValue({ data: { ...STATUS } });
  api.getStorage.mockResolvedValue({ data: { data_dir: DATA_DIR } });
  api.getItemNicknames.mockResolvedValue({ data: { count: 0, nicknames: [] } });
  copyText.mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Settings: the header', () => {
  it('is the direction’s page header: the title, a one-line subtitle, and the app’s own status chip named Prices', async () => {
    renderSettings();
    const title = screen.getByRole('heading', { level: 2, name: 'Settings' });
    expect(title).toHaveClass('page-title');
    expect(within(header()).getByText(SUBTITLE)).toHaveClass('page-lede');

    // The chip ages the app's prices by the newer of its last snapshot and
    // its last live-price fetch (the live feed here), as the sidebar's does.
    await waitFor(() => expect(headerChip()).toHaveTextContent(/^PricesLive · updated 11:58$/));
    expect(headerChip()).toHaveAttribute('data-state', 'live');
  });

  it('carries no licence line and offers no action: nothing on the page is wiki-derived, and the backend exposes no refresh to start', async () => {
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    expect(within(header()).queryByText('Data from the RuneScape Wiki')).toBeNull();
    expect(header().querySelector('.page-actions')).toBeNull();
    expect(screen.queryByRole('button', { name: /refresh/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /interval|every \d+ minutes/i })).toBeNull();
  });

  // The regression pin for the chip's day prefix (PR #667's shape): a fetch
  // before midnight reads as a day and a time, one today as a time only.
  it.each([
    ['the day of the fetch', NOON, ago(2 * MINUTE), /^PricesLive · updated 11:58$/],
    [
      'after midnight, for a fetch the evening before',
      new Date(2026, 11, 21, 0, 30).getTime(),
      new Date(2026, 11, 20, 23, 50).toISOString(),
      /^PricesLive · updated 20 Dec, 23:50$/
    ]
  ])('names the day only when the fetch was not today: %s', async (_name, now, live, text) => {
    pinClock(now);
    api.getMarketStatus.mockResolvedValue({
      data: { ...STATUS, last_snapshot: null, last_live_prices: live }
    });
    renderSettings();
    await waitFor(() => expect(headerChip()).toHaveTextContent(text));
  });
});

describe('Settings: Appearance', () => {
  it('offers the theme as two press-chips, the current one pressed, and sets it at once through the context', async () => {
    renderSettings({ theme: 'light' });
    const group = screen.getByRole('group', { name: 'Theme' });
    expect(within(group).getAllByRole('button')).toHaveLength(2);
    expect(within(group).getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(within(group).getByRole('button', { name: 'Dark' }));

    expect(within(group).getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('names each theme again from storage on the next visit', () => {
    renderSettings({ theme: 'dark' });
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('offers the three layouts with their descriptions, marks Cards as the default and checks the current one', () => {
    renderSettings();
    const group = screen.getByRole('group', { name: 'Layout' });
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(within(group).getByRole('radio', { name: /Cards/ })).toBeChecked();
    expect(within(group).getByRole('radio', { name: /Ledger/ })).not.toBeChecked();
    expect(within(group).getByRole('radio', { name: /Panels/ })).not.toBeChecked();
    expect(within(group).getByText('Default')).toHaveClass('rs-badge--gold');
    expect(within(group).getByText('Dense tables with every row on one line.')).toBeInTheDocument();
  });

  it('applies a chosen layout at once through the context', async () => {
    renderSettings();
    await userEvent.click(screen.getByRole('radio', { name: /Ledger/ }));
    expect(screen.getByRole('radio', { name: /Ledger/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Cards/ })).not.toBeChecked();
    expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBe('ledger');
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-layout', 'ledger'));
  });

  it('gives each layout a card whose radio is named by the card’s text, with its preview kept from assistive technology', () => {
    renderSettings();
    const cards = screen.getByRole('radio', { name: /^Cards\s*Default\s*A hero card and a card grid\.$/ });
    expect(cards).toHaveClass('rs-choice-card-input');
    expect(cards.closest('.rs-choice-card')).toHaveClass('is-selected');
    const preview = cards.closest('.rs-choice-card').querySelector('.rs-choice-card-figure');
    expect(preview).toHaveAttribute('aria-hidden', 'true');
    expect(preview.querySelector('.settings-preview--cards')).toBeInTheDocument();
    // One preview per layout, each drawn in its own arrangement.
    expect(document.querySelectorAll('.settings-preview--ledger')).toHaveLength(1);
    expect(document.querySelectorAll('.settings-preview--panels')).toHaveLength(1);
  });

  it('says that the choices are kept by the app window, not in the data folder', () => {
    renderSettings();
    expect(screen.getByText(/kept by the app window on this machine — not in your data folder/)).toBeInTheDocument();
  });
});

describe('Settings: Prices', () => {
  it('ages each kind of price in its own tile, in the chip’s one grammar, with what the kind is beside it', async () => {
    renderSettings();
    await settled();
    expect(within(strip()).getAllByRole('listitem')).toHaveLength(3);

    expect(tileChip('Live prices')).toHaveTextContent(/^Live · updated 11:58$/);
    expect(tile('Live prices')).toHaveTextContent('Instant buy and sell · every 15 minutes');

    expect(tileChip('Guide prices')).toHaveTextContent(/^Live · updated 11:51$/);
    expect(tile('Guide prices')).toHaveTextContent('Daily figures for every item · read again hourly');

    expect(tileChip('Price history')).toHaveTextContent(/^Live · updated 11:56$/);
    expect(tile('Price history')).toHaveTextContent('The app’s own hourly snapshot');
  });

  it('ages the guide prices by the last snapshot before this run has fetched the catalogue', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: { ...STATUS, last_guide_prices: null }
    });
    renderSettings();
    await settled();
    expect(tileChip('Guide prices')).toHaveTextContent(/^Live · updated 11:56$/);
  });

  it('writes a kind the status cannot age as the em dash with its reason, never a 0 or a made-up time', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: { ...STATUS, last_snapshot: null, last_guide_prices: null }
    });
    renderSettings();
    await settled();
    for (const label of ['Guide prices', 'Price history']) {
      const figure = within(tile(label)).getByText('—');
      expect(figure).toHaveClass('rs-figure--unknown');
      expect(tileChip(label)).toHaveTextContent(/^No data yet$/);
      expect(tileChip(label)).toHaveAttribute('data-state', 'none');
    }
    expect(tileChip('Live prices')).toHaveTextContent(/^Live · updated 11:58$/);
  });

  it('turns the dot amber for a kind 48 hours old or more', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: { ...STATUS, last_guide_prices: ago(3 * DAY + 5 * HOUR) }
    });
    renderSettings();
    await settled();
    expect(tileChip('Guide prices')).toHaveTextContent(/^Stale · 3 days$/);
    expect(tileChip('Guide prices')).toHaveAttribute('data-state', 'stale');
    expect(tileChip('Guide prices')).toHaveClass('rs-data-status--warning');
    expect(tileChip('Live prices')).not.toHaveClass('rs-data-status--warning');
  });

  it('carries a failed refresh once, in the header’s chip, and explains it under the strip', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: {
        last_snapshot: ago(62 * MINUTE),
        last_live_prices: ago(63 * MINUTE),
        last_guide_prices: ago(61 * MINUTE),
        last_refresh_failed: true
      }
    });
    renderSettings();
    await settled();
    await waitFor(() => expect(headerChip()).toHaveTextContent(/^PricesRefresh failed · 1 hr old$/));
    expect(headerChip()).toHaveAttribute('data-state', 'failed');

    // The route cannot say which of the three failed, so no tile claims it.
    for (const label of ['Live prices', 'Guide prices', 'Price history']) {
      expect(tileChip(label)).toHaveAttribute('data-state', 'live');
    }
    const warning = region('settings-prices').querySelector('.settings-warning');
    expect(within(warning).getByText('Last refresh failed')).toHaveClass('rs-badge--warning');
    expect(warning).toHaveTextContent(/The ages above are of the last good reads/);
  });

  it('shows no warning when the last refresh succeeded', async () => {
    renderSettings();
    await settled();
    await waitFor(() => expect(headerChip()).toHaveAttribute('data-state', 'live'));
    expect(document.querySelector('.settings-warning')).toBeNull();
  });

  it('holds the strip’s shape while the status is read, and offers nothing to press', () => {
    api.getMarketStatus.mockReturnValue(new Promise(() => {}));
    renderSettings();
    expect(screen.getByRole('status', { name: 'Loading the prices’ status' })).toBeInTheDocument();
    expect(header().querySelector('.rs-data-status--loading')).toHaveAttribute('aria-label', 'Checking data status');
    expect(document.querySelector('.settings-summary')).toBeNull();
  });

  it('writes every age as the em dash with Status unavailable when the status itself could not be read', async () => {
    api.getMarketStatus.mockRejectedValue(new Error('offline'));
    renderSettings();
    await settled();
    await waitFor(() => expect(headerChip()).toHaveTextContent(/^PricesStatus unavailable$/));
    for (const label of ['Live prices', 'Guide prices', 'Price history']) {
      expect(within(tile(label)).getByText('—')).toHaveClass('rs-figure--unknown');
      expect(tileChip(label)).toHaveTextContent(/^Status unavailable$/);
    }
  });
});

describe('Settings: Your data', () => {
  it('shows the folder the app answers, read-only, with what it holds and a Copy action', async () => {
    renderSettings();
    const field = await screen.findByDisplayValue(DATA_DIR);
    expect(api.getStorage).toHaveBeenCalledTimes(1);
    expect(field).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Copy data folder' })).toBeEnabled();
    expect(
      screen.getByText(/Saved items, the watchlist, frequent items, collections, your methods and nicknames/)
    ).toBeInTheDocument();
  });

  it('says how to back up, and that nothing in the folder leaves the computer', async () => {
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    const note = region('settings-storage').querySelector('.rs-note');
    expect(note).toHaveTextContent(/close the app and copy this folder somewhere safe/);
    expect(note).toHaveTextContent(/Nothing in it leaves this computer/);
  });

  it('copies the folder and says so once, as a status at the end of the label row, keeping the hint', async () => {
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    await userEvent.click(screen.getByRole('button', { name: 'Copy data folder' }));
    expect(copyText).toHaveBeenCalledWith(DATA_DIR);
    const status = await screen.findByRole('status');
    expect(within(status).getByText('Copied')).toHaveClass('rs-badge--success');
    expect(status.closest('.ds-field-meta')).not.toBeNull();
    // The field is not in error, and its hint still says what the folder holds.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Saved items, the watchlist/)).toBeInTheDocument();
  });

  it('makes a clipboard it could not reach the field’s error, never a copy that silently did not happen', async () => {
    copyText.mockResolvedValue(false);
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    await userEvent.click(screen.getByRole('button', { name: 'Copy data folder' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(COPY_FAILED);
    expect(screen.getByDisplayValue(DATA_DIR)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.getByText(COPY_FAILED).closest('.ds-field-error')).not.toBeNull();
  });

  it('does not copy twice while a copy is out', async () => {
    let finish;
    copyText.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    const button = screen.getByRole('button', { name: 'Copy data folder' });
    await userEvent.click(button);
    await userEvent.click(button);
    expect(copyText).toHaveBeenCalledTimes(1);
    finish(true);
    expect(await screen.findByRole('status')).toHaveTextContent('Copied');
  });

  it('holds the field’s shape while the folder is read, and Copy waits for it', () => {
    api.getStorage.mockReturnValue(new Promise(() => {}));
    renderSettings();
    expect(screen.getByRole('img', { name: 'Reading the data folder' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy data folder' })).toBeDisabled();
  });

  it('answers a folder that could not be read with the red plate and Retry, the figure the em dash, and reads again on Retry', async () => {
    api.getStorage.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 503'), {
        response: { data: { error: { message: 'Storage unavailable', status: 503 } } }
      })
    );
    renderSettings();
    const plate = await screen.findByRole('alert');
    expect(plate).toHaveTextContent('Storage unavailable');
    expect(within(plate).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByDisplayValue(DATA_DIR)).toBeNull();
    expect(within(region('settings-storage')).getByText('—')).toHaveClass('rs-figure--unknown');
    expect(screen.getByRole('button', { name: 'Copy data folder' })).toBeDisabled();

    await userEvent.click(within(plate).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByDisplayValue(DATA_DIR)).toBeInTheDocument();
    expect(api.getStorage).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy data folder' })).toBeEnabled();
  });

  it('writes an answer that names no folder as the em dash, never an empty field', async () => {
    api.getStorage.mockResolvedValue({ data: {} });
    renderSettings();
    await waitFor(() =>
      expect(within(region('settings-storage')).getByText('—')).toHaveClass('rs-figure--unknown')
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy data folder' })).toBeDisabled();
  });

  // The live-price archive's coverage (issue #1475), from the same status
  // read as the chips: said in words, under the folder it is stored in.
  it('says what the app’s own archive covers, in words, once the status has been read', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        archive: {
          rows: 2412,
          items: 3410,
          first_captured_at: ago(12 * DAY),
          last_captured_at: ago(2 * MINUTE),
          span_days: 12
        }
      }
    });
    renderSettings();
    await waitFor(() =>
      expect(region('settings-storage').querySelector('.settings-archive')).toHaveTextContent(
        'Archive covers 12 days · 3,410 items'
      )
    );
  });

  it('reads an empty archive in words rather than a made-up span', async () => {
    api.getMarketStatus.mockResolvedValue({
      data: {
        ...STATUS,
        archive: { rows: 0, items: 0, first_captured_at: null, last_captured_at: null, span_days: 0 }
      }
    });
    renderSettings();
    await waitFor(() =>
      expect(region('settings-storage').querySelector('.settings-archive')).toHaveTextContent(
        'Archive is empty'
      )
    );
  });

  it('says nothing about the archive when the status carries no coverage (an older backend)', async () => {
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    await settled();
    expect(region('settings-storage').querySelector('.settings-archive')).toBeNull();
  });

  it('says nothing about the archive while the status is being read', () => {
    api.getMarketStatus.mockReturnValue(new Promise(() => {}));
    renderSettings();
    expect(region('settings-storage').querySelector('.settings-archive')).toBeNull();
  });

  it('says nothing about the archive when the status itself could not be read', async () => {
    api.getMarketStatus.mockRejectedValue(new Error('offline'));
    renderSettings();
    await settled();
    await waitFor(() => expect(headerChip()).toHaveTextContent(/^PricesStatus unavailable$/));
    expect(region('settings-storage').querySelector('.settings-archive')).toBeNull();
  });
});

describe('Settings: Sources', () => {
  it('names each source with a link that opens outside the app, and what the app reads from it', async () => {
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    const list = region('settings-sources').querySelector('.settings-source-list');
    const links = within(list).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      'The RuneScape Wiki',
      'Weird Gloop',
      'Jagex'
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://runescape.wiki/w/RuneScape%20Wiki',
      'https://weirdgloop.org/',
      'https://www.runescape.com/'
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    }
    expect(within(list).getByText(/Guide and live prices, the item catalogue/)).toBeInTheDocument();
  });

  it('credits the wiki where the wiki is named, and nowhere else', async () => {
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    const credit = screen.getByText('Data from the RuneScape Wiki');
    expect(credit.closest('.settings-source')).not.toBeNull();
    expect(credit.closest('.settings-source').querySelector('.settings-source-link')).toHaveTextContent(
      'The RuneScape Wiki'
    );
    expect(screen.getAllByText('Data from the RuneScape Wiki')).toHaveLength(1);
  });

  it('says that the app reads its sources and writes to none of them', async () => {
    renderSettings();
    await screen.findByDisplayValue(DATA_DIR);
    expect(within(region('settings-sources')).getByText(/It reads them, and writes to none of them/)).toBeInTheDocument();
  });
});

// ---- Nicknames (issue #533) ----
// Two stored rows and the catalogue read that names their items. The stored
// day is mid-day UTC, so the words the Added cell shows are the same day in
// every timezone the suite can run in.
const NICKNAMES = [
  { id: 1, api_item_id: '4151', nickname: 'whippy', created_at: '2026-12-18 12:00:00' },
  { id: 2, api_item_id: '1513', nickname: 'logs', created_at: '2026-12-19 12:00:00' }
];
const CATALOGUE = {
  data: {
    fetchedAt: ago(9 * MINUTE),
    prices: {
      4151: {
        price: 1523456,
        highalch: 72000,
        lowalch: 48000,
        limit: 4,
        volume: 1234,
        name: 'Abyssal whip',
        wiki_url: 'https://runescape.wiki/w/Abyssal%20whip',
        timestamp: null,
        source: 'dump'
      },
      1513: {
        price: 321,
        highalch: 1,
        lowalch: 0,
        limit: 12000,
        volume: null,
        name: 'Magic logs',
        wiki_url: 'https://runescape.wiki/w/Magic_logs',
        timestamp: null,
        source: 'dump'
      }
    }
  }
};

const nicknamesRegion = () => region('settings-nicknames');
const nicknameRow = (name) =>
  within(nicknamesRegion()).getByRole('row', { name: new RegExp(name) });

describe('Settings: Nicknames', () => {
  // Each test stubs its own reads: an unstubbed second call answers the
  // beforeEach default, and every Once stub is consumed by the page in the
  // test that queues it.
  const rejects422 = (message) =>
    Object.assign(new Error(`Request failed with status code 422`), {
      response: { data: { error: { message, status: 422 } } }
    });
  const rejects500 = () =>
    Object.assign(new Error('Request failed with status code 500'), {
      response: { data: { error: { message: 'Internal server error', status: 500 } } }
    });

  it('lists the player’s nicknames with the item named and linked, and the day each was added', async () => {
    api.getItemNicknames.mockResolvedValue({
      data: { count: NICKNAMES.length, nicknames: NICKNAMES }
    });
    api.getPrices.mockResolvedValue(CATALOGUE);
    renderSettings();

    expect(await screen.findByRole('row', { name: /whippy/ })).toBeInTheDocument();
    const whipCell = nicknameRow('whippy');
    expect(whipCell).toHaveTextContent('Abyssal whip');
    const link = within(whipCell).getByRole('link', { name: 'Abyssal whip' });
    expect(link).toHaveAttribute('href', 'https://runescape.wiki/w/Abyssal%20whip');
    expect(link).toHaveAttribute('target', '_blank');
    // The Added cell is formatDateLong of fromStoredUtc — the stored UTC day
    // in the player's words.
    expect(nicknameRow('logs')).toHaveTextContent(
      formatDateLong(fromStoredUtc('2026-12-19 12:00:00'))
    );
    // The region names itself and what the list is for.
    expect(within(nicknamesRegion()).getByRole('heading', { name: 'Nicknames' })).toBeInTheDocument();
    expect(nicknamesRegion()).toHaveTextContent(/short names item search and Ctrl\+K match/);
    // One catalogue read for the whole list.
    expect(api.getPrices).toHaveBeenCalledWith(['4151', '1513']);
    // The count rides the table's summary.
    expect(within(nicknamesRegion()).getByText('2 nicknames')).toBeInTheDocument();
  });

  it('holds the list’s shape while it is read', () => {
    api.getItemNicknames.mockReturnValue(new Promise(() => {}));
    renderSettings();
    expect(
      within(nicknamesRegion()).getByRole('status', { name: 'Loading nicknames' })
    ).toBeInTheDocument();
    expect(within(nicknamesRegion()).queryByRole('row')).not.toBeInTheDocument();
  });

  it('a failed list read is the red plate with Retry, and the Retry reads it again', async () => {
    api.getItemNicknames.mockRejectedValueOnce(rejects500()); // the mount read
    api.getItemNicknames.mockResolvedValueOnce({
      data: { count: NICKNAMES.length, nicknames: NICKNAMES }
    }); // the Retry's read
    api.getPrices.mockResolvedValue(CATALOGUE);
    const user = userEvent.setup();
    renderSettings();

    const plate = await screen.findByRole('alert');
    expect(plate).toHaveTextContent('Internal server error');

    await user.click(within(plate).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('row', { name: /whippy/ })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('teaches the next action when there are none yet, and its action opens the shared dialog', async () => {
    const user = userEvent.setup();
    renderSettings();
    const empty = await screen.findByText('No nicknames yet');
    expect(empty.closest('.empty-state')).not.toBeNull();
    expect(screen.getByText(/Pick an item and give it a short name/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add a nickname' }));
    expect(screen.getByRole('dialog', { name: 'Add a nickname' })).toBeInTheDocument();
    expect(api.getItemNicknames).toHaveBeenCalledTimes(1);
  });

  it('adds a nickname through the shared picker: find the item, choose it, name it, save', async () => {
    api.getItemNicknames.mockResolvedValue({
      data: { count: NICKNAMES.length, nicknames: NICKNAMES }
    });
    api.getPrices.mockResolvedValue(CATALOGUE);
    api.searchItems.mockResolvedValue({
      data: {
        count: 1,
        items: [
          {
            id: 11698,
            name: 'Saradomin godsword',
            examine: 'A powerful sword.',
            members: true,
            icon: null,
            wiki_url: 'https://runescape.wiki/w/Saradomin%20godsword'
          }
        ]
      }
    });
    const user = userEvent.setup();
    renderSettings();
    await screen.findByRole('row', { name: /whippy/ });

    await user.click(screen.getByRole('button', { name: 'Add nickname' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a nickname' });

    // The picker searches the catalogue within the dialog.
    await user.type(within(dialog).getByLabelText('Find the item'), 'godsword');
    await user.keyboard('{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Choose this item' }));

    // The picked item is marked and named, and the name field waits for text.
    const nameField = within(dialog).getByLabelText('Nickname');
    expect(dialog.querySelector('.settings-nickname-pick-item')).toHaveTextContent(
      'Saradomin godsword'
    );
    expect(screen.getByRole('button', { name: 'Save nickname' })).toBeDisabled();

    await user.type(nameField, 'sgs mine');
    await user.click(screen.getByRole('button', { name: 'Save nickname' }));

    expect(api.createItemNickname).toHaveBeenCalledWith({ api_item_id: 11698, nickname: 'sgs mine' });
    await waitFor(() => expect(api.getItemNicknames).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Add a nickname' })).not.toBeInTheDocument()
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Saved sgs mine.');
  });

  it('keeps the dialog open and says why when a save is refused', async () => {
    api.searchItems.mockResolvedValue({
      data: {
        count: 1,
        items: [{ id: 4151, name: 'Abyssal whip', icon: null, wiki_url: 'https://runescape.wiki/w/Abyssal%20whip' }]
      }
    });
    api.createItemNickname.mockRejectedValue(rejects422('Nickname already saved for this item'));
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Add nickname' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a nickname' });
    await user.type(within(dialog).getByLabelText('Find the item'), 'whip');
    await user.keyboard('{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Choose this item' }));
    await user.type(within(dialog).getByLabelText('Nickname'), 'whippy');
    await user.click(screen.getByRole('button', { name: 'Save nickname' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Nickname already saved for this item'
    );
    expect(screen.getByRole('dialog', { name: 'Add a nickname' })).toBeInTheDocument();
    expect(api.getItemNicknames).toHaveBeenCalledTimes(1);
  });

  it('renames a nickname in place, refetches, and hands focus back to the row', async () => {
    const renamed = NICKNAMES.map((row) =>
      row.id === 1 ? { ...row, nickname: 'whipster' } : row
    );
    api.getItemNicknames.mockResolvedValueOnce({
      data: { count: NICKNAMES.length, nicknames: NICKNAMES }
    }); // the mount read
    api.getItemNicknames.mockResolvedValueOnce({
      data: { count: renamed.length, nicknames: renamed }
    }); // the rename's refetch
    api.getPrices.mockResolvedValue(CATALOGUE);
    const user = userEvent.setup();
    renderSettings();
    await screen.findByRole('row', { name: /whippy/ });

    await user.click(within(nicknameRow('whippy')).getByRole('button', { name: 'Rename whippy' }));
    const field = screen.getByLabelText('Nickname');
    expect(field).toHaveValue('whippy');
    expect(field).toHaveFocus();

    await user.clear(field);
    await user.type(field, 'whipster');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(api.renameItemNickname).toHaveBeenCalledWith(1, { nickname: 'whipster' });
    await waitFor(() => expect(api.getItemNicknames).toHaveBeenCalledTimes(2));
    // The edit's input is gone and the row's own button has the focus again.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Rename whipster' })).toHaveFocus()
    );
    expect(screen.queryByLabelText('Nickname')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Renamed to whipster.');
  });

  it('says why in the field when a rename is refused, and Escape ends the edit without saving', async () => {
    api.getItemNicknames.mockResolvedValue({
      data: { count: NICKNAMES.length, nicknames: NICKNAMES }
    });
    api.getPrices.mockResolvedValue(CATALOGUE);
    api.renameItemNickname.mockRejectedValue(rejects422('Nickname already saved for this item'));
    const user = userEvent.setup();
    renderSettings();
    await screen.findByRole('row', { name: /logs/ });

    await user.click(within(nicknameRow('logs')).getByRole('button', { name: 'Rename logs' }));
    const field = screen.getByLabelText('Nickname');
    await user.clear(field);
    await user.type(field, 'whippy');
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('Nickname already saved for this item');
    expect(screen.getByLabelText('Nickname')).toHaveValue('whippy');
    expect(api.getItemNicknames).toHaveBeenCalledTimes(1);

    await user.keyboard('{Escape}');
    expect(screen.queryByLabelText('Nickname')).toBeNull();
    expect(api.renameItemNickname).toHaveBeenCalledTimes(1);
  });

  it('removes through the shared danger dialog, and the removal can be cancelled', async () => {
    const after = NICKNAMES.filter((row) => row.id !== 1);
    api.getItemNicknames.mockResolvedValueOnce({
      data: { count: NICKNAMES.length, nicknames: NICKNAMES }
    }); // the mount read
    api.getItemNicknames.mockResolvedValueOnce({
      data: { count: after.length, nicknames: after }
    }); // the removal's refetch
    api.getPrices.mockResolvedValue(CATALOGUE);
    const user = userEvent.setup();
    renderSettings();
    await screen.findByRole('row', { name: /whippy/ });

    await user.click(within(nicknameRow('whippy')).getByRole('button', { name: 'Remove whippy' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Remove nickname?' });
    expect(dialog).toHaveTextContent(/Search will no longer match whippy/);

    // Cancel removes nothing.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog', { name: 'Remove nickname?' })).not.toBeInTheDocument();
    expect(api.deleteItemNickname).not.toHaveBeenCalled();

    await user.click(within(nicknameRow('whippy')).getByRole('button', { name: 'Remove whippy' }));
    await user.click(
      within(screen.getByRole('alertdialog', { name: 'Remove nickname?' })).getByRole('button', {
        name: 'Remove'
      })
    );
    expect(api.deleteItemNickname).toHaveBeenCalledWith(1);
    await waitFor(() => expect(api.getItemNicknames).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('status')).toHaveTextContent('Removed whippy.');
    expect(screen.queryByRole('row', { name: /whippy/ })).not.toBeInTheDocument();
  });

  it('says why when a removal fails', async () => {
    api.getItemNicknames.mockResolvedValue({
      data: { count: NICKNAMES.length, nicknames: NICKNAMES }
    });
    api.getPrices.mockResolvedValue(CATALOGUE);
    api.deleteItemNickname.mockRejectedValue(rejects500());
    const user = userEvent.setup();
    renderSettings();
    await screen.findByRole('row', { name: /logs/ });

    await user.click(within(nicknameRow('logs')).getByRole('button', { name: 'Remove logs' }));
    await user.click(
      within(screen.getByRole('alertdialog', { name: 'Remove nickname?' })).getByRole('button', {
        name: 'Remove'
      })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Internal server error');
    // The row stays until the list says otherwise.
    expect(nicknameRow('logs')).toBeInTheDocument();
  });

  it('answers a failed catalogue read with Retry, and the rows keep their names on it', async () => {
    api.getItemNicknames.mockResolvedValue({
      data: { count: NICKNAMES.length, nicknames: NICKNAMES }
    });
    api.getPrices.mockRejectedValueOnce(new Error('offline')); // the list's read
    api.getPrices.mockResolvedValueOnce(CATALOGUE); // the Retry's read
    const user = userEvent.setup();
    renderSettings();
    await screen.findByRole('row', { name: /whippy/ });

    // A failed read knows no name: the em dash, never a made-up one.
    expect(within(nicknameRow('whippy')).getByText('—')).toBeInTheDocument();
    const retry = screen.getAllByRole('button', { name: 'Retry' })[0];
    await user.click(retry);
    expect(await within(nicknameRow('whippy')).findByRole('link', { name: 'Abyssal whip' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/Abyssal%20whip'
    );
  });
});

// The same page in each layout's container: the regions are Sections (a Card,
// a Panel or the Ledger sheet), and the wording never changes between them.
describe('Settings in the three layouts', () => {
  const REGION_CLASSES = [
    'settings-appearance',
    'settings-prices',
    'settings-nicknames',
    'settings-storage',
    'settings-sources'
  ];
  const CONTAINER = { cards: '.card', panels: '.panel', ledger: '.section--ledger' };

  it('renders each region in the layout’s own container and says the same things in all three', async () => {
    const words = {};
    for (const layout of ['cards', 'ledger', 'panels']) {
      const view = renderSettings({ layout });
      await waitFor(() => expect(document.documentElement).toHaveAttribute('data-layout', layout));
      await settled();
      for (const className of REGION_CLASSES) {
        const section = region(className);
        expect(section, className).not.toBeNull();
        expect(section.matches(CONTAINER[layout]), `${className} in ${layout}`).toBe(true);
        expect(section.querySelector('.section-body'), className).not.toBeNull();
      }
      words[layout] = document.querySelector('.settings-page').textContent;
      view.unmount();
    }
    expect(words.ledger).toBe(words.cards);
    expect(words.panels).toBe(words.cards);
  });
});
