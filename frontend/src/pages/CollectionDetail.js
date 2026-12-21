import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  getCollection, addCollectionItem, updateCollectionItem, deleteCollectionItem,
  reorderCollection, updateCollection, getApiErrorMessage
} from '../api';
import { formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import ConfirmModal from '../components/ConfirmModal';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, TextArea, TextInput } from '../components/FormControls';
import { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import ItemPicker from '../components/ItemPicker';
import Modal from '../components/Modal';
import Money from '../components/Money';
import PageHeader from '../components/PageHeader';
import PendingFigure from '../components/PendingFigure';
import Region from '../components/Region';
import Section from '../components/Section';
import SkeletonStats from '../components/SkeletonStats';
import UnknownFigure from '../components/UnknownFigure';
import {
  ArrowLeftIcon, ChevronDownIcon, ChevronUpIcon, InboxIcon, PlusIcon, TrashIcon
} from '../components/icons';
import { cataloguePrice } from '../priceKind';
import { useCataloguePrices } from '../useCataloguePrices';
import { useEditFocus } from '../useEditFocus';
import '../styles/CollectionDetail.css';

// One collection, in the direction (docs/design/direction.md, section 6.19):
// the shared page header (the collection's name, its wiki attribution, the
// guide-prices chip, and Collections / Export / Add item as its actions), a
// hero region with the set's total in the gold sheen, the notes as a region
// edited in place, and the items as the shared DataTable in the layout's own
// arrangement, in the collection's own order: a row's Move up / Move down
// buttons reorder it, its Qty is edited in place, and its Remove asks first.
// Adding an item is the shared ItemPicker in a dialog, with a quantity. Every
// price says its kind; an unknown one is the em dash with its reason, never 0.

// An answer belongs to one collection and one attempt: kept but never shown
// once a newer request exists, so a retry reads as loading until its own
// answer lands.
const NO_READ = Object.freeze({
  id: null,
  attempt: null,
  status: 'loading',
  collection: null,
  error: null
});

// A quantity is a whole number of items, one at the least.
function readQuantity(text) {
  const trimmed = String(text).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function plural(count, one, many) {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

function CollectionDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const rootRef = useRef(null);

  // The outcome of a change is said once, under the header.
  const [notice, setNotice] = useState(null);

  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this
  // visit.
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);
  const isCards = arrangement === 'cards';

  // The shell's data status: the page's guide-prices chip ages its figures.
  const { status } = useMarketStatus();

  // ---- The collection, read on mount and again after every change ----

  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState(NO_READ);

  useEffect(() => {
    let cancelled = false;
    getCollection(id).then(
      (response) => {
        if (cancelled) return;
        setRead({ id, attempt, status: 'ready', collection: response.data, error: null });
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        const notFound = err?.response?.status === 404;
        setRead({
          id,
          attempt,
          status: notFound ? 'not-found' : 'error',
          collection: null,
          error: notFound ? 'Collection not found' : getApiErrorMessage(err, 'Failed to load the collection')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [id, attempt]);

  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  // The answer on screen is the one to the latest request. While a re-read is
  // out the last answer stays, so the rows never flash to a skeleton after a
  // change; the first read, and a retry after a failure, read as loading.
  const current =
    read.id === id && read.attempt === attempt
      ? read
      : read.id === id && read.status === 'ready'
        ? { ...read, attempt, refreshing: true }
        : NO_READ;
  const collection = current.collection;
  const items = collection?.items ?? [];

  // ---- Prices: one request for the whole set ----

  const ids = [
    ...new Set(
      items
        .map((item) => item.api_item_id)
        .filter((value) => value !== null && value !== undefined && value !== '')
        .map(String)
    )
  ].sort();
  const { prices, loading: pricesLoading, error: pricesError, retry: retryPrices } =
    useCataloguePrices(ids);

  const figureOf = (item) => cataloguePrice(prices[String(item.api_item_id)]);
  const subtotalOf = (item) => {
    const price = figureOf(item).value;
    return price === null ? null : price * item.quantity;
  };
  const pricedCount = items.filter((item) => subtotalOf(item) !== null).length;
  const unpricedCount = items.length - pricedCount;
  // Null when nothing is priced: an unpriced set never reads as a real 0 gp.
  const totalCost =
    pricedCount > 0 ? items.reduce((sum, item) => sum + (subtotalOf(item) ?? 0), 0) : null;
  const totalUnits = items.reduce((sum, item) => sum + item.quantity, 0);

  const totalHint = pricesLoading
    ? 'Reading guide prices…'
    : pricesError
      ? 'Prices could not be read'
      : items.length === 0
        ? 'No items to price yet'
        : unpricedCount === 0
          ? 'At guide prices, every item counted'
          : `${plural(unpricedCount, 'item', 'items')} unpriced · not counted in the total`;

  // ---- Notes, edited in place ----

  // null = closed; otherwise the draft and whatever went wrong.
  const [notesEdit, setNotesEdit] = useState(null);
  useEditFocus(notesEdit ? 'notes' : null, rootRef);

  const startNotes = () => {
    setNotice(null);
    setNotesEdit({ draft: collection?.notes || '', error: null, saving: false });
  };

  const saveNotes = async () => {
    if (!notesEdit || notesEdit.saving) return;
    const notes = notesEdit.draft.trim();
    try {
      setNotesEdit((prev) => (prev ? { ...prev, saving: true, error: null } : prev));
      await updateCollection(id, { notes: notes || null });
      setNotesEdit(null);
      setNotice({ type: 'success', text: 'Notes saved.' });
      refresh();
    } catch (err) {
      console.error('Notes error:', err);
      setNotesEdit((prev) =>
        prev ? { ...prev, saving: false, error: getApiErrorMessage(err, 'Could not save the notes') } : prev
      );
    }
  };

  // ---- Quantity, edited in place ----

  // null = closed; otherwise the row's id, the draft and whatever went wrong.
  const [editing, setEditing] = useState(null);
  useEditFocus(editing ? editing.id : null, rootRef);

  const startQuantity = (item) => {
    setNotice(null);
    setEditing({
      id: item.id,
      name: item.item_name,
      quantity: String(item.quantity),
      error: null,
      saveError: null,
      saving: false
    });
  };

  const saveQuantity = async () => {
    if (!editing || editing.saving) return;
    const quantity = readQuantity(editing.quantity);
    if (quantity === null) {
      setEditing((prev) => (prev ? { ...prev, error: 'Enter a quantity of 1 or more' } : prev));
      return;
    }
    try {
      setEditing((prev) => (prev ? { ...prev, saving: true, error: null, saveError: null } : prev));
      await updateCollectionItem(id, editing.id, { quantity });
      setEditing(null);
      setNotice({ type: 'success', text: `Quantity saved for ${editing.name}.` });
      refresh();
    } catch (err) {
      console.error('Update error:', err);
      setEditing((prev) =>
        prev
          ? { ...prev, saving: false, saveError: getApiErrorMessage(err, 'Could not save the quantity') }
          : prev
      );
    }
  };

  const editKeys = (event) => {
    if (event.key === 'Enter') {
      // Enter saves; Escape leaves the row as it was.
      event.preventDefault();
      if (!editing?.saving) saveQuantity();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (!editing?.saving) setEditing(null);
    }
  };

  // ---- Order: a row swaps with its neighbour ----

  const [moving, setMoving] = useState(null);
  const [moveError, setMoveError] = useState(null);

  const move = async (item, direction) => {
    if (moving !== null) return;
    const index = items.findIndex((row) => row.id === item.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= items.length) return;
    const order = [...items];
    [order[index], order[target]] = [order[target], order[index]];
    // The whole list is renumbered 1 to n in the new order, so a list left
    // with repeated numbers is numbered whole again by any move.
    const itemOrders = order.map((row, position) => ({ item_id: row.id, sort_order: position + 1 }));
    setNotice(null);
    setMoveError(null);
    setMoving(item.id);
    try {
      await reorderCollection(id, itemOrders);
      setNotice({ type: 'success', text: `${item.item_name} moved ${direction < 0 ? 'up' : 'down'}.` });
    } catch (err) {
      console.error('Reorder error:', err);
      setMoveError({
        message: getApiErrorMessage(err, `Could not move ${item.item_name}`),
        retry: () => move(item, direction)
      });
    } finally {
      setMoving(null);
      // The list is read again either way, so the screen never disagrees
      // with the store.
      refresh();
    }
  };

  // ---- Adding an item: the shared picker in a dialog ----

  // null = closed; otherwise the picked item, the quantity draft and whatever
  // went wrong.
  const [adding, setAdding] = useState(null);

  const openAdd = () => {
    setNotice(null);
    setAdding({ picked: null, quantity: '1', quantityError: null, error: null, saving: false });
  };

  const confirmAdd = async () => {
    if (!adding || adding.saving) return;
    if (!adding.picked) return;
    const quantity = readQuantity(adding.quantity);
    if (quantity === null) {
      setAdding((prev) => (prev ? { ...prev, quantityError: 'Enter a quantity of 1 or more' } : prev));
      return;
    }
    const picked = adding.picked;
    try {
      setAdding((prev) => (prev ? { ...prev, saving: true, error: null } : prev));
      await addCollectionItem(id, {
        item_name: picked.name,
        api_item_id: picked.id,
        quantity
      });
      setAdding(null);
      setNotice({ type: 'success', text: `Added ${picked.name} to the collection.` });
      refresh();
    } catch (err) {
      console.error('Add error:', err);
      setAdding((prev) =>
        prev
          ? {
              ...prev,
              saving: false,
              error: { message: getApiErrorMessage(err, 'Could not add the item'), retry: confirmAdd }
            }
          : prev
      );
    }
  };

  // ---- Removing an item, behind the shared question ----

  const [removeConfirm, setRemoveConfirm] = useState(null);
  const [removing, setRemoving] = useState(false);

  const handleRemove = async () => {
    if (!removeConfirm) return;
    try {
      setRemoving(true);
      await deleteCollectionItem(id, removeConfirm.id);
      setRemoveConfirm(null);
      setNotice({ type: 'success', text: `Removed ${removeConfirm.item_name} from the collection.` });
      refresh();
    } catch (err) {
      console.error('Remove error:', err);
      setRemoveConfirm(null);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to remove the item') });
    } finally {
      setRemoving(false);
    }
  };

  // ---- Export: the collection as JSON, as before ----

  const handleExport = () => {
    if (!collection) return;
    const exportData = {
      collection_name: collection.collection_name,
      notes: collection.notes,
      items: collection.items,
      exported_at: new Date().toISOString()
    };
    const dataStr = JSON.stringify(exportData, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `collection-${collection.collection_name}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // ---- The table ----

  const isEditing = (item) => editing !== null && editing.id === item.id;

  const orderControls = (item) => {
    const index = items.findIndex((row) => row.id === item.id);
    return (
      <span className="collection-order">
        <button
          type="button"
          className="ds-btn ds-btn--sm"
          aria-label={`Move ${item.item_name} up`}
          title="Move up"
          disabled={moving !== null || index <= 0}
          onClick={() => move(item, -1)}
        >
          <ChevronUpIcon size={16} />
        </button>
        <button
          type="button"
          className="ds-btn ds-btn--sm"
          aria-label={`Move ${item.item_name} down`}
          title="Move down"
          disabled={moving !== null || index === items.length - 1}
          onClick={() => move(item, 1)}
        >
          <ChevronDownIcon size={16} />
        </button>
        <span className="collection-ordinal" aria-hidden="true">
          {formatNumber(index + 1)}
        </span>
      </span>
    );
  };

  // The unit is in every gp header, so the cells carry the bare figure in
  // full: a player checks an exact price in their own ledger. Each price says
  // its kind; an unknown one is the em dash, its kind the reason beside it. In
  // a card the subtotal leads, the order controls sit in its head, and the
  // rest follows as a receipt.
  const columns = [
    {
      key: 'order',
      label: 'Order',
      card: 'none',
      render: orderControls
    },
    {
      key: 'item_name',
      label: 'Item',
      card: 'title',
      render: (item) => (
        <>
          {isCards && orderControls(item)}
          <span className="collection-item-name">
            <ItemIcon src={itemIconUrl(item.item_name)} name={item.item_name} className="item-icon" />
            <ItemName className="item-name" name={item.item_name} wikiUrl={item.wiki_url} />
          </span>
        </>
      )
    },
    {
      key: 'quantity',
      label: 'Qty',
      numeric: true,
      card: 'line',
      render: (item) =>
        isEditing(item) ? (
          <Field label="Quantity" error={editing.error} className="collection-edit-field">
            <TextInput
              autoFocus
              size="sm"
              inputMode="numeric"
              value={editing.quantity}
              onChange={(event) =>
                setEditing((prev) =>
                  prev ? { ...prev, quantity: event.target.value, error: null } : prev
                )
              }
              onKeyDown={editKeys}
            />
          </Field>
        ) : (
          formatNumber(item.quantity)
        )
    },
    {
      key: 'price',
      label: 'Unit price (gp)',
      numeric: true,
      card: 'line',
      render: (item) =>
        pricesLoading ? (
          <PendingFigure />
        ) : (
          <Money value={figureOf(item).value} showUnit={false} />
        )
    },
    {
      key: 'kind',
      label: 'Kind',
      card: 'line',
      render: (item) => {
        if (pricesLoading) return <PendingFigure short />;
        // A failed read knows no kind either: it is unknown, not "missing".
        if (pricesError) return <UnknownFigure />;
        const figure = figureOf(item);
        return figure.value === null ? (
          <span className="rs-figure--unknown">{figure.kind}</span>
        ) : (
          figure.kind
        );
      }
    },
    {
      key: 'subtotal',
      label: 'Subtotal (gp)',
      numeric: true,
      card: 'emphasis',
      render: (item) =>
        pricesLoading ? <PendingFigure /> : <Money value={subtotalOf(item)} showUnit={false} />
    },
    {
      key: 'actions',
      label: 'Actions',
      card: 'actions',
      render: (item) =>
        isEditing(item) ? (
          <span className="rs-row-actions">
            <button
              type="button"
              className="ds-btn ds-btn--sm ds-btn--primary"
              onClick={saveQuantity}
              disabled={editing.saving}
            >
              {editing.saving && <span className="ds-btn-spinner" aria-hidden="true" />}
              {editing.saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              onClick={() => setEditing(null)}
              disabled={editing.saving}
            >
              Cancel
            </button>
          </span>
        ) : (
          <span className="rs-row-actions">
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              data-return-focus={item.id}
              aria-label={`Edit quantity for ${item.item_name}`}
              title="Edit quantity"
              onClick={() => startQuantity(item)}
            >
              Edit
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              aria-label={`Remove ${item.item_name} from the collection`}
              title="Remove"
              onClick={() => setRemoveConfirm(item)}
            >
              <TrashIcon size={16} />
            </button>
          </span>
        )
    }
  ];

  const header = (
    <PageHeader
      title={collection ? collection.collection_name : 'Collection'}
      subtitle="Every item in the collection with its quantity, and what the set costs at guide prices."
      attribution
      meta={<PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />}
      actions={
        <>
          <button type="button" className="ds-btn" onClick={() => navigate('/collections')}>
            <ArrowLeftIcon size={16} />
            Collections
          </button>
          {items.length > 0 && (
            <button type="button" className="ds-btn" onClick={handleExport}>
              Export
            </button>
          )}
          {/* Offered once on a screen: with nothing in it the empty state
              carries Add item. */}
          {items.length > 0 && (
            <button type="button" className="ds-btn ds-btn--primary" onClick={openAdd}>
              <PlusIcon size={16} />
              Add item
            </button>
          )}
        </>
      }
    />
  );

  // The first read, a collection that is not there, and a failed one: the
  // page's own states, before anything of the collection is drawn.
  if (!collection) {
    return (
      <div className="collection-detail-page" ref={rootRef}>
        {header}
        {current.status === 'loading' && (
          <>
            <SkeletonStats count={3} label="Loading the total" />
            <DataTable
              className="collection-table"
              columns={columns}
              rows={[]}
              sortable={false}
              arrangement={arrangement}
              loading
              loadingLabel="Loading the collection"
            />
          </>
        )}
        {current.status === 'not-found' && (
          <EmptyState
            icon={InboxIcon}
            title="Collection not found"
            hint="It may have been deleted. Open Collections to see the ones you have."
            actionLabel="Back to collections"
            onAction={() => navigate('/collections')}
          />
        )}
        {current.status === 'error' && <ErrorState message={current.error} onRetry={refresh} />}
      </div>
    );
  }

  return (
    <div className="collection-detail-page" ref={rootRef}>
      {header}

      {notice && (
        <div
          className={notice.type === 'success' ? 'success-message' : 'error-message'}
          role={notice.type === 'success' ? 'status' : 'alert'}
          aria-live={notice.type === 'success' ? 'polite' : 'assertive'}
        >
          {notice.text}
        </div>
      )}

      <Section hero title="Total cost" className="collection-summary">
        <div className="collection-total">
          {/* A live region: the total changes as the set changes, and a
              player using assistive technology should hear it. */}
          <span className="collection-total-figure" role="status">
            {pricesLoading ? <PendingFigure label="Loading the total" /> : <Money value={totalCost} emphasis />}
          </span>
          <span className="collection-total-hint">{totalHint}</span>
        </div>
      </Section>

      {/* A failed price request keeps the set and offers one Retry. */}
      {pricesError && <ErrorState message={pricesError} onRetry={retryPrices} />}

      <Section
        title="Notes"
        className="collection-notes"
        action={
          notesEdit ? null : (
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              data-return-focus="notes"
              onClick={startNotes}
            >
              {collection.notes ? 'Edit notes' : 'Add notes'}
            </button>
          )
        }
      >
        {notesEdit ? (
          <div className="collection-notes-edit">
            <Field label="Notes" error={notesEdit.error} hint="What this set is for, what to buy first.">
              <TextArea
                autoFocus
                rows={3}
                value={notesEdit.draft}
                onChange={(event) =>
                  setNotesEdit((prev) =>
                    prev ? { ...prev, draft: event.target.value, error: null } : prev
                  )
                }
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !notesEdit.saving) {
                    event.preventDefault();
                    setNotesEdit(null);
                  }
                }}
              />
            </Field>
            <div className="collection-notes-actions">
              <button
                type="button"
                className="ds-btn ds-btn--sm ds-btn--primary"
                onClick={saveNotes}
                disabled={notesEdit.saving}
              >
                {notesEdit.saving && <span className="ds-btn-spinner" aria-hidden="true" />}
                {notesEdit.saving ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                className="ds-btn ds-btn--sm"
                onClick={() => setNotesEdit(null)}
                disabled={notesEdit.saving}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : collection.notes ? (
          <p className="collection-notes-text">{collection.notes}</p>
        ) : (
          <p className="rs-none">No notes yet.</p>
        )}
      </Section>

      {moveError && <ErrorState message={moveError.message} onRetry={moveError.retry} />}

      <Region title="Items" kind={plural(items.length, 'item', 'items')} className="collection-items">
        <DataTable
          className="collection-table"
          columns={columns}
          rows={items}
          rowKey={(item) => item.id}
          caption="Items in this collection"
          sortable={false}
          arrangement={arrangement}
          onArrangementChange={setView}
          summary={items.length > 0 ? <span>{formatNumber(totalUnits)} units</span> : null}
          empty={
            <EmptyState
              icon={InboxIcon}
              title="No items in this collection yet"
              hint="Add Grand Exchange items with quantities and the running cost totals itself."
              actionLabel="Add item"
              onAction={openAdd}
            />
          }
        />
      </Region>

      {adding && (
        <Modal
          size="lg"
          title="Add item"
          icon={<PlusIcon size={20} />}
          onClose={() => setAdding(null)}
          busy={adding.saving}
        >
          {adding.error && (
            <ErrorState message={adding.error.message} onRetry={adding.error.retry} />
          )}
          <ItemPicker
            onPick={(item) => setAdding((prev) => (prev ? { ...prev, picked: item, quantityError: null } : prev))}
            onClose={() => setAdding(null)}
            selectedId={adding.picked?.id}
            pickLabel="Choose this item"
          />
          {adding.picked && (
            <div className="collection-chosen">
              <span className="collection-chosen-item">
                <ItemIcon
                  src={itemIconUrl(adding.picked.name)}
                  name={adding.picked.name}
                  className="item-icon"
                />
                <strong>{adding.picked.name}</strong>
              </span>
              <Field label="Quantity" error={adding.quantityError} className="collection-chosen-quantity">
                <TextInput
                  size="sm"
                  inputMode="numeric"
                  value={adding.quantity}
                  onChange={(event) =>
                    setAdding((prev) =>
                      prev
                        ? { ...prev, quantity: event.target.value, quantityError: null }
                        : prev
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      confirmAdd();
                    }
                  }}
                />
              </Field>
              <button
                type="button"
                className="ds-btn ds-btn--primary"
                onClick={confirmAdd}
                disabled={adding.saving}
              >
                {adding.saving && <span className="ds-btn-spinner" aria-hidden="true" />}
                {adding.saving ? 'Adding…' : 'Add to collection'}
              </button>
            </div>
          )}
        </Modal>
      )}

      {removeConfirm !== null && (
        <ConfirmModal
          title="Remove item from collection?"
          message={`${removeConfirm.item_name} leaves this collection. Saved items and Grand Exchange listings are not affected.`}
          confirmLabel="Remove item"
          busy={removing}
          onConfirm={handleRemove}
          onCancel={() => setRemoveConfirm(null)}
        />
      )}
    </div>
  );
}

export default CollectionDetail;
