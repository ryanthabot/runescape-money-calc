import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import * as api from '../api';
import {
  STALE_AFTER_MS,
  STATUS_POLL_MS,
  DataStatus,
  DataStatusSkeleton,
  MarketStatusProvider,
  PageDataStatus,
  archiveCaptureState,
  describeArchiveCoverage,
  describeDataStatus,
  guidePricesUpdatedAt,
  statusUpdatedAt,
  useMarketStatus
} from '../components/DataStatus';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// A fixed local clock: 19 Dec 2026, 14:05.
const NOW = new Date(2026, 11, 19, 14, 5).getTime();
const ago = (ms) => new Date(NOW - ms).toISOString();

describe('describeDataStatus', () => {
  it('is 48 hours after the fetch that a price turns stale', () => {
    expect(STALE_AFTER_MS).toBe(48 * HOUR);
  });

  it('says so when nothing was ever fetched', () => {
    for (const value of [null, undefined, '', 'not a date', NaN]) {
      expect(describeDataStatus(value, { now: NOW }), String(value)).toEqual({
        state: 'none',
        tone: 'neutral',
        text: 'No data yet'
      });
    }
  });

  it('live: names the clock time of a fetch made today', () => {
    expect(describeDataStatus(ago(2 * MINUTE), { now: NOW })).toEqual({
      state: 'live',
      tone: 'neutral',
      text: 'Live · updated 14:03'
    });
  });

  it('live: names the day and time of a fetch that was not today', () => {
    // Yesterday morning: 29 hours old, inside the 48-hour line.
    expect(describeDataStatus(new Date(2026, 11, 18, 9, 5).toISOString(), { now: NOW })).toEqual({
      state: 'live',
      tone: 'neutral',
      text: 'Live · updated 18 Dec, 09:05'
    });
  });

  it('stale: counts the days once 48 hours have passed, at the boundary included', () => {
    expect(describeDataStatus(ago(3 * DAY + HOUR), { now: NOW })).toEqual({
      state: 'stale',
      tone: 'warning',
      text: 'Stale · 3 days'
    });
    expect(describeDataStatus(ago(STALE_AFTER_MS), { now: NOW })).toEqual({
      state: 'stale',
      tone: 'warning',
      text: 'Stale · 2 days'
    });
    // One minute short of the boundary it is still live.
    expect(describeDataStatus(ago(STALE_AFTER_MS - MINUTE), { now: NOW }).state).toBe('live');
    // A third day exactly is still "3 days"; the count never rounds up.
    expect(describeDataStatus(ago(3 * DAY), { now: NOW }).text).toBe('Stale · 3 days');
  });

  it('a failed refresh is said, with the age of the figures still shown', () => {
    expect(describeDataStatus(ago(16 * MINUTE), { failed: true, now: NOW })).toEqual({
      state: 'failed',
      tone: 'warning',
      text: 'Refresh failed · 16 min old'
    });
    expect(describeDataStatus(ago(2 * HOUR), { failed: true, now: NOW }).text).toBe(
      'Refresh failed · 2 hr old'
    );
    expect(describeDataStatus(ago(30 * HOUR), { failed: true, now: NOW }).text).toBe(
      'Refresh failed · 1 day old'
    );
  });

  it('a fetch from just now reads as just now, even after a failed refresh', () => {
    // A clock a little behind the backend's puts the fetch in the future.
    expect(describeDataStatus(new Date(NOW + 5 * 1000).toISOString(), { failed: true, now: NOW }).text).toBe(
      'Refresh failed · just now'
    );
    expect(describeDataStatus(new Date(NOW + 5 * 1000).toISOString(), { now: NOW }).text).toBe(
      'Live · updated 14:05'
    );
  });

  it('stale wins over failed: the age is the more useful truth', () => {
    expect(describeDataStatus(ago(4 * DAY), { failed: true, now: NOW })).toEqual({
      state: 'stale',
      tone: 'warning',
      text: 'Stale · 4 days'
    });
  });

  it('accepts a Date or epoch milliseconds as well as an ISO string', () => {
    const time = ago(HOUR);
    const expected = describeDataStatus(time, { now: NOW });
    expect(describeDataStatus(new Date(time), { now: NOW })).toEqual(expected);
    expect(describeDataStatus(new Date(time).getTime(), { now: NOW })).toEqual(expected);
  });

  it('the shell ages the app by its newest successful refresh of any kind', () => {
    const snapshot = ago(HOUR);
    const live = ago(5 * MINUTE);
    const guide = ago(70 * MINUTE);
    expect(statusUpdatedAt({ last_snapshot: snapshot, last_live_prices: live })).toBe(
      new Date(live).getTime()
    );
    expect(statusUpdatedAt({ last_snapshot: live, last_live_prices: snapshot })).toBe(
      new Date(live).getTime()
    );
    expect(statusUpdatedAt({ last_snapshot: snapshot, last_live_prices: null })).toBe(
      new Date(snapshot).getTime()
    );
    expect(statusUpdatedAt({ last_live_prices: live })).toBe(new Date(live).getTime());
    // The guide prices are a price source too: the catalogue's fetch can be
    // the newest moment, and a lone guide fetch is a moment, not 'No data yet'.
    expect(statusUpdatedAt({ last_guide_prices: guide })).toBe(new Date(guide).getTime());
    expect(
      statusUpdatedAt({ last_snapshot: snapshot, last_live_prices: live, last_guide_prices: guide })
    ).toBe(new Date(live).getTime());
    expect(
      statusUpdatedAt({ last_snapshot: guide, last_live_prices: guide, last_guide_prices: live })
    ).toBe(new Date(live).getTime());
    expect(statusUpdatedAt({})).toBeNull();
    expect(statusUpdatedAt(null)).toBeNull();
  });

  it('a fresh install with only the guide prices reads live, not No data yet beside the table chip', () => {
    // GET /api/market/status just after a table read warmed the catalogue: no
    // snapshot and no live fetch yet, the guide prices fetched. The open
    // table's chip ages the same catalogue instant (price_meta.fetched_at).
    const guide = ago(HOUR);
    const status = {
      last_snapshot: null,
      last_live_prices: null,
      last_guide_prices: guide,
      last_refresh_failed: false
    };
    const footer = describeDataStatus(statusUpdatedAt(status), { now: NOW });
    expect(footer.state).toBe('live');
    expect(footer.state).toBe(describeDataStatus(guide, { now: NOW }).state);
    expect(statusUpdatedAt(status)).toBeGreaterThanOrEqual(Date.parse(guide));
  });

  it('a page ages its guide prices by the catalogue fetch, falling back to the last snapshot', () => {
    const catalogue = ago(70 * MINUTE);
    const snapshot = ago(HOUR);
    expect(guidePricesUpdatedAt({ last_guide_prices: catalogue, last_snapshot: snapshot })).toBe(
      new Date(catalogue).getTime()
    );
    expect(guidePricesUpdatedAt({ last_snapshot: snapshot })).toBe(new Date(snapshot).getTime());
    expect(guidePricesUpdatedAt({})).toBeNull();
  });
});

