import { useEffect, useRef, useState } from 'react';
import { getLivePrices, getApiErrorMessage } from '../api';
import { formatGp, formatNumber } from '../money';
import { formatClock, formatTimeAgo } from '../timeAgo';
import EmptyState from './EmptyState';
import SkeletonList from './SkeletonList';
import WikiAttribution from './WikiAttribution';
import '../styles/LivePricesPanel.css';

function sideAge(time) {
  return time ? `traded ${formatTimeAgo(time)}` : 'never seen';
}

// The caption under the rows: what the panel shows (reported trades) and how
// old the snapshot is. A stale snapshot says so — silently stale numbers are
// never honest — and offers a Refresh that asks the backend once per click;
// inside the failure hold-off it answers the same snapshot, and the age shows
// it. While that Refresh is in flight the control says so and is
// aria-disabled rather than disabled, so keyboard focus stays on it.
function SnapshotCaption({ fetchedAt, stale, now, refreshing, onRefresh, refreshRef }) {
  return (
    <p className="live-prices-caption">
      Live prices — reported trades
      {fetchedAt && (
        <>
          {' · fetched '}
          {formatTimeAgo(fetchedAt, now)}
          {stale && <span className="live-prices-stale"> — may be out of date</span>}
        </>
      )}
      {stale && (
        <button
          type="button"
          className="live-prices-refresh"
          ref={refreshRef}
          aria-disabled={refreshing || undefined}
          onClick={onRefresh}
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      )}
    </p>
  );
}

// The card every state shares: a named region that can take focus when the
// control inside it goes away, marked busy while a Refresh replaces its
// figures, with one polite status for what it is doing once figures are shown
// (a first load already says so in its own text).
function Frame({ busy, panelRef, status, showStatus, children }) {
  return (
    <section
      className="live-prices-panel"
      aria-label="Live prices"
      aria-busy={busy || undefined}
      tabIndex={-1}
      ref={panelRef}
    >
      {children}
      {showStatus && <p className="live-prices-sr-only" role="status">{status}</p>}
    </section>
  );
}

