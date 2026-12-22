import { useEffect, useRef, useState } from 'react';
import { getLivePrices, getApiErrorMessage } from '../api';
import { formatNumber } from '../money';
import { formatClock, formatTimeAgo } from '../timeAgo';
import Badge from './Badge';
import EmptyState from './EmptyState';
import ErrorState from './ErrorState';
import Money from './Money';
import Region from './Region';
import Section from './Section';
import SkeletonStats from './SkeletonStats';
import Stat from './Stat';
import WikiAttribution from './WikiAttribution';
import { AlertIcon, RefreshIcon } from './icons';
import '../styles/LivePricesPanel.css';

// The item page's view of the reported-trade market (docs/design/direction.md,
// section 6.15), composed from the shared parts: a head that says what is
// shown and how old the snapshot is; the hero row — Instant buy and Instant
// sell as two hero tiles, each a Money figure with its trade age; then the
// block averages as a strip of Stats. Every figure is read after its kind and
// age, and one the feed does not know is an em dash, never a 0.

function sideAge(time, now) {
  return time ? `traded ${formatTimeAgo(time, now)}` : 'never seen';
}

// The head: what the region shows (reported trades) and how old the snapshot
// is. A stale snapshot says so — silently stale numbers are never honest — as
// a warning badge, and offers a Refresh that asks the backend once per
// click; inside the failure hold-off it answers the same snapshot, and the
// age shows it.
function SnapshotHead({ fetchedAt, stale, now, loading, refreshing, onRefresh, refreshRef }) {
  return (
    <header className="live-prices-head">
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
      </p>
      {stale && (
        <Badge variant="warning" className="live-prices-stale">
          <AlertIcon size={14} className="live-prices-stale-icon" />
          May be out of date
        </Badge>
      )}
      {stale && (
        <button
          type="button"
          className="ds-btn ds-btn--sm live-prices-refresh"
          ref={refreshRef}
          aria-disabled={refreshing || undefined}
          onClick={onRefresh}
        >
          <RefreshIcon
            size={14}
            className={`live-prices-refresh-icon${refreshing ? ' live-prices-refresh-icon--spinning' : ''}`}
          />
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      )}
    </header>
  );
}

// One side of the market: the hero tile with its price and when that side
// last traded. The tile's title is the figure's kind.
function Quote({ label, value, age }) {
  return (
    <li className="live-prices-quote">
      <Section hero title={label}>
        <p className="live-prices-figure">
          <Money value={value} hero className="live-prices-value" />
        </p>
        <p className="live-prices-age">{age}</p>
      </Section>
    </li>
  );
}

// The block averages: one tile per window and side, each with the volume
// traded on that side and when its block started, in the one fixed clock.
const AVERAGE_TILES = [
  { key: '5m-buy', window: '5-minute', side: 'buy', label: '5-minute buy average' },
  { key: '5m-sell', window: '5-minute', side: 'sell', label: '5-minute sell average' },
  { key: '1h-buy', window: '1-hour', side: 'buy', label: '1-hour buy average' },
  { key: '1h-sell', window: '1-hour', side: 'sell', label: '1-hour sell average' }
];

function Averages({ avg5m, avg1h, now }) {
  const blocks = { '5-minute': avg5m, '1-hour': avg1h };
  return (
    <Region title="Trade averages" kind="reported trades">
      <ul className="stat-strip live-prices-averages">
        {AVERAGE_TILES.map(({ key, window, side, label }) => {
          const block = blocks[window];
          const volume = block ? block[`${side}Volume`] : null;
          return (
            <li key={key}>
              <Stat
                label={label}
                value={<Money value={block ? block[side] : null} compact />}
                hint={
                  <>
                    <span className="live-prices-volume">
                      {Number.isFinite(volume) ? `${formatNumber(volume)} traded` : '—'}
                    </span>
                    {block && block.blockTime && (
                      <time className="live-prices-block" dateTime={block.blockTime}>
                        Block started <span className="live-prices-clock">{formatClock(block.blockTime, now)}</span>
                      </time>
                    )}
                  </>
                }
              />
            </li>
          );
        })}
      </ul>
    </Region>
  );
}

