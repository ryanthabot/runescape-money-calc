import { useEffect, useState } from 'react';
import { getLivePrices, getApiErrorMessage } from '../api';
import { formatGp, formatNumber } from '../money';
import { formatTimeAgo } from '../timeAgo';
import EmptyState from './EmptyState';
import SkeletonList from './SkeletonList';
import WikiAttribution from './WikiAttribution';
import '../styles/LivePricesPanel.css';

function sideAge(time) {
  return time ? `traded ${formatTimeAgo(time)}` : 'never seen';
}

export default function LivePricesPanel({ itemId, id, item }) {
  const resolvedId = itemId ?? id ?? item?.id ?? item?.api_item_id;
  const [reload, setReload] = useState(0);
  const requestKey = `${resolvedId}#${reload}`;
  // The panel's state belongs to one request: a new item or a Retry starts a
  // fresh loading state on its first render, and an answer for an older
  // request is ignored below.
  const [result, setResult] = useState({ key: requestKey, loading: true, data: null, error: null });
  if (result.key !== requestKey) {
    setResult({ key: requestKey, loading: true, data: null, error: null });
  }
  const { loading, data, error } = result;

  useEffect(() => {
    if (resolvedId == null) return undefined;
    let cancelled = false;
    getLivePrices([resolvedId])
      .then((response) => {
        if (cancelled) return;
        setResult((prev) => (prev.key === requestKey
          ? { key: requestKey, loading: false, data: response?.data ?? null, error: null }
          : prev));
      })
      .catch((err) => {
        if (cancelled) return;
        setResult((prev) => (prev.key === requestKey
          ? {
            key: requestKey,
            loading: false,
            data: null,
            error: getApiErrorMessage(err, 'Unable to load live prices.')
          }
          : prev));
      });
    return () => { cancelled = true; };
  }, [resolvedId, requestKey]);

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

  const price = data?.prices?.[String(resolvedId)];
  if (!price) {
    return (
      <section className="live-prices-panel" aria-label="Live prices">
        <EmptyState title="No live trades known for this item" hint="The reported-trade feed has no data for this item yet." />
        <p className="live-prices-caption">Live prices — reported trades</p>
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
          {avg5m?.blockTime && <span className="live-prices-block">Block time: {new Date(avg5m.blockTime).toLocaleString()}</span>}
        </div>
        <div className="live-prices-average">
          <span className="live-prices-average-title">1-hour</span>
          <span>Buy avg: {formatGp(avg1h?.buy)} ({formatNumber(avg1h?.buyVolume)} traded)</span>
          <span>Sell avg: {formatGp(avg1h?.sell)} ({formatNumber(avg1h?.sellVolume)} traded)</span>
          {avg1h?.blockTime && <span className="live-prices-block">Block time: {new Date(avg1h.blockTime).toLocaleString()}</span>}
        </div>
      </div>

      <p className="live-prices-caption">Live prices — reported trades</p>
      <WikiAttribution />
    </section>
  );
}