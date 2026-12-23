import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  createSavedItem,
  getApiErrorMessage,
  getMarketTable,
  getMarketTables,
  getSearchItem
} from '../api';
import { formatGp, formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import Badge from '../components/Badge';
import Chip from '../components/Chip';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import DataStatus, { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Select, TextInput } from '../components/FormControls';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import ItemPicker from '../components/ItemPicker';
import ItemSourcesPanel from '../components/ItemSourcesPanel';
import LivePricesPanel from '../components/LivePricesPanel';
import Money from '../components/Money';
import MoneyInput from '../components/MoneyInput';
import Note from '../components/Note';
import OfferHint from '../components/OfferHint';
import PageHeader from '../components/PageHeader';
import Panel from '../components/Panel';
import { CHART_RANGES, ItemHistoryChart } from '../components/PriceChart';
import Region from '../components/Region';
import Section from '../components/Section';
import SkeletonStats from '../components/SkeletonStats';
import Stat from '../components/Stat';
import UnknownFigure from '../components/UnknownFigure';
import WikiAttribution from '../components/WikiAttribution';
import WikiLink from '../components/WikiLink';
import { ArrowLeftIcon, InboxIcon, SearchIcon } from '../components/icons';
import { sortRows } from '../sortRows';
import '../styles/Search.css';

// `/search` is two views on one route (docs/design/direction.md, section
// 6.15). Without an item it is the market home: the item search, and beside
// it the curated price tables (rares, dyes, each boss's drops, each
// collection, and Jagex's Grand Exchange categories) priced live. With
// `?item=<id>` it is the item page: the item header, the two sides of the
// live market as a hero row, the margin after tax and what to offer, the
// price history with its range chips, the facts, where the item comes from,
// and the quantity calculator. Both are composed from the shared parts, an
// unknown figure is an em dash (never a 0), and every answer belongs to one
// request and is shown only under it.

// The backend writes an item with no price as 0. A Grand Exchange price is
// never really zero, so that zero is an unknown price and is shown as one.
const priced = (value) => (typeof value === 'number' && value > 0 ? value : null);

const NAME_SORT = [{ name: 'name', direction: 'asc' }];

// No answer yet (and the shape a retry has before its own answer lands).
const NO_ITEM = Object.freeze({ itemId: null, attempt: null, status: 'loading', item: null, error: null });
const NO_TABLES = Object.freeze({ attempt: null, status: 'loading', tables: [], harvest: null, error: null });
const NO_TABLE = Object.freeze({
  id: null,
  attempt: null,
  offset: -1,
  status: 'loading',
  table: null,
  items: [],
  total: 0,
  price: null,
  failed: null,
  error: null
});

// The market home's search before the first one.
const NO_SEARCH = Object.freeze({ term: '', status: 'idle', items: [], error: null });

// The message over a failed later chunk's Retry; the request's own message
// follows as the detail (the same words the other chunked pages use).
const CHUNK_FAILED_MESSAGE = 'The rest of this list did not load.';

// The tables list is re-read this often while the catalogue walk runs — the
// same 5s beat ShopDeals and Methods poll their harvest status at — so its
// category chips, counts and select fill in while the player watches. A read
// never starts the harvest it reports.
const TABLES_POLL_MS = 5000;

// The item the address names: a whole, positive number, or nothing.
function toItemId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// The figures the home's results carry beside the item. The unit is in each
// gp header, so the cells carry the bare compact figure; in a card the guide
// price leads and the rest follow as a receipt.
const HOME_COLUMNS = [
  {
    key: 'price',
    label: 'Guide price (gp)',
    numeric: true,
    sortable: true,
    card: 'emphasis',
    render: (item) => <Money value={priced(item.current?.price)} compact showUnit={false} />,
    value: (item) => priced(item.current?.price)
  },
  {
    key: 'highAlch',
    label: 'High Alch (gp)',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => <Money value={priced(item.highAlch)} compact showUnit={false} />,
    value: (item) => priced(item.highAlch)
  },
  {
    key: 'buyLimit',
    label: 'Buy limit',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) =>
      item.buyLimit ? formatNumber(item.buyLimit, { compact: true }) : <UnknownFigure />,
    value: (item) => item.buyLimit ?? null
  },
  { key: 'members', label: 'Members', card: 'line', render: (item) => (item.members ? 'Yes' : 'No') }
];

