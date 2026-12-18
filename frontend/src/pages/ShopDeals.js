import { useState, useEffect, useRef, useCallback } from 'react';
import { getShopDeals, getShopsHarvestStatus, getApiErrorMessage, harvestShops } from '../api';
import { MISSING, formatGp, formatGpSigned, formatNumber, formatPercent } from '../money';
import { ItemHistoryChart } from '../components/PriceChart';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import EmptyState from '../components/EmptyState';
import MoneyInput from '../components/MoneyInput';
import SkeletonList from '../components/SkeletonList';
import { SearchXIcon, InboxIcon } from '../components/icons';
import { useMultiSort, SortableTh, SortChips } from '../components/useMultiSort';
import '../styles/ShopDeals.css';

// The backend caps `limit` at 200 — fetch full chunks and append them with
// infinite scroll instead of paginating.
const CHUNK_SIZE = 200;

const SORTABLE_COLUMNS = [
  { key: 'shop_price', label: 'Shop Price' },
  { key: 'ge_price', label: 'GE Price' },
  { key: 'profit_per_unit', label: 'Profit/unit' },
  { key: 'margin_pct', label: 'Margin %' },
  { key: 'profit_per_stock', label: 'Profit/stock' }
];
const DEFAULT_SORT = [{ name: 'profit_per_unit', direction: 'desc' }];

// Shop lines can be priced in non-gp currencies (tokens, etc.) — gp stays bare.
function formatShopPrice(value, currency, { compact = false } = {}) {
  if (!currency || currency === 'gp') return formatGp(value, { compact });
  const number = formatNumber(value, { compact });
  return number === MISSING ? MISSING : `${number} ${currency}`;
}

function percentClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
}

