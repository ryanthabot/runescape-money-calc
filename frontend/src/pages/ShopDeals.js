import { useState, useEffect, useRef, useCallback } from 'react';
import { getShopDeals, getShopsHarvestStatus, getApiErrorMessage, harvestShops } from '../api';
import { MISSING, formatGp, formatGpSigned, formatNumber, formatPercent } from '../money';
import { ItemHistoryChart } from '../components/PriceChart';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import MoneyInput from '../components/MoneyInput';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import { SearchXIcon, InboxIcon } from '../components/icons';
import { useLayout } from '../context/LayoutContext';
import '../styles/ShopDeals.css';

// The backend caps `limit` at 200 — fetch full chunks and append them with
// infinite scroll instead of paginating.
const CHUNK_SIZE = 200;

const DEFAULT_SORT = [{ name: 'profit_per_unit', direction: 'desc' }];

// Shop lines can be priced in non-gp currencies (tokens, etc.) — gp stays bare.
// The harvest stores the coin currency as "coins": the same money the GE
// column counts, so it reads as gp too.
function formatShopPrice(value, currency, { compact = false } = {}) {
  if (!currency || currency === 'gp' || currency === 'coins') {
    return formatGp(value, { compact });
  }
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

const rowKey = (item) => `${item.item_id}-${item.shop_page || ''}`;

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

  // Sort is owned by DataTable; we mirror the active keys here so the fetch
  // (server-side sort) can follow them.
  const [sortKeys, setSortKeys] = useState(DEFAULT_SORT);

  // The layout sets the arrangement the page opens on (Cards: a card grid;
  // Ledger and Panels: the dense table); the view switch overrides it for
  // this visit.
  const { layout } = useLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  const fetchRef = useRef(0);

  // Debounce the search box by 300ms into the fetch-effective `search` value.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const primarySort = sortKeys[0] || DEFAULT_SORT[0];

  const fetchDeals = useCallback(async () => {
    // Declared outside the try so catch/finally can compare against it.
    const requestId = ++fetchRef.current;
    const freshQuery = offset === 0;
    try {
      setError(null);
      if (freshQuery) {
        // New filters/sort/search: drop the old rows.
        setItems([]);
        setTotal(0);
        setLoadingMore(false);
        setLoading(true);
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

  // A failed load restarts from the first chunk: a failed append has already
  // emptied the list, so its offset is no longer where the list begins.
  const retryDeals = useCallback(() => {
    if (offset !== 0) {
      setOffset(0);
    } else {
      fetchDeals();
    }
  }, [offset, fetchDeals]);

  const handleHarvestShops = useCallback(async () => {
    setHarvestError(null);
    try {
      await harvestShops();
      setHarvestRunning(true);
    } catch (err) {
      if (err?.response?.status === 409) {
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

  const closeRef = useRef(null);
  const openerRef = useRef(null);

  // A row opens its deal from the row itself or from its details button. The
  // button is the keyboard's way in, and it is where focus returns after.
  const openDeal = useCallback((item) => {
    const { activeElement } = document;
    openerRef.current =
      activeElement instanceof HTMLElement && activeElement !== document.body
        ? activeElement
        : null;
    setSelected(item);
  }, []);

  // While the drawer is open: Escape closes it, focus lives inside it (a
  // keyboard user would otherwise tab on through rows behind the backdrop)
  // and goes back to the button that opened it.
  useEffect(() => {
    if (!selected) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKeyDown);
    closeRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      openerRef.current?.focus();
    };
  }, [selected]);

  const hasActiveFilters = Boolean(search) || minProfit !== null || members !== 'all';

  const selectedKey = selected ? rowKey(selected) : null;

  const emptyNode = !hasActiveFilters && items.length === 0 ? (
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
  );

  const columns = [
    {
      key: 'item',
      label: 'Item',
      card: 'title',
      render: (item) => (
        <>
          <ItemIcon src={item.icon} name={item.name} className="item-icon" />
          <ItemName className="item-name deals-item-name" name={item.name} wikiUrl={item.wiki_url} />
        </>
      )
    },
    {
      key: 'shop_price',
      label: 'Shop Price',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatShopPrice(item.shop_price, item.currency, { compact: true })
    },
    {
      key: 'ge_price',
      label: 'GE Price',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatGp(item.ge_price, { compact: true })
    },
    {
      key: 'profit_per_unit',
      label: 'Profit/unit',
      numeric: true,
      sortable: true,
      card: 'emphasis',
      render: (item) => formatGpSigned(item.profit_per_unit, { compact: true }),
      className: (item) => percentClass(item.profit_per_unit)
    },
    {
      key: 'margin_pct',
      label: 'Margin %',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatPercent(item.margin_pct),
      className: (item) => percentClass(item.margin_pct)
    },
    {
      key: 'profit_per_stock',
      label: 'Profit/stock',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatGp(item.profit_per_stock, { compact: true }),
      className: (item) => percentClass(item.profit_per_stock)
    },
    {
      key: 'stock',
      label: 'Stock',
      numeric: true,
      card: 'line',
      render: (item) => (item.stock_infinite ? '∞' : formatNumber(item.stock, { compact: true }))
    },
    {
      key: 'shop',
      label: 'Shop',
      card: 'line',
      className: () => 'col-shop',
      // The shop links to its wiki page like the item does; without a
      // resolved page it stays text.
      render: (item) =>
        item.shop_wiki_url ? (
          <WikiLink
            href={item.shop_wiki_url}
            label={item.shop_page}
            showIcon={false}
            className="shop-link"
            onClick={(event) => event.stopPropagation()}
          />
        ) : (
          item.shop_page || '—'
        )
    }
  ];

  return (
    <div className="shop-deals-page">
      <header className="deals-head">
        <h2 className="page-title">Shop Deals</h2>
        <WikiAttribution />
        <p className="deals-explanation">
          Buy from in-game shops, sell on the Grand Exchange — every shop line from the wiki.
        </p>
        <p className="page-subtitle" aria-live="polite">
          {loading
            ? 'Loading shop deals…'
            : hasActiveFilters
              ? `${formatNumber(total)} shop deals match the current filters`
              : `${formatNumber(total)} profitable shop deals`}
        </p>
      </header>

      {harvestRunning && (
        <div className="harvest-progress" role="status">
          <div className="loading-spinner harvest-spinner"></div>
          <span>
            Harvesting shop prices… {formatNumber(harvestProgress?.imported || 0)} imported
          </span>
        </div>
      )}
      {harvestError && <div className="error-message" role="alert" aria-live="assertive">{harvestError}</div>}
      {/* The stamp and the on-demand harvest button share one row; with no
          stamp there is no row, so Panels never frames an empty panel. */}
      {lastHarvest && (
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
      )}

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

      <DataTable
        columns={columns}
        rows={items}
        rowKey={rowKey}
        caption="Shop deals"
        defaultSort={DEFAULT_SORT}
        arrangement={arrangement}
        onArrangementChange={setView}
        selectedKey={selectedKey}
        onRowClick={openDeal}
        loading={loading}
        loadingLabel="Loading shop deals"
        error={error ? <ErrorState message={error} onRetry={retryDeals} /> : null}
        empty={emptyNode}
        onEndReached={() => {
          if (!loading && !loadingMore && items.length < total) {
            setOffset(items.length);
          }
        }}
        loadingMore={loadingMore}
        onSortChange={(keys) => {
          setSortKeys(keys);
          setOffset(0);
        }}
      />

      {/* How far the list has loaded: worth saying only while more remains. */}
      {!loading && !error && items.length > 0 && items.length < total && (
        <p className="list-progress" aria-live="polite">
          Showing {formatNumber(items.length)} of {formatNumber(total)} deals
        </p>
      )}

      {selected && (
        <>
          <div className="drawer-backdrop" onClick={() => setSelected(null)}></div>
          <aside className="detail-drawer" role="dialog" aria-label={`${selected.name} shop deal`}>
            <button
              type="button"
              className="drawer-close"
              ref={closeRef}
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
              {selected.currency && selected.currency !== 'gp' && selected.currency !== 'coins' && (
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
            <div className="drawer-links">
              <WikiLink href={selected.wiki_url} />
              <WikiLink href={selected.shop_wiki_url} label="View this shop on wiki" />
            </div>
            <h4 className="drawer-section-title">GE price history (last 90 days)</h4>
            <ItemHistoryChart itemId={selected.item_id} />
          </aside>
        </>
      )}
    </div>
  );
}

export default ShopDeals;