describe('archiveCaptureState', () => {
  it('is null when the status does not carry the archive fields (an older backend)', () => {
    expect(archiveCaptureState(null)).toBeNull();
    expect(archiveCaptureState(undefined)).toBeNull();
    expect(archiveCaptureState({ last_snapshot: ago(HOUR), last_live_prices: ago(MINUTE) })).toBeNull();
  });

  it('is null before the archive has an outcome: no false "No data yet" on every launch', () => {
    expect(
      archiveCaptureState({ last_archive_capture_attempt: null, last_archive_capture: null, archive_capture_failed_at: null })
    ).toBeNull();
    expect(archiveCaptureState({ last_archive_capture: null })).toBeNull();
  });

  it('is aged by the last successful capture, not warning while none failed after it', () => {
    const captured = ago(2 * HOUR);
    expect(
      archiveCaptureState({
        last_archive_capture_attempt: ago(90 * MINUTE),
        last_archive_capture: captured,
        archive_capture_failed_at: null
      })
    ).toEqual({ updatedAt: new Date(captured).getTime(), failed: false });
    // A failure the next success cleared is history, not a warning.
    expect(archiveCaptureState({ last_archive_capture: captured, archive_capture_failed_at: ago(3 * HOUR) })).toEqual({
      updatedAt: new Date(captured).getTime(),
      failed: false
    });
  });

  it('warns when the last failure is newer than the last success', () => {
    const captured = ago(3 * HOUR);
    const failed = ago(HOUR);
    expect(archiveCaptureState({ last_archive_capture: captured, archive_capture_failed_at: failed })).toEqual({
      updatedAt: new Date(captured).getTime(),
      failed: true
    });
  });

  it('warns with the failure’s age when there was never a success', () => {
    const failed = ago(30 * MINUTE);
    expect(archiveCaptureState({ last_archive_capture: null, archive_capture_failed_at: failed })).toEqual({
      updatedAt: new Date(failed).getTime(),
      failed: true
    });
  });

  it('ignores values that name no moment', () => {
    expect(archiveCaptureState({ last_archive_capture: 'not a date', archive_capture_failed_at: null })).toBeNull();
    const failed = ago(HOUR);
    expect(archiveCaptureState({ last_archive_capture: '', archive_capture_failed_at: failed })).toEqual({
      updatedAt: new Date(failed).getTime(),
      failed: true
    });
  });

  it('never changes the moment the price chip ages by', () => {
    const snapshot = ago(HOUR);
    const live = ago(2 * HOUR);
    const status = {
      last_snapshot: snapshot,
      last_live_prices: live,
      last_archive_capture: ago(5 * MINUTE),
      archive_capture_failed_at: null
    };
    expect(statusUpdatedAt(status)).toBe(new Date(snapshot).getTime());
    expect(statusUpdatedAt({ ...status, last_archive_capture: ago(3 * DAY) })).toBe(new Date(snapshot).getTime());
  });
});

