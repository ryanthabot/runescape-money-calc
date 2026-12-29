import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { formatDateLong, formatTimestamp, fromStoredUtc } from '../dateTime';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import News from '../pages/News';

// The News & updates page (issue #1470, Goal 9's player-facing half): the
// four tabs over the four read-only routes — warnings over held and watched
// items, the Jagex feed, one announcement's measured impact, and the seasonal
// calendar with an item's track record. Every answer arrives through the api
// mock; no test reaches a backend. The page renders in the Ledger layout (the
// table arrangement) so the assertions read rows; the card arrangement is the
// same columns arranged by the shared table and is covered by the e2e spec.

// A rejected read, shaped as the axios errors the api client raises: no
// message of its own, so the page's fallback wording is what shows.
const axiosError = { response: { data: {} } };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const day = 86400;

const FROST_LINK = 'https://secure.runescape.com/m=news/winter-update-frost-foundry';
const FROST_UPDATE_PAGE = 'https://runescape.wiki/w/Update:Winter%20Update:%20The%20Frost%20Foundry';

const WARNING = {
  api_item_id: '11698',
  item_name: 'Saradomin godsword',
  wiki_url: 'https://runescape.wiki/w/Saradomin%20godsword',
  kinds: ['held'],
  match: 'match',
  announcement: {
    guid: FROST_LINK,
    title: 'Winter Update: The Frost Foundry',
    category: 'Game Updates',
    link: FROST_LINK,
    published_at: '2026-12-18T12:00:00.000Z',
    age_seconds: 3 * day
  },
  update_page: {
    title: 'Update:Winter Update: The Frost Foundry',
    url: FROST_UPDATE_PAGE,
    matched_url: 'https://rs.runescape.com/news/19780-winter-update-frost-foundry',
    fetched_at: '2026-12-21T10:00:00.000Z',
    age_seconds: day
  }
};
const CANDIDATE_WARNING = {
  ...WARNING,
  api_item_id: '4151',
  item_name: 'whip',
  kinds: ['watched'],
  match: 'candidate'
};
const warningsPage = (warnings, extra = {}) => ({
  data: {
    warnings,
    unjoined: [],
    announcements_checked: 1,
    checked_at: '2026-12-21T12:00:00.000Z',
    window_days: 90,
    ...extra
  }
});

const NEWS_ROWS = [
  {
    id: 7,
    guid: FROST_LINK,
    title: 'Winter Update: The Frost Foundry',
    description: 'The Frost Foundry opens its doors.',
    category: 'Game Updates',
    link: FROST_LINK,
    pub_date: '2026-12-18T12:00:00Z',
    enclosure_url: null,
    created_at: '2026-12-18 12:00:05'
  },
  {
    id: 6,
    guid: 'https://secure.runescape.com/m=news/double-xp-weekend',
    title: 'Double XP Weekend Returns',
    description: 'Double XP runs Friday to Monday.',
    category: 'Future Updates',
    link: 'https://secure.runescape.com/m=news/double-xp-weekend',
    pub_date: '2026-12-17T09:30:00Z',
    enclosure_url: null,
    created_at: '2026-12-17 09:30:05'
  }
];
const newsPage = () => ({ data: { news: NEWS_ROWS, total: NEWS_ROWS.length, limit: 50, offset: 0 } });
const harvestPage = () => ({
  data: {
    status: 'done',
    failed_at: null,
    last_success: { status: 'done', harvested_at: '2026-12-21T08:00:00.000Z', imported: 2 }
  }
});

