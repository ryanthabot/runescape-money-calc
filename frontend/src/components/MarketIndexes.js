import { useEffect, useState } from 'react';
import { getMarketIndexes, getApiErrorMessage } from '../api';
import { formatNumber, formatPercent } from '../money';
import { formatTimeAgo } from '../timeAgo';
import WikiLink from './WikiLink';
import '../styles/Screener.css';

// Index points are not gp, so the value is a plain number.

function signedNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const text = formatNumber(Math.abs(value));
  if (value === 0) return text;
  return `${value > 0 ? '+' : '-'}${text}`;
}

function changeClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
}

// The six wiki Grand Exchange market indexes as a strip of tiles: value,
// day change and the age of each figure, with a link to the index's page.
// Fetches once when mounted - never on a timer.
function MarketIndexes() {
  const [attempt, setAttempt] = useState(0);
  // One entry per attempt: Retry resets it during render, so the loading
  // state is there on the first render of the retry, and an answer for an
  // older attempt is ignored below.
  const [request, setRequest] = useState({ attempt, status: 'loading', data: null, error: null });
  if (request.attempt !== attempt) {
    setRequest({ attempt, status: 'loading', data: request.data, error: null });
  }
  const { status, data, error } = request;

  useEffect(() => {
    let cancelled = false;
    getMarketIndexes()
      .then((response) => {
        if (cancelled) return;
        setRequest((prev) => (prev.attempt === attempt
          ? { attempt, status: 'ready', data: response.data || null, error: null }
          : prev));
      })
      .catch((err) => {
        if (cancelled) return;
        setRequest((prev) => (prev.attempt === attempt
          ? {
            attempt,
            status: 'error',
            data: null,
            error: getApiErrorMessage(err, 'Market indexes unavailable.')
          }
          : prev));
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const indexes = (data && data.indexes) || [];

  return (
    <section className="market-indexes" aria-labelledby="market-indexes-title">
      <div className="market-indexes-head">
        <h3 className="market-indexes-title" id="market-indexes-title">
          Market indexes
        </h3>
        {data && data.kind && <span className="market-indexes-kind">{data.kind}</span>}
      </div>

      {status === 'loading' && (
        <div className="market-indexes-status" role="status">
          <div className="loading-spinner"></div>
          <span>Loading market indexes…</span>
        </div>
      )}

      {status === 'error' && (
        <div className="market-indexes-status market-indexes-error" role="alert">
          <span>{error}</span>
          <button type="button" className="export-button" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}

      {status === 'ready' && indexes.length === 0 && (
        <div className="market-indexes-status market-indexes-empty">
          No market index data yet — the indexes appear after the next market refresh.
        </div>
      )}

      {status === 'ready' && indexes.length > 0 && (
        <ul className="market-indexes-grid">
          {indexes.map((index) => {
            const age = formatTimeAgo(index.updated_at);
            return (
              <li className="market-index-tile" key={index.id}>
                <span className="market-index-name">{index.name}</span>
                <span className="market-index-value">{formatNumber(index.price)}</span>
                <span className={`market-index-change ${changeClass(index.change)}`}>
                  {signedNumber(index.change)} ({formatPercent(index.change_pct)})
                </span>
                <span className="market-index-age">{age ? `updated ${age}` : 'age unknown'}</span>
                <WikiLink
                  href={index.wiki_url}
                  label="Wiki"
                  className="market-index-wiki"
                  iconSize={12}
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default MarketIndexes;
