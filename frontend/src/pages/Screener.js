import { useState, useEffect, useRef } from 'react';
import { getScreener, getMarketSummary, getItemHistory, getApiErrorMessage } from '../api';
import { formatGp, formatNumber, formatPercent } from '../money';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import EmptyState from '../components/EmptyState';
import MoneyInput from '../components/MoneyInput';
import SkeletonList from '../components/SkeletonList';
import MarketIndexes from '../components/MarketIndexes';
import { SearchXIcon } from '../components/icons';
import '../styles/Screener.css';

// The backend caps `limit` at 200 — fetch full chunks and append them with
// infinite scroll instead of paginating.
const CHUNK_SIZE = 200;

const SORT_OPTIONS = [
  { value: 'deviation_7d', label: '7-day deviation' },
  { value: 'deviation_30d', label: '30-day deviation' },
  { value: 'volume', label: 'Volume' },
  { value: 'price', label: 'Price' },
  { value: 'alch_spread', label: 'Alch spread' }
];

// Table column -> server sort key. Columns absent here are not server-sortable.
const SORTABLE_COLUMNS = {
  price: 'price',
  volume: 'volume',
  deviation7dPct: 'deviation_7d',
  deviation30dPct: 'deviation_30d',
  alchSpread: 'alch_spread'
};

function percentClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
}

// Day strings are UTC 'YYYY-MM-DD' — parse them as UTC so the label matches.
function formatDay(day) {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(day);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function formatSnapshot(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

// --- Shared inline SVG history chart --------------------------------------
// Hand-rolled price line + volume bars for the stored daily history.
// Exported for reuse by HighAlch.js; styles live in Screener.css (shared).

const CHART_W = 760;
const CHART_H = 260;
const CHART_PAD = { top: 14, right: 26, bottom: 30, left: 64 };

function HistoryChartSvg({ points }) {
  const plotW = CHART_W - CHART_PAD.left - CHART_PAD.right;
  const plotH = CHART_H - CHART_PAD.top - CHART_PAD.bottom;
  // Price occupies the top band, volume bars the bottom band, with a gap so
  // the two scales never overlap.
  const priceH = plotH * 0.6;
  const volH = plotH * 0.26;

  const prices = points.map((p) => p.price);
  let minPrice = Math.min(...prices);
  let maxPrice = Math.max(...prices);
  if (minPrice === maxPrice) {
    // Flat series (often a single point) still needs a visible price band.
    const pad = minPrice * 0.05 || 1;
    minPrice -= pad;
    maxPrice += pad;
  }
  const maxVolume = Math.max(1, ...points.map((p) => p.volume || 0));

  const x = (i) =>
    CHART_PAD.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const priceY = (price) =>
    CHART_PAD.top + (1 - (price - minPrice) / (maxPrice - minPrice)) * priceH;
  const volumeBase = CHART_H - CHART_PAD.bottom;
  const barW = Math.min(24, (plotW / points.length) * 0.66);

  const tooltip = (p) =>
    `${formatDay(p.day)}: ${formatGp(p.price)} · volume ${formatNumber(p.volume)}`;

  // Horizontal grid rules: max / mid / min of the price band, plus the volume baseline
  const priceBandBottom = CHART_PAD.top + priceH;
  const gridYs = [CHART_PAD.top, CHART_PAD.top + priceH / 2, priceBandBottom];
  const linePoints = points.map((p, i) => `${x(i).toFixed(1)},${priceY(p.price).toFixed(1)}`).join(' ');
  const areaPoints = `${linePoints} ${x(points.length - 1).toFixed(1)},${priceBandBottom} ${x(0).toFixed(1)},${priceBandBottom}`;

  return (
    <svg
      viewBox={`0 0 ${CHART_W} ${CHART_H}`}
      className="history-chart-svg"
      role="img"
      aria-label={`Daily price and volume history for the last ${points.length} days`}
    >
      <defs>
        <linearGradient id="history-area-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--gold)" stopOpacity="0.3" />
          <stop offset="100%" stopColor="var(--gold)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {gridYs.map((gy, i) => (
        <line
          key={`grid-${i}`}
          className="chart-grid-line"
          x1={CHART_PAD.left}
          y1={gy}
          x2={CHART_W - CHART_PAD.right}
          y2={gy}
        />
      ))}
      {points.map((p, i) => {
        const h = ((p.volume || 0) / maxVolume) * volH;
        return (
          <rect
            key={`vol-${i}`}
            className="history-vol-bar"
            x={x(i) - barW / 2}
            y={volumeBase - h}
            width={barW}
            height={h}
          >
            <title>{tooltip(p)}</title>
          </rect>
        );
      })}
      {points.length > 1 && (
        <>
          {/* Gold light pooling under the price line */}
          <polygon className="history-area" points={areaPoints} fill="url(#history-area-grad)" />
          <polyline className="history-price-line" points={linePoints} />
        </>
      )}
      {points.map((p, i) => (
        <circle
          key={`dot-${i}`}
          className={`history-price-dot${i === points.length - 1 ? ' history-price-dot-last' : ''}`}
          cx={x(i)}
          cy={priceY(p.price)}
          r={points.length > 40 ? 1.5 : i === points.length - 1 ? 4 : 3}
        >
          <title>{tooltip(p)}</title>
        </circle>
      ))}
      <text x={CHART_PAD.left - 8} y={CHART_PAD.top + 4} textAnchor="end" className="chart-text">
        {formatNumber(maxPrice, { compact: true })}
      </text>
      <text
        x={CHART_PAD.left - 8}
        y={CHART_PAD.top + priceH / 2 + 4}
        textAnchor="end"
        className="chart-text chart-text-dim"
      >
        {formatNumber((maxPrice + minPrice) / 2, { compact: true })}
      </text>
      <text x={CHART_PAD.left - 8} y={CHART_PAD.top + priceH} textAnchor="end" className="chart-text">
        {formatNumber(minPrice, { compact: true })}
      </text>
      <text x={CHART_PAD.left} y={CHART_H - 8} className="chart-text">
        {formatDay(points[0].day)}
      </text>
      <text x={CHART_W - CHART_PAD.right} y={CHART_H - 8} textAnchor="end" className="chart-text">
        {formatDay(points[points.length - 1].day)}
      </text>
    </svg>
  );
}