const IMPACT_WINDOW = {
  pre_days: 7,
  post_days: 7,
  pre: { from: '2026-12-11T12:00:00.000Z', to: '2026-12-18T12:00:00.000Z' },
  post: { from: '2026-12-18T12:00:00.000Z', to: '2026-12-25T12:00:00.000Z' },
  from: '2026-12-11T12:00:00.000Z',
  to: '2026-12-25T12:00:00.000Z'
};
const move = (pct, fromPrice, toPrice) => ({
  pct,
  kind: `derived: last stored price 7 days ${pct > 0 ? 'after' : 'before'} publication vs at publication`,
  direction: pct > 0 ? 'up' : 'down',
  from: { at: '2026-12-18T12:00:00.000Z', price: fromPrice, kind: 'latest' },
  to: { at: '2026-12-25T12:00:00.000Z', price: toPrice, kind: 'latest' },
  age: { at: '2026-12-25T12:00:00.000Z', age_seconds: 2 * day }
});
const IMPACT_OK = {
  announcement: { id: 7, guid: FROST_LINK, title: 'Winter Update: The Frost Foundry' },
  as_of: '2026-12-27T00:00:00.000Z',
  status: 'ok',
  windows: IMPACT_WINDOW,
  coverage: { from: '2026-12-11T12:00:00.000Z', to: '2026-12-25T12:00:00.000Z' },
  threshold_pct: 5,
  ranked_by: 'absolute post-window move, descending, then item id ascending',
  total: 2,
  limit: 20,
  items: [
    {
      rank: 1,
      item_id: 4151,
      name: 'Abyssal whip',
      direction: 'up',
      pre_window_move: move(1.2, 1012, 1000),
      post_window_move: move(20, 1012, 1214),
      window: { from: IMPACT_WINDOW.from, to: IMPACT_WINDOW.to }
    },
    {
      rank: 2,
      item_id: 11698,
      name: 'Saradomin godsword',
      direction: 'down',
      pre_window_move: null,
      post_window_move: move(-8.4, 400000, 366400),
      window: { from: IMPACT_WINDOW.from, to: IMPACT_WINDOW.to }
    }
  ]
};
const IMPACT_UNAVAILABLE = {
  announcement: IMPACT_OK.announcement,
  as_of: '2026-12-21T00:00:00.000Z',
  status: 'impact_unavailable',
  reason: 'the post window has not elapsed yet',
  windows: IMPACT_WINDOW,
  post_window_ends_at: '2026-12-25T12:00:00.000Z',
  items: null
};
const IMPACT_NO_COVERAGE = {
  announcement: IMPACT_OK.announcement,
  as_of: '2026-12-21T00:00:00.000Z',
  status: 'insufficient_coverage',
  reason:
    'the stored price history covers 2026-12-20T00:00:00.000Z to 2026-12-21T00:00:00.000Z, which does not span the announcement’s window',
  windows: IMPACT_WINDOW,
  coverage: { from: '2026-12-20T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' },
  items: null
};

const CHRISTMAS_WINDOW = {
  type_id: 'christmas-event',
  type_name: 'Christmas event',
  type_wiki_url: 'https://runescape.wiki/w/Christmas_event',
  wiki_url: 'https://runescape.wiki/w/2026_Christmas_event',
  announcement: null,
  start: '2026-12-08',
  end: '2027-01-03',
  notes: 'The 2026 holiday event.',
  status: 'current',
  ends_in_seconds: 5 * day
};
const DOUBLE_XP_WINDOW = {
  type_id: 'double-xp',
  type_name: 'Double XP',
  type_wiki_url: 'https://runescape.wiki/w/Double_XP',
  wiki_url: 'https://runescape.wiki/w/Double_XP',
  announcement: null,
  start: '2027-02-19',
  end: '2027-03-01',
  notes: '',
  status: 'upcoming',
  starts_in_seconds: 52 * day
};
const SEASONAL_PAGE = {
  attribution: 'Data from the RuneScape Wiki',
  source_url: 'https://runescape.wiki/w/Double_XP',
  accessed: '2026-12-21',
  as_of: '2026-12-29T00:00:00.000Z',
  current: [CHRISTMAS_WINDOW],
  upcoming: [DOUBLE_XP_WINDOW]
};
const trackType = (overrides) => ({
  id: 'double-xp',
  name: 'Double XP',
  wiki_url: 'https://runescape.wiki/w/Double_XP',
  label: 'broken',
  recommended: false,
  hold_rate: 0,
  hold_rate_threshold: 0.6,
  min_observations: 3,
  observed_count: 4,
  held_count: 0,
  means: {
    pre_window_run_up: { value: 0.01, kind: 'mean over observed occurrences', observations: 4 },
    during_window_move: { value: -0.1, kind: 'mean over observed occurrences', observations: 4 },
    post_window_drift: { value: -0.02, kind: 'mean over observed occurrences', observations: 4 }
  },
  occurrences: new Array(49).fill({}),
  ...overrides
});
const SEASONAL_TRACK = {
  ...SEASONAL_PAGE,
  item: { id: 4151, name: 'Abyssal whip' },
  event_types: [
    trackType({}),
    trackType({
      id: 'christmas-event',
      name: 'Christmas event',
      wiki_url: 'https://runescape.wiki/w/Christmas_event',
      label: 'holding',
      recommended: true,
      hold_rate: 1,
      observed_count: 3,
      held_count: 3,
      occurrences: new Array(21).fill({}),
      means: {
        pre_window_run_up: { value: 0.05, kind: 'mean over observed occurrences', observations: 3 },
        during_window_move: { value: 0.2, kind: 'mean over observed occurrences', observations: 3 },
        post_window_drift: { value: 0.04, kind: 'mean over observed occurrences', observations: 3 }
      }
    }),
    trackType({
      id: 'halloween-event',
      name: 'Halloween event',
      wiki_url: 'https://runescape.wiki/w/Halloween_event',
      label: 'insufficient_history',
      recommended: false,
      hold_rate: null,
      observed_count: 0,
      held_count: 0,
      occurrences: new Array(23).fill({}),
      means: {
        pre_window_run_up: { value: null, kind: 'mean over observed occurrences', observations: 0 },
        during_window_move: { value: null, kind: 'mean over observed occurrences', observations: 0 },
        post_window_drift: { value: null, kind: 'mean over observed occurrences', observations: 0 }
      }
    })
  ]
};

