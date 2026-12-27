import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getFrequentItems, togglePin, deleteFrequentItem, clearUnpinnedFrequent,
  getApiErrorMessage
} from '../api';
import { formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import Badge from '../components/Badge';
import { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import Money from '../components/Money';
import PageHeader from '../components/PageHeader';
import PendingFigure from '../components/PendingFigure';
import UnknownFigure from '../components/UnknownFigure';
import { ClockIcon, TrashIcon } from '../components/icons';
import { formatTimestamp, fromStoredUtc } from '../dateTime';
import { cataloguePrice } from '../priceKind';
import { formatClock, toMilliseconds } from '../timeAgo';
import { useCataloguePrices } from '../useCataloguePrices';
import '../styles/FrequentItems.css';

// Frequent Items, in the direction (docs/design/direction.md, section 6.19):
// the shared page header and the list as the shared DataTable in the
// layout's own arrangement. The item's name is its wiki link, as before; a
// pinned item carries the gold badge and stays at the top; the row's buttons
// pin it and remove it, and Clear unpinned (the route has answered it all
// along) asks first. The order is the page's own, so the table does not sort.
// Each row's guide price says its kind; an unknown one is the em dash.

// An answer belongs to one attempt: kept but never shown once a newer request
// exists, so a retry reads as loading until its own answer lands.
const NO_LIST = Object.freeze({ attempt: null, status: 'loading', items: [], error: null });

// The route's order, kept here once a pin changes it: pinned first, then the
// most recently viewed. A row whose time cannot be read counts as the oldest.
function byPinAndRecency(a, b) {
  if (Boolean(a.is_pinned) !== Boolean(b.is_pinned)) return a.is_pinned ? -1 : 1;
  return (toMilliseconds(fromStoredUtc(b.last_searched)) ?? 0) - (toMilliseconds(fromStoredUtc(a.last_searched)) ?? 0);
}

// When a row was last looked at: the shared clock for the cell (14:35 today,
// 16 Dec, 09:05 before) and the full moment as its tooltip. A time SQLite
// stored is UTC without a zone marker, so the zone is put back first.
function viewedAt(value) {
  if (!value) return { clock: null, full: null };
  const moment = fromStoredUtc(value);
  return { clock: formatClock(moment), full: formatTimestamp(moment) };
}

function FrequentItems() {
  const navigate = useNavigate();

  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this
  // visit.
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The shell's data status: the page's own chip ages its guide prices
  // against it.
  const { status } = useMarketStatus();

  // The list, read once on mount; a pin, a removal or a clear changes it here.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  useEffect(() => {
    let cancelled = false;
    getFrequentItems().then(
      (response) => {
        if (cancelled) return;
        setList({ attempt, status: 'ready', items: response.data.items || [], error: null });
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        setList({
          ...NO_LIST,
          attempt,
          status: 'error',
          error: getApiErrorMessage(err, 'Failed to load frequent items')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const current = list.attempt === attempt ? list : NO_LIST;
  const items = current.status === 'ready' ? current.items : [];

  // The guide prices of the rows, asked once with every id.
  const ids = [
    ...new Set(
      items
        .map((item) => item.api_item_id)
        .filter((id) => id !== null && id !== undefined && id !== '')
        .map(String)
    )
  ];
  const { prices, loading: pricesLoading, error: pricesError, retry: retryPrices } =
    useCataloguePrices(ids);

  const priceOf = (item) => cataloguePrice(prices[String(item.api_item_id)]).value;
  const unpinnedCount = items.filter((item) => !item.is_pinned).length;

  // ---- Pin, remove, clear ----

  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  // A change the page made itself is written into the answer on screen.
  const changeItems = (change) =>
    setList((prev) => (prev.attempt === attempt ? { ...prev, items: change(prev.items) } : prev));

  const handlePin = async (item) => {
    const pinned = !item.is_pinned;
    setNotice(null);
    try {
      await togglePin(item.id, pinned);
      changeItems((rows) =>
        rows.map((row) => (row.id === item.id ? { ...row, is_pinned: pinned } : row)).sort(byPinAndRecency)
      );
    } catch (err) {
      console.error('Pin error:', err);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to update item') });
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    try {
      setBusy(true);
      await deleteFrequentItem(deleteConfirm.id);
      changeItems((rows) => rows.filter((row) => row.id !== deleteConfirm.id));
      setDeleteConfirm(null);
      setNotice({ type: 'success', text: `Removed ${deleteConfirm.item_name} from frequent items.` });
    } catch (err) {
      console.error('Delete error:', err);
      setDeleteConfirm(null);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to delete item') });
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    try {
      setBusy(true);
      const response = await clearUnpinnedFrequent();
      const cleared = response.data?.deleted_count ?? unpinnedCount;
      changeItems((rows) => rows.filter((row) => row.is_pinned));
      setClearConfirm(false);
      setNotice({ type: 'success', text: `Cleared ${formatNumber(cleared)} ${cleared === 1 ? 'item' : 'items'}. Pinned items stay.` });
    } catch (err) {
      console.error('Clear error:', err);
      setClearConfirm(false);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to clear frequent items') });
    } finally {
      setBusy(false);
    }
  };

  // ---- The table ----

  // The unit is in the gp header, so the cell carries the bare figure in
  // full. In a card the guide price leads and the rest follow.
  const columns = [
    {
      key: 'item_name',
      label: 'Item',
      card: 'title',
      render: (item) => (
        <>
          <ItemIcon src={itemIconUrl(item.item_name)} name={item.item_name} className="item-icon" />
          <ItemName className="item-name" name={item.item_name} wikiUrl={item.wiki_url} />
          {/* A pin is the player's own choice: the gold badge, the colour of
              a selection (section 6.10's rule). */}
          {item.is_pinned && <Badge variant="gold">Pinned</Badge>}
        </>
      )
    },
    {
      key: 'last_searched',
      label: 'Last viewed',
      card: 'line',
      render: (item) => {
        const { clock, full } = viewedAt(item.last_searched);
        return clock === null ? (
          <UnknownFigure />
        ) : (
          <span title={full || undefined}>{clock}</span>
        );
      }
    },
    {
      key: 'search_count',
      label: 'Searches',
      numeric: true,
      card: 'line',
      render: (item) => (item.search_count == null ? <UnknownFigure /> : formatNumber(item.search_count))
    },
    {
      key: 'price',
      label: 'Guide price (gp)',
      numeric: true,
      card: 'emphasis',
      render: (item) =>
        pricesLoading ? <PendingFigure /> : <Money value={priceOf(item)} showUnit={false} />
    },
    {
      key: 'kind',
      label: 'Kind',
      card: 'line',
      render: (item) => {
        if (pricesLoading) return <PendingFigure short />;
        // A failed read knows no kind either: it is unknown, not "missing".
        if (pricesError) return <UnknownFigure />;
        const figure = cataloguePrice(prices[String(item.api_item_id)]);
        return figure.value === null ? (
          <span className="rs-figure--unknown">{figure.kind}</span>
        ) : (
          figure.kind
        );
      }
    },
    {
      key: 'actions',
      label: 'Actions',
      card: 'actions',
      render: (item) => (
        <span className="rs-row-actions">
          {/* The button's name says what a press does, so it carries no
              pressed state: "Unpin, pressed" would say it two ways. */}
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            aria-label={item.is_pinned ? `Unpin ${item.item_name}` : `Pin ${item.item_name}`}
            onClick={() => handlePin(item)}
          >
            {item.is_pinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            aria-label={`Delete ${item.item_name} from frequent items`}
            title="Remove"
            onClick={() => setDeleteConfirm(item)}
          >
            <TrashIcon size={16} />
          </button>
        </span>
      )
    }
  ];

  const countText = `${formatNumber(items.length)} ${items.length === 1 ? 'item' : 'items'}`;

  return (
    <div className="frequent-page">
      <PageHeader
        title="Frequent Items"
        subtitle="The items you looked at most recently, ready to open again, with pinned ones first."
        attribution
        meta={<PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />}
        actions={
          unpinnedCount > 0 ? (
            <button type="button" className="ds-btn" onClick={() => setClearConfirm(true)}>
              Clear unpinned
            </button>
          ) : null
        }
      />

      {notice && (
        <div
          className={notice.type === 'success' ? 'success-message' : 'error-message'}
          role={notice.type === 'success' ? 'status' : 'alert'}
          aria-live={notice.type === 'success' ? 'polite' : 'assertive'}
        >
          {notice.text}
        </div>
      )}

      {/* A failed price request keeps the list and offers one Retry. */}
      {pricesError && <ErrorState message={pricesError} onRetry={retryPrices} />}

      <DataTable
        className="frequent-table"
        columns={columns}
        rows={items}
        rowKey={(item) => item.id}
        caption="Frequent items"
        sortable={false}
        arrangement={arrangement}
        onArrangementChange={setView}
        loading={current.status === 'loading'}
        loadingLabel="Loading frequent items"
        error={current.status === 'error' ? <ErrorState message={current.error} onRetry={retry} /> : null}
        empty={
          <EmptyState
            icon={ClockIcon}
            title="No frequently searched items yet"
            hint="Every item you look up gets tracked here so you can jump back to it."
            actionLabel="Search items"
            onAction={() => navigate('/search')}
          />
        }
        summary={items.length > 0 ? <span aria-live="polite">{countText}</span> : null}
      />

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Remove from frequent items?"
          message="The item drops off this list. Searching for it again will re-add it."
          confirmLabel="Remove"
          busy={busy}
          onConfirm={handleDelete}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}

      {clearConfirm && (
        <ConfirmModal
          title="Clear unpinned items?"
          message={`${formatNumber(unpinnedCount)} unpinned ${unpinnedCount === 1 ? 'item drops' : 'items drop'} off this list. Pinned items stay, and looking an item up again brings it back.`}
          confirmLabel="Clear items"
          busy={busy}
          onConfirm={handleClear}
          onCancel={() => setClearConfirm(false)}
        />
      )}
    </div>
  );
}

export default FrequentItems;
