import { useCallback, useEffect, useMemo, useState } from 'react';
import { getApiErrorMessage, getMarketSummary, getScreener } from '../api';
import { formatGp, formatNumber } from '../money';
import { formatDay } from '../timeAgo';
import { useLayout } from '../context/LayoutContext';
import Change from '../components/Change';
import Chip from '../components/Chip';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import DataStatus, { DataStatusPlaceholder } from '../components/DataStatus';
import DetailDrawer from '../components/DetailDrawer';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Fieldset, Select, TextInput } from '../components/FormControls';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import MarketIndexes from '../components/MarketIndexes';
import MarketMovers from '../components/MarketMovers';
import Money from '../components/Money';
import MoneyInput from '../components/MoneyInput';
import Note from '../components/Note';
import { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import Panel from '../components/Panel';
import RankedList from '../components/RankedList';
import SignalBadges from '../components/SignalBadges';
import UnknownFigure from '../components/UnknownFigure';
import WikiAttribution from '../components/WikiAttribution';
import WikiLink from '../components/WikiLink';
import { BarsIcon, ClockIcon, InboxIcon, SearchIcon, SearchXIcon, TrendIcon } from '../components/icons';
import { signalDetail, signalHint, signalLabelsOf, signalName } from '../marketSignals';
import useChunkedList, { CHUNK_FAILED_MESSAGE } from '../useChunkedList';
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

const NO_SUMMARY = Object.freeze({ attempt: null, status: 'loading', data: null, message: null });

// The pills each pulse panel lists, so its loading state has as many.
const PILL_SLOTS = ['a', 'b', 'c', 'd', 'e'];

// The chips the Signal filter shows while the list's first answer is out:
// the shape of the row of chips, before the server has named the signals.
const CHIP_SLOTS = ['a', 'b', 'c', 'd'];

// The backend writes an item with no price as 0. A Grand Exchange price is
// never really zero, so that zero is an unknown price and is shown as one.
const priced = (value) => (value > 0 ? value : null);

const itemName = (item) => (
  <>
    <ItemIcon src={item.icon} name={item.name} className="item-icon" />
    <ItemName className="item-name" name={item.name} wikiUrl={item.wiki_url} />
  </>
);

// The columns the 100 most traded flow in, and the rows a column holds — the
// page sets the latter from the served count, so the columns balance at
// whatever size the store holds yet (styles/Screener.css).
const MOST_COLUMNS = 3;

const COMPACT = { compact: true };

const known = (value) => typeof value === 'number' && Number.isFinite(value);

// The summary's 100 most traded (Goal 5): the trailing mean daily volume of
// the app's own stored history — deliberately not the live feed, so the
// ranking stays truthful offline — with the window's total beside it. Both
// are compact here; the row's tooltip has them in full, with the stored
// window and their kind (docs/design/direction.md, section 6.24). A figure
// the answer does not name is the em dash, never 0.
function mostTradedEntries(list) {
  return (Array.isArray(list) ? list : []).map((row) => {
    const trailing = row.trailing_volume || {};
    const total = row.total_volume || {};
    const window = row.window || {};
    const toDay = window.to_day ? formatDay(window.to_day) : '';
    return {
      id: row.id,
      name: row.name,
      icon: row.icon,
      leading: known(trailing.value) ? formatNumber(trailing.value, COMPACT) : <UnknownFigure />,
      support: known(total.value) ? formatNumber(total.value, COMPACT) : <UnknownFigure />,
      detail:
        `${row.name}: ${formatNumber(trailing.value)} a day on average` +
        `${known(total.value) ? `, ${formatNumber(total.value)} in all` : ''}` +
        `${known(window.days) ? ` over ${formatNumber(window.days)} stored days` : ''}` +
        `${toDay ? ` to ${toDay}` : ''}. Stored daily volume (mean and sum over window).`
    };
  });
}

// Table column -> the server's sort key. The two figures that repeat in a card
// (the price and both deviations) say where they land; the averages and the
// alch spread stay in the table. The unit is in each gp column's header, so
// the cells carry the bare figure. The Signals column closes the table (it is
// no sort key); the page adds it in render, because what a badge looks like
// depends on the Signal filter (docs/design/direction.md, section 6.18).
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

const SIGNALS_COLUMN = {
  key: 'signals',
  label: 'Signals',
  card: 'line'
};

const rowKey = (item) => item.id;

const sameLabels = (a, b) => a.length === b.length && a.every((label, index) => label === b[index]);

// The chip's place in a pulse panel's head while the summary is out, and
// the chip itself once it has landed: the stored data is as old as the last
// snapshot.
function PulseAge({ status, refresh }) {
  if (status === 'loading') return <DataStatusPlaceholder />;
  return <DataStatus updatedAt={status === 'ready' ? refresh || null : undefined} />;
}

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
  // The signals the player has chosen in the Signal filter, in the order
  // they were pressed.
  const [signals, setSignals] = useState([]);
  // The labels the server filters by (`signal_labels`), from the first list
  // answer that carries them and kept for the visit: the filter can only
  // offer what this server knows.
  const [signalLabels, setSignalLabels] = useState(null);

  // Sort is owned by DataTable; the primary key is mirrored here so the fetch
  // (a server-side sort) can follow it.
  const [sortKeys, setSortKeys] = useState(DEFAULT_SORT);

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
    }, 300);
    return () => clearTimeout(timer);
  }, [searchTerm, search]);

  // The filters as the request sends them. Computed in render, so the effect
  // below and the key its answer carries read the same values. A signal
  // filter is sent as the server spells it: the chosen labels, comma
  // separated, in the server's own order whatever order they were pressed in.
  const sort = sortKeys[0] || DEFAULT_SORT[0];
  const searchFilter = search || null;
  const minVolumeFilter = Math.max(0, parseInt(minVolume, 10) || 0);
  // The server rejects max_price below 1, so a lower amount is no filter.
  const maxPriceFilter = maxPrice !== null && maxPrice >= 1 ? maxPrice : null;
  const membersFilter = members !== 'all' ? members : null;
  const signalFilter = useMemo(
    () => (signalLabels ? signalLabels.filter((label) => signals.includes(label)) : [...signals].sort()),
    [signalLabels, signals]
  );
  const signalParam = signalFilter.length > 0 ? signalFilter.join(',') : null;
  const listKey = JSON.stringify([
    sort.name,
    sort.direction,
    searchFilter,
    minVolumeFilter,
    maxPriceFilter,
    membersFilter,
    signalParam
  ]);
  const hasActiveFilters =
    Boolean(searchFilter) ||
    minVolumeFilter > 0 ||
    maxPriceFilter !== null ||
    membersFilter !== null ||
    signalParam !== null;
  // With a Signal filter and nothing else, an empty list says no item is
  // flagged — not that the other limits are too tight.
  const onlySignalFilter =
    signalParam !== null && !searchFilter && minVolumeFilter === 0 && maxPriceFilter === null && membersFilter === null;

  // One chunk of the list: the page builds the request as the server spells
  // it and returns the answer's data; the hook owns the offset and the
  // attempt, and a new query (any filter or sort change) starts from the
  // first chunk.
  const fetchChunk = useCallback(
    (offset) => {
      // An empty volume box means "every item" — sent as an explicit 0,
      // because the server hides never-traded items when the param is omitted
      // entirely.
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
      if (signalParam) params.signal = signalParam;
      return getScreener(params).then((response) => response.data || {});
    },
    [sort.name, sort.direction, searchFilter, minVolumeFilter, maxPriceFilter, membersFilter, signalParam]
  );

  // What the answer adds to the page: the labels the server filters by ride on
  // every answer, and the first one to carry them names the filter's choices
  // for the visit; a fresh answer has also just re-read the catalogue, so the
  // shell's status can age the page's figures from now.
  const reportChunk = useCallback(
    (data, { fresh }) => {
      const labels = signalLabelsOf(data);
      if (labels.length > 0) {
        setSignalLabels((previous) => (previous && sameLabels(previous, labels) ? previous : labels));
      }
      if (fresh) refreshStatus();
    },
    [refreshStatus]
  );

  const messageFromError = useCallback(
    (err) => getApiErrorMessage(err, 'Unable to load screener results.'),
    []
  );

  const reportChunkError = useCallback((err) => {
    console.error('Screener error:', err);
  }, []);

  const {
    list: current,
    loading,
    loadingMore,
    chunkFailed,
    retry: retryList,
    retryChunk,
    loadMore
  } = useChunkedList({
    key: listKey,
    fetchChunk,
    getErrorMessage: messageFromError,
    onChunkLoad: reportChunk,
    onChunkError: reportChunkError
  });

  const items = current.items;
  const total = current.total;
  const historyCoverage =
    current.data && typeof current.data.history_coverage === 'number' ? current.data.history_coverage : null;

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
  const mostTraded = (summaryData && summaryData.most_traded) || [];
  const refresh = summaryData ? summaryData.refresh || null : null;
  const backfill = summaryData && summaryData.backfill;
  const backfillRunning = Boolean(backfill && backfill.state === 'running');

  // The table's columns: the Signals column last, its badges gold where they
  // match the Signal filter (each row then says why it is in the list).
  const columns = useMemo(
    () => [...COLUMNS, { ...SIGNALS_COLUMN, render: (item) => <SignalBadges signals={item.signals} active={signalFilter} /> }],
    [signalFilter]
  );

  const changeMinVolume = (event) => {
    setMinVolume(event.target.value);
  };
  const changeMaxPrice = (gp) => {
    setMaxPrice(gp);
  };
  const changeMembers = (event) => {
    setMembers(event.target.value);
  };
  const toggleSignal = (label) => {
    setSignals((chosen) => (chosen.includes(label) ? chosen.filter((item) => item !== label) : [...chosen, label]));
  };
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setMinVolume('');
    setMaxPrice(null);
    setMembers('all');
    setSignals([]);
    setFiltersEpoch((n) => n + 1);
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
        { label: 'Members', value: selected.members ? 'Yes' : 'No' },
        // Each signal the row carries, said in full: the keyboard's way to
        // what a badge's tooltip tells the pointer.
        ...(Array.isArray(selected.signals) ? selected.signals : []).map((signal) => ({
          label: signalName(signal.label),
          value: signalDetail(signal, { withName: false }),
          className: 'screener-signal-detail'
        }))
      ]
    : [];

  // The Signal filter: the server's labels as press-chips on one labelled
  // row, an item showing when it carries any of those chosen. Until the
  // first answer has named them the row shows its shape; after a failed
  // first load it waits for the Retry that names them.
  const signalFilterNode =
    signalLabels ? (
      <Fieldset inline label="Signals (any chosen)" className="screener-signals">
        {signalLabels.map((label) => (
          <Chip
            key={label}
            pressed={signals.includes(label)}
            title={signalHint(label) || undefined}
            onClick={() => toggleSignal(label)}
          >
            {signalName(label)}
          </Chip>
        ))}
      </Fieldset>
    ) : current.status === 'idle' ? (
      <Fieldset inline label="Signals (any chosen)" className="screener-signals">
        <span className="rs-visually-hidden" role="status" aria-label="Loading signals">
          Loading signals…
        </span>
        {CHIP_SLOTS.map((slot) => (
          <span className="skeleton-line rs-skeleton-pill" key={slot} aria-hidden="true" />
        ))}
      </Fieldset>
    ) : null;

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
        <Panel title="Most traded" className="screener-panel-most" action={<PulseAge status={summary.status} refresh={refresh} />}>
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
        <Panel
          title="Potential deals"
          className="screener-panel-deals"
          action={<PulseAge status={summary.status} refresh={refresh} />}
        >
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

      {/* What is moving: the three lists the summary serves beside the pulse,
          each a panel of ranked rows. A failed summary is said once above. */}
      <MarketMovers status={summary.status} data={summaryData} />

      {/* The 100 most traded (Goal 5): the summary's own-data ranking, the
          whole served list in columns inside a scroll frame, so it is on
          screen without pushing the tool below it down. A failed summary is
          said once above; the stored data's age is the chip in the head. */}
      {summary.status !== 'error' && (
        <Panel
          title="100 most traded"
          caption="Mean daily volume, and the window's total"
          className="screener-most-traded"
          action={
            summary.status === 'loading' ? (
              <DataStatusPlaceholder />
            ) : mostTraded.length > 0 ? (
              <DataStatus updatedAt={refresh} />
            ) : undefined
          }
        >
          {summary.status === 'loading' && (
            <RankedList loading rows={5} loadingLabel="Loading the 100 most traded" />
          )}
          {summary.status === 'ready' && mostTraded.length === 0 && (
            <EmptyState
              icon={BarsIcon}
              title="No stored history yet"
              hint="The 100 most traded are ranked on the app's own stored daily volume — they appear after the first market snapshot, a few seconds after the app starts."
            />
          )}
          {summary.status === 'ready' && mostTraded.length > 0 && (
            <div
              className="screener-most-frame"
              style={{ '--most-rows': Math.ceil(mostTraded.length / MOST_COLUMNS) }}
            >
              <RankedList entries={mostTradedEntries(mostTraded)} />
            </div>
          )}
        </Panel>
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
          {signalFilterNode}
        </div>
      </Panel>

      <DataTable
        className="screener-results"
        columns={columns}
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
        onSortChange={setSortKeys}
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
          onlySignalFilter ? (
            <EmptyState
              icon={TrendIcon}
              title="No items carry these signals"
              hint="Nothing is flagged with the chosen signal right now. Signals come from the stored history and the live feed, so more appear as the app runs."
              actionLabel="Clear filters"
              onAction={clearFilters}
            />
          ) : hasActiveFilters ? (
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