const seasonalMock = () => {
  api.getSeasonal.mockImplementation((params) => {
    if (params && params.api_item_id != null) return Promise.resolve({ data: SEASONAL_TRACK });
    return Promise.resolve({ data: SEASONAL_PAGE });
  });
};

async function renderPage() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  const view = render(
    <MemoryRouter>
      <LayoutProvider>
        <News />
      </LayoutProvider>
    </MemoryRouter>
  );
  // The Warnings tab's answer has landed before anything asserts (its
  // skeleton is gone), so a test never races its own render.
  await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  return view;
}

const openTab = async (name) => {
  fireEvent.click(screen.getByRole('tab', { name }));
  await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
};

describe('the page', () => {
  it('offers the four tabs: Warnings, Feed, Updates, Seasonal', async () => {
    vi.mocked(api.getNewsWarnings).mockResolvedValue(warningsPage([]));
    await renderPage();
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Warnings', 'Feed', 'Updates', 'Seasonal']);
    // The header carries the wiki attribution: warnings name wiki Update pages.
    expect(screen.getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
  });

  it('fetches a tab only when it is shown', async () => {
    vi.mocked(api.getNewsWarnings).mockResolvedValue(warningsPage([]));
    vi.mocked(api.getNews).mockResolvedValue(newsPage());
    vi.mocked(api.getNewsHarvestStatus).mockResolvedValue(harvestPage());
    await renderPage();
    expect(api.getNews).not.toHaveBeenCalled();
    await openTab('Feed');
    expect(api.getNews).toHaveBeenCalledTimes(1);
    expect(api.getNewsHarvestStatus).toHaveBeenCalledTimes(1);
  });
});

describe('the Warnings tab', () => {
  beforeEach(() => {
    vi.mocked(api.getNewsWarnings).mockResolvedValue(warningsPage([WARNING, CANDIDATE_WARNING]));
  });

  it('shows a held item with its match badge, the announcement and the wiki page', async () => {
    await renderPage();
    const row = screen.getByRole('link', { name: 'Saradomin godsword' }).closest('tr');
    expect(row).not.toBeNull();
    // The item's name opens the item page.
    expect(screen.getByRole('link', { name: 'Saradomin godsword' })).toHaveAttribute(
      'href',
      '/search?item=11698'
    );
    expect(within(row).getByText('Held')).toBeInTheDocument();
    const matchBadge = within(row).getByText('Match');
    expect(matchBadge).toHaveAttribute('data-variant', 'warning');
    // The announcement reads as an external link with its age beside it.
    const announcement = within(row).getByRole('link', { name: 'Winter Update: The Frost Foundry' });
    expect(announcement).toHaveAttribute('href', FROST_LINK);
    expect(announcement).toHaveAttribute('target', '_blank');
    expect(announcement).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(within(row).getByText('3 days ago')).toBeInTheDocument();
    // The wiki Update page is the canonical page address, opening outside.
    const wiki = within(row).getByRole('link', {
      name: 'Update:Winter Update: The Frost Foundry'
    });
    expect(wiki).toHaveAttribute('href', FROST_UPDATE_PAGE);
    expect(wiki).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
    expect(within(row).getByText('page read 1 day ago')).toBeInTheDocument();
    expect(screen.getByText('2 warnings')).toBeInTheDocument();
  });

  it('labels a watched item the page names only as a candidate', async () => {
    await renderPage();
    const row = screen.getByRole('link', { name: 'whip' }).closest('tr');
    expect(within(row).getByText('Watched')).toBeInTheDocument();
    const candidate = within(row).getByText('Candidate');
    expect(candidate).toHaveAttribute('data-variant', 'neutral');
  });

  it('says when announcements in the window have no joined page', async () => {
    vi.mocked(api.getNewsWarnings).mockResolvedValue(
      warningsPage([WARNING], {
        unjoined: [{ guid: 'g6', title: 'Double XP Weekend Returns', link: 'x', published_at: '2026-12-17T09:30:00Z' }]
      })
    );
    await renderPage();
    expect(
      screen.getByText('1 announcement in the window has no matching wiki Update page yet.')
    ).toBeInTheDocument();
  });

  it('teaches the next action when nothing is held or watched', async () => {
    vi.mocked(api.getNewsWarnings).mockResolvedValue(warningsPage([]));
    await renderPage();
    expect(screen.getByText('No warnings')).toBeInTheDocument();
    expect(screen.getByText(/checked against every game update/)).toBeInTheDocument();
  });

  it('fails with a Retry that reads the route again', async () => {
    vi.mocked(api.getNewsWarnings).mockRejectedValueOnce(axiosError);
    await renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to load warnings');
    expect(api.getNewsWarnings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Saradomin godsword')).toBeInTheDocument());
    expect(api.getNewsWarnings).toHaveBeenCalledTimes(2);
  });
});

describe('the Feed tab', () => {
  beforeEach(() => {
    vi.mocked(api.getNewsWarnings).mockResolvedValue(warningsPage([]));
    vi.mocked(api.getNews).mockResolvedValue(newsPage());
    vi.mocked(api.getNewsHarvestStatus).mockResolvedValue(harvestPage());
  });

  it('lists the stored announcements with their category and publication', async () => {
    await renderPage();
    await openTab('Feed');
    const frost = screen.getByRole('link', { name: 'Winter Update: The Frost Foundry' });
    expect(frost).toHaveAttribute('href', FROST_LINK);
    expect(frost).toHaveAttribute('target', '_blank');
    expect(frost).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(screen.getByText('The Frost Foundry opens its doors.')).toBeInTheDocument();
    expect(screen.getByText('Game Updates')).toBeInTheDocument();
    expect(screen.getByText('Future Updates')).toBeInTheDocument();
    expect(
      screen.getByText(formatTimestamp(fromStoredUtc('2026-12-18T12:00:00Z')))
    ).toBeInTheDocument();
    expect(screen.getByText('2 announcements')).toBeInTheDocument();
  });

  it('ages the feed by the last successful harvest', async () => {
    await renderPage();
    await openTab('Feed');
    // The one labelled chip on the tab ages the feed by the harvest stamp.
    const chip = document.querySelector('.rs-data-status--labelled');
    expect(chip).not.toBeNull();
    expect(chip.textContent).toMatch(/Feed/);
    expect(chip.textContent).toMatch(/Live · updated|Stale · \d+ days/);
  });

  it('fails with a Retry', async () => {
    vi.mocked(api.getNews).mockRejectedValueOnce(axiosError);
    await renderPage();
    await openTab('Feed');
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to load the news feed');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Winter Update: The Frost Foundry')).toBeInTheDocument());
    expect(api.getNews).toHaveBeenCalledTimes(2);
  });
});

