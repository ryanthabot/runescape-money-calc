import { useEffect, useRef, useState } from 'react';
import { getAlch, getApiErrorMessage } from '../api';
import { formatGp, formatNumber } from '../money';
import { useLayout } from '../context/LayoutContext';
import Change from '../components/Change';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import DetailDrawer from '../components/DetailDrawer';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Select, TextInput } from '../components/FormControls';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import Money from '../components/Money';
import MoneyInput from '../components/MoneyInput';
import PageHeader from '../components/PageHeader';
import Panel from '../components/Panel';
import SkeletonStats from '../components/SkeletonStats';
import Stat from '../components/Stat';
import UnknownFigure from '../components/UnknownFigure';
import WikiLink from '../components/WikiLink';
import { MinusIcon, PlusIcon, SearchIcon, SearchXIcon, SparkleIcon } from '../components/icons';
import { sortKeysToString } from '../components/useMultiSort';
import '../styles/HighAlch.css';

// Every item with a High Alch value, ranked by what a cast nets: the High Alch
// value less the Grand Exchange price and the runes. The page is composed from
// the shared parts (docs/design/direction.md, section 6.14): the page header,
// the rune strip as a strip of Stats (the two rune prices, and the one
// assumption the player sets, the fire runes a cast takes), the filters as the
// shared toolbar, the results as the shared DataTable with the shared figures,
// and the shared drawer with its chart. An unknown figure is an em dash,
// never 0.

// The backend caps `limit` at 200 — fetch full chunks and append them with
// infinite scroll instead of paginating.
const CHUNK_SIZE = 200;

// The key is the server's own sort name, so the table's header clicks are
// sent as they are.
const DEFAULT_SORT = [{ name: 'profit', direction: 'desc' }];

const MEMBERS_OPTIONS = [
  { value: 'all', label: 'All items' },
  { value: 'f2p', label: 'Free-to-play' },
  { value: 'members', label: 'Members' }
];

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
  loaded: 0,
  failed: null,
  message: null
});

// What a failed later chunk says: the rows on screen are all that loaded, and
// the cause follows as the detail.
const CHUNK_FAILED_MESSAGE = 'The rest of this list did not load.';

// A Grand Exchange price is never really zero: the catalogue's 0 is an unknown
// price and is shown as one.
const priced = (value) => (typeof value === 'number' && value > 0 ? value : null);

const itemName = (item) => (
  <>
    <ItemIcon src={item.icon} name={item.name} className="item-icon" />
    <ItemName className="item-name" name={item.name} wikiUrl={item.wiki_url} />
  </>
);

// Table column -> the server's sort key. The unit is in each gp column's
// header, so the cells carry the bare figure; the profit carries its sign in
// the colour of that sign, and the margin is a Change. In a card the profit
// leads and the figures that differ per item follow as a receipt; the rune
// cost is the same on every row (the strip says it), so it stays in the table.
const columns = ({ runeCostKnown }) => [
  { key: 'item', label: 'Item', card: 'title', render: itemName },
  {
    key: 'price',
    label: 'GE Price (gp)',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Money value={priced(item.price)} compact showUnit={false} />
  },
  {
    key: 'highalch',
    label: 'High Alch (gp)',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Money value={priced(item.highalch)} compact showUnit={false} />
  },
  {
    key: 'runeCost',
    label: 'Rune Cost (gp)',
    numeric: true,
    card: 'none',
    render: (item) => <Money value={runeCostKnown ? item.runeCost : null} compact showUnit={false} />
  },
  {
    key: 'profit',
    label: 'Profit (gp)',
    numeric: true,
    sortable: true,
    card: 'emphasis',
    render: (item) => (
      <Money value={runeCostKnown ? item.profit : null} signed compact showUnit={false} />
    )
  },
  {
    key: 'profit_pct',
    label: 'Profit %',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Change percent={runeCostKnown ? item.profitPct : null} />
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
    render: (item) => (item.limit ? formatNumber(item.limit, { compact: true }) : <UnknownFigure />)
  }
];

const rowKey = (item) => item.id;

// --- High Alch page -----------------------------------------------------------