function formatDateTime(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  return isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function ShopDeals() {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [members, setMembers] = useState('all');
  const [minProfit, setMinProfit] = useState(null);

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  // Offset of the chunk currently being fetched; 0 means a fresh query.
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true); // first chunk of a query
  const [loadingMore, setLoadingMore] = useState(false); // appended chunks
  const [error, setError] = useState(null);

  const [harvestRunning, setHarvestRunning] = useState(false);
  const [harvestProgress, setHarvestProgress] = useState(null);
  const [harvestError, setHarvestError] = useState(null);
  const [lastHarvest, setLastHarvest] = useState(null);

  const [selected, setSelected] = useState(null);

  // Infinite-scroll plumbing: the table's own scroll container plus a 1px
  // sentinel trailing the tbody.
  const scrollRef = useRef(null);
  const sentinelRef = useRef(null);
  const [sentinelVisible, setSentinelVisible] = useState(false);

  // The shops endpoint takes one sort key + direction, so the primary of the
  // multi-sort stack is what we send; every sort change restarts the list.
  const sort = useMultiSort(DEFAULT_SORT, () => setOffset(0));
  const primarySort = sort.sortKeys[0];

  const fetchRef = useRef(0);

  // Debounce the search box by 300ms into the fetch-effective `search` value.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const fetchDeals = useCallback(async () => {
    // Declared outside the try so catch/finally can compare against it.
    const requestId = ++fetchRef.current;
    const freshQuery = offset === 0;
    try {
      setError(null);
      if (freshQuery) {
        // New filters/sort/search: drop the old rows and pin the scroll to
        // the top before the first chunk lands.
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
        sort: primarySort.name,
        direction: primarySort.direction
      };
      if (search) params.search = search;
      if (minProfit !== null) params.min_profit = minProfit;
      if (members !== 'all') params.members = members;

      const response = await getShopDeals(params);
      if (requestId !== fetchRef.current) return; // stale response, ignore
      const chunk = response.data.items || [];
      setItems((prev) => (freshQuery ? chunk : [...prev, ...chunk]));
      setTotal(response.data.total || 0);
    } catch (err) {
      if (requestId === fetchRef.current) {
        console.error('Shop deals error:', err);
        setError(getApiErrorMessage(err, 'Unable to load shop deals.'));
        setItems([]);
        setTotal(0);
      }
    } finally {
      if (requestId === fetchRef.current) {
        if (freshQuery) setLoading(false);
        else setLoadingMore(false);
      }
    }
  }, [search, members, minProfit, offset, primarySort]);

  useEffect(() => {
    fetchDeals();
  }, [fetchDeals]);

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

  const handleHarvestShops = useCallback(async () => {
    setHarvestError(null);
    try {
      await harvestShops();
      setHarvestRunning(true);
    } catch (err) {
      if (err?.response?.status === 409) {
        // A harvest is already running — watch it instead of erroring.
        setHarvestRunning(true);
      } else {
        setHarvestError(getApiErrorMessage(err, 'Failed to start shop price harvest.'));
      }
    }
    try {
      const response = await getShopsHarvestStatus();
      const status = response.data || {};
      setHarvestProgress(status);
      if (status.last_harvest) setLastHarvest(status.last_harvest);
    } catch {
      // progress is cosmetic; ignore transient failures
    }
  }, []);

  // On mount, pick up an already-running harvest (and the last stamp).
  useEffect(() => {
    let cancelled = false;
    getShopsHarvestStatus()
      .then((response) => {
        if (cancelled) return;
        const status = response.data || {};
        if (status.last_harvest) setLastHarvest(status.last_harvest);
        if (status.status === 'running') {
          setHarvestProgress(status);
          setHarvestRunning(true);
        }
      })
      .catch(() => { /* progress is cosmetic; ignore transient failures */ });
    return () => { cancelled = true; };
  }, []);

  // Poll harvest-status every 5s while a harvest runs; on completion, reload
  // the list once so the deals appear without a manual refresh.
  useEffect(() => {
    if (!harvestRunning) return undefined;
    const interval = setInterval(async () => {
      try {
        const response = await getShopsHarvestStatus();
        const status = response.data || {};
        setHarvestProgress(status);
        if (status.status === 'running') return;
        setHarvestRunning(false);
        setHarvestError(
          status.status === 'error' ? 'Shop price harvest failed — try again in a moment.' : null
        );
        if (status.last_harvest) setLastHarvest(status.last_harvest);
        if (offset !== 0) {
          setOffset(0);
        } else {
          fetchDeals();
        }
      } catch {
        // Keep polling; a single failed status check isn't fatal.
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [harvestRunning, fetchDeals, offset]);

  // Close the detail drawer with Escape.
  useEffect(() => {
    if (!selected) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selected]);

  const hasActiveFilters = Boolean(search) || minProfit !== null || members !== 'all';

  return (
    <div className="shop-deals-page">
      <h2 className="page-title">Shop Deals</h2>
      <WikiAttribution />
      <p className="deals-explanation">
        Buy from in-game shops, sell on the Grand Exchange — every shop line from the wiki.
      </p>
      <p className="page-subtitle" aria-live="polite">
        {hasActiveFilters
          ? `${formatNumber(total)} shop deals match the current filters`
          : `${formatNumber(total)} profitable shop deals`}
      </p>

      {harvestRunning && (
        <div className="harvest-progress" role="status">
          <div className="loading-spinner harvest-spinner"></div>
          <span>
            Harvesting shop prices… {formatNumber(harvestProgress?.imported || 0)} imported
          </span>
        </div>
      )}
      {harvestError && <div className="error-message">{harvestError}</div>}
      <div className="deals-harvest-row">
        {!harvestRunning && lastHarvest && (
          <p className="deals-last-harvest">Last harvested: {formatDateTime(lastHarvest)}</p>
        )}
        {lastHarvest && (items.length > 0 || hasActiveFilters) && (
          <button
            type="button"
            className="secondary-btn harvest-refresh"
            onClick={handleHarvestShops}
            disabled={harvestRunning}
          >
            Harvest shop prices
          </button>
        )}
      </div>

      <div className="filters-toolbar">
        <input
          type="text"
          className="filter-input filter-search"
          placeholder="Search items or shops…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          aria-label="Search items or shops"
        />
        <label className="filter-field">
          <span className="filter-label">Min profit (gp)</span>
          <MoneyInput
            placeholder="any"
            onValueChange={(gp) => {
              setMinProfit(gp);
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

      <SortChips
        columns={SORTABLE_COLUMNS}
        sort={sort}
        hint="Click a table header to sort — click again to flip direction"
      />

      {loading ? (
        <SkeletonList rows={8} label="Loading shop deals" />
      ) : items.length === 0 && !error ? (
        !hasActiveFilters ? (
          <EmptyState
            icon={InboxIcon}
            title="No shop prices yet"
            hint="The wiki's shop prices are harvested at startup and from the Harvest shop prices button."
            actionLabel="Harvest shop prices"
            onAction={handleHarvestShops}
            actionDisabled={harvestRunning}
          />
        ) : (
          <EmptyState
            icon={SearchXIcon}
            title="No shop deals match these filters"
            hint="Lower the minimum profit or clear the search box."
          />
        )
      ) : (
        !error && (
          <div className="table-scroll" ref={scrollRef}>
            <table className="market-table">
              <thead>
                <tr>
                  <th scope="col" className="col-item">Item</th>
                  {SORTABLE_COLUMNS.map((column) => (
                    <SortableTh key={column.key} columnKey={column.key} label={column.label} sort={sort} />
                  ))}
                  <th scope="col" className="col-num">Stock</th>
                  <th scope="col" className="col-shop">Shop</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={`${item.item_id}-${item.shop_page || ''}`}
                    className={selected && selected.item_id === item.item_id ? 'selected' : ''}
                    onClick={() => setSelected(item)}
                  >
                    <td className="col-item">
                      <ItemIcon src={item.icon} name={item.name} className="item-icon" />
                      <ItemName className="item-name" name={item.name} wikiUrl={item.wiki_url} />
                    </td>
                    <td className={`col-num${sort.sortKeys[0].name === 'shop_price' ? ' sorted-col' : ''}`}>{formatShopPrice(item.shop_price, item.currency, { compact: true })}</td>
                    <td className={`col-num${sort.sortKeys[0].name === 'ge_price' ? ' sorted-col' : ''}`}>{formatGp(item.ge_price, { compact: true })}</td>
                    <td className={`col-num profit-cell ${percentClass(item.profit_per_unit)}${sort.sortKeys[0].name === 'profit_per_unit' ? ' sorted-col' : ''}`}>
                      {formatGpSigned(item.profit_per_unit, { compact: true })}
                    </td>
                    <td className={`col-num ${percentClass(item.margin_pct)}${sort.sortKeys[0].name === 'margin_pct' ? ' sorted-col' : ''}`}>
                      {formatPercent(item.margin_pct)}
                    </td>
                    <td className={`col-num ${percentClass(item.profit_per_stock)}${sort.sortKeys[0].name === 'profit_per_stock' ? ' sorted-col' : ''}`}>
                      {formatGp(item.profit_per_stock, { compact: true })}
                    </td>
                    <td className="col-num">
                      {item.stock_infinite ? '∞' : formatNumber(item.stock, { compact: true })}
                    </td>
                    <td className="col-shop">{item.shop_page || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {loadingMore && (
              <div className="load-more-row" role="status">
                <div className="loading-spinner"></div>
                <span>Loading more deals…</span>
              </div>
            )}
            <div ref={sentinelRef} className="scroll-sentinel" aria-hidden="true"></div>
          </div>
        )
      )}

      {!loading && !error && total > 0 && (
        <p className="list-progress" aria-live="polite">
          Showing {formatNumber(items.length)} of {formatNumber(total)} items
        </p>
      )}

      {selected && (
        <>
          <div className="drawer-backdrop" onClick={() => setSelected(null)}></div>
          <aside className="detail-drawer" role="dialog" aria-label={`${selected.name} shop deal`}>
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
                <span className="drawer-shop-name">{selected.shop_page || 'Shop'}</span>
              </div>
            </div>
            <dl className="drawer-stats">
              <div className="stat-row">
                <dt>Shop price</dt>
                <dd>{formatShopPrice(selected.shop_price, selected.currency)}</dd>
              </div>
              <div className="stat-row">
                <dt>GE price</dt>
                <dd>{formatGp(selected.ge_price)}</dd>
              </div>
              <div className="stat-row">
                <dt>Profit per unit</dt>
                <dd className={percentClass(selected.profit_per_unit)}>
                  {formatGpSigned(selected.profit_per_unit)}
                </dd>
              </div>
              <div className="stat-row">
                <dt>Margin</dt>
                <dd className={percentClass(selected.margin_pct)}>{formatPercent(selected.margin_pct)}</dd>
              </div>
              <div className="stat-row">
                <dt>Stock</dt>
                <dd>{selected.stock_infinite ? 'Infinite' : formatNumber(selected.stock)}</dd>
              </div>
              <div className="stat-row">
                <dt>Profit per full stock</dt>
                <dd className={percentClass(selected.profit_per_stock)}>
                  {formatGp(selected.profit_per_stock)}
                </dd>
              </div>
              {selected.currency && selected.currency !== 'gp' && (
                <div className="stat-row">
                  <dt>Currency</dt>
                  <dd>{selected.currency}</dd>
                </div>
              )}
            </dl>
            <p className="drawer-note">
              Finite stock numbers show the shop&apos;s restock per 4 hours; infinite stock never
              runs out.
            </p>
            <WikiLink href={selected.wiki_url} />
            <WikiLink href={selected.shop_wiki_url} label="View this shop on wiki" />
            <h4 className="drawer-section-title">GE price history (last 90 days)</h4>
            <ItemHistoryChart itemId={selected.item_id} />
          </aside>
        </>
      )}
    </div>
  );
}

export default ShopDeals;
