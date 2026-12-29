import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getMarketStatus } from '../api';
import { toMilliseconds, formatClock, formatTimeAgo } from '../timeAgo';

// The status of the app's data, from GET /api/market/status (a read that never
// starts a refresh), and the chip that says how old the prices are
// (docs/design/direction.md, section 2.2). The shell reads the status on a
// slow schedule and offers it to every page through context; the chip sits in
// the shell's footer, and a page whose figures are older than it shows the
// same chip in its own header with a label naming those figures.

// A price is stale after 48 hours (the vision: "a price is stale after 48
// hours and labelled so").
export const STALE_AFTER_MS = 48 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// How often the shell re-reads the status: a local read of stored facts, on a
// slow schedule of its own (the live feed refreshes faster than this while the
// app is in use, and the chip simply shows the newest fetch it sees).
export const STATUS_POLL_MS = 5 * 60 * 1000;

const noop = () => {};

// What a page sees outside the shell: no status, and a refresh that asks for
// nothing.
const IDLE_STATUS = Object.freeze({ state: 'idle', status: null, refresh: noop });

// The newest of a few moments (null when none is known).
function newest(...values) {
  let latest = null;
  for (const value of values) {
    const time = toMilliseconds(value);
    if (time !== null && (latest === null || time > latest)) latest = time;
  }
  return latest;
}

// The moment the shell's chip ages: the newest of the last snapshot, the last
// live-price fetch and the catalogue's last fetch (the guide prices the open
// tables show). The app's prices are as fresh as its latest successful
// refresh of any kind, so the footer is never older than a table's own chip.
export function statusUpdatedAt(status) {
  return newest(status?.last_snapshot, status?.last_live_prices, status?.last_guide_prices);
}

// The archive capture's own state, for its chip beside the price chip: aged by
// the last successful capture, warning when the last failure is newer. Null
// when the status carries no archive fields (an older backend), or when there
// is no outcome to show: the capture's outcome is this process's memory, empty
// at every launch, so a "No data yet" chip would be a false alarm on every
// start. With a failure but no success ever, the failure's moment is the only
// age there is, and the chip warns with it rather than reading as no data.
export function archiveCaptureState(status) {
  if (!status) return null;
  if (!('last_archive_capture' in status) && !('archive_capture_failed_at' in status)) return null;
  const capturedAt = toMilliseconds(status.last_archive_capture);
  const failedAt = toMilliseconds(status.archive_capture_failed_at);
  if (capturedAt === null && failedAt === null) return null;
  return {
    updatedAt: capturedAt ?? failedAt,
    failed: failedAt !== null && (capturedAt === null || failedAt > capturedAt)
  };
}

// The archive's coverage in words (issue #1475), for the footer chip's
// tooltip and the Settings page's data section: "Archive covers 12 days ·
// 3,410 items", or "Archive is empty" when the store holds nothing. Null when
// the status carries no coverage object — an older backend, or a status that
// could not be read: an unknown reach shows nothing rather than reading as
// empty, which only a store that answered rows: 0 is.
export function describeArchiveCoverage(archive) {
  if (!archive || typeof archive !== 'object') return null;
  const { rows, items, span_days: spanDays } = archive;
  if (!Number.isFinite(rows) || !Number.isFinite(items) || !Number.isFinite(spanDays)) return null;
  if (rows === 0) return 'Archive is empty';
  const days = spanDays === 1 ? 'day' : 'days';
  const noun = items === 1 ? 'item' : 'items';
  return `Archive covers ${spanDays} ${days} · ${items.toLocaleString('en-US')} ${noun}`;
}

// The moment a page ages when its figures are the catalogue's guide prices:
// the last successful fetch of the catalogue, falling back to the last
// snapshot (persisted, so it survives a restart) before this run fetched one.
export function guidePricesUpdatedAt(status) {
  return toMilliseconds(status?.last_guide_prices) ?? toMilliseconds(status?.last_snapshot);
}

/**
 * The one description of a data status, from the moment its figures were last
 * fetched. Pure, so the chip's wording is pinned without a clock:
 *
 * - nothing fetched yet:   No data yet
 * - 48 hours old or more:  Stale · 3 days          (the dot turns amber)
 * - the last refresh failed: Refresh failed · 2 hr old (amber; the last known
 *   figures are still shown, with their age)
 * - otherwise:             Live · updated 12:04, or `updated 16 Dec, 09:05`
 *   when the fetch was not today
 */