describe('describeArchiveCoverage', () => {
  it('says the empty archive in words at rows 0', () => {
    expect(
      describeArchiveCoverage({ rows: 0, items: 0, first_captured_at: null, last_captured_at: null, span_days: 0 })
    ).toBe('Archive is empty');
  });

  it('reads the span and the item count in words, with the count in thousands separators', () => {
    expect(
      describeArchiveCoverage({
        rows: 12345,
        items: 3410,
        first_captured_at: '2026-11-29T01:00:02.000Z',
        last_captured_at: '2026-12-11T01:00:02.000Z',
        span_days: 12
      })
    ).toBe('Archive covers 12 days · 3,410 items');
  });

  it('singularises a one-day, one-item archive', () => {
    expect(
      describeArchiveCoverage({ rows: 1, items: 1, first_captured_at: '2026-12-10T00:00:00.000Z', last_captured_at: '2026-12-11T00:00:00.000Z', span_days: 1 })
    ).toBe('Archive covers 1 day · 1 item');
  });

  it('is null when there is no coverage object: an unknown reach never reads as empty', () => {
    expect(describeArchiveCoverage(null)).toBeNull();
    expect(describeArchiveCoverage(undefined)).toBeNull();
    expect(describeArchiveCoverage('archive')).toBeNull();
    // An older backend sends the capture stamps but no coverage object.
    expect(describeArchiveCoverage({ last_archive_capture: ago(HOUR) })).toBeNull();
    // A shaped object with an unusable field is no coverage either.
    expect(describeArchiveCoverage({ rows: 5, items: 2, span_days: undefined })).toBeNull();
  });
});

