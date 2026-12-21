import { useEffect, useRef, useState } from 'react';
import { getShopDeals, getShopsHarvestStatus, getApiErrorMessage, harvestShops } from '../api';
import { formatNumber } from '../money';
import { useLayout } from '../context/LayoutContext';
import Change from '../components/Change';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import DataStatus from '../components/DataStatus';
import DetailDrawer from '../components/DetailDrawer';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Select, TextInput } from '../components/FormControls';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import Money from '../components/Money';
import MoneyInput from '../components/MoneyInput';
import Note from '../components/Note';
import PageHeader from '../components/PageHeader';
import Panel from '../components/Panel';
import UnknownFigure from '../components/UnknownFigure';
import WikiLink from '../components/WikiLink';
import { InboxIcon, RefreshIcon, SearchIcon, SearchXIcon } from '../components/icons';
import '../styles/ShopDeals.css';

// Shop deals: buy from an NPC shop, sell on the Grand Exchange — every shop
// line the wiki's harvest stored, priced at the catalogue's guide prices. The
// page is composed from the shared parts (docs/design/direction.md, section
// 6.14): the page header with the harvest's age as a chip and the count, the
// filters as the shared toolbar, the results as the shared DataTable with the
// shared figures, and the shared drawer with its chart. An unknown figure is
// an em dash, never 0.

// The backend caps `limit` at 200 — fetch full chunks and append them with
// infinite scroll instead of paginating.
const CHUNK_SIZE = 200;

// The key is the server's own sort name, so the table's header clicks are
// sent as they are.
const DEFAULT_SORT = [{ name: 'profit_per_unit', direction: 'desc' }];

const MEMBERS_OPTIONS = [
  { value: 'all', label: 'All items' },
  { value: 'f2p', label: 'Free-to-play' },
  { value: 'members', label: 'Members' }
];

// Poll harvest-status this often while a harvest runs; on completion the list
// is read again so the deals appear without a manual refresh.
const HARVEST_POLL_MS = 5000;

// One failed status check is not fatal, but a status route that keeps failing
// (the backend restarted, the network dropped) must not leave the page
// following a harvest forever: after this many consecutive failures the status
// is unknown, not absent, and the action is offered again.
const HARVEST_POLL_MAX_FAILURES = 3;

const HARVEST_FAILED_MESSAGE = 'Shop price harvest failed — try again in a moment.';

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

// The harvest: whether one runs, its progress, the error of the last attempt,
// when the last one finished (the age of the shop prices on screen), and
// whether the status itself could not be read (an unknown stamp, not an absent
// one).
const NO_HARVEST = Object.freeze({
  running: false,
  progress: null,
  error: null,
  lastHarvest: null,
  statusUnavailable: false
});

// A Grand Exchange price is never really zero: the catalogue's 0 is an unknown
// price and is shown as one.
const priced = (value) => (typeof value === 'number' && value > 0 ? value : null);

// Shop lines can be priced in non-gp currencies (tokens, etc.). The harvest
// stores the coin currency as "coins": the same money the GE column counts, so
// it reads as gp too; any other currency is named beside its figure.
const currencyOf = (item) =>
  !item.currency || item.currency === 'gp' || item.currency === 'coins' ? 'gp' : item.currency;

const rowKey = (item) => `${item.item_id}-${item.shop_page || ''}`;

const itemName = (item) => (
  <>
    <ItemIcon src={item.icon} name={item.name} className="item-icon" />
    <ItemName className="item-name" name={item.name} wikiUrl={item.wiki_url} />
  </>
);

