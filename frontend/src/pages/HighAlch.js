import React, { useState, useEffect, useRef } from 'react';
import { getAlch, getApiErrorMessage } from '../api';
import { ItemHistoryChart } from './Screener';
import ItemIcon from '../components/ItemIcon';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import { SearchXIcon } from '../components/icons';
import { useMultiSort, SortableTh, SortChips, sortKeysToString } from '../components/useMultiSort';
import '../styles/HighAlch.css';

// The backend caps `limit` at 200 — fetch full chunks and append them with
// infinite scroll instead of paginating.
const CHUNK_SIZE = 200;

// Sortable table-header columns (multi-sort lives in useMultiSort).
const SORTABLE_COLUMNS = [
  { key: 'price', label: 'GE Price' },
  { key: 'highalch', label: 'High Alch' },
  { key: 'profit', label: 'Profit' },
  { key: 'profit_pct', label: 'Profit %' },
  { key: 'volume', label: 'Volume' },
  { key: 'limit', label: 'Buy Limit' }
];
// Rune Cost stays a plain (non-sortable) column — it's identical on every
// row, so sorting by it is meaningless; insert it after High Alch.
const RUNE_COST_POSITION = 2;
const DEFAULT_SORT = [{ name: 'profit', direction: 'desc' }];

function formatNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '—';
}

function formatGp(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toLocaleString()} gp` : '—';
}

function formatSignedGp(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${value.toLocaleString()} gp`;
}

function formatPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
}

function percentClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
}