// A curated table's id says its kind: a number is one of Jagex's Grand
// Exchange categories, `boss:` a boss's drops, `collection:` an Archaeology
// collection, and rares and dyes the wiki's named sets. The curated kinds are
// offered as chips, in this order; the categories as one select.
const TABLE_GROUPS = [
  { kind: 'set', label: 'Rares and dyes' },
  { kind: 'boss', label: 'Boss drops' },
  { kind: 'collection', label: 'Collections' }
];

function tableKind(table) {
  const id = String(table.id);
  if (id.startsWith('boss:')) return 'boss';
  if (id.startsWith('collection:')) return 'collection';
  return /^\d+$/.test(id) ? 'category' : 'set';
}

const itemName = (item) => (
  <>
    <ItemIcon src={item.icon} name={item.name} className="item-icon" />
    <ItemName className="item-name" name={item.name} wikiUrl={item.wiki_url} />
  </>
);

// --- Search: which view the address names --------------------------------------

export default function Search() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawItem = searchParams.get('item');
  const itemId = rawItem == null ? null : toItemId(rawItem);

  // The market home's search, kept here while an item page is open, so going
  // back to the home shows the same results without asking again.
  const [search, setSearch] = useState(NO_SEARCH);

  // The item: one answer per item and attempt, kept but never shown once a
  // newer request exists, so a retry reads as loading until its own answer
  // lands and a slow answer for the item before cannot replace it.
  const [attempt, setAttempt] = useState(0);
  const [itemAnswer, setItemAnswer] = useState(NO_ITEM);
  // An item opened from a result row is already on screen — the row is the
  // catalogue's own answer for it — and is not asked for again until the
  // player asks (a Retry) or arrives by the address. The seed is spent when
  // the address leaves that item.
  const seeded = useRef(null);
  // Set by the click that opens an item: the page then hands the focus to its
  // title once the item is on screen. An address (a link, a refresh) sets
  // nothing, and the focus stays where the browser put it.
  const [focusTitle, setFocusTitle] = useState(false);
  const titleRef = useRef(null);

  useEffect(() => {
    // Leaving the item page spends the seed: an item is read in full when
    // the player comes back to it by the address.
    if (itemId == null) {
      seeded.current = null;
      return undefined;
    }
    if (seeded.current && seeded.current.id === itemId && seeded.current.attempt === attempt) {
      return undefined;
    }
    let cancelled = false;
    getSearchItem(itemId).then(
      (response) => {
        if (cancelled) return;
        const item = response.data && response.data.id != null ? response.data : null;
        setItemAnswer(
          item
            ? { itemId, attempt, status: 'ready', item, error: null }
            : { itemId, attempt, status: 'error', item: null, error: 'Item not found.' }
        );
      },
      (err) => {
        if (cancelled) return;
        setItemAnswer({
          itemId,
          attempt,
          status: 'error',
          item: null,
          error: getApiErrorMessage(err, 'Item not found.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [itemId, attempt]);

  const invalidItem = rawItem != null && itemId == null;
  const current = itemId != null && itemAnswer.itemId === itemId && itemAnswer.attempt === attempt ? itemAnswer : NO_ITEM;
  // An address that names no item, or whose item could not be read, keeps the
  // market home and says so above its search.
  const itemFailed = itemId != null && current.status === 'error';
  const showItem = itemId != null && !itemFailed;

  // Opening an item is the address: the page can be refreshed and shared,
  // and leaving it is one step back to the home. A result row hands over its
  // own answer, so its item page opens at once; a price table's row carries
  // only a name and a price, so that item is read in full.
  const openItem = (id, item = null) => {
    if (id == null) return;
    if (item && item.id === id) {
      seeded.current = { id, attempt };
      setItemAnswer({ itemId: id, attempt, status: 'ready', item, error: null });
    }
    setFocusTitle(true);
    setSearchParams({ item: String(id) });
  };
  const closeItem = () => setSearchParams({});
  const titleFocused = useCallback(() => setFocusTitle(false), []);

  return (
    <div className="search-page">
      {!showItem && invalidItem && (
        <p className="error-message" role="alert">Item not found.</p>
      )}
      {!showItem && itemFailed && (
        <ErrorState message={current.error} onRetry={() => setAttempt((n) => n + 1)} />
      )}
      {showItem ? (
        <ItemPage
          itemId={itemId}
          item={current.status === 'ready' ? current.item : null}
          onBack={search.status !== 'idle' ? closeItem : null}
          titleRef={titleRef}
          focusTitle={focusTitle}
          onTitleFocused={titleFocused}
        />
      ) : (
        <MarketHome search={search} onSearchChange={setSearch} onOpen={openItem} />
      )}
    </div>
  );
}

// --- The item page -------------------------------------------------------------

function ItemHeader({ item, onBack, titleRef }) {
  const { status } = useMarketStatus();
  return (
    <header className="item-header">
      <div className="item-header-main">
        {item ? (
          <ItemIcon src={item.icon} name={item.name} className="item-icon item-header-icon" alt="" />
        ) : (
          <span className="skeleton-line item-header-icon" aria-hidden="true" />
        )}
        <div className="item-header-text">
          <div className="item-header-title" role={item ? undefined : 'status'} aria-label={item ? undefined : 'Loading item'}>
            {item ? (
              <>
                <h2 className="page-title item-header-name" tabIndex={-1} ref={titleRef}>
                  {item.name}
                </h2>
                {/* Members or free-to-play is a fact, not a meaning: the
                    neutral badge (section 6.11's rule for the same fact). */}
                <Badge>{item.members ? 'Members' : 'Free-to-play'}</Badge>
                {item.exchange_status && item.exchange_status.status === 'removed' && (
                  <Badge variant="warning" title={item.exchange_status.reason || undefined}>
                    Removed from the Grand Exchange
                  </Badge>
                )}
              </>
            ) : (
              <span className="skeleton-line item-header-skeleton-name" aria-hidden="true" />
            )}
          </div>
          {item && item.description ? <p className="item-header-description">{item.description}</p> : null}
          {item && (
            <>
              <WikiAttribution />
              <div className="page-meta">
                <PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />
              </div>
            </>
          )}
        </div>
      </div>
      <div className="page-actions">
        {onBack && (
          <button type="button" className="ds-btn" onClick={onBack}>
            <ArrowLeftIcon size={16} />
            Search results
          </button>
        )}
        {item && <WikiLink href={item.wiki_url} className="ds-btn" iconSize={16} />}
      </div>
    </header>
  );
}

// The facts people look up most, as a strip of Stats: each a wiki-stated
// figure (the guide price is the daily one), and an unknown one an em dash.
function Facts({ item }) {
  if (!item) {
    return (
      <Region title="Facts" className="item-facts">
        <SkeletonStats count={5} label="Loading item facts" />
      </Region>
    );
  }
  const guidePrice = priced(item.current?.price);
  const highAlch = priced(item.highAlch);
  const lowAlch = priced(item.lowAlch);
  const buyLimit = typeof item.buyLimit === 'number' && item.buyLimit > 0 ? item.buyLimit : null;
  return (
    <Region title="Facts" className="item-facts">
      <ul className="stat-strip">
        <li>
          <Stat
            label="Guide price (daily)"
            value={<Money value={guidePrice} compact />}
            hint={guidePrice === null ? 'No guide price yet' : null}
          />
        </li>
        <li>
          <Stat
            label="High Alch value"
            value={<Money value={highAlch} compact />}
            hint={highAlch === null ? 'Cannot be alchemised' : null}
          />
        </li>
        <li>
          <Stat
            label="Low Alch value"
            value={<Money value={lowAlch} compact />}
            hint={lowAlch === null ? 'Cannot be alchemised' : null}
          />
        </li>
        <li>
          <Stat
            label="Buy limit"
            value={buyLimit !== null ? formatNumber(buyLimit) : <UnknownFigure />}
            hint={buyLimit !== null ? 'per 4 hours' : null}
          />
        </li>
        <li>
          <Stat label="Members" value={item.members ? 'Yes' : 'No'} />
        </li>
      </ul>
    </Region>
  );
}

// The quantity calculator: a quantity, or a budget that sets it (the shared
// MoneyInput: 500k, 2.5m), and what the stack comes to at the guide price.
// Save Item keeps the quantity.
function Calculator({ item }) {
  const [quantity, setQuantity] = useState(1);
  // Remounts the budget field, which keeps its own text, when the quantity is
  // edited directly: the text described the quantity before.
  const [budgetEpoch, setBudgetEpoch] = useState(0);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);

  const unitPrice = priced(item.current?.price);
  const highAlch = priced(item.highAlch);
  const buyLimit = typeof item.buyLimit === 'number' && item.buyLimit > 0 ? item.buyLimit : null;
  const total = unitPrice !== null ? unitPrice * quantity : null;
  const alchTotal = highAlch !== null ? highAlch * quantity : null;

  const changeQuantity = (event) => {
    const value = parseInt(event.target.value, 10);
    if (Number.isNaN(value) || value < 1) return;
    setQuantity(value);
    setBudgetEpoch((n) => n + 1);
  };
  const changeBudget = (gp) => {
    // A budget sets the quantity it buys at the guide price; an emptied or
    // unreadable field leaves the quantity as it is.
    if (gp === null || unitPrice === null) return;
    setQuantity(Math.max(1, Math.floor(gp / unitPrice)));
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setNotice(null);
    try {
      await createSavedItem({ item_name: item.name, api_item_id: item.id, quantity });
      setNotice({ type: 'success', text: 'Item saved successfully!' });
    } catch (err) {
      console.error('Save error:', err);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to save item. Please try again.') });
    } finally {
      setSaving(false);
    }
  };

  let limitHint = null;
  if (buyLimit === null) limitHint = 'No buy limit stated';
  else if (quantity > buyLimit) {
    limitHint = `Over the limit of ${formatNumber(buyLimit)} per 4 hours: about ${formatNumber(Math.ceil(quantity / buyLimit))} windows`;
  } else limitHint = `Within the limit of ${formatNumber(buyLimit)} per 4 hours`;

  return (
    <Section title="Quantity calculator" className="item-calculator">
      <div className="item-calculator-form">
        <Field id="item-quantity" label="Quantity" className="item-calculator-quantity">
          <TextInput type="number" min={1} value={String(quantity)} onChange={changeQuantity} />
        </Field>
        <Field
          id="item-budget"
          label="Spend (gp)"
          className="item-calculator-budget"
          hint="A budget sets the quantity it buys: 500k, 2.5m, 1b"
        >
          <MoneyInput key={budgetEpoch} className="ds-input" placeholder="e.g. 1m" onValueChange={changeBudget} />
        </Field>
        <button
          type="button"
          className="ds-btn ds-btn--primary item-calculator-action"
          onClick={save}
          disabled={saving}
        >
          {saving && <span className="ds-btn-spinner" aria-hidden="true" />}
          {saving ? 'Saving…' : 'Save Item'}
        </button>
      </div>
      {notice && (
        <div
          className={notice.type === 'success' ? 'success-message' : 'error-message'}
          role={notice.type === 'success' ? 'status' : 'alert'}
          aria-live={notice.type === 'success' ? 'polite' : 'assertive'}
        >
          {notice.text}
        </div>
      )}
      <ul className="stat-strip">
        <li>
          <Stat label="Quantity" value={formatNumber(quantity)} hint={limitHint} />
        </li>
        <li>
          <Stat
            label="Total cost"
            value={<Money value={total} emphasis compact />}
            hint={unitPrice === null ? 'No guide price yet' : `${formatNumber(quantity)} × ${formatGp(unitPrice)}`}
          />
        </li>
        <li>
          <Stat
            label="Stack's High Alch value"
            value={<Money value={alchTotal} compact />}
            hint={highAlch === null ? 'Cannot be alchemised' : 'for the whole stack'}
          />
        </li>
      </ul>
    </Section>
  );
}

function CalculatorSkeleton() {
  return (
    <Section title="Quantity calculator" className="item-calculator">
      <div className="item-calculator-form" role="status" aria-label="Loading the calculator">
        <span className="rs-visually-hidden">Loading the calculator…</span>
        <span className="skeleton-line item-calculator-skeleton-field" aria-hidden="true" />
        <span className="skeleton-line item-calculator-skeleton-field" aria-hidden="true" />
      </div>
      <div aria-hidden="true">
        <SkeletonStats count={3} />
      </div>
    </Section>
  );
}

function ItemPage({ itemId, item, onBack, titleRef, focusTitle, onTitleFocused }) {
  const ready = item != null;

  // A page opened by a click (a result row, a price table's row) hands the
  // focus to its title once the item is on screen, so assistive technology
  // reads where the player landed; one click, one move. A page opened by the
  // address leaves the focus where the browser put it.
  useEffect(() => {
    if (!ready || !focusTitle) return;
    titleRef.current?.focus();
    onTitleFocused();
  }, [ready, focusTitle, titleRef, onTitleFocused]);

  return (
    <div className="item-detail item-page">
      <ItemHeader item={item} onBack={onBack} titleRef={titleRef} />

      <LivePricesPanel itemId={itemId} />

      <OfferHint itemId={itemId} />

      <Section title="Price history" className="item-chart">
        <ItemHistoryChart itemId={itemId} ranges={CHART_RANGES} />
      </Section>

      <Facts item={item} />

      <ItemSourcesPanel itemId={itemId} />

      {item ? <Calculator key={item.id} item={item} /> : <CalculatorSkeleton />}
    </div>
  );
}

// --- The market home: the curated price tables ----------------------------------

// One table's members, priced live from the catalogue, as the shared table:
// a reference list, so it is the table arrangement in every layout (the
// results beside it take the layout's own), in the route's order (by name)
// with the table's own sort on top. The members come in chunks of at most
// 200: the shared table's sentinel asks for the next one, so a long table
// loads as it is scrolled.
function PriceTable({ id, name, onOpen }) {
  const [attempt, setAttempt] = useState(0);
  const [offset, setOffset] = useState(0);
  const [sortKeys, setSortKeys] = useState(NAME_SORT);
  const [answer, setAnswer] = useState(NO_TABLE);

  useEffect(() => {
    let cancelled = false;
    const fresh = offset === 0;
    getMarketTable(id, offset).then(
      (response) => {
        if (cancelled) return;
        const data = response.data || {};
        setAnswer((previous) => ({
          id,
          attempt,
          offset,
          status: 'ready',
          table: data.table || null,
          // A later chunk joins the rows already on screen for this request.
          items:
            fresh
              ? data.items || []
              : [...(previous.id === id && previous.status === 'ready' ? previous.items : []), ...(data.items || [])],
          total: data.total || 0,
          // The route answers the table's price meta under price_meta, not
          // price: each member row's price is a bare number, and one level up
          // the same key would name two different things.
          price: data.price_meta || null,
          failed: null,
          error: null
        }));
      },
      (err) => {
        if (cancelled) return;
        const message = getApiErrorMessage(err, 'Unable to load the price table.');
        setAnswer((previous) =>
          // Only a failed first chunk is the table's error. A failed later
          // chunk is its own: the rows, the sort and the count stay, and the
          // failure is marked against that chunk for its Retry.
          fresh || previous.id !== id || previous.status !== 'ready'
            ? { ...NO_TABLE, id, attempt, offset, status: 'error', error: message }
            : { ...previous, attempt, failed: offset, error: message }
        );
      }
    );
    return () => {
      cancelled = true;
    };
  }, [id, offset, attempt]);

  // The answer on screen is the one to this table's latest attempt, holding
  // every chunk asked so far: a new table or a first-chunk retry reads as
  // loading, and a chunk still out reads as loading more. A chunk retry
  // (offset > 0) keeps the answer on screen — the rows there are its own —
  // while the attempt moves.
  const current =
    answer.id === id && (answer.attempt === attempt || offset > 0) && answer.offset <= offset
      ? answer
      : NO_TABLE;
  const loading = current.status === 'loading';
  // A later chunk is out: being answered, or failed and waiting for its Retry.
  const chunkOut = current.status === 'ready' && offset > current.offset;
  // The failure belongs to the attempt that met it: once Retry moves the
  // attempt on, the same chunk reads as loading again.
  const chunkFailed = chunkOut && current.failed === offset && current.attempt === attempt;
  const loadingMore = chunkOut && !chunkFailed;
  const items = current.status === 'ready' ? current.items : [];
  const total = current.status === 'ready' ? current.total : 0;
  const price = current.status === 'ready' ? current.price : null;
  const title = (current.status === 'ready' && current.table && current.table.name) || name;

  const loadMore = () => {
    // The sentinel waits while a chunk is out or has failed: its Retry is the
    // way on, so a sentinel still in view never asks again.
    if (current.status === 'ready' && !chunkOut && items.length < total) {
      setOffset(items.length);
    }
  };
  const retry = () => {
    setOffset(0);
    setAttempt((n) => n + 1);
  };
  // The failed chunk's Retry asks for it again where it is: the offset stays
  // and the attempt moves, so the rows stay and the chunk reads as loading.
  const retryChunk = () => setAttempt((n) => n + 1);

  const rows = sortRows(items, sortKeys, { price: (row) => priced(row.price) });
  // An Archaeology collection states each artefact's chronotes; the other
  // tables carry none.
  const columns = [
    { key: 'item', label: 'Item', card: 'title', render: itemName },
    {
      key: 'price',
      label: 'Guide price (gp)',
      numeric: true,
      sortable: true,
      card: 'emphasis',
      render: (row) => <Money value={priced(row.price)} compact showUnit={false} />
    },
    ...(items.some((row) => row.chronotes != null)
      ? [
          {
            key: 'chronotes',
            label: 'Chronotes',
            numeric: true,
            sortable: true,
            card: 'line',
            render: (row) => (row.chronotes != null ? formatNumber(row.chronotes) : <UnknownFigure />)
          }
        ]
      : []),
    { key: 'members', label: 'Members', card: 'line', render: (row) => (row.members ? 'Yes' : 'No') }
  ];
  const countText =
    total > items.length
      ? `Showing ${formatNumber(items.length)} of ${formatNumber(total)} items`
      : `${formatNumber(total)} ${total === 1 ? 'item' : 'items'}`;

  return (
    <Region
      title={title}
      kind={price && price.kind}
      action={<DataStatus updatedAt={price ? price.fetched_at : null} />}
      className="home-table"
    >
      <DataTable
        className="home-table-results"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.item_id ?? row.name}
        caption={`${title} price table`}
        defaultSort={NAME_SORT}
        onSortChange={setSortKeys}
        loading={loading}
        loadingLabel="Loading the price table"
        error={
          current.status === 'error' ? <ErrorState message={current.error} onRetry={retry} /> : null
        }
        // A failed later chunk is the chunk's own failure, under the rows.
        loadMoreError={
          chunkFailed ? (
            <ErrorState message={CHUNK_FAILED_MESSAGE} onRetry={retryChunk}>
              <p className="error-state-detail">{current.error}</p>
            </ErrorState>
          ) : null
        }
        empty={
          <EmptyState
            icon={InboxIcon}
            title={`Nothing in ${title} yet`}
            hint="Tables fill in from the app's wiki harvests and, for Jagex's categories, from the catalogue walk that runs while the app is open."
          />
        }
        onRowClick={(row) => onOpen(row.item_id)}
        // A drop the catalogue never resolved has no item id, so nothing to
        // open: the row still lists (its name, unpriced) but presents no
        // action, rather than one that does nothing.
        canOpenRow={(row) => row.item_id != null}
        rowActionLabel="Open this item"
        onEndReached={loadMore}
        loadingMore={loadingMore}
        summary={current.status === 'ready' ? <span aria-live="polite">{countText}</span> : null}
      />
    </Region>
  );
}

// The list of curated tables beside the item search: the curated kinds as
// chips (what the player came for), Jagex's categories as one select, and the
// table that is open under them. Read once on mount, and again on the poll
// below while the catalogue walk runs; a read never starts the harvest that
// fills the categories.
function PriceTables({ onOpen }) {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState(NO_TABLES);
  // The table the player opened; null until then, and until the list names one.
  const [opened, setOpened] = useState(null);
  // Every pick, including one of the already-open table: it is the refresh
  // gesture, and it is part of the open table's key below (#1027).
  const [pick, setPick] = useState(0);
  const labelPrefix = useId();

  useEffect(() => {
    let cancelled = false;
    getMarketTables().then(
      (response) => {
        if (cancelled) return;
        const data = response.data || {};
        setAnswer({
          attempt,
          status: 'ready',
          tables: Array.isArray(data.tables) ? data.tables : [],
          harvest: data.harvest || null,
          error: null
        });
      },
      (err) => {
        if (cancelled) return;
        setAnswer({
          ...NO_TABLES,
          attempt,
          status: 'error',
          error: getApiErrorMessage(err, 'Unable to load the price tables.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const current = answer.attempt === attempt ? answer : NO_TABLES;
  const tables = current.status === 'ready' ? current.tables : [];
  const harvest = current.status === 'ready' ? current.harvest : null;
  const withItems = tables.filter((table) => table.item_count > 0);
  const categories = withItems.filter((table) => tableKind(table) === 'category');
  // Until the player picks one, the first curated table with members is open:
  // the home shows prices from the first visit.
  const chosen =
    opened != null && tables.some((table) => String(table.id) === opened)
      ? opened
      : withItems.find((table) => tableKind(table) !== 'category')?.id.toString() ?? null;
  const openTable = tables.find((table) => String(table.id) === chosen) || null;
  const harvesting = harvest && harvest.status === 'running';
  // The walk holds every row in memory and lands them in one transaction at
  // the end, so the open table read before it landed keeps its old rows. Its
  // last success is part of the table's key: when a walk finishes the key
  // moves and the table is read again (#1027).
  const walkLanded = harvest?.last_success?.harvested_at ?? '';

  const pickTable = (id) => {
    setOpened(id);
    setPick((n) => n + 1);
  };

  // While the walk runs the list is asked again on the poll beat: the walk
  // lands its whole store when it finishes, so this read is how the page sees
  // it finish and the open table reloads with it (#899, #1027). The answer
  // carries the walk's status too, so the poll ends itself when the walk ends
  // — its last answer is already the filled-in list — and on unmount. A
  // failed poll read is not fatal: the list on screen stays, and the next
  // tick asks again.
  useEffect(() => {
    if (!harvesting) return undefined;
    let cancelled = false;
    const interval = setInterval(() => {
      getMarketTables().then(
        (response) => {
          if (cancelled) return;
          const data = response.data || {};
          setAnswer({
            attempt,
            status: 'ready',
            tables: Array.isArray(data.tables) ? data.tables : [],
            harvest: data.harvest || null,
            error: null
          });
        },
        () => {
          // Keep polling; a single failed read isn't fatal.
        }
      );
    }, TABLES_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [harvesting, attempt]);

  return (
    <>
      <Panel title="Price tables" className="home-tables">
        {current.status === 'loading' && (
          <div className="home-table-chips" role="status" aria-label="Loading price tables">
            <span className="rs-visually-hidden">Loading price tables…</span>
            {[0, 1, 2, 3].map((slot) => (
              <span className="skeleton-line rs-skeleton-pill" key={slot} aria-hidden="true" />
            ))}
          </div>
        )}

        {current.status === 'error' && (
          <ErrorState message={current.error} onRetry={() => setAttempt((n) => n + 1)} />
        )}

        {current.status === 'ready' && withItems.length === 0 && (
          <EmptyState
            icon={InboxIcon}
            title="No price tables yet"
            hint="The tables fill in while the app runs: the catalogue walk and the wiki harvests start on their own at launch."
          />
        )}

        {current.status === 'ready' && withItems.length > 0 && (
          <div className="home-table-groups">
            {TABLE_GROUPS.map((group) => {
              const chips = withItems.filter((table) => tableKind(table) === group.kind);
              if (chips.length === 0) return null;
              const labelId = `${labelPrefix}-${group.kind}`;
              return (
                <div className="home-table-group" role="group" aria-labelledby={labelId} key={group.kind}>
                  <span className="home-table-group-label" id={labelId}>
                    {group.label}
                  </span>
                  <div className="home-table-chips">
                    {chips.map((table) => (
                      <TableChip
                        key={table.id}
                        table={table}
                        pressed={chosen === String(table.id)}
                        onSelect={pickTable}
                      />
                    ))}
                  </div>
                </div>
              );
            })}

            {categories.length > 0 && (
              <Field label="Jagex's category" className="home-table-category">
                <Select
                  value={openTable && tableKind(openTable) === 'category' ? chosen : ''}
                  onChange={(event) => pickTable(event.target.value || null)}
                  options={[
                    { value: '', label: 'Pick a category' },
                    ...categories.map((table) => ({
                      value: String(table.id),
                      label: `${table.name} (${formatNumber(table.item_count)})`
                    }))
                  ]}
                />
              </Field>
            )}

            {harvesting ? (
              <Note role="status" icon={<span className="loading-spinner" aria-hidden="true" />}>
                Walking Jagex&apos;s Grand Exchange catalogue — the category tables appear when the
                walk finishes.
              </Note>
            ) : (
              categories.length === 0 && (
                <Note>
                  Jagex&apos;s category tables fill in while the app is open: the catalogue walk
                  starts at launch and takes a few minutes the first time.
                </Note>
              )
            )}
          </div>
        )}
      </Panel>

      {openTable && (
        <PriceTable
          key={`${chosen}:${pick}:${walkLanded}`}
          id={openTable.id}
          name={openTable.name}
          onOpen={onOpen}
        />
      )}
    </>
  );
}

// One curated table as a chip: its name, how many members it holds, and
// pressed while it is the table that is open.
function TableChip({ table, pressed, onSelect }) {
  return (
    <Chip pressed={pressed} meta={formatNumber(table.item_count)} onClick={() => onSelect(String(table.id))}>
      {table.name}
    </Chip>
  );
}

function MarketHome({ search, onSearchChange, onOpen }) {
  // The layout sets the arrangement the lists open on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this visit.
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The shell's data status: the page's own chip ages its guide prices
  // against it.
  const { status } = useMarketStatus();

  return (
    <div className="market-home">
      <PageHeader
        title="Search"
        subtitle="What is it worth? Search the Grand Exchange for any item, or open a curated price table."
        attribution
        meta={<PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />}
      />

      <ItemPicker
        className="home-picker"
        request={search}
        onRequestChange={onSearchChange}
        onPick={(item) => onOpen(item.id, item)}
        pickLabel="Open this item"
        arrangement={arrangement}
        onArrangementChange={setView}
        intro={
          <EmptyState
            icon={SearchIcon}
            title="Search the Grand Exchange"
            hint="Look up any item by name: both sides of its market, what to offer, its price history and a quantity cost calculator. Or open a price table beside the search."
          />
        }
        columns={HOME_COLUMNS}
      />

      <PriceTables onOpen={onOpen} />
    </div>
  );
}