export function ItemHistoryChart({ itemId }) {
  // The chart's state belongs to one item: a new item is loading on its
  // first render, and a late answer for the previous one is dropped.
  const [state, setState] = useState({ key: itemId, loading: true, points: null, error: null });
  if (state.key !== itemId) {
    setState({ key: itemId, loading: true, points: null, error: null });
  }
  const { loading, points, error } = state;

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;

    const load = async (isRetry) => {
      try {
        const response = await getItemHistory(itemId);
        if (cancelled) return;
        const pts = (response.data && response.data.points) || [];
        // The first read of an item triggers a fire-and-forget 90d backfill
        // on the backend; ask once more shortly after so the initial view
        // usually has the full series.
        if (!isRetry && pts.length < 5) {
          retryTimer = setTimeout(() => load(true), 1500);
          return;
        }
        setState({ key: itemId, loading: false, points: pts, error: null });
      } catch (err) {
        if (cancelled) return;
        setState({
          key: itemId,
          loading: false,
          points: null,
          error: getApiErrorMessage(err, 'Unable to load price history.')
        });
      }
    };

    load(false);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [itemId]);

  if (loading) {
    return (
      <div className="history-chart history-chart-loading">
        <div className="loading-spinner"></div>
        <span>Loading price history…</span>
      </div>
    );
  }
  if (error) {
    return <div className="error-message history-chart-error">{error}</div>;
  }
  if (!points || points.length === 0) {
    return (
      <div className="history-chart history-chart-empty">
        No price history recorded yet — snapshots are taken while the app runs.
      </div>
    );
  }

  return (
    <div className="history-chart">
      {points.length < 5 && (
        <p className="history-chart-note">
          Collecting history… — only {points.length} day{points.length === 1 ? '' : 's'} recorded so far.
        </p>
      )}
      <HistoryChartSvg points={points.slice(-90)} />
      <div className="history-chart-legend">
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-price"></span>Price (gp)
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-volume"></span>Volume
        </span>
      </div>
    </div>
  );
}

// --- Screener page ---------------------------------------------------------