export default function LivePricesPanel({ itemId, id, item }) {
  const resolvedId = itemId ?? id ?? item?.id ?? item?.api_item_id;
  const [loading, setLoading] = useState(true); // nothing on screen yet for this item
  // A Refresh is in flight and the snapshot stays on screen until the next one.
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [status, setStatus] = useState('');
  const [focusPanel, setFocusPanel] = useState(false);
  const panelRef = useRef(null);
  const refreshRef = useRef(null);
  // The item a reload keeps the snapshot for: a Refresh. A new item, or a
  // Retry after an error, starts from nothing.
  const keepSnapshotFor = useRef(null);

  useEffect(() => {
    if (resolvedId == null) return undefined;
    let cancelled = false;
    const keep = keepSnapshotFor.current === resolvedId;
    keepSnapshotFor.current = null;
    if (keep) {
      setRefreshing(true);
      setStatus('Refreshing live prices…');
    } else {
      setLoading(true);
      setRefreshing(false);
      setError(null);
      setData(null);
      setStatus('');
    }
    Promise.resolve()
      .then(() => getLivePrices([resolvedId]))
      .then((response) => {
        if (cancelled) return;
        const snapshot = response?.data ?? null;
        const refreshHadFocus = refreshRef.current != null
          && document.activeElement === refreshRef.current;
        setData(snapshot);
        setLoading(false);
        setRefreshing(false);
        setNow(Date.now());
        if (!keep) return;
        // A fresh answer takes the Refresh away with the stale notice:
        // keyboard focus stays in the panel rather than falling to the page.
        setFocusPanel(refreshHadFocus && !snapshot?.stale);
        setStatus(
          snapshot?.stale
            ? `These prices may be out of date — fetched ${formatTimeAgo(snapshot.fetchedAt)}.`
            : 'The prices are up to date.'
        );
      })
      .catch((err) => {
        if (cancelled) return;
        const refreshHadFocus = refreshRef.current != null
          && document.activeElement === refreshRef.current;
        setError(getApiErrorMessage(err, 'Unable to load live prices.'));
        setLoading(false);
        setRefreshing(false);
        setData(null);
        setStatus('');
        setFocusPanel(refreshHadFocus);
      });
    return () => { cancelled = true; };
  }, [resolvedId, reload]);

  // The age ticks over in place: re-render every 30 seconds, never a request.
  useEffect(() => {
    if (!data) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [data]);

  useEffect(() => {
    if (!focusPanel) return;
    setFocusPanel(false);
    panelRef.current?.focus();
  }, [focusPanel]);

  if (resolvedId == null) return null;

  const reloadPanel = (keepSnapshot) => {
    if (refreshing) return;
    keepSnapshotFor.current = keepSnapshot ? resolvedId : null;
    setReload((value) => value + 1);
  };

  const stale = Boolean(data?.stale);
  const frame = { busy: refreshing, panelRef, status, showStatus: !loading };
  const caption = (
    <SnapshotCaption
      fetchedAt={data?.fetchedAt}
      stale={stale}
      now={now}
      refreshing={refreshing}
      onRefresh={() => reloadPanel(true)}
      refreshRef={refreshRef}
    />
  );

  if (loading) {
    return (
      <Frame {...frame}>
        <p className="live-prices-loading">Loading live prices…</p>
        <SkeletonList rows={3} label="Loading live prices" />
      </Frame>
    );
  }

  if (error) {
    return (
      <Frame {...frame}>
        <div className="error-message">{error}</div>
        <button type="button" className="live-prices-retry" onClick={() => reloadPanel(false)}>
          Retry
        </button>
      </Frame>
    );
  }

  const price = data?.prices?.[String(resolvedId)];
  if (!price) {
    return (
      <Frame {...frame}>
        <EmptyState title="No live trades known for this item" hint="The reported-trade feed has no data for this item yet." />
        {caption}
        <WikiAttribution />
      </Frame>
    );
  }

  const avg5m = price.avg5m;
  const avg1h = price.avg1h;

  return (
    <Frame {...frame}>
      <div className="live-prices-row">
        <span className="live-prices-label">Instant buy</span>
        <span className="live-prices-value">{formatGp(price.buy)}</span>
        <span className="live-prices-age">{price.buy == null ? 'never seen' : sideAge(price.buyTime)}</span>
      </div>
      <div className="live-prices-row">
        <span className="live-prices-label">Instant sell</span>
        <span className="live-prices-value">{formatGp(price.sell)}</span>
        <span className="live-prices-age">{price.sell == null ? 'never seen' : sideAge(price.sellTime)}</span>
      </div>

      <div className="live-prices-averages">
        <div className="live-prices-average">
          <span className="live-prices-average-title">5-minute</span>
          <span>Buy avg: {formatGp(avg5m?.buy)} ({formatNumber(avg5m?.buyVolume)} traded)</span>
          <span>Sell avg: {formatGp(avg5m?.sell)} ({formatNumber(avg5m?.sellVolume)} traded)</span>
          {avg5m?.blockTime && (
            <time className="live-prices-block" dateTime={avg5m.blockTime}>
              Block started {formatClock(avg5m.blockTime, now)}
            </time>
          )}
        </div>
        <div className="live-prices-average">
          <span className="live-prices-average-title">1-hour</span>
          <span>Buy avg: {formatGp(avg1h?.buy)} ({formatNumber(avg1h?.buyVolume)} traded)</span>
          <span>Sell avg: {formatGp(avg1h?.sell)} ({formatNumber(avg1h?.sellVolume)} traded)</span>
          {avg1h?.blockTime && (
            <time className="live-prices-block" dateTime={avg1h.blockTime}>
              Block started {formatClock(avg1h.blockTime, now)}
            </time>
          )}
        </div>
      </div>

      {caption}
      <WikiAttribution />
    </Frame>
  );
}