function HighAlch() {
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
  const [minProfit, setMinProfit] = useState(null);
  const [minVolume, setMinVolume] = useState('');
  const [members, setMembers] = useState('all');
  // The one assumption: fire runes a cast takes (0 with a fire staff).
  const [fireRunes, setFireRunes] = useState(0);

  // Sort is owned by DataTable; the stack as the server spells it is mirrored
  // here so the fetch (a server-side sort) can follow it.
  const [sortQuery, setSortQuery] = useState(() => sortKeysToString(DEFAULT_SORT));
  // Offset of the chunk being fetched; 0 means a fresh query.
  const [offset, setOffset] = useState(0);
  // Bumped by Retry: the same query asked again — from its first chunk, or
  // (the offset kept) the chunk that failed.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  // The rune prices, as the answers name them: null until the first one.
  const [runes, setRunes] = useState(null);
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
  const searchFilter = search || null;
  const minVolumeFilter = Math.max(0, parseInt(minVolume, 10) || 0);
  const membersFilter = members !== 'all' ? members : null;
  const listKey = JSON.stringify([
    sortQuery,
    searchFilter,
    minProfit,
    minVolumeFilter,
    membersFilter,
    fireRunes
  ]);
  const hasActiveFilters =
    Boolean(searchFilter) || minProfit !== null || minVolumeFilter > 0 || membersFilter !== null;

  useEffect(() => {
    const fresh = offset === 0;
    const requestId = fetchRef.current + 1;
    fetchRef.current = requestId;

    // No default profit floor: an empty box is every alchable item, and a
    // typed one (negative allowed) is sent as it is. A volume is sent only
    // when it filters something.
    const params = {
      limit: CHUNK_SIZE,
      offset,
      fire_runes: fireRunes,
      sort: sortQuery
    };
    if (searchFilter) params.search = searchFilter;
    if (minProfit !== null) params.min_profit = minProfit;
    if (minVolumeFilter > 0) params.min_volume = minVolumeFilter;
    if (membersFilter) params.members = membersFilter;

    getAlch(params)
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
          loaded: offset,
          failed: null,
          message: null
        }));
        // The rune prices come with every answer; the first one names them.
        setRunes({ nature: priced(data.natureRunePrice), fire: priced(data.fireRunePrice) });
        // This query has just re-read the catalogue: the shell's status can
        // age the page's figures from now.
        if (fresh) refreshStatus();
      })
      .catch((err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Alch error:', err);
        const message = getApiErrorMessage(err, 'Unable to load high-alch results.');
        setList((previous) =>
          // Only a failed first chunk is the page's error. A failed later
          // chunk is the list's own: the rows, the count and the loaded count
          // stay, and the failure is marked against that chunk for its Retry.
          fresh || previous.key !== listKey || previous.status !== 'ready'
            ? { ...NO_LIST, key: listKey, attempt, status: 'error', message }
            : { ...previous, attempt, failed: offset, message }
        );
        // Only a failed first chunk clears the strip: a failed later chunk is
        // the list's own failure, and the prices the last answer gave still
        // price the rows it kept. Clearing them would turn every kept row's
        // rune cost, profit and margin unknown under it.
        if (fresh) setRunes({ nature: null, fire: null });
      });
    return () => {
      // A request still out when its effect is left belongs to no one.
      fetchRef.current += 1;
    };
  }, [listKey, offset, attempt, refreshStatus, sortQuery, searchFilter, minProfit, minVolumeFilter, membersFilter, fireRunes]);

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

  // The rune cost every row subtracts is known only when the prices it is
  // built from are: one nature rune, and the fire runes when there are any.
  // Until then the cost, and every profit that depends on it, is unknown —
  // never the figure the server works out from a missing price.
  const runeCostKnown =
    runes !== null && runes.nature !== null && (fireRunes === 0 || runes.fire !== null);

  const retryList = () => {
    setAttempt((n) => n + 1);
    setOffset(0);
  };
  // The failed chunk's Retry asks for it again where it is: the offset stays
  // and the attempt moves, so the rows stay and the chunk reads as loading.
  const retryChunk = () => setAttempt((n) => n + 1);

  const changeMinProfit = (gp) => {
    setMinProfit(gp);
    setOffset(0);
  };
  const changeMinVolume = (event) => {
    setMinVolume(event.target.value);
    setOffset(0);
  };
  const changeMembers = (event) => {
    setMembers(event.target.value);
    setOffset(0);
  };
  // A cast never takes a negative count; an emptied box is none.
  const changeFireRunes = (count) => {
    setFireRunes(Number.isNaN(count) || count < 0 ? 0 : count);
    setOffset(0);
  };
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setMinProfit(null);
    setMinVolume('');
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
    : `Every item with a High Alch value — ${formatNumber(total)} items`;

  let fireHint;
  if (runes === null) fireHint = null;
  else if (fireRunes === 0) fireHint = 'Not used: a fire staff supplies it';
  else if (runes.fire === null) fireHint = `${formatNumber(fireRunes)} per cast: price unknown`;
  else fireHint = `${formatNumber(fireRunes)} per cast`;

  const drawerStats = selected
    ? [
        { label: 'GE price', value: <Money value={priced(selected.price)} /> },
        { label: 'High Alch value', value: <Money value={priced(selected.highalch)} /> },
        {
          label: 'Rune cost per cast',
          value: <Money value={runeCostKnown ? selected.runeCost : null} />
        },
        {
          label: 'Profit per cast',
          value: <Money value={runeCostKnown ? selected.profit : null} signed />
        },
        { label: 'Profit margin', value: <Change percent={runeCostKnown ? selected.profitPct : null} /> },
        { label: 'Volume', value: formatNumber(selected.volume) },
        { label: 'Buy limit', value: selected.limit ? formatNumber(selected.limit) : <UnknownFigure /> },
        { label: 'Members', value: selected.members ? 'Yes' : 'No' }
      ]
    : [];

  return (
    <div className="high-alch-page">
      <PageHeader
        title="High Alch Calculator"
        subtitle="Profit per cast = High Alch value − GE price − rune cost."
        attribution
        meta={<PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />}
      />

      {/* The rune strip: the two prices every cast is charged, and the one
          assumption the player sets. It appears with the first answer and
          stays while the list is re-asked, so the stepper keeps its place. */}
      {runes === null ? (
        <SkeletonStats count={3} label="Loading rune prices" />
      ) : (
        <ul className="stat-strip alch-runes" aria-label="Rune prices and cost settings">
          <li>
            <Stat
              label="Nature rune"
              value={<Money value={runes.nature} />}
              hint={runes.nature === null ? 'No Grand Exchange price yet' : 'One per cast'}
            />
          </li>
          <li>
            <Stat label="Fire rune" value={<Money value={runes.fire} />} hint={fireHint} />
          </li>
          <li className="alch-rune-assumption">
            <Stat
              label={<label htmlFor="fire-runes-input">Fire runes per cast</label>}
              value={
                <span className="alch-stepper">
                  <button
                    type="button"
                    className="ds-btn ds-btn--sm alch-step"
                    onClick={() => changeFireRunes(fireRunes - 1)}
                    aria-label="Decrease fire runes"
                  >
                    <MinusIcon size={14} />
                  </button>
                  <TextInput
                    id="fire-runes-input"
                    size="sm"
                    type="number"
                    min={0}
                    className="alch-step-input"
                    value={String(fireRunes)}
                    onChange={(event) => changeFireRunes(parseInt(event.target.value, 10))}
                  />
                  <button
                    type="button"
                    className="ds-btn ds-btn--sm alch-step"
                    onClick={() => changeFireRunes(fireRunes + 1)}
                    aria-label="Increase fire runes"
                  >
                    <PlusIcon size={14} />
                  </button>
                </span>
              }
              hint={
                fireRunes === 0
                  ? '0 assumes a fire staff equipped'
                  : runes.fire === null ? `${formatNumber(fireRunes)} per cast: price unknown` : `Adds ${formatGp(runes.fire * fireRunes)} to each cast`
              }
            />
          </li>
        </ul>
      )}

      <Panel label="Filters" className="alch-toolbar">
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
          <Field label="Min profit (gp)">
            <MoneyInput
              key={filtersEpoch}
              className="ds-input ds-sm"
              placeholder="any"
              onValueChange={changeMinProfit}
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
        className="alch-results"
        columns={columns({ runeCostKnown })}
        rows={items}
        rowKey={rowKey}
        caption="High Alch results"
        defaultSort={DEFAULT_SORT}
        // How wide the screen is, said once the rows are there to count.
        summary={
          !loading && current.status === 'ready' ? (
            <span className="alch-count alch-caption" aria-live="polite">
              {countText}
            </span>
          ) : null
        }
        onSortChange={(keys, serialized) => {
          setSortQuery(serialized);
          setOffset(0);
        }}
        onRowClick={setSelected}
        selectedKey={selected ? selected.id : null}
        arrangement={arrangement}
        onArrangementChange={setView}
        loading={loading}
        loadingLabel="Loading high-alch results"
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
              hint="Lower the minimum profit or volume, or clear the search box."
              actionLabel="Clear filters"
              onAction={clearFilters}
            />
          ) : (
            <EmptyState
              icon={SparkleIcon}
              title="Nothing to alchemise yet"
              hint="Every item with a High Alch value is read from the item catalogue when the app starts. If this stays empty, the wiki did not answer."
              actionLabel="Retry"
              onAction={retryList}
            />
          )
        }
        onEndReached={loadMore}
        loadingMore={loadingMore}
      />

      {/* How far the list has loaded: worth saying only while more remains. */}
      {!loading && current.status === 'ready' && items.length > 0 && items.length < total && (
        <p className="alch-caption list-progress" aria-live="polite">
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

export default HighAlch;