describe('DataStatus', () => {
  it('is a dot and the status text', () => {
    const { container } = render(<DataStatus updatedAt={ago(2 * MINUTE)} now={NOW} />);
    const chip = container.querySelector('.rs-data-status');
    expect(chip).toHaveAttribute('data-state', 'live');
    expect(chip).toHaveClass('rs-data-status--neutral');
    expect(chip).not.toHaveClass('rs-data-status--warning');
    expect(screen.getByText('Live · updated 14:03')).toBeInTheDocument();
    // The dot is decoration: the words carry the state.
    expect(chip.querySelector('.rs-data-status-dot')).toHaveAttribute('aria-hidden', 'true');
  });

  it('turns amber, as a class, once the figures are 48 hours old', () => {
    const { container } = render(<DataStatus updatedAt={ago(3 * DAY)} now={NOW} />);
    const chip = container.querySelector('.rs-data-status');
    expect(screen.getByText('Stale · 3 days')).toBeInTheDocument();
    expect(chip).toHaveClass('rs-data-status--warning');
    expect(chip).toHaveAttribute('data-state', 'stale');
  });

  it('turns amber when the last refresh failed', () => {
    const { container } = render(<DataStatus updatedAt={ago(HOUR)} failed now={NOW} />);
    expect(container.querySelector('.rs-data-status')).toHaveClass('rs-data-status--warning');
    expect(screen.getByText('Refresh failed · 1 hr old')).toBeInTheDocument();
  });

  it('names the figures it ages when a page gives it a label', () => {
    render(<DataStatus updatedAt={ago(HOUR)} now={NOW} label="Guide prices" />);
    const label = screen.getByText('Guide prices');
    expect(label).toHaveClass('rs-data-status-label');
    expect(label.closest('.rs-data-status')).toHaveTextContent('Guide pricesLive · updated 13:05');
  });

  it('says the status could not be read rather than making an age up', () => {
    const { container } = render(<DataStatus unavailable updatedAt={ago(HOUR)} now={NOW} />);
    expect(screen.getByText('Status unavailable')).toBeInTheDocument();
    expect(container.querySelector('.rs-data-status')).toHaveAttribute('data-state', 'unavailable');
    expect(screen.queryByText(/Live|Stale|failed/)).toBeNull();
  });

  it('keeps the chip shape while the status is being read', () => {
    const { container } = render(<DataStatusSkeleton />);
    const chip = container.querySelector('.rs-data-status');
    expect(chip).toHaveAttribute('role', 'status');
    expect(chip).toHaveAttribute('aria-label', 'Checking data status');
    expect(chip.querySelector('.skeleton-line')).toBeInTheDocument();
  });
});

// A page reads the shell's status through the hook; a small probe exposes it.
function StatusProbe() {
  const { state, status } = useMarketStatus();
  return <output data-testid="probe">{JSON.stringify({ state, status })}</output>;
}

const readProbe = () => JSON.parse(screen.getByTestId('probe').textContent);

