import { useEffect, useRef, useState } from 'react';
import { getApiErrorMessage, getMarketSummary, getScreener } from '../api';
import { formatGp, formatNumber } from '../money';
import { formatTimestamp } from '../dateTime';
import { useLayout } from '../context/LayoutContext';
import Change from '../components/Change';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import DetailDrawer from '../components/DetailDrawer';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Select, TextInput } from '../components/FormControls';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import MarketIndexes from '../components/MarketIndexes';
import Money from '../components/Money';
import MoneyInput from '../components/MoneyInput';
import Note from '../components/Note';
import { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import Panel from '../components/Panel';
import WikiAttribution from '../components/WikiAttribution';
import WikiLink from '../components/WikiLink';
import { ClockIcon, InboxIcon, SearchIcon, SearchXIcon, TrendIcon } from '../components/icons';
import '../styles/Screener.css';

// The backend caps `limit` at 200 — fetch full chunks and append them with
// infinite scroll instead of paginating.
const CHUNK_SIZE = 200;

// Volume desc is the default: every item has a volume, so the page is useful
// on a fresh install where deviation stats are still null. The key is the
// server's own sort name, so the table's header clicks are sent as they are.
const DEFAULT_SORT = [{ name: 'volume', direction: 'desc' }];

const MEMBERS_OPTIONS = [
  { value: 'all', label: 'All items' },
  { value: 'f2p', label: 'Free-to-play' },
  { value: 'members', label: 'Members' }
];

// The summary is read again this often while the history backfill runs, so its
// progress line advances without a reload.
const BACKFILL_POLL_MS = 5000;

// A list answer belongs to one query and one attempt: an answer to anything
// older is kept but never shown, so a new query, or a retry from the first
// chunk, reads as loading until its own answer lands. `failed` is the offset
// of a chunk whose request failed: the rows before it stay, and the sentinel
// waits for that chunk's own Retry.
const NO_LIST = Object.freeze({
  key: null,
  attempt: null,
  status: 'idle',
  items: [],
  total: 0,
  historyCoverage: null,
  loaded: 0,
  failed: null,
  message: null
});

// What a failed later chunk says: the rows on screen are all that loaded, and
// the cause follows as the detail.
const CHUNK_FAILED_MESSAGE = 'The rest of this list did not load.';

const NO_SUMMARY = Object.freeze({ attempt: null, status: 'loading', data: null, message: null });

// The pills each pulse panel lists, so its loading state has as many.
const PILL_SLOTS = ['a', 'b', 'c', 'd', 'e'];

// The backend writes an item with no price as 0. A Grand Exchange price is
// never really zero, so that zero is an unknown price and is shown as one.
const priced = (value) => (value > 0 ? value : null);

const itemName = (item) => (
  <>
    <ItemIcon src={item.icon} name={item.name} className="item-icon" />
    <ItemName className="item-name" name={item.name} wikiUrl={item.wiki_url} />
  </>
);

// Table column -> the server's sort key. The two figures that repeat in a card
// (the price and both deviations) say where they land; the averages and the
// alch spread stay in the table. The unit is in each gp column's header, so
// the cells carry the bare figure.
const COLUMNS = [
  { key: 'item', label: 'Item', card: 'title', render: itemName },
  {
    key: 'price',
    label: 'Price (gp)',
    numeric: true,
    sortable: true,
    card: 'emphasis',
    render: (item) => <Money value={priced(item.price)} compact showUnit={false} />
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
    key: 'avg7d',
    label: 'Avg 7d (gp)',
    numeric: true,
    card: 'none',
    render: (item) => <Money value={item.avg7d} compact showUnit={false} />
  },
  {
    key: 'deviation_7d',
    label: '7d deviation',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Change percent={item.deviation7dPct} />
  },
  {
    key: 'deviation_30d',
    label: '30d deviation',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Change percent={item.deviation30dPct} />
  },
  {
    key: 'alch_spread',
    label: 'Alch spread (gp)',
    numeric: true,
    sortable: true,
    card: 'none',
    render: (item) => <Money value={item.alchSpread} compact showUnit={false} />
  }
];

const rowKey = (item) => item.id;

// --- Screener page ---------------------------------------------------------

function Screener() {
  // The layout sets the arrangement the page opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this visit.
  const { layout } = useLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The shell's data status: the page's own chip ages its figures against it,
  // and the page tells the shell when a fresh query has just re-read them.
  const { status, refresh: refreshStatus } = useMarketStatus();

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [minVolume, setMinVolume] = useState('');
  const [maxPrice, setMaxPrice] = useState(null);
  const [members, setMembers] = useState('all');

  // Sort is owned by DataTable; the primary key is mirrored here so the fetch
  // (a server-side sort) can follow it.
  const [sortKeys, setSortKeys] = useState(DEFAULT_SORT);
  // Offset of the chunk being fetched; 0 means a fresh query.
  const [offset, setOffset] = useState(0);
  // Bumped by Retry: the same query asked again — from its first chunk, or
  // (the offset kept) the chunk that failed.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  const fetchRef = useRef(0);

  const [selected, setSelected] = useState(null);
  // Remounts the price box, which keeps its own text, when filters are cleared.
  const [filtersEpoch, setFiltersEpoch] = useState(0);

  // Debounce the search box by 300ms into the fetch-effective `search` value.
  // Only text that changes the query starts a timer: the one that fires on
  // mount must never reset a list that has already moved on.
  const searchTerm = searchInput.trim();
  useEffect(() => {
    if (searchTerm === search) return undefined;
    const timer = setTimeout(() => {
      setSearch(searchTerm);
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchTerm, search]);

  // The filters as the request sends them. Computed in render, so the effect
  // below and the key its answer carries read the same values.
  const sort = sortKeys[0] || DEFAULT_SORT[0];
  const searchFilter = search || null;
  const minVolumeFilter = Math.max(0, parseInt(minVolume, 10) || 0);
  // The server rejects max_price below 1, so a lower amount is no filter.
  const maxPriceFilter = maxPrice !== null && maxPrice >= 1 ? maxPrice : null;
  const membersFilter = members !== 'all' ? members : null;
  const listKey = JSON.stringify([
    sort.name,
    sort.direction,
    searchFilter,
    minVolumeFilter,
    maxPriceFilter,
    membersFilter
  ]);
  const hasActiveFilters =
    Boolean(searchFilter) || minVolumeFilter > 0 || maxPriceFilter !== null || membersFilter !== null;

  useEffect(() => {
    const fresh = offset === 0;
    const requestId = fetchRef.current + 1;
    fetchRef.current = requestId;

    // An empty volume box means "every item" — sent as an explicit 0, because
    // the server hides never-traded items when the param is omitted entirely.
    const params = {
      sort: sort.name,
      direction: sort.direction,
      limit: CHUNK_SIZE,
      offset,
      min_volume: minVolumeFilter
    };
    if (searchFilter) params.search = searchFilter;
    if (maxPriceFilter !== null) params.max_price = maxPriceFilter;
    if (membersFilter) params.members = membersFilter;

    getScreener(params)
      .then((response) => {
        if (requestId !== fetchRef.current) return; // a newer request owns the list
        const data = response.data || {};
        const chunk = data.items || [];
        setList((previous) => ({
          key: listKey,
          attempt,
          status: 'ready',
          items: fresh ? chunk : [...(previous.key === listKey ? previous.items : []), ...chunk],
          total: data.total || 0,
          historyCoverage: typeof data.history_coverage === 'number' ? data.history_coverage : null,
          loaded: offset,
          failed: null,
          message: null
        }));
        // This query has just re-read the catalogue: the shell's status can
        // age the page's figures from now.
        if (fresh) refreshStatus();
      })
      .catch((err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Screener error:', err);
        const message = getApiErrorMessage(err, 'Unable to load screener results.');
        setList((previous) =>
          // Only a failed first chunk is the page's error. A failed later
          // chunk is the list's own: the rows, the count and the loaded count
          // stay, and the failure is marked against that chunk for its Retry.
          fresh || previous.key !== listKey || previous.status !== 'ready'
            ? { ...NO_LIST, key: listKey, attempt, status: 'error', message }
            : { ...previous, attempt, failed: offset, message }
        );
      });
    return () => {
      // A request still out when its effect is left belongs to no one.
      fetchRef.current += 1;
    };
  }, [listKey, offset, attempt, refreshStatus, sort.name, sort.direction, searchFilter, minVolumeFilter, maxPriceFilter, membersFilter]);

  // The answer shown is the one to the latest request. Everything about the
  // list's state follows from that: no answer yet is loading, an answer whose
  // chunk is still out is loading more. A failed chunk's Retry keeps the
  // offset, and the rows on screen are already the query's own, so they stay
  // under it; only a retry from the first chunk reads as loading again.
  const current = list.key === listKey && (list.attempt === attempt || offset > 0) ? list : NO_LIST;
  const loading = current.status === 'idle';
  // A later chunk is out: being answered, or failed and waiting for its Retry.
  const chunkOut = current.status === 'ready' && offset > current.loaded;
  // The failure belongs to the attempt that met it: once Retry moves the
  // attempt on, the same chunk reads as loading again.
  const chunkFailed = chunkOut && current.failed === offset && current.attempt === attempt;
  const loadingMore = chunkOut && !chunkFailed;
  const items = current.status === 'ready' ? current.items : [];
  const total = current.total;
  const historyCoverage = current.historyCoverage;

  // The market pulse is decorative, so its failures never block the table; the
  // summary also reports the initial history backfill, so it is read again
  // while that runs. One answer per attempt, as with the list.
  const [pulseAttempt, setPulseAttempt] = useState(0);
  const [pulse, setPulse] = useState(NO_SUMMARY);
  useEffect(() => {
    let cancelled = false;
    let pollTimer = null;
    const loadSummary = () => {
      getMarketSummary()
        .then((response) => {
          if (cancelled) return;
          const data = response.data;
          setPulse({ attempt: pulseAttempt, status: 'ready', data, message: null });
          const backfill = data && data.backfill;
          if (backfill && backfill.state === 'running') {
            pollTimer = setTimeout(loadSummary, BACKFILL_POLL_MS);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          console.error('Market summary error:', err);
          setPulse({
            attempt: pulseAttempt,
            status: 'error',
            data: null,
            message: getApiErrorMessage(err, 'Market summary unavailable.')
          });
        });
    };
    loadSummary();
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [pulseAttempt]);

  const summary = pulse.attempt === pulseAttempt ? pulse : NO_SUMMARY;
  const summaryData = summary.status === 'ready' ? summary.data : null;
  const mostActive = (summaryData && summaryData.most_active) || [];
  const potentialDeals = (summaryData && summaryData.potential_deals) || [];
  const backfill = summaryData && summaryData.backfill;
  const backfillRunning = Boolean(backfill && backfill.state === 'running');

  const retryList = () => {
    setAttempt((n) => n + 1);
    setOffset(0);
  };
  // The failed chunk's Retry asks for it again where it is: the offset stays
  // and the attempt moves, so the rows stay and the chunk reads as loading.
  const retryChunk = () => setAttempt((n) => n + 1);

  const changeMinVolume = (event) => {
    setMinVolume(event.target.value);
    setOffset(0);
  };
  const changeMaxPrice = (gp) => {
    setMaxPrice(gp);
    setOffset(0);
  };
  const changeMembers = (event) => {
    setMembers(event.target.value);
    setOffset(0);
  };
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setMinVolume('');
    setMaxPrice(null);
    setMembers('all');
    setOffset(0);
    setFiltersEpoch((n) => n + 1);
  };
  const loadMore = () => {
    // The sentinel waits while a chunk is out or has failed: its Retry is the
    // way on, so a sentinel still in view never asks again.
    if (current.status === 'ready' && !chunkOut && items.length < total) {
      setOffset(items.length);
    }
  };

  // How wide the screen is, said once the rows are there to count.
  const countText = hasActiveFilters
    ? `${formatNumber(total)} ${total === 1 ? 'item matches' : 'items match'} the current filters`
    : `Every tradeable RS3 item — ${formatNumber(total)} items`;

  const drawerStats = selected
    ? [
        { label: 'GE price', value: <Money value={priced(selected.price)} /> },
        { label: 'Volume', value: formatNumber(selected.volume) },
        { label: 'Avg price (7d)', value: <Money value={selected.avg7d} /> },
        { label: 'Deviation (7d)', value: <Change percent={selected.deviation7dPct} /> },
        { label: 'Avg price (30d)', value: <Money value={selected.avg30d} /> },
        { label: 'Deviation (30d)', value: <Change percent={selected.deviation30dPct} /> },
        { label: 'High Alch value', value: <Money value={selected.highalch} /> },
        { label: 'Alch spread', value: <Money value={selected.alchSpread} /> },
        { label: 'Buy limit', value: formatNumber(selected.limit) },
        { label: 'Members', value: selected.members ? 'Yes' : 'No' }
      ]
    : [];

  return (
    <div className="screener-page">
      <header className="page-header">
        <div className="page-heading">
          {/* An h2, like every page title today: the app's outline is a page
              title at h2 and its sections at h3 (docs/design/direction.md). */}
          <h2 className="page-title">Market Screener</h2>
          <WikiAttribution />
          <p className="page-subtitle">
            What is moving, what is trading and what is cheap against its own average.
          </p>
          <PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />
        </div>
      </header>

      <MarketIndexes />

      {summary.status === 'error' ? (
        <ErrorState
          message={summary.message}
          onRetry={() => setPulseAttempt((n) => n + 1)}
        />
      ) : (
        <Panel title="Most traded" className="screener-panel-most">
          {summary.status === 'loading' && (
            <div className="pulse-chips" role="status" aria-label="Loading most traded">
              <span className="rs-visually-hidden">Loading most traded…</span>
              {PILL_SLOTS.map((slot) => (
                <span className="skeleton-line rs-skeleton-pill" key={slot} aria-hidden="true" />
              ))}
            </div>
          )}
          {summary.status === 'ready' && mostActive.length === 0 && (
            <EmptyState
              icon={TrendIcon}
              title="No trading data yet"
              hint="The busiest items appear after the first market snapshot, a few seconds after the app starts."
            />
          )}
          {summary.status === 'ready' && mostActive.length > 0 && (
            <div className="pulse-chips">
              {mostActive.map((item) => (
                <span className="rs-pill pulse-chip" key={item.id} title={`${item.name} — ${formatGp(item.price)}`}>
                  {item.icon && <ItemIcon src={item.icon} name={item.name} className="rs-pill-icon" />}
                  <ItemName className="rs-pill-name pulse-chip-name" name={item.name} wikiUrl={item.wiki_url} />
                  <span className="rs-pill-meta pulse-chip-meta">
                    {formatNumber(item.volume, { compact: true })} vol
                  </span>
                </span>
              ))}
            </div>
          )}
        </Panel>
      )}

      {summary.status !== 'error' && (
        <Panel title="Potential deals" className="screener-panel-deals">
          {summary.status === 'loading' && (
            <div className="pulse-chips" role="status" aria-label="Loading potential deals">
              <span className="rs-visually-hidden">Loading potential deals…</span>
              {PILL_SLOTS.map((slot) => (
                <span className="skeleton-line rs-skeleton-pill" key={slot} aria-hidden="true" />
              ))}
            </div>
          )}
          {summary.status === 'ready' && potentialDeals.length === 0 && (
            <EmptyState
              icon={SearchXIcon}
              title="No deals to show yet"
              hint="Deviations unlock once history builds up — after a couple of days of snapshots while the app runs."
            />
          )}
          {summary.status === 'ready' && potentialDeals.length > 0 && (
            <div className="pulse-chips">
              {potentialDeals.map((item) => (
                <span
                  className="rs-pill pulse-chip"
                  key={item.id}
                  title={`${item.name} — ${formatGp(item.price)} (30d avg ${formatGp(item.avg30d)})`}
                >
                  {item.icon && <ItemIcon src={item.icon} name={item.name} className="rs-pill-icon" />}
                  <ItemName className="rs-pill-name pulse-chip-name" name={item.name} wikiUrl={item.wiki_url} />
                  <Change className="rs-pill-meta pulse-chip-meta" percent={item.deviation30dPct} />
                </span>
              ))}
            </div>
          )}
        </Panel>
      )}

      {summaryData && (
        <p className="screener-caption pulse-since">
          {summaryData.refresh
            ? `Data since ${formatTimestamp(summaryData.refresh)}`
            : 'Waiting for the first market snapshot…'}
        </p>
      )}

      {backfillRunning && backfill && (
        <Note className="screener-history" role="status" icon={<span className="loading-spinner" aria-hidden="true" />}>
          Building price history: {formatNumber(Number(backfill.done) || 0)}/
          {formatNumber(Number(backfill.total) || 0)} top items backfilled — deviation rankings
          unlock as history fills in.
        </Note>
      )}

      {!backfillRunning && typeof historyCoverage === 'number' && historyCoverage < 2 && (
        <Note className="screener-history" icon={<ClockIcon size={16} />}>
          Price history builds up while the app runs (hourly snapshots) — deviations unlock after a
          couple of days.
        </Note>
      )}

      <Panel label="Filters" className="screener-toolbar">
        <div className="ds-toolbar">
          <Field label="Search items" className="ds-toolbar-grow">
            <TextInput
              size="sm"
              icon={<SearchIcon size={14} />}
              placeholder="e.g. Abyssal whip"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
          </Field>
          <Field label="Min volume">
            <TextInput
              size="sm"
              type="number"
              min={0}
              placeholder="any"
              value={minVolume}
              onChange={changeMinVolume}
            />
          </Field>
          <Field label="Max price">
            <MoneyInput
              key={filtersEpoch}
              className="ds-input ds-sm"
              placeholder="any"
              onValueChange={changeMaxPrice}
            />
          </Field>
          <Field label="Members">
            <Select size="sm" value={members} onChange={changeMembers} options={MEMBERS_OPTIONS} />
          </Field>
          {/* With nothing to show, the empty state carries this action itself
              (after an error there is only the Retry, so it stays here). */}
          {hasActiveFilters && (items.length > 0 || current.status === 'error') && (
            <button type="button" className="ds-btn ds-btn--sm" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
      </Panel>

      <DataTable
        className="screener-results"
        columns={COLUMNS}
        rows={items}
        rowKey={rowKey}
        caption="Market screener results"
        defaultSort={DEFAULT_SORT}
        // How wide the screen is, said once the rows are there to count.
        summary={
          !loading && current.status === 'ready' ? (
            <span className="screener-count" aria-live="polite">
              {countText}
            </span>
          ) : null
        }
        onSortChange={(keys) => {
          setSortKeys(keys);
          setOffset(0);
        }}
        onRowClick={setSelected}
        selectedKey={selected ? selected.id : null}
        arrangement={arrangement}
        onArrangementChange={setView}
        loading={loading}
        loadingLabel="Loading screener results"
        error={
          current.status === 'error' ? (
            <ErrorState message={current.message} onRetry={retryList} />
          ) : null
        }
        // A failed later chunk is the list's own failure, under the rows.
        loadMoreError={
          chunkFailed ? (
            <ErrorState message={CHUNK_FAILED_MESSAGE} onRetry={retryChunk}>
              <p className="error-state-detail">{current.message}</p>
            </ErrorState>
          ) : null
        }
        empty={
          hasActiveFilters ? (
            <EmptyState
              icon={SearchXIcon}
              title="No items match these filters"
              hint="Loosen the volume or price limits, or clear the search box."
              actionLabel="Clear filters"
              onAction={clearFilters}
            />
          ) : (
            <EmptyState
              icon={InboxIcon}
              title="Nothing to screen yet"
              hint="The Grand Exchange catalogue is read when the app starts. If this stays empty, the wiki did not answer."
              actionLabel="Retry"
              onAction={retryList}
            />
          )
        }
        onEndReached={loadMore}
        loadingMore={loadingMore}
      />

      {!loading && current.status === 'ready' && items.length > 0 && items.length < total && (
        <p className="screener-caption list-progress" aria-live="polite">
          Showing {formatNumber(items.length)} of {formatNumber(total)} items
        </p>
      )}

      {selected && (
        <DetailDrawer
          item={selected}
          label={`${selected.name} details`}
          onClose={() => setSelected(null)}
          subtitle={
            <span className={`members-badge ${selected.members ? 'is-members' : 'is-f2p'}`}>
              {selected.members ? 'Members' : 'F2P'}
            </span>
          }
          stats={drawerStats}
          links={<WikiLink href={selected.wiki_url} />}
          historyTitle="Price history (last 90 days)"
          historyItemId={selected.id}
        />
      )}
    </div>
  );
}

export default Screener;
