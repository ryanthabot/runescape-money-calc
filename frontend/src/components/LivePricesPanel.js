import { useEffect, useState } from 'react';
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
// it.
function SnapshotCaption({ fetchedAt, stale, now, onRefresh }) {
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
        <button type="button" className="live-prices-refresh" onClick={onRefresh}>
          Refresh
        </button>
      )}
    </p>
  );
}

export default function LivePricesPanel({ itemId, id, item }) {
  const resolvedId = itemId ?? id ?? item?.id ?? item?.api_item_id;
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (resolvedId == null) return undefined;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    Promise.resolve()
      .then(() => getLivePrices([resolvedId]))
      .then((response) => {
        if (cancelled) return;
        setData(response?.data ?? null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(getApiErrorMessage(err, 'Unable to load live prices.'));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [resolvedId, reload]);

  // The age ticks over in place: re-render every 30 seconds, never a request.
  useEffect(() => {
    if (!data) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [data]);

  if (resolvedId == null) return null;

  if (loading) {
    return (
      <section className="live-prices-panel" aria-label="Live prices">
        <p className="live-prices-loading">Loading live prices…</p>
        <SkeletonList rows={3} label="Loading live prices" />
      </section>
    );
  }

  if (error) {
    return (
      <section className="live-prices-panel" aria-label="Live prices">
        <div className="error-message">{error}</div>
        <button type="button" className="live-prices-retry" onClick={() => setReload((value) => value + 1)}>
          Retry
        </button>
      </section>
    );
  }

  const stale = Boolean(data?.stale);
  const refresh = () => setReload((value) => value + 1);

  const price = data?.prices?.[String(resolvedId)];
  if (!price) {
    return (
      <section className="live-prices-panel" aria-label="Live prices">
        <EmptyState title="No live trades known for this item" hint="The reported-trade feed has no data for this item yet." />
        <SnapshotCaption fetchedAt={data?.fetchedAt} stale={stale} now={now} onRefresh={refresh} />
        <WikiAttribution />
      </section>
    );
  }

  const avg5m = price.avg5m;
  const avg1h = price.avg1h;

  return (
    <section className="live-prices-panel" aria-label="Live prices">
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

      <SnapshotCaption fetchedAt={data?.fetchedAt} stale={stale} now={now} onRefresh={refresh} />
      <WikiAttribution />
    </section>
  );
}