describe('the Updates tab', () => {
  beforeEach(() => {
    vi.mocked(api.getNewsWarnings).mockResolvedValue(warningsPage([]));
    vi.mocked(api.getNews).mockResolvedValue(newsPage());
    api.getNewsImpact.mockImplementation(() => Promise.resolve({ data: IMPACT_OK }));
  });

  it('measures the newest announcement and ranks its movers', async () => {
    await renderPage();
    await openTab('Updates');
    await waitFor(() => expect(screen.getByText('Abyssal whip')).toBeInTheDocument());
    // The newest announcement is picked for the player.
    const selected = within(screen.getByRole('combobox')).getByRole('option', { selected: true });
    expect(selected).toHaveAttribute('value', '7');
    expect(api.getNewsImpact).toHaveBeenCalledWith(7);
    const ranked = document.querySelectorAll('.rs-ranked-item');
    expect(ranked).toHaveLength(2);
    // The ranked list leads with the post-window move, the run-up beside it.
    expect(screen.getByText('+20.0%')).toBeInTheDocument();
    expect(screen.getByText('+1.2%')).toBeInTheDocument();
    expect(screen.getByText('-8.4%')).toBeInTheDocument();
    expect(
      screen.getByText(
        `Measured from ${formatDateLong(IMPACT_WINDOW.pre.from)} to ${formatDateLong(IMPACT_WINDOW.post.to)} · items moving 5% or more after publication · ranked by the size of the move`
      )
    ).toBeInTheDocument();
  });

  it('says when the announcement is too recent to measure', async () => {
    api.getNewsImpact.mockImplementation(() => Promise.resolve({ data: IMPACT_UNAVAILABLE }));
    await renderPage();
    await openTab('Updates');
    expect(screen.getByText('Too soon')).toBeInTheDocument();
    expect(screen.getByText('the post window has not elapsed yet')).toBeInTheDocument();
    expect(screen.getByText(`Measurable from ${formatDateLong(IMPACT_UNAVAILABLE.post_window_ends_at)}.`)).toBeInTheDocument();
  });

  it('names the covered range when the history does not span the window', async () => {
    api.getNewsImpact.mockImplementation(() => Promise.resolve({ data: IMPACT_NO_COVERAGE }));
    await renderPage();
    await openTab('Updates');
    expect(screen.getByText('Not enough history')).toBeInTheDocument();
    expect(
      screen.getByText(
        /which does not span the announcement.s window/
      )
    ).toBeInTheDocument();
  });

  it('retries a failed measurement for the same announcement', async () => {
    api.getNewsImpact.mockImplementation(() => Promise.reject(axiosError));
    await renderPage();
    await openTab('Updates');
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to measure the update impact');
    expect(api.getNewsImpact).toHaveBeenCalledTimes(1);
    api.getNewsImpact.mockImplementation(() => Promise.resolve({ data: IMPACT_OK }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Abyssal whip')).toBeInTheDocument());
    expect(api.getNewsImpact).toHaveBeenNthCalledWith(2, 7);
  });

  it('measures another announcement when the player picks one', async () => {
    await renderPage();
    await openTab('Updates');
    await waitFor(() => expect(screen.getByText('Abyssal whip')).toBeInTheDocument());
    api.getNewsImpact.mockClear();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '6' } });
    await waitFor(() => expect(api.getNewsImpact).toHaveBeenCalledWith(6));
    const selected = within(screen.getByRole('combobox')).getByRole('option', { selected: true });
    expect(selected).toHaveAttribute('value', '6');
  });

  it('retries the announcement list on its own', async () => {
    vi.mocked(api.getNews).mockRejectedValueOnce(axiosError);
    await renderPage();
    await openTab('Updates');
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to load the announcements');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Abyssal whip')).toBeInTheDocument());
  });
});

