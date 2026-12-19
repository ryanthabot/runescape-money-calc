import { useState, useEffect, useRef, useCallback } from 'react';
import { getAlch, getApiErrorMessage } from '../api';
import { formatGp, formatGpSigned, formatNumber, formatPercent } from '../money';
import { ItemHistoryChart } from '../components/PriceChart';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import MoneyInput from '../components/MoneyInput';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import { SearchXIcon } from '../components/icons';
import { sortKeysToString } from '../components/useMultiSort';
import { useLayout } from '../context/LayoutContext';
import '../styles/HighAlch.css';

// The backend caps `limit` at 200 — fetch full chunks and append them with
// infinite scroll instead of paginating.
const CHUNK_SIZE = 200;

const DEFAULT_SORT = [{ name: 'profit', direction: 'desc' }];

function percentClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
}

function HighAlch() {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [minProfit, setMinProfit] = useState(null);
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

  // Sort is owned by DataTable; we mirror the active keys here so the fetch
  // (server-side multi-key sort) can follow them.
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

  const fetchAlch = useCallback(async () => {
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
        fire_runes: fireRunes,
        sort: sortKeysToString(sortKeys)
      };
      if (search) params.search = search;
      if (minProfit !== null) params.min_profit = minProfit; // negatives allowed
      const volume = parseInt(minVolume, 10);
      if (!isNaN(volume) && volume >= 0) params.min_volume = volume;
      if (members !== 'all') params.members = members;

      const response = await getAlch(params);
      if (requestId !== fetchRef.current) return; // stale response, ignore
      const chunk = response.data.items || [];
      setItems((prev) => (freshQuery ? chunk : [...prev, ...chunk]));
      setTotal(response.data.total || 0);
      setNatureRunePrice(response.data.natureRunePrice);
      setFireRunePrice(response.data.fireRunePrice);
    } catch (err) {
      if (requestId === fetchRef.current) {
        console.error('Alch error:', err);
        setError(getApiErrorMessage(err, 'Unable to load high-alch results.'));
        setItems([]);
        setTotal(0);
      }
    } finally {
      if (requestId === fetchRef.current) {
        if (freshQuery) setLoading(false);
        else setLoadingMore(false);
      }
    }
  }, [search, sortKeys, minProfit, minVolume, members, fireRunes, offset]);

  useEffect(() => {
    fetchAlch();
  }, [fetchAlch]);

  // A failed load restarts from the first chunk: a failed append has already
  // emptied the list, so its offset is no longer where the list begins.
  const retryAlch = useCallback(() => {
    if (offset !== 0) {
      setOffset(0);
    } else {
      fetchAlch();
    }
  }, [offset, fetchAlch]);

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
    search || minProfit !== null || minVolume !== '' || members !== 'all';

  // The shared DataTable's column list, in display order. Rune Cost is the
  // one plain (non-sortable) column — it's identical on every row, so sorting
  // by it is meaningless.
  const columns = [
    {
      key: 'item',
      label: 'Item',
      card: 'title',
      render: (item) => (
        <>
          <ItemIcon src={item.icon} name={item.name} className="item-icon" />
          <ItemName className="item-name" name={item.name} wikiUrl={item.wiki_url} />
        </>
      )
    },
    {
      key: 'price',
      label: 'GE Price',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatGp(item.price, { compact: true })
    },
    {
      key: 'highalch',
      label: 'High Alch',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatGp(item.highalch, { compact: true })
    },
    {
      key: 'runeCost',
      label: 'Rune Cost',
      numeric: true,
      card: 'line',
      render: (item) => formatGp(item.runeCost, { compact: true })
    },
    {
      key: 'profit',
      label: 'Profit',
      numeric: true,
      sortable: true,
      card: 'emphasis',
      render: (item) => formatGpSigned(item.profit, { compact: true }),
      className: (item) => percentClass(item.profit)
    },
    {
      key: 'profit_pct',
      label: 'Profit %',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatPercent(item.profitPct),
      className: (item) => percentClass(item.profitPct)
    },
    {
      key: 'volume',
      label: 'Volume',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatNumber(item.volume, { compact: true })
    },
    {
      key: 'limit',
      label: 'Buy Limit',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) => formatNumber(item.limit, { compact: true })
    }
  ];

  return (
    <div className="high-alch-page">
      <h2 className="page-title">High Alch Calculator</h2>
      <WikiAttribution />
      <p className="alch-explanation">
        Profit per cast = <strong>High Alch value − GE price − rune cost</strong>. Rune cost is one
        nature rune plus your fire runes per cast.
      </p>
      <p className="page-subtitle" aria-live="polite">
        {loading
          ? 'Loading high-alch results…'
          : hasActiveFilters
            ? `${formatNumber(total)} items match the current filters`
            : `Every item with a High Alch value — ${formatNumber(total)} items`}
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
          <MoneyInput
            placeholder="any"
            onValueChange={(gp) => {
              setMinProfit(gp);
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

      <DataTable
        columns={columns}
        rows={items}
        caption="High-alch results"
        defaultSort={DEFAULT_SORT}
        arrangement={arrangement}
        onArrangementChange={setView}
        selectedKey={selected ? selected.id : null}
        onRowClick={setSelected}
        loading={loading}
        loadingLabel="Loading high-alch results"
        error={error ? <ErrorState message={error} onRetry={retryAlch} /> : null}
        empty={
          <EmptyState
            icon={SearchXIcon}
            title="No items match these filters"
            hint="Lower the minimum profit or volume, or clear the search box."
          />
        }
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
          Showing {formatNumber(items.length)} of {formatNumber(total)} items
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
                <dd className={percentClass(selected.profit)}>{formatGpSigned(selected.profit)}</dd>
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
