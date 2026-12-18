import { useEffect, useRef, useState } from 'react';
import { getLivePrices, getApiErrorMessage } from '../api';
import { formatGp, formatNumber } from '../money';
import { formatClock, formatTimeAgo } from '../timeAgo';
import EmptyState from './EmptyState';
import ErrorState from './ErrorState';
import WikiAttribution from './WikiAttribution';
import { AlertIcon } from './icons';
import '../styles/LivePricesPanel.css';

function sideAge(time, now) {
  return time ? `traded ${formatTimeAgo(time, now)}` : 'never seen';
}

// A circular arrow for the Refresh control, drawn here because the shared icon
// set has no refresh glyph yet; it moves to icons.js when a second view needs
// one.
function RefreshIcon({ className = '' }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 4a8 8 0 1 1-5.66 2.34" />
      <path d="M9 1.5 12 4 9 6.5" />
    </svg>
  );
}

// The head: what the panel shows (reported trades) and how old the snapshot
// is. A stale snapshot says so — silently stale numbers are never honest —
// turns the head into a warning plate, and offers a Refresh that asks the
// backend once per click; inside the failure hold-off it answers the same
// snapshot, and the age shows it.
function SnapshotHead({ fetchedAt, stale, now, loading, refreshing, onRefresh, refreshRef }) {
  return (
    <header className={`live-prices-head${stale ? ' live-prices-head--stale' : ''}`}>
      <p className="live-prices-caption">
        <span className="live-prices-title">Live prices</span>
        <span className="live-prices-kind"> — reported trades</span>
        {(loading || fetchedAt) && (
          <span className="live-prices-fetched">
            {' · fetched '}
            {loading ? (
              <span className="skeleton-line live-prices-skeleton-snapshot-age" aria-hidden="true" />
            ) : (
              <span className="live-prices-snapshot-age">{formatTimeAgo(fetchedAt, now)}</span>
            )}
          </span>
        )}
        {stale && (
          <span className="live-prices-stale">
            <AlertIcon size={16} className="live-prices-stale-icon" />
            {' — may be out of date'}
          </span>
        )}
      </p>
      {stale && (
        <button
          type="button"
          className="live-prices-refresh"
          ref={refreshRef}
          aria-disabled={refreshing || undefined}
          onClick={onRefresh}
        >
          <RefreshIcon
            className={`live-prices-refresh-icon${refreshing ? ' live-prices-refresh-icon--spinning' : ''}`}
          />
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      )}
    </header>
  );
}

// One side of the market: kind, price, when that side last traded.
function Quote({ label, value, age }) {
  return (
    <div className="live-prices-quote">
      <dt className="live-prices-label">{label}</dt>
      <dd className="live-prices-value">{value}</dd>
      <dd className="live-prices-age">{age}</dd>
    </div>
  );
}

function SkeletonLine({ className }) {
  return <span className={`skeleton-line ${className}`} />;
}

// The averages: one row per side, one column per window. A column header names
// the window and when its block started, in the one fixed clock.
function Averages({ avg5m, avg1h, now }) {
  const windows = [
    { name: '5-minute', avg: avg5m },
    { name: '1-hour', avg: avg1h },
  ];
  const hasBlocks = windows.some(({ avg }) => avg?.blockTime);

  return (
    <table className={`live-prices-averages${hasBlocks ? ' live-prices-averages--blocks' : ''}`}>
      <thead>
        <tr>
          <td className="live-prices-corner" rowSpan={hasBlocks ? 2 : undefined} />
          {windows.map(({ name }) => (
            <th key={name} scope="col" className="live-prices-window">
              {name}
            </th>
          ))}
        </tr>
        {hasBlocks && (
          <tr>
            {windows.map(({ name, avg }) =>
              avg?.blockTime ? (
                <th key={name} scope="col" className="live-prices-block-cell">
                  <time className="live-prices-block" dateTime={avg.blockTime}>
                    Block started <span className="live-prices-clock">{formatClock(avg.blockTime, now)}</span>
                  </time>
                </th>
              ) : (
                <td key={name} />
              )
            )}
          </tr>
        )}
      </thead>
      <tbody>
        <tr>
          <th scope="row" className="live-prices-side">Buy avg</th>
          {windows.map(({ name, avg }) => (
            <td key={name} className="live-prices-cell">
              <span className="live-prices-average">{formatGp(avg?.buy)}</span>
              <span className="live-prices-volume">{formatNumber(avg?.buyVolume)} traded</span>
            </td>
          ))}
        </tr>
        <tr>
          <th scope="row" className="live-prices-side">Sell avg</th>
          {windows.map(({ name, avg }) => (
            <td key={name} className="live-prices-cell">
              <span className="live-prices-average">{formatGp(avg?.sell)}</span>
              <span className="live-prices-volume">{formatNumber(avg?.sellVolume)} traded</span>
            </td>
          ))}
        </tr>
      </tbody>
    </table>
  );
}