function HighAlch() {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [minProfit, setMinProfit] = useState('');
  const [minVolume, setMinVolume] = useState('');
  const [members, setMembers] = useState('all');
  const [fireRunes, setFireRunes] = useState(0);

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  // Offset of the chunk currently being fetched; 0 means a fresh query.
  const [offset, setOffset] = useState(0);
  const [natureRunePrice, setNatureRunePrice] = useState(null);
  const [fireRunePrice, setFireRunePrice] = useState(null);
  const [loading, setLoading] = useState(true); // first chunk of a query
  const [loadingMore, setLoadingMore] = useState(false); // appended chunks
  const [error, setError] = useState(null);

  const [selected, setSelected] = useState(null);

  // Infinite-scroll plumbing: the table's own scroll container plus a 1px
  // sentinel trailing the tbody.
  const scrollRef = useRef(null);
  const sentinelRef = useRef(null);
  const [sentinelVisible, setSentinelVisible] = useState(false);

  // Every sort change restarts the list from the first chunk.
  const sort = useMultiSort(DEFAULT_SORT, () => setOffset(0));

  const fetchRef = useRef(0);

  // Debounce the search box by 300ms into the fetch-effective `search` value.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const requestId = ++fetchRef.current;
    const freshQuery = offset === 0;
    setError(null);
    if (freshQuery) {
      // New filters/sort/search: drop the old rows and pin the scroll to the
      // top before the first chunk lands.
      setItems([]);
      setTotal(0);
      setLoadingMore(false);
      setLoading(true);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    } else {
      setLoadingMore(true);
    }

    const params = {
      limit: CHUNK_SIZE,
      offset,
      fire_runes: fireRunes,
      sort: sortKeysToString(sort.sortKeys)
    };
    if (search) params.search = search;
    const profit = parseInt(minProfit, 10);
    if (!isNaN(profit)) params.min_profit = profit; // negatives allowed
    const volume = parseInt(minVolume, 10);
    if (!isNaN(volume) && volume >= 0) params.min_volume = volume;
    if (members !== 'all') params.members = members;

    getAlch(params)
      .then((response) => {
        if (requestId !== fetchRef.current) return; // stale response, ignore
        const chunk = response.data.items || [];
        setItems((prev) => (freshQuery ? chunk : [...prev, ...chunk]));
        setTotal(response.data.total || 0);
        setNatureRunePrice(response.data.natureRunePrice);
        setFireRunePrice(response.data.fireRunePrice);
      })
      .catch((err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Alch error:', err);
        setError(getApiErrorMessage(err, 'Unable to load high-alch results.'));
        setItems([]);
        setTotal(0);
      })
      .finally(() => {
        if (requestId !== fetchRef.current) return;
        if (freshQuery) setLoading(false);
        else setLoadingMore(false);
      });
  }, [search, sort.sortKeys, minProfit, minVolume, members, fireRunes, offset]);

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

  // The observer only fires on enter/leave, so re-check after every chunk
  // lands: while the sentinel stays visible, keep loading the next offset.
  useEffect(() => {
    if (!sentinelVisible || loading || loadingMore || error) return;
    if (items.length >= total) return;
    setOffset(items.length);
  }, [sentinelVisible, loading, loadingMore, error, items, total]);

  // Close the detail drawer with Escape.
  useEffect(() => {
    if (!selected) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selected]);

  const stepFireRunes = (delta) => {
    setFireRunes((count) => Math.max(0, count + delta));
    setOffset(0);
  };

  const handleFireRunesChange = (e) => {
    const value = parseInt(e.target.value, 10);
    setFireRunes(isNaN(value) || value < 0 ? 0 : value);
    setOffset(0);
  };

  const hasActiveFilters =
    search || minProfit !== '' || minVolume !== '' || members !== 'all';

  return (
    <div className="high-alch-page">
      <h2 className="page-title">High Alch Calculator</h2>
      <WikiAttribution />
      <p className="alch-explanation">
        Profit per cast = <strong>High Alch value − GE price − rune cost</strong>. Rune cost is one
        nature rune plus your fire runes per cast.
      </p>
      <p className="page-subtitle" aria-live="polite">
        {hasActiveFilters
          ? `${total.toLocaleString()} items match the current filters`
          : `Every item with a High Alch value — ${total.toLocaleString()} items`}
      </p>

      <div className="rune-strip" aria-label="Rune prices and cost settings">
        <div className="rune-stat">
          <span className="rune-label">Nature rune</span>
          <span className="rune-value">{formatGp(natureRunePrice)}</span>
        </div>
        <div className="rune-stat">
          <span className="rune-label">Fire rune</span>
          <span className="rune-value">{formatGp(fireRunePrice)}</span>
        </div>
        <div className="rune-stat rune-stepper">
          <label className="rune-label" htmlFor="fire-runes-input">
            Fire runes per cast
          </label>
          <div className="stepper">
            <button type="button" onClick={() => stepFireRunes(-1)} aria-label="Decrease fire runes">
              −
            </button>
            <input
              id="fire-runes-input"
              type="number"
              min="0"
              value={fireRunes}
              onChange={handleFireRunesChange}
              aria-label="Fire runes per cast"
            />
            <button type="button" onClick={() => stepFireRunes(1)} aria-label="Increase fire runes">
              +
            </button>
          </div>
          <span className="rune-hint">
            {fireRunes === 0
              ? '0 assumes a fire staff equipped'
              : `Adds ${formatNumber((fireRunePrice || 0) * fireRunes)} gp to each cast`}
          </span>
        </div>
      </div>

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
          <span className="filter-label">Min profit (gp)</span>
          <input
            type="number"
            value={minProfit}
            placeholder="any"
            onChange={(e) => {
              setMinProfit(e.target.value);
              setOffset(0);
            }}
          />
        </label>
        <label className="filter-field">
          <span className="filter-label">Min volume</span>
          <input
            type="number"
            min="0"
            value={minVolume}
            placeholder="any"
            onChange={(e) => {
              setMinVolume(e.target.value);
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

      <SortChips columns={SORTABLE_COLUMNS} sort={sort} />

      {loading ? (
        <SkeletonList rows={8} label="Loading high-alch results" />
      ) : items.length === 0 && !error ? (
        <EmptyState
          icon={SearchXIcon}
          title="No items match these filters"
          hint="Lower the minimum profit or volume, or clear the search box."
        />
      ) : (
        !error && (
          <div className="table-scroll" ref={scrollRef}>
            <table className="market-table">
              <thead>
                <tr>
                  <th scope="col" className="col-item">Item</th>
                  {SORTABLE_COLUMNS.map((column, index) => (
                    <React.Fragment key={column.key}>
                      <SortableTh columnKey={column.key} label={column.label} sort={sort} />
                      {index === RUNE_COST_POSITION - 1 && (
                        <th scope="col" className="col-num">Rune Cost</th>
                      )}
                    </React.Fragment>
                  ))}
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
                          <span className="item-name">{item.name}</span>
                        </td>
                        <td className={`col-num${sort.sortKeys[0].name === 'price' ? ' sorted-col' : ''}`}>{formatGp(item.price)}</td>
                        <td className={`col-num${sort.sortKeys[0].name === 'highalch' ? ' sorted-col' : ''}`}>{formatGp(item.highalch)}</td>
                        <td className="col-num">{formatGp(item.runeCost)}</td>
                        <td className={`col-num profit-cell ${percentClass(item.profit)}${sort.sortKeys[0].name === 'profit' ? ' sorted-col' : ''}`}>
                          {formatSignedGp(item.profit)}
                        </td>
                        <td className={`col-num ${percentClass(item.profitPct)}${sort.sortKeys[0].name === 'profit_pct' ? ' sorted-col' : ''}`}>
                          {formatPercent(item.profitPct)}
                        </td>
                        <td className={`col-num${sort.sortKeys[0].name === 'volume' ? ' sorted-col' : ''}`}>{formatNumber(item.volume)}</td>
                        <td className={`col-num${sort.sortKeys[0].name === 'limit' ? ' sorted-col' : ''}`}>{formatNumber(item.limit)}</td>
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
                <dt>High Alch value</dt>
                <dd>{formatGp(selected.highalch)}</dd>
              </div>
              <div className="stat-row">
                <dt>Rune cost per cast</dt>
                <dd>{formatGp(selected.runeCost)}</dd>
              </div>
              <div className="stat-row">
                <dt>Profit per cast</dt>
                <dd className={percentClass(selected.profit)}>{formatSignedGp(selected.profit)}</dd>
              </div>
              <div className="stat-row">
                <dt>Profit margin</dt>
                <dd className={percentClass(selected.profitPct)}>
                  {formatPercent(selected.profitPct)}
                </dd>
              </div>
              <div className="stat-row">
                <dt>Volume</dt>
                <dd>{formatNumber(selected.volume)}</dd>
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

export default HighAlch;