describe('MarketStatusProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the status once on mount and not again on a re-render', async () => {
    const status = { last_snapshot: ago(HOUR), last_live_prices: null, last_guide_prices: null, last_refresh_failed: false };
    api.getMarketStatus.mockResolvedValue({ data: status });
    const { rerender } = render(
      <MarketStatusProvider>
        <StatusProbe />
      </MarketStatusProvider>
    );
    expect(readProbe()).toEqual({ state: 'loading', status: null });

    await waitFor(() => expect(readProbe()).toEqual({ state: 'ready', status }));
    rerender(
      <MarketStatusProvider>
        <StatusProbe />
      </MarketStatusProvider>
    );
    expect(api.getMarketStatus).toHaveBeenCalledTimes(1);
  });

  it('re-reads it on a slow schedule', async () => {
    vi.useFakeTimers();
    api.getMarketStatus.mockResolvedValue({ data: { last_refresh_failed: false } });
    render(
      <MarketStatusProvider>
        <StatusProbe />
      </MarketStatusProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.getMarketStatus).toHaveBeenCalledTimes(1);

    expect(STATUS_POLL_MS).toBe(5 * MINUTE);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_POLL_MS - 1000);
    });
    expect(api.getMarketStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(api.getMarketStatus).toHaveBeenCalledTimes(2);
  });

  it('drops a read that is still in flight when a newer one starts', async () => {
    let resolveFirst;
    let resolveSecond;
    api.getMarketStatus
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    render(
      <MarketStatusProvider>
        <StatusProbe />
      </MarketStatusProvider>
    );
    // The window regains focus while the first read is still out: a second
    // read starts, and it is the one that counts.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(api.getMarketStatus).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveSecond({ data: { last_refresh_failed: false, marker: 'new' } });
      await Promise.resolve();
    });
    expect(readProbe().status).toEqual({ last_refresh_failed: false, marker: 'new' });

    // The first read lands last and must not replace the newer answer.
    await act(async () => {
      resolveFirst({ data: { last_refresh_failed: true, marker: 'old' } });
      await Promise.resolve();
    });
    expect(readProbe().status).toEqual({ last_refresh_failed: false, marker: 'new' });
  });

  it('reports an unreadable status as an error, never as fresh data', async () => {
    api.getMarketStatus.mockRejectedValue(new Error('backend down'));
    render(
      <MarketStatusProvider>
        <StatusProbe />
      </MarketStatusProvider>
    );
    await waitFor(() => expect(readProbe()).toEqual({ state: 'error', status: null }));
  });

  it('re-reads when the window becomes visible again, and not when it is hidden', async () => {
    api.getMarketStatus.mockResolvedValue({ data: {} });
    render(
      <MarketStatusProvider>
        <StatusProbe />
      </MarketStatusProvider>
    );
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalledTimes(1));

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(api.getMarketStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(api.getMarketStatus).toHaveBeenCalledTimes(2);
  });

  it('stops reading when it unmounts', async () => {
    vi.useFakeTimers();
    api.getMarketStatus.mockResolvedValue({ data: {} });
    const { unmount } = render(
      <MarketStatusProvider>
        <StatusProbe />
      </MarketStatusProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 3);
    });
    expect(api.getMarketStatus).toHaveBeenCalledTimes(1);
  });
});

describe('PageDataStatus', () => {
  const status = (overrides) => ({
    last_snapshot: ago(HOUR),
    last_live_prices: ago(5 * MINUTE),
    last_guide_prices: ago(70 * MINUTE),
    last_refresh_failed: false,
    ...overrides
  });

  async function renderPage(response, pageFigures) {
    api.getMarketStatus.mockResolvedValue({ data: response });
    const view = render(
      <MarketStatusProvider>
        <PageDataStatus updatedAt={pageFigures} label="Guide prices" />
      </MarketStatusProvider>
    );
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalled());
    return view;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // The chip inside the provider ages against the clock (PageDataStatus
    // takes no `now`), so its tests run against the fixture clock above.
    // shouldAdvanceTime keeps waitFor's polling timers running.
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the page its own chip when its figures are older than the shell status', async () => {
    const { container } = await renderPage(status(), ago(70 * MINUTE));
    await waitFor(() => expect(container.querySelector('.rs-data-status')).not.toBeNull());
    expect(container.querySelector('.rs-data-status')).toHaveTextContent('Guide pricesLive · updated 12:55');
  });

  it('shows nothing when the page is as fresh as the app', async () => {
    const { container } = await renderPage(status(), ago(5 * MINUTE));
    // The provider has answered (the probe below would see it): give the chip
    // every chance to appear before holding it to nothing.
    await waitFor(() => expect(api.getMarketStatus).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector('.rs-data-status')).toBeNull();
  });

  it("a stale page says so in its chip, in the shell's words", async () => {
    const { container } = await renderPage(status({ last_guide_prices: ago(3 * DAY) }), ago(3 * DAY));
    await waitFor(() => expect(container.querySelector('.rs-data-status')).not.toBeNull());
    expect(container.querySelector('.rs-data-status')).toHaveTextContent('Guide pricesStale · 3 days');
    expect(container.querySelector('.rs-data-status')).toHaveClass('rs-data-status--warning');
  });

  it('shows nothing outside the shell, where there is no status to compare with', () => {
    const { container } = render(<PageDataStatus updatedAt={ago(3 * DAY)} label="Guide prices" />);
    expect(api.getMarketStatus).not.toHaveBeenCalled();
    expect(container.querySelector('.rs-data-status')).toBeNull();
  });
});