describe('the Seasonal tab', () => {
  beforeEach(() => {
    vi.mocked(api.getNewsWarnings).mockResolvedValue(warningsPage([]));
    seasonalMock();
    vi.mocked(api.searchItems).mockResolvedValue({
      data: { items: [{ id: 4151, name: 'Abyssal whip', icon: null, wiki_url: null }] }
    });
  });

  it('shows the calendar with current and upcoming windows and their wiki pages', async () => {
    await renderPage();
    await openTab('Seasonal');
    const currentRow = screen.getByText('Christmas event').closest('tr');
    expect(within(currentRow).getByText('Current')).toBeInTheDocument();
    expect(within(currentRow).getByText(/ends in 5 days$/)).toBeInTheDocument();
    expect(
      within(currentRow).getByText(`${formatDateLong('2026-12-08')} → ${formatDateLong('2027-01-03')}`)
    ).toBeInTheDocument();
    expect(within(currentRow).getByRole('link', { name: 'Christmas event on the RuneScape Wiki' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/2026_Christmas_event'
    );
    const upcomingRow = screen.getByText('Double XP').closest('tr');
    expect(within(upcomingRow).getByText('Upcoming')).toBeInTheDocument();
    expect(within(upcomingRow).getByText(/starts in 52 days$/)).toBeInTheDocument();
    // The calendar's age chip carries the harvest day under its own label.
    const chip = screen.getByText('Calendar').closest('.rs-data-status');
    expect(chip).not.toBeNull();
    expect(chip.textContent).toMatch(/Live · updated|Stale · \d+ days/);
  });

  it('measures a picked item and labels a broken pattern as not recommended', async () => {
    await renderPage();
    await openTab('Seasonal');
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Pick an item'), 'whip');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pick this item' })).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Pick this item' }));
    await waitFor(() => expect(screen.getByText('Abyssal whip around 3 event types')).toBeInTheDocument());
    expect(api.getSeasonal).toHaveBeenCalledWith({ api_item_id: 4151 });

    const brokenRow = screen.getByText('Broken').closest('tr');
    expect(screen.getByText('Broken')).toHaveAttribute('data-variant', 'error');
    expect(within(brokenRow).getByText('Not recommended')).toBeInTheDocument();
    expect(within(brokenRow).getByText('0%')).toBeInTheDocument();
    expect(within(brokenRow).getByText('0 of 4 observed of 49')).toBeInTheDocument();
    expect(within(brokenRow).getByText('-10.0%')).toBeInTheDocument();

    const holdingRow = screen.getByText('Holding').closest('tr');
    expect(screen.getByText('Holding')).toHaveAttribute('data-variant', 'success');
    expect(within(holdingRow).getByText('Recommended')).toBeInTheDocument();
    expect(within(holdingRow).getByText('100%')).toBeInTheDocument();
    expect(within(holdingRow).getByText('+20.0%')).toBeInTheDocument();

    const unknownRow = screen.getByText('Insufficient history').closest('tr');
    expect(within(unknownRow).getByText('Not recommended')).toBeInTheDocument();
    expect(within(unknownRow).getAllByText('—').length).toBeGreaterThan(0);
  });

  it('retries a failed calendar read', async () => {
    api.getSeasonal.mockImplementation(() => Promise.reject(axiosError));
    await renderPage();
    await openTab('Seasonal');
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to load the seasonal calendar');
    seasonalMock();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Christmas event')).toBeInTheDocument());
  });

  it('retries a failed track record for the picked item', async () => {
    // The calendar keeps answering while the per-item read fails.
    api.getSeasonal.mockImplementation((params) => {
      if (params && params.api_item_id != null) return Promise.reject(axiosError);
      return Promise.resolve({ data: SEASONAL_PAGE });
    });
    await renderPage();
    await openTab('Seasonal');
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Pick an item'), 'whip');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pick this item' })).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Pick this item' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to measure the seasonal track record'
    );
    api.getSeasonal.mockImplementation((params) => {
      if (params && params.api_item_id != null) return Promise.resolve({ data: SEASONAL_TRACK });
      return Promise.resolve({ data: SEASONAL_PAGE });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Abyssal whip around 3 event types')).toBeInTheDocument());
  });
});