function Screener() {
  const [pulse, setPulse] = useState(null);
  const [pulseError, setPulseError] = useState(null);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  // Volume desc is the default: every item has a volume, so the page is useful
  // on a fresh install where deviation stats are still null.
  const [sort, setSort] = useState('volume');
  const [direction, setDirection] = useState('desc');
  const [minVolume, setMinVolume] = useState('');
  const [maxPrice, setMaxPrice] = useState(null);
  const [members, setMembers] = useState('all');

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  // Offset of the chunk currently being fetched; 0 means a fresh query.
  const [offset, setOffset] = useState(0);
  const [historyCoverage, setHistoryCoverage] = useState(null);
  const [error, setError] = useState(null);
  // {state, done, total} from the summary endpoint while a 90d backfill runs.
  const [backfill, setBackfill] = useState(null);

  // A new query starts a new generation during render: old rows, the offset
  // and the old error are gone before the first render of the new query, and
  // an answer for the previous generation can never be mistaken for this one.
  const queryKey = JSON.stringify([search, sort, direction, minVolume, maxPrice, members]);
  const [query, setQuery] = useState({ key: queryKey, generation: 0 });
  if (query.key !== queryKey) {
    setQuery({ key: queryKey, generation: query.generation + 1 });
    setOffset(0);
    setItems([]);
    setTotal(0);
    setError(null);
  }
  const requestKey = `${query.generation}#${offset}`;
  const [loadedKey, setLoadedKey] = useState(null);
  const pending = loadedKey !== requestKey;
  const loading = pending && offset === 0; // first chunk of a query
  const loadingMore = pending && offset > 0; // appended chunks

  const [selected, setSelected] = useState(null);

  // Infinite-scroll plumbing: the table's own scroll container plus a 1px
  // sentinel trailing the tbody.
  const scrollRef = useRef(null);
  const sentinelRef = useRef(null);
  const [sentinelVisible, setSentinelVisible] = useState(false);

  const fetchRef = useRef(0);

  // Debounce the search box by 300ms into the fetch-effective `search` value.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Market pulse is decorative so failures don't block the table, but the
  // summary also reports the initial history backfill — while that runs we
  // re-poll every 5s so the progress line advances without a reload.
  useEffect(() => {
    let cancelled = false;
    let pollTimer = null;
    const loadSummary = () => {
      getMarketSummary()
        .then((response) => {
          if (cancelled) return;
          setPulse(response.data);
          const bf = response.data && response.data.backfill;
          setBackfill(bf && bf.state === 'running' ? bf : null);
          if (bf && bf.state === 'running') {
            pollTimer = setTimeout(loadSummary, 5000);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          console.error('Market summary error:', err);
          setPulseError(getApiErrorMessage(err, 'Market summary unavailable.'));
        });
    };
    loadSummary();
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, []);

  useEffect(() => {
    const requestId = ++fetchRef.current;
    const freshQuery = offset === 0;
    if (freshQuery && scrollRef.current) scrollRef.current.scrollTop = 0;

    const params = { sort, direction, limit: CHUNK_SIZE, offset };
    if (search) params.search = search;
    // An empty box means "every item" — sent as an explicit 0 because the
    // server hides low-volume items when the param is omitted entirely.
    const volume = minVolume.trim() === '' ? 0 : parseInt(minVolume, 10);
    if (!isNaN(volume) && volume >= 0) params.min_volume = volume;
    // The server rejects max_price below 1, so a lower amount is no filter.
    if (maxPrice !== null && maxPrice >= 1) params.max_price = maxPrice;
    if (members !== 'all') params.members = members;

    getScreener(params)
      .then((response) => {
        if (requestId !== fetchRef.current) return; // stale response, ignore
        const chunk = response.data.items || [];
        setItems((prev) => (freshQuery ? chunk : [...prev, ...chunk]));
        setTotal(response.data.total || 0);
        setHistoryCoverage(response.data.history_coverage);
      })
      .catch((err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Screener error:', err);
        setError(getApiErrorMessage(err, 'Unable to load screener results.'));
        setItems([]);
        setTotal(0);
      })
      .finally(() => {
        if (requestId !== fetchRef.current) return;
        setLoadedKey(requestKey);
      });
  }, [requestKey, offset, search, sort, direction, minVolume, maxPrice, members]);

  // The table (and its sentinel) only exist once the first chunk has landed.
  const tableShown = !loading && !error && items.length > 0;

  // Watch the sentinel against the table's scroll container so scrolling
  // inside the table (not the window) drives the next fetch.
  useEffect(() => {
    if (!tableShown) return undefined;
    const sentinel = sentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || typeof IntersectionObserver === 'undefined') return undefined;
    // Drop any stale visibility from the previous mount; the observer reports
    // the real state immediately after observe().
    setSentinelVisible(false);
    const observer = new IntersectionObserver(
      (entries) => setSentinelVisible(entries.some((entry) => entry.isIntersecting)),
      { root, rootMargin: '600px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [tableShown]);

  // The observer only fires on enter/leave, so re-check on every render:
  // while the sentinel stays visible, keep loading the next offset. A guarded
  // adjustment during render settles in the same pass, where the old effect
  // set the offset one frame later.
  if (sentinelVisible && !pending && !error && items.length > 0 && items.length < total && offset !== items.length) {
    setOffset(items.length);
  }

  // Close the detail drawer with Escape.
  useEffect(() => {
    if (!selected) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selected]);

  const applySort = (columnKey) => {
    const sortValue = SORTABLE_COLUMNS[columnKey];
    if (!sortValue) return;
    setOffset(0);
    if (sort === sortValue) {
      setDirection((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSort(sortValue);
      setDirection('desc');
    }
  };

  const headerCell = (columnKey, label, className = '') => {
    const sortValue = SORTABLE_COLUMNS[columnKey];
    const active = sortValue && sort === sortValue;
    const ariaSort = active ? (direction === 'desc' ? 'descending' : 'ascending') : undefined;
    return (
      <th
        scope="col"
        className={`${className}${sortValue ? ' sortable' : ''}${active ? ' sorted' : ''}`}
        onClick={sortValue ? () => applySort(columnKey) : undefined}
        aria-sort={ariaSort}
      >
        {label}
        {sortValue && (
          <span className="sort-indicator" aria-hidden="true">
            {active ? (direction === 'desc' ? '▼' : '▲') : '↕'}
          </span>
        )}
      </th>
    );
  };

  const minVolumeNumber = parseInt(minVolume, 10);
  const hasActiveFilters =
    Boolean(search) ||
    (!isNaN(minVolumeNumber) && minVolumeNumber > 0) ||
    (maxPrice !== null && maxPrice >= 1) ||
    members !== 'all';

  return (
    <div className="screener-page">
      <h2 className="page-title">Market Screener</h2>
      <WikiAttribution />
      <p className="page-intro">
        Market-wide price, volume and history signals across the full RS3 Grand Exchange.
      </p>
      <p className="page-subtitle" aria-live="polite">
        {hasActiveFilters
          ? `${total.toLocaleString()} items match the current filters`
          : `Every tradeable RS3 item — ${total.toLocaleString()} items`}
      </p>

      <MarketIndexes />

      {pulse && (
        <section className="market-pulse" aria-label="Market pulse">
          <div className="pulse-group">
            <h3 className="pulse-title">Most traded</h3>
            <div className="pulse-chips">
              {pulse.most_active && pulse.most_active.length > 0 ? (
                pulse.most_active.map((item) => (
                  <span
                    className="pulse-chip"
                    key={item.id}
                    title={`${item.name} — ${formatGp(item.price)}`}
                  >
                    {item.icon && (
                      <ItemIcon src={item.icon} name={item.name} className="pulse-chip-icon" />
                    )}
                    <ItemName className="pulse-chip-name" name={item.name} wikiUrl={item.wiki_url} />
                    <span className="pulse-chip-meta">{formatNumber(item.volume, { compact: true })} vol</span>
                  </span>
                ))
              ) : (
                <span className="pulse-empty">No data yet</span>
              )}
            </div>
          </div>
          <div className="pulse-group">
            <h3 className="pulse-title">Potential deals</h3>
            <div className="pulse-chips">
              {pulse.potential_deals && pulse.potential_deals.length > 0 ? (
                pulse.potential_deals.map((item) => (
                  <span
                    className="pulse-chip"
                    key={item.id}
                    title={`${item.name} — ${formatGp(item.price)} (30d avg ${formatGp(item.avg30d)})`}
                  >
                    {item.icon && (
                      <ItemIcon src={item.icon} name={item.name} className="pulse-chip-icon" />
                    )}
                    <ItemName className="pulse-chip-name" name={item.name} wikiUrl={item.wiki_url} />
                    <span className={`pulse-chip-meta ${percentClass(item.deviation30dPct)}`}>
                      {formatPercent(item.deviation30dPct)}
                    </span>
                  </span>
                ))
              ) : (
                <span className="pulse-empty">Deviations unlock once history builds up</span>
              )}
            </div>
          </div>
          <div className="pulse-footer">
            {pulse.refresh ? (
              <span className="pulse-since">Data since {formatSnapshot(pulse.refresh)}</span>
            ) : (
              <span className="pulse-since">Waiting for the first market snapshot…</span>
            )}
          </div>
        </section>
      )}
      {pulseError && <div className="pulse-error">{pulseError}</div>}

      {backfill && backfill.state === 'running' && (
        <div className="backfill-progress" role="status">
          Building price history: {formatNumber(Number(backfill.done) || 0)}/
          {formatNumber(Number(backfill.total) || 0)} top items backfilled — deviation rankings
          unlock as history fills in.
        </div>
      )}

      {!backfill && typeof historyCoverage === 'number' && historyCoverage < 2 && (
        <div className="fresh-install-note">
          Price history builds up while the app runs (hourly snapshots) — deviations unlock after a
          couple of days.
        </div>
      )}

      <div className="filters-toolbar">
        <input
          type="text"
          className="filter-input filter-search"
          placeholder="Search items…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          aria-label="Search items"
        />
        <label className="filter-field">
          <span className="filter-label">Sort by</span>
          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value);
              setOffset(0);
            }}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <div className="filter-field" role="group" aria-label="Sort direction">
          <span className="filter-label">Direction</span>
          <div className="segmented-toggle">
            <button
              type="button"
              className={direction === 'desc' ? 'active' : ''}
              onClick={() => {
                setDirection('desc');
                setOffset(0);
              }}
            >
              Desc
            </button>
            <button
              type="button"
              className={direction === 'asc' ? 'active' : ''}
              onClick={() => {
                setDirection('asc');
                setOffset(0);
              }}
            >
              Asc
            </button>
          </div>
        </div>
        <label className="filter-field">
          <span className="filter-label">Min volume</span>
          <input
            type="number"
            min="0"
            value={minVolume}
            onChange={(e) => {
              setMinVolume(e.target.value);
              setOffset(0);
            }}
            placeholder="any"
          />
        </label>
        <label className="filter-field">
          <span className="filter-label">Max price</span>
          <MoneyInput
            placeholder="any"
            onValueChange={(gp) => {
              setMaxPrice(gp);
              setOffset(0);
            }}
          />
        </label>
        <label className="filter-field">
          <span className="filter-label">Members</span>
          <select
            value={members}
            onChange={(e) => {
              setMembers(e.target.value);
              setOffset(0);
            }}
          >
            <option value="all">All items</option>
            <option value="f2p">Free-to-play</option>
            <option value="members">Members</option>
          </select>
        </label>
      </div>

      {error && <div className="error-message">{error}</div>}

      {loading ? (
        <SkeletonList rows={8} label="Loading screener results" />
      ) : items.length === 0 && !error ? (
        <EmptyState
          icon={SearchXIcon}
          title="No items match these filters"
          hint="Loosen the volume or price limits, or clear the search box."
        />
      ) : (
        !error && (
          <div className="table-scroll" ref={scrollRef}>
            <table className="market-table">
              <thead>
                <tr>
                  {headerCell('name', 'Item', 'col-item')}
                  {headerCell('price', 'Price', 'col-num')}
                  {headerCell('volume', 'Volume', 'col-num')}
                  {headerCell('avg7d', 'Avg 7d', 'col-num')}
                  {headerCell('deviation7dPct', '7d Dev', 'col-num')}
                  {headerCell('deviation30dPct', '30d Dev', 'col-num')}
                  {headerCell('alchSpread', 'Alch Spread', 'col-num')}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={item.id}
                    className={selected && selected.id === item.id ? 'selected' : ''}
                    onClick={() => setSelected(item)}
                  >
                    <td className="col-item">
                      <ItemIcon src={item.icon} name={item.name} className="item-icon" />
                      <ItemName className="item-name" name={item.name} wikiUrl={item.wiki_url} />
                    </td>
                    <td className={`col-num${sort === 'price' ? ' sorted-col' : ''}`}>{formatGp(item.price, { compact: true })}</td>
                    <td className={`col-num${sort === 'volume' ? ' sorted-col' : ''}`}>{formatNumber(item.volume, { compact: true })}</td>
                    <td className="col-num">{formatGp(item.avg7d, { compact: true })}</td>
                    <td className={`col-num ${percentClass(item.deviation7dPct)}${sort === 'deviation_7d' ? ' sorted-col' : ''}`}>
                      {formatPercent(item.deviation7dPct)}
                    </td>
                    <td className={`col-num ${percentClass(item.deviation30dPct)}${sort === 'deviation_30d' ? ' sorted-col' : ''}`}>
                      {formatPercent(item.deviation30dPct)}
                    </td>
                    <td className={`col-num${sort === 'alch_spread' ? ' sorted-col' : ''}`}>{formatGp(item.alchSpread, { compact: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {loadingMore && (
              <div className="load-more-row" role="status">
                <div className="loading-spinner"></div>
                <span>Loading more items…</span>
              </div>
            )}
            <div ref={sentinelRef} className="scroll-sentinel" aria-hidden="true"></div>
          </div>
        )
      )}

      {!loading && !error && total > 0 && (
        <p className="list-progress" aria-live="polite">
          Showing {items.length.toLocaleString()} of {total.toLocaleString()} items
        </p>
      )}

      {selected && (
        <>
          <div className="drawer-backdrop" onClick={() => setSelected(null)}></div>
          <aside className="detail-drawer" role="dialog" aria-label={`${selected.name} details`}>
            <button
              type="button"
              className="drawer-close"
              onClick={() => setSelected(null)}
              aria-label="Close details"
            >
              ×
            </button>
            <div className="drawer-header">
              <ItemIcon src={selected.icon} name={selected.name} className="drawer-icon" />
              <div>
                <h3 className="drawer-name">{selected.name}</h3>
                <span className={`members-badge ${selected.members ? 'is-members' : 'is-f2p'}`}>
                  {selected.members ? 'Members' : 'F2P'}
                </span>
              </div>
            </div>
            <dl className="drawer-stats">
              <div className="stat-row">
                <dt>GE price</dt>
                <dd>{formatGp(selected.price)}</dd>
              </div>
              <div className="stat-row">
                <dt>Volume</dt>
                <dd>{formatNumber(selected.volume)}</dd>
              </div>
              <div className="stat-row">
                <dt>Avg price (7d)</dt>
                <dd>{formatGp(selected.avg7d)}</dd>
              </div>
              <div className="stat-row">
                <dt>Deviation (7d)</dt>
                <dd className={percentClass(selected.deviation7dPct)}>
                  {formatPercent(selected.deviation7dPct)}
                </dd>
              </div>
              <div className="stat-row">
                <dt>Avg price (30d)</dt>
                <dd>{formatGp(selected.avg30d)}</dd>
              </div>
              <div className="stat-row">
                <dt>Deviation (30d)</dt>
                <dd className={percentClass(selected.deviation30dPct)}>
                  {formatPercent(selected.deviation30dPct)}
                </dd>
              </div>
              <div className="stat-row">
                <dt>High Alch value</dt>
                <dd>{formatGp(selected.highalch)}</dd>
              </div>
              <div className="stat-row">
                <dt>Alch spread</dt>
                <dd>{formatGp(selected.alchSpread)}</dd>
              </div>
              <div className="stat-row">
                <dt>Buy limit</dt>
                <dd>{formatNumber(selected.limit)}</dd>
              </div>
              <div className="stat-row">
                <dt>Members</dt>
                <dd>{selected.members ? 'Yes' : 'No'}</dd>
              </div>
            </dl>
            <WikiLink href={selected.wiki_url} />
            <h4 className="drawer-section-title">Price history (last 90 days)</h4>
            <ItemHistoryChart itemId={selected.id} />
          </aside>
        </>
      )}
    </div>
  );
}

export default Screener;