export function describeDataStatus(updatedAt, { failed = false, now = Date.now() } = {}) {
  const time = toMilliseconds(updatedAt);
  if (time === null) return { state: 'none', tone: 'neutral', text: 'No data yet' };

  const age = Math.max(0, now - time);
  if (age >= STALE_AFTER_MS) {
    const days = Math.floor(age / DAY_MS);
    return { state: 'stale', tone: 'warning', text: `Stale · ${days} ${days === 1 ? 'day' : 'days'}` };
  }
  if (failed) {
    const ago = formatTimeAgo(time, now); // 'just now', '16 min ago', '3 hr ago'
    const span = ago === 'just now' ? ago : `${ago.replace(/ ago$/, '')} old`;
    return { state: 'failed', tone: 'warning', text: `Refresh failed · ${span}` };
  }
  return { state: 'live', tone: 'neutral', text: `Live · updated ${formatClock(time, now)}` };
}

/**
 * The age chip: a dot, the status text, and (on a page) a label naming the
 * figures it ages. `now` is for tests. `unavailable` is the one state that is
 * not about the data: the status itself could not be read.
 */
function DataStatus({
  updatedAt,
  failed = false,
  label = null,
  unavailable = false,
  now,
  className = '',
  ...rest
}) {
  const status = unavailable
    ? { state: 'unavailable', tone: 'neutral', text: 'Status unavailable' }
    : describeDataStatus(updatedAt, { failed, now });
  const classes = ['rs-data-status', `rs-data-status--${status.tone}`];
  if (label != null) classes.push('rs-data-status--labelled');
  if (className) classes.push(className);

  return (
    <span className={classes.join(' ')} data-state={status.state} {...rest}>
      {label != null && <span className="rs-data-status-label">{label}</span>}
      <span className="rs-data-status-dot" aria-hidden="true" />
      <span className="rs-data-status-text">{status.text}</span>
    </span>
  );
}

// The chip's place while the first read is in flight: the shape of the chip.
function DataStatusSkeleton() {
  return (
    <span className="rs-data-status rs-data-status--loading" role="status" aria-label="Checking data status">
      <span className="skeleton-line rs-data-status-skeleton" aria-hidden="true" />
    </span>
  );
}

// The chip's shape with no status of its own, for a region that already says
// it is loading (a panel whose list is): a second status would only repeat
// it. The head keeps its height, so the chip lands without a jump.
function DataStatusPlaceholder() {
  return (
    <span className="rs-data-status rs-data-status--loading" aria-hidden="true">
      <span className="skeleton-line rs-data-status-skeleton" aria-hidden="true" />
    </span>
  );
}

const MarketStatusContext = createContext(null);

// Reads the status on mount, then on the poll; a read that is in flight when a
// newer one starts is dropped. Also re-reads when the window becomes visible
// again, and when a page reports that its figures just changed (`refresh`).
export function MarketStatusProvider({ children }) {
  const [result, setResult] = useState({ state: 'loading', status: null });
  const latestRequest = useRef(0);

  const refresh = useCallback(() => {
    const requestId = latestRequest.current + 1;
    latestRequest.current = requestId;
    getMarketStatus()
      .then((response) => {
        if (requestId !== latestRequest.current) return;
        setResult({ state: 'ready', status: response.data || {} });
      })
      .catch(() => {
        if (requestId !== latestRequest.current) return;
        setResult({ state: 'error', status: null });
      });
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, STATUS_POLL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') refresh();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      latestRequest.current += 1; // a read still in flight belongs to no one now
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refresh]);

  const value = useMemo(() => ({ ...result, refresh }), [result, refresh]);

  return <MarketStatusContext.Provider value={value}>{children}</MarketStatusContext.Provider>;
}

// `{ state: 'loading' | 'ready' | 'error' | 'idle', status, refresh }`. Outside
// the shell (a page rendered on its own) there is no status to compare
// against, and a refresh asks for nothing.
export function useMarketStatus() {
  const context = useContext(MarketStatusContext);
  return context ?? IDLE_STATUS;
}

// A page's own chip, when its figures are older than the shell's status: the
// same chip with a label naming the figures. Renders nothing while the
// shell's status is unknown, or when the page is as fresh as the app.
export function PageDataStatus({ updatedAt, label }) {
  const { status } = useMarketStatus();
  const pageTime = toMilliseconds(updatedAt);
  const shellTime = statusUpdatedAt(status);
  if (pageTime === null || shellTime === null || pageTime >= shellTime) return null;
  return <DataStatus updatedAt={pageTime} label={label} />;
}

export default DataStatus;
export { DataStatus, DataStatusSkeleton, DataStatusPlaceholder };