// The loaded panel's shape with shimmer in place of every line of text.
function SkeletonBody() {
  return (
    <>
      <div className="live-prices-body live-prices-skeleton" aria-hidden="true">
        <dl className="live-prices-quotes">
          {[0, 1].map((index) => (
            <div className="live-prices-quote" key={index}>
              <dt className="live-prices-label"><SkeletonLine className="live-prices-skeleton-label" /></dt>
              <dd className="live-prices-value"><SkeletonLine className="live-prices-skeleton-price" /></dd>
              <dd className="live-prices-age"><SkeletonLine className="live-prices-skeleton-age" /></dd>
            </div>
          ))}
        </dl>
        <table className="live-prices-averages live-prices-averages--blocks">
          <thead>
            <tr>
              <td className="live-prices-corner" rowSpan={2} />
              <td className="live-prices-window"><SkeletonLine className="live-prices-skeleton-window" /></td>
              <td className="live-prices-window"><SkeletonLine className="live-prices-skeleton-window" /></td>
            </tr>
            <tr>
              <td className="live-prices-block-cell">
                <span className="live-prices-block"><SkeletonLine className="live-prices-skeleton-block" /></span>
              </td>
              <td className="live-prices-block-cell">
                <span className="live-prices-block"><SkeletonLine className="live-prices-skeleton-block" /></span>
              </td>
            </tr>
          </thead>
          <tbody>
            {[0, 1].map((index) => (
              <tr key={index}>
                <td className="live-prices-side"><SkeletonLine className="live-prices-skeleton-side" /></td>
                <td className="live-prices-cell"><SkeletonLine className="live-prices-skeleton-average" /></td>
                <td className="live-prices-cell"><SkeletonLine className="live-prices-skeleton-average" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="live-prices-foot live-prices-skeleton" aria-hidden="true">
        <SkeletonLine className="live-prices-skeleton-attribution" />
      </footer>
    </>
  );
}

// The card every state shares: a named region that can take focus when the
// control inside it goes away, and one polite status outside the content it
// describes (a live region inside an aria-busy subtree is held back until the
// busy flag clears, which would swallow "Loading…" and "Refreshing…").
function Frame({ panelRef, head, status, children }) {
  return (
    <section className="live-prices-panel" aria-label="Live prices" tabIndex={-1} ref={panelRef}>
      {head}
      {children}
      <p className="live-prices-sr-only" role="status">{status}</p>
    </section>
  );
}

// The figures on screen, marked busy while a Refresh replaces them.
function LiveBody({ busy, children }) {
  return (
    <div className="live-prices-body" aria-busy={busy || undefined}>
      {children}
    </div>
  );
}

export default function LivePricesPanel({ itemId, id, item }) {
  const resolvedId = itemId ?? id ?? item?.id ?? item?.api_item_id;
  // Nothing on screen yet for this item: the panel shows its own shape.
  const [loading, setLoading] = useState(true);
  // A Refresh is in flight and the snapshot stays on screen until the next one.
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [status, setStatus] = useState('Loading live prices…');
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
      setStatus('Loading live prices…');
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
        if (!keep) {
          setStatus('');
          return;
        }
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
  const head = (
    <SnapshotHead
      fetchedAt={data?.fetchedAt}
      stale={stale}
      now={now}
      loading={loading}
      refreshing={refreshing}
      onRefresh={() => reloadPanel(true)}
      refreshRef={refreshRef}
    />
  );

  if (loading) {
    return (
      <Frame panelRef={panelRef} head={head} status={status}>
        <SkeletonBody />
      </Frame>
    );
  }

  if (error) {
    return (
      <Frame panelRef={panelRef} head={head} status={status}>
        <div className="live-prices-body">
          <ErrorState message={error} onRetry={() => reloadPanel(false)} />
        </div>
      </Frame>
    );
  }

  const frame = { panelRef, head, status };

  const price = data?.prices?.[String(resolvedId)];
  if (!price) {
    return (
      <Frame {...frame}>
        <LiveBody busy={refreshing}>
          <EmptyState
            title="No live trades known for this item"
            hint="The reported-trade feed has no data for this item yet."
          />
        </LiveBody>
        <footer className="live-prices-foot">
          <WikiAttribution className="live-prices-attribution" />
        </footer>
      </Frame>
    );
  }

  return (
    <Frame {...frame}>
      <LiveBody busy={refreshing}>
        <dl className="live-prices-quotes">
          <Quote
            label="Instant buy"
            value={formatGp(price.buy)}
            age={price.buy == null ? 'never seen' : sideAge(price.buyTime, now)}
          />
          <Quote
            label="Instant sell"
            value={formatGp(price.sell)}
            age={price.sell == null ? 'never seen' : sideAge(price.sellTime, now)}
          />
        </dl>
        <Averages avg5m={price.avg5m} avg1h={price.avg1h} now={now} />
      </LiveBody>
      <footer className="live-prices-foot">
        <WikiAttribution className="live-prices-attribution" />
      </footer>
    </Frame>
  );
}