// Table column -> the server's sort key. The unit is in each gp column's
// header, so the cells carry the bare figure (a line sold for another
// currency names it); a profit carries its sign in the colour of that sign,
// and the margin is a Change. In a card the profit per unit leads and the
// rest follow as a receipt.
const COLUMNS = [
  { key: 'item', label: 'Item', card: 'title', render: itemName },
  {
    key: 'shop_price',
    label: 'Shop price (gp)',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => (
      <Money value={item.shop_price} unit={currencyOf(item)} compact showUnit={false} />
    )
  },
  {
    key: 'ge_price',
    label: 'GE price (gp)',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Money value={priced(item.ge_price)} compact showUnit={false} />
  },
  {
    key: 'profit_per_unit',
    label: 'Profit per unit (gp)',
    numeric: true,
    sortable: true,
    card: 'emphasis',
    render: (item) => <Money value={item.profit_per_unit} signed compact showUnit={false} />
  },
  {
    key: 'margin_pct',
    label: 'Margin',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Change percent={item.margin_pct} />
  },
  {
    key: 'profit_per_stock',
    label: 'Profit per stock (gp)',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Money value={item.profit_per_stock} signed compact showUnit={false} />
  },
  {
    key: 'stock',
    label: 'Stock',
    numeric: true,
    card: 'line',
    render: (item) =>
      item.stock_infinite ? '∞' : item.stock == null ? <UnknownFigure /> : formatNumber(item.stock, { compact: true })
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
      ) : item.shop_page ? (
        item.shop_page
      ) : (
        <UnknownFigure />
      )
  }
];

// --- Shop Deals page ----------------------------------------------------------