// The loaded shape with shimmer in place of every line: the two hero tiles
// and the strip of averages.
function SkeletonBody() {
  return (
    <>
      <ul className="live-prices-quotes live-prices-skeleton" aria-hidden="true">
        {[0, 1].map((index) => (
          <li className="live-prices-quote" key={index}>
            <Section hero>
              <span className="skeleton-line rs-skeleton-label" />
              <span className="skeleton-line live-prices-skeleton-price" />
              <span className="skeleton-line rs-skeleton-hint" />
            </Section>
          </li>
        ))}
      </ul>
      <div className="live-prices-skeleton" aria-hidden="true">
        <Region title="Trade averages">
          <SkeletonStats count={AVERAGE_TILES.length} />
        </Region>
      </div>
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

// The body every state fills — the skeleton standing in for the figures, the
// empty state when the feed knows no trades, the figures themselves — marked
// busy while a Refresh replaces them. One container, so a layout arranges
// every state the same way (the Panels row places its children in columns).
function LiveBody({ busy, children }) {
  return (
    <div className="live-prices-body" aria-busy={busy || undefined}>
      {children}
    </div>
  );
}

export default function LivePricesPanel({ itemId, id, item }) {
  const resolvedId = itemId ?? id ?? item?.id ?? item?.api_item_id;
  // The snapshot a reload keeps on screen: a Refresh. Anything else (a new
  // item, a Retry after an error) starts from nothing. The loading state
  // follows from whether an answer for this item is on screen, so nothing is
  // reset from an effect.
  const keepSnapshotFor = useRef(null);
  const [reload, setReload] = useState(0);
  const [answer, setAnswer] = useState({ itemId: null, reload: -1, snapshot: null, error: null });
  // A Refresh is in flight and the snapshot stays on screen until the next one.
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // What a Refresh ended in, for the status line once it has ended; the
  // loading and refreshing announcements are derived from the request state.
  const [notice, setNotice] = useState('');
  const panelRef = useRef(null);
  const refreshRef = useRef(null);

  useEffect(() => {
    if (resolvedId == null) return undefined;
    let cancelled = false;
    const keep = keepSnapshotFor.current === resolvedId;
    keepSnapshotFor.current = null;
    Promise.resolve()
      .then(() => getLivePrices([resolvedId]))
      .then((response) => {
        if (cancelled) return;
        const snapshot = response?.data ?? null;
        const refreshHadFocus = refreshRef.current != null
          && document.activeElement === refreshRef.current;
        setAnswer({ itemId: resolvedId, reload, snapshot, error: null });
        setRefreshing(false);
        setNow(Date.now());
        if (!keep) {
          setNotice('');
          return;
        }
        // A fresh answer takes the Refresh away with the stale notice:
        // keyboard focus stays in the panel rather than falling to the page.
        if (refreshHadFocus && !snapshot?.stale) panelRef.current?.focus();
        setNotice(
          snapshot?.stale
            ? `These prices may be out of date — fetched ${formatTimeAgo(snapshot.fetchedAt)}.`
            : 'The prices are up to date.'
        );
      })
      .catch((err) => {
        if (cancelled) return;
        const refreshHadFocus = refreshRef.current != null
          && document.activeElement === refreshRef.current;
        setAnswer({ itemId: resolvedId, reload, snapshot: null, error: getApiErrorMessage(err, 'Unable to load live prices.') });
        setRefreshing(false);
        setNotice('');
        if (refreshHadFocus) panelRef.current?.focus();
      });
    return () => { cancelled = true; };
  }, [resolvedId, reload]);

  // The age ticks over in place: re-render every 30 seconds, never a request.
  const hasSnapshot = answer.snapshot != null;
  useEffect(() => {
    if (!hasSnapshot) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [hasSnapshot]);

  if (resolvedId == null) return null;

  const reloadPanel = (keepSnapshot) => {
    if (refreshing) return;
    keepSnapshotFor.current = keepSnapshot ? resolvedId : null;
    // A Refresh keeps the figures on screen, marked busy, until the next
    // snapshot; a Retry starts from nothing.
    setRefreshing(keepSnapshot);
    setReload((value) => value + 1);
  };

  // The answer on screen: this item's answer to the latest request — or, while
  // a Refresh is in flight, the one before it, so the figures stay (marked
  // busy) until the next snapshot lands. Anything else is loading: a new item,
  // or a Retry after an error. An answer to anything older is kept but never
  // shown.
  const sameItem = answer.itemId === resolvedId;
  const current =
    sameItem && (answer.reload === reload || (refreshing && answer.reload === reload - 1)) ? answer : null;
  const data = current ? current.snapshot : null;
  const error = current ? current.error : null;
  const loading = current == null;
  const stale = Boolean(data?.stale);
  const status = loading ? 'Loading live prices…' : refreshing ? 'Refreshing live prices…' : notice;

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
        <LiveBody busy={refreshing}>
          <SkeletonBody />
        </LiveBody>
      </Frame>
    );
  }

  if (error) {
    return (
      <Frame panelRef={panelRef} head={head} status={status}>
        <ErrorState message={error} onRetry={() => reloadPanel(false)} />
      </Frame>
    );
  }

  const price = data?.prices?.[String(resolvedId)];
  if (!price) {
    return (
      <Frame panelRef={panelRef} head={head} status={status}>
        <LiveBody busy={refreshing}>
          <EmptyState
            title="No live trades known for this item"
            hint="The reported-trade feed has no data for this item yet."
          />
        </LiveBody>
      </Frame>
    );
  }

  return (
    <Frame panelRef={panelRef} head={head} status={status}>
      <LiveBody busy={refreshing}>
        <ul className="live-prices-quotes">
          <Quote
            label="Instant buy"
            value={price.buy}
            age={price.buy == null ? 'never seen' : sideAge(price.buyTime, now)}
          />
          <Quote
            label="Instant sell"
            value={price.sell}
            age={price.sell == null ? 'never seen' : sideAge(price.sellTime, now)}
          />
        </ul>
        <Averages avg5m={price.avg5m} avg1h={price.avg1h} now={now} />
      </LiveBody>
      <WikiAttribution className="live-prices-attribution" />
    </Frame>
  );
}