function ShopDeals() {
  // The layout sets the arrangement the page opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this visit.
  const { layout } = useLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [members, setMembers] = useState('all');
  const [minProfit, setMinProfit] = useState(null);

  // Sort is owned by DataTable; the primary key is mirrored here so the fetch
  // (a server-side sort) can follow it.
  const [sortKeys, setSortKeys] = useState(DEFAULT_SORT);
  // Offset of the chunk being fetched; 0 means a fresh query.
  const [offset, setOffset] = useState(0);
  // Bumped by Retry, and once when a harvest ends: the same query asked again
  // — from its first chunk, or (the offset kept) the chunk that failed.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  const fetchRef = useRef(0);

  const [harvest, setHarvest] = useState(NO_HARVEST);
  // Consecutive failed harvest-status polls: reset by a success (or a new
  // harvest), and the bound after which the page gives up following.
  const harvestPollFailures = useRef(0);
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
  const primarySort = sortKeys[0] || DEFAULT_SORT[0];
  const searchFilter = search || null;
  const membersFilter = members !== 'all' ? members : null;
  const listKey = JSON.stringify([
    primarySort.name,
    primarySort.direction,
    searchFilter,
    minProfit,
    membersFilter
  ]);
  const hasActiveFilters = Boolean(searchFilter) || minProfit !== null || membersFilter !== null;

  useEffect(() => {
    const fresh = offset === 0;
    const requestId = fetchRef.current + 1;
    fetchRef.current = requestId;

    const params = {
      limit: CHUNK_SIZE,
      offset,
      sort: primarySort.name,
      direction: primarySort.direction
    };
    if (searchFilter) params.search = searchFilter;
    if (minProfit !== null) params.min_profit = minProfit;
    if (membersFilter) params.members = membersFilter;

    getShopDeals(params)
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
      })
      .catch((err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Shop deals error:', err);
        const message = getApiErrorMessage(err, 'Unable to load shop deals.');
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
  }, [listKey, offset, attempt, primarySort.name, primarySort.direction, searchFilter, minProfit, membersFilter]);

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

  // On mount, read the last run's outcome: a harvest already running is
  // followed, its failure is shown, and its stamp ages the prices on screen.
  // The list itself is read above; a read never starts a harvest.
  useEffect(() => {
    let cancelled = false;
    getShopsHarvestStatus()
      .then((response) => {
        if (cancelled) return;
        const status = response.data || {};
        setHarvest((previous) => ({
          ...previous,
          running: status.status === 'running',
          progress: status,
          error: status.status === 'error' ? HARVEST_FAILED_MESSAGE : null,
          lastHarvest: status.last_harvest || previous.lastHarvest,
          statusUnavailable: false
        }));
      })
      .catch(() => {
        // The status is unknown, not absent: the chip says so instead of
        // claiming there is no data, and the Harvest action stays offered
        // below (it never needed the stamp).
        if (!cancelled) setHarvest((previous) => ({ ...previous, statusUnavailable: true }));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll harvest-status while a harvest runs. When it ends, the list is asked
  // again from its first chunk — once, not on a loop — whether it ended well
  // or badly. A poll that fails is not fatal on its own, but the bound of
  // consecutive failures stops the loop with the status unknown: the note
  // goes, the action is offered again, and nothing runs forever on a status
  // route that cannot answer.
  useEffect(() => {
    if (!harvest.running) return undefined;
    harvestPollFailures.current = 0;
    const interval = setInterval(() => {
      getShopsHarvestStatus()
        .then((response) => {
          harvestPollFailures.current = 0;
          const status = response.data || {};
          if (status.status === 'running') {
            setHarvest((previous) => ({
              ...previous,
              progress: status,
              lastHarvest: status.last_harvest || previous.lastHarvest,
              statusUnavailable: false
            }));
            return;
          }
          setHarvest((previous) => ({
            running: false,
            progress: status,
            error: status.status === 'error' ? HARVEST_FAILED_MESSAGE : null,
            lastHarvest: status.last_harvest || previous.lastHarvest,
            statusUnavailable: false
          }));
          setOffset(0);
          setAttempt((n) => n + 1);
        })
        .catch(() => {
          // Keep polling through a single failure; at the bound, stop with the
          // status marked unavailable, as the mount read does.
          harvestPollFailures.current += 1;
          if (harvestPollFailures.current >= HARVEST_POLL_MAX_FAILURES) {
            setHarvest((previous) => ({ ...previous, running: false, statusUnavailable: true }));
          }
        });
    }, HARVEST_POLL_MS);
    return () => clearInterval(interval);
  }, [harvest.running]);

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
  const changeMembers = (event) => {
    setMembers(event.target.value);
    setOffset(0);
  };
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setMinProfit(null);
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

  const handleHarvestShops = () => {
    setHarvest((previous) => ({ ...previous, error: null }));
    harvestShops()
      .then(
        () => {
          setHarvest((previous) => ({ ...previous, running: true }));
        },
        (err) => {
          if (err?.response?.status === 409) {
            // Already running (it started elsewhere): follow its progress.
            setHarvest((previous) => ({ ...previous, running: true }));
          } else {
            setHarvest((previous) => ({
              ...previous,
              error: getApiErrorMessage(err, 'Failed to start shop price harvest.')
            }));
          }
        }
      )
      .then(() => getShopsHarvestStatus())
      .then((response) => {
        const status = response.data || {};
        setHarvest((previous) => ({
          ...previous,
          progress: status,
          lastHarvest: status.last_harvest || previous.lastHarvest,
          statusUnavailable: false
        }));
      })
      .catch(() => {
        // progress is cosmetic; ignore transient failures
      });
  };

  // A row opens its deal from the row itself or from its details button; the
  // drawer moves focus in and hands it back (components/DetailDrawer.js).
  const openDeal = (item) => setSelected(item);

  // The harvest action is offered once on a screen: here while there are
  // deals to read (or filters that hide them), in the empty state when there
  // is nothing yet, and as the Retry when the last attempt failed. It needs a
  // stamp to sit beside, unless the status could not be read: an unknown
  // stamp is not an absent one, and the action never needed it.
  const showHarvestAction =
    (harvest.lastHarvest !== null || harvest.statusUnavailable) &&
    harvest.error === null &&
    (items.length > 0 || hasActiveFilters);

  // On a failed load the count is unknown: `total` is 0 there, so rendering it
  // would read as a market fact ("0 profitable shop deals"). Say nothing
  // instead, like High Alch hides its count unless the answer is ready.
  const listError = current.status === 'error';
  const countText = loading
    ? 'Loading shop deals…'
    : listError
      ? null
      : hasActiveFilters
        ? `${formatNumber(total)} ${total === 1 ? 'shop deal matches' : 'shop deals match'} the current filters`
        : `${formatNumber(total)} profitable ${total === 1 ? 'shop deal' : 'shop deals'}`;

  const emptyNode = !hasActiveFilters ? (
    <EmptyState
      icon={InboxIcon}
      title="No shop prices yet"
      hint="The wiki's shop prices are harvested at startup and from the Harvest shop prices button."
      actionLabel={harvest.error === null ? 'Harvest shop prices' : undefined}
      onAction={harvest.error === null ? handleHarvestShops : undefined}
      actionDisabled={harvest.running}
    />
  ) : (
    <EmptyState
      icon={SearchXIcon}
      title="No shop deals match these filters"
      hint="Lower the minimum profit or clear the search box."
      actionLabel="Clear filters"
      onAction={clearFilters}
    />
  );

  const selectedKey = selected ? rowKey(selected) : null;

  const drawerStats = selected
    ? [
        {
          label: 'Shop price',
          value: <Money value={selected.shop_price} unit={currencyOf(selected)} />
        },
        { label: 'GE price', value: <Money value={priced(selected.ge_price)} /> },
        {
          label: 'Profit per unit',
          value: <Money value={selected.profit_per_unit} signed />
        },
        { label: 'Margin', value: <Change percent={selected.margin_pct} /> },
        {
          label: 'Stock',
          value:
            selected.stock_infinite ? 'Infinite' : selected.stock == null ? <UnknownFigure /> : formatNumber(selected.stock)
        },
        {
          label: 'Profit per full stock',
          value: <Money value={selected.profit_per_stock} signed />
        },
        // A non-coin currency is worth naming; coins are the gp the GE
        // column counts, so they read as gp already.
        ...(currencyOf(selected) !== 'gp' ? [{ label: 'Currency', value: selected.currency }] : [])
      ]
    : [];

  return (
    <div className="shop-deals-page">
      <PageHeader
        title="Shop Deals"
        subtitle="Buy from in-game shops, sell on the Grand Exchange — every shop line from the wiki."
        attribution
        meta={
          <>
            {/* The age of the shop prices on screen, the harvest's own
                failure when its last attempt failed, and an unreadable status
                as unknown rather than "no data". */}
            <DataStatus
              updatedAt={harvest.lastHarvest}
              failed={harvest.error !== null}
              unavailable={harvest.statusUnavailable && harvest.error === null}
              label="Shop prices"
            />
            {countText !== null && (
              <span className="deals-count" aria-live="polite">
                {countText}
              </span>
            )}
          </>
        }
        actions={
          showHarvestAction ? (
            <button
              type="button"
              className="ds-btn"
              onClick={handleHarvestShops}
              disabled={harvest.running}
            >
              <RefreshIcon size={16} />
              Harvest shop prices
            </button>
          ) : null
        }
      />

      {harvest.running && (
        <Note
          className="deals-harvest"
          role="status"
          icon={<span className="loading-spinner" aria-hidden="true" />}
        >
          Harvesting shop prices… {formatNumber(harvest.progress?.imported || 0)} imported
        </Note>
      )}

      {harvest.error !== null && (
        <ErrorState message={harvest.error} onRetry={handleHarvestShops} />
      )}

      <Panel label="Filters" className="deals-toolbar">
        <div className="ds-toolbar">
          <Field label="Search items or shops" className="ds-toolbar-grow">
            <TextInput
              size="sm"
              icon={<SearchIcon size={14} />}
              placeholder="e.g. Snape grass, Nardah"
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
        columns={COLUMNS}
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
        error={current.status === 'error' ? <ErrorState message={current.message} onRetry={retryList} /> : null}
        // A failed later chunk is the list's own failure, under the rows.
        loadMoreError={
          chunkFailed ? (
            <ErrorState message={CHUNK_FAILED_MESSAGE} onRetry={retryChunk}>
              <p className="error-state-detail">{current.message}</p>
            </ErrorState>
          ) : null
        }
        empty={emptyNode}
        onEndReached={loadMore}
        loadingMore={loadingMore}
        onSortChange={(keys) => {
          setSortKeys(keys);
          setOffset(0);
        }}
      />

      {/* How far the list has loaded: worth saying only while more remains. */}
      {!loading && current.status === 'ready' && items.length > 0 && items.length < total && (
        <p className="deals-caption list-progress" aria-live="polite">
          Showing {formatNumber(items.length)} of {formatNumber(total)} deals
        </p>
      )}

      {selected && (
        <DetailDrawer
          item={selected}
          label={`${selected.name} shop deal`}
          onClose={() => setSelected(null)}
          subtitle={<span className="drawer-shop-name">{selected.shop_page || 'Shop'}</span>}
          stats={drawerStats}
          note={
            <>
              Finite stock numbers show the shop&apos;s restock per 4 hours; infinite stock never
              runs out.
            </>
          }
          links={
            <div className="drawer-links">
              <WikiLink href={selected.wiki_url} />
              <WikiLink href={selected.shop_wiki_url} label="View this shop on wiki" />
            </div>
          }
          historyTitle="GE price history (last 90 days)"
          historyItemId={selected.item_id}
        />
      )}
    </div>
  );
}

export default ShopDeals;
