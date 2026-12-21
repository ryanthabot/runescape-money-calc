import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getCollections, createCollection, updateCollection, deleteCollection, getApiErrorMessage
} from '../api';
import { formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import ConfirmModal from '../components/ConfirmModal';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, TextInput } from '../components/FormControls';
import { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import Modal from '../components/Modal';
import Money from '../components/Money';
import PageHeader from '../components/PageHeader';
import PendingFigure from '../components/PendingFigure';
import SkeletonStats from '../components/SkeletonStats';
import Stat from '../components/Stat';
import UnknownFigure from '../components/UnknownFigure';
import { FolderIcon, PlusIcon, TrashIcon } from '../components/icons';
import { cataloguePrice } from '../priceKind';
import { sortRows } from '../sortRows';
import { useCataloguePrices } from '../useCataloguePrices';
import '../styles/Collections.css';

// Collections, in the direction (docs/design/direction.md, section 6.19): the
// shared page header; a strip of three Stats (how many collections, how many
// item rows, and their guide price total); and the collections as the shared
// DataTable in the layout's own arrangement, each row priced once from the
// items the list route answers. New collection is the header's one primary
// action, a dialog on the shared form controls; a row's Rename opens the same
// kind of dialog and its Delete asks first. An unknown figure is the em dash
// with its reason, never 0.

// An answer belongs to one attempt: kept but never shown once a newer request
// exists, so a retry reads as loading until its own answer lands.
const NO_LIST = Object.freeze({ attempt: null, status: 'loading', collections: [], error: null });

// A player's collections read like a list of folders: by name. (The route
// answers the newest first; the table's sort can change that.)
const DEFAULT_SORT = [{ name: 'collection_name', direction: 'asc' }];

// A collection's items, priced: its total is the priced rows' line totals and
// null when nothing in it is priced (never a fabricated 0 gp), and the count
// beside it says how many rows the total leaves out.
function itemPrice(prices, item) {
  return cataloguePrice(prices[String(item.api_item_id)]).value;
}

function collectionTotal(prices, collection) {
  const subtotals = collection.items.map((item) => {
    const price = itemPrice(prices, item);
    return price === null ? null : price * item.quantity;
  });
  if (!subtotals.some((subtotal) => subtotal !== null)) return null;
  return subtotals.reduce((sum, subtotal) => sum + (subtotal ?? 0), 0);
}

function unpricedIn(prices, collection) {
  return collection.items.filter((item) => itemPrice(prices, item) === null).length;
}

function plural(count, one, many) {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

function Collections() {
  // The outcome of a change is said once, under the header.
  const [notice, setNotice] = useState(null);

  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this
  // visit.
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The shell's data status: the page's guide-prices chip ages its figures.
  const { status } = useMarketStatus();

  // The list, read once on mount and again after every change.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  useEffect(() => {
    let cancelled = false;
    getCollections().then(
      (response) => {
        if (cancelled) return;
        setList({
          attempt,
          status: 'ready',
          collections: response.data.collections || [],
          error: null
        });
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        setList({
          ...NO_LIST,
          attempt,
          status: 'error',
          error: getApiErrorMessage(err, 'Failed to load collections')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  // The answer on screen is the one to the latest request. While a re-read is
  // out the last answer stays, so the rows never flash to a skeleton after a
  // change; the first read, and a retry after a failure, read as loading.
  const current =
    list.attempt === attempt
      ? list
      : list.status === 'ready'
        ? { ...list, attempt, refreshing: true }
        : NO_LIST;
  const collections = current.status === 'ready' ? current.collections : [];

  // Every collection's items are priced by one request, keyed by the ids in
  // a stable order (a re-read of the same items never asks again).
  const ids = [
    ...new Set(
      collections
        .flatMap((collection) => collection.items || [])
        .map((item) => item.api_item_id)
        .filter((id) => id !== null && id !== undefined && id !== '')
        .map(String)
    )
  ].sort();
  const { prices, loading: pricesLoading, error: pricesError, retry: retryPrices } =
    useCataloguePrices(ids);

  const totalOf = (collection) => collectionTotal(prices, collection);
  const unpricedOf = (collection) => unpricedIn(prices, collection);

  // The strip: the collections, their item rows and units, and the guide
  // price total of what is priced. The total is null while nothing is priced,
  // so an unpriced collection never reads as a real 0 gp.
  const itemRows = collections.reduce((sum, collection) => sum + (collection.items || []).length, 0);
  const units = collections.reduce(
    (sum, collection) => sum + (collection.items || []).reduce((rows, item) => rows + item.quantity, 0),
    0
  );
  const totals = collections.map(totalOf);
  const pageTotal = totals.some((total) => total !== null)
    ? totals.reduce((sum, total) => sum + (total ?? 0), 0)
    : null;
  const notFullyPriced = collections.filter(
    (collection) => (collection.items || []).length > 0 && unpricedOf(collection) > 0
  ).length;

  const totalHint = pricesLoading
    ? null
    : pricesError
      ? 'prices unavailable'
      : notFullyPriced === 0
        ? 'every item counted'
        : notFullyPriced === 1
          ? '1 collection not fully priced'
          : `${formatNumber(notFullyPriced)} collections not fully priced`;

  // ---- New collection: a dialog on the shared form controls ----

  // null = closed; otherwise the draft and whatever went wrong.
  const [creating, setCreating] = useState(null);

  const openCreate = () => {
    setNotice(null);
    setCreating({ name: '', error: null, saving: false });
  };

  const submitCreate = async () => {
    if (!creating || creating.saving) return;
    const name = creating.name.trim();
    if (!name) {
      setCreating((prev) => (prev ? { ...prev, error: 'Enter a name for the collection' } : prev));
      return;
    }
    try {
      setCreating((prev) => (prev ? { ...prev, saving: true, error: null } : prev));
      await createCollection({ collection_name: name });
      setCreating(null);
      setNotice({ type: 'success', text: `Created ${name}.` });
      refresh();
    } catch (err) {
      console.error('Create error:', err);
      setCreating((prev) =>
        prev
          ? { ...prev, saving: false, error: getApiErrorMessage(err, 'Could not create the collection') }
          : prev
      );
    }
  };

  // ---- Rename: a dialog on the shared form controls ----

  // null = closed; otherwise the row's id, its stored name, the draft and
  // whatever went wrong.
  const [renaming, setRenaming] = useState(null);

  const startRename = (collection) => {
    setNotice(null);
    setRenaming({
      id: collection.id,
      name: collection.collection_name,
      draft: collection.collection_name,
      error: null,
      saving: false
    });
  };

  const saveRename = async () => {
    if (!renaming || renaming.saving) return;
    const name = renaming.draft.trim();
    if (!name) {
      setRenaming((prev) => (prev ? { ...prev, error: 'Enter a name for the collection' } : prev));
      return;
    }
    if (name === renaming.name) {
      setRenaming(null);
      return;
    }
    try {
      setRenaming((prev) => (prev ? { ...prev, saving: true, error: null } : prev));
      await updateCollection(renaming.id, { collection_name: name });
      setRenaming(null);
      setNotice({ type: 'success', text: `Renamed to ${name}.` });
      refresh();
    } catch (err) {
      console.error('Rename error:', err);
      setRenaming((prev) =>
        prev
          ? { ...prev, saving: false, error: getApiErrorMessage(err, 'Could not rename the collection') }
          : prev
      );
    }
  };

  // ---- Delete, behind the shared question ----

  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    try {
      setDeleting(true);
      await deleteCollection(deleteConfirm.id);
      setDeleteConfirm(null);
      setNotice({ type: 'success', text: `Deleted ${deleteConfirm.collection_name}.` });
      refresh();
    } catch (err) {
      console.error('Delete error:', err);
      setDeleteConfirm(null);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to delete the collection') });
    } finally {
      setDeleting(false);
    }
  };

  // ---- The table ----

  const [sortKeys, setSortKeys] = useState(DEFAULT_SORT);

  // The unit is in each gp header, so the cell carries the bare figure in
  // full; the total takes the sheen, a total the player owns. An unknown one
  // is the em dash, and the line under a total says how many rows it leaves
  // out.
  const columns = [
    {
      key: 'collection_name',
      label: 'Collection',
      sortable: true,
      card: 'title',
      render: (collection) => (
        <>
          <span className="collections-glyph" aria-hidden="true">
            <FolderIcon size={18} />
          </span>
          <Link className="collections-name" to={`/collections/${collection.id}`}>
            {collection.collection_name}
          </Link>
        </>
      )
    },
    {
      key: 'item_count',
      label: 'Items',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (collection) => formatNumber(collection.item_count)
    },
    {
      key: 'notes',
      label: 'Notes',
      card: 'line',
      className: () => 'collections-notes',
      render: (collection) =>
        collection.notes ? collection.notes : <span className="rs-none">No notes</span>
    },
    {
      key: 'total',
      label: 'Total value (gp)',
      numeric: true,
      sortable: true,
      card: 'emphasis',
      render: (collection) => {
        if ((collection.items || []).length === 0) return <span className="rs-none">No items</span>;
        if (pricesLoading) return <PendingFigure />;
        // A failed read knows no total either: unknown, not "nothing priced".
        if (pricesError) return <UnknownFigure />;
        const total = totalOf(collection);
        const unpriced = unpricedOf(collection);
        return (
          <span className="collections-total">
            <Money value={total} showUnit={false} emphasis />
            {unpriced > 0 && (
              <span className="collections-total-note">
                {plural(unpriced, 'item', 'items')} unpriced
              </span>
            )}
          </span>
        );
      }
    },
    {
      key: 'actions',
      label: 'Actions',
      card: 'actions',
      render: (collection) => (
        <span className="rs-row-actions">
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            aria-label={`Rename ${collection.collection_name}`}
            onClick={() => startRename(collection)}
          >
            Rename
          </button>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            aria-label={`Delete ${collection.collection_name}`}
            title="Delete"
            onClick={() => setDeleteConfirm(collection)}
          >
            <TrashIcon size={16} />
          </button>
        </span>
      )
    }
  ];

  const rows = sortRows(collections, sortKeys, { total: totalOf });
  const countText = plural(collections.length, 'collection', 'collections');

  return (
    <div className="collections-page">
      <PageHeader
        title="Collections"
        subtitle="Your items grouped into sets, each totalled at guide prices."
        attribution
        meta={<PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />}
        // Offered once on a screen: with nothing yet the empty state carries
        // it.
        actions={
          collections.length > 0 ? (
            <button type="button" className="ds-btn ds-btn--primary" onClick={openCreate}>
              <PlusIcon size={16} />
              New collection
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

      {/* The strip appears with the list: its shape holds until the prices
          can be counted. */}
      {collections.length > 0 &&
        (pricesLoading ? (
          <SkeletonStats count={3} label="Loading prices" />
        ) : (
          <ul className="stat-strip collections-summary" aria-label="Collections summary">
            <li>
              <Stat
                label="Collections"
                value={formatNumber(collections.length)}
                hint="yours, on this machine"
              />
            </li>
            <li>
              <Stat
                label="Items"
                value={formatNumber(itemRows)}
                hint={`${formatNumber(units)} units in all`}
              />
            </li>
            <li>
              {/* A live region: the total follows the list, and a player
                  using assistive technology should hear it move. */}
              <Stat
                label="Total value"
                value={
                  <span role="status">
                    {pricesError || pageTotal === null ? (
                      <UnknownFigure />
                    ) : (
                      <Money value={pageTotal} emphasis />
                    )}
                  </span>
                }
                hint={totalHint}
              />
            </li>
          </ul>
        ))}

      {/* A failed price request keeps the list and offers one Retry. */}
      {pricesError && <ErrorState message={pricesError} onRetry={retryPrices} />}

      <DataTable
        className="collections-table"
        columns={columns}
        rows={rows}
        rowKey={(collection) => collection.id}
        caption="Collections"
        defaultSort={DEFAULT_SORT}
        onSortChange={setSortKeys}
        arrangement={arrangement}
        onArrangementChange={setView}
        loading={current.status === 'loading'}
        loadingLabel="Loading collections"
        error={
          current.status === 'error' ? <ErrorState message={current.error} onRetry={refresh} /> : null
        }
        empty={
          <EmptyState
            icon={FolderIcon}
            title="No collections yet"
            hint="Group items into a collection — a gear set, a quest kit — and total what it costs in one figure."
            actionLabel="New collection"
            onAction={openCreate}
          />
        }
        summary={collections.length > 0 ? <span aria-live="polite">{countText}</span> : null}
      />

      {creating && (
        <Modal
          title="New collection"
          icon={<FolderIcon size={20} />}
          onClose={() => setCreating(null)}
          busy={creating.saving}
          footer={
            <>
              <button
                type="button"
                className="ds-btn"
                onClick={() => setCreating(null)}
                disabled={creating.saving}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="collection-create-form"
                className="ds-btn ds-btn--primary"
                disabled={creating.saving}
              >
                {creating.saving && <span className="ds-btn-spinner" aria-hidden="true" />}
                {creating.saving ? 'Creating…' : 'Create collection'}
              </button>
            </>
          }
        >
          <form
            id="collection-create-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submitCreate();
            }}
            onKeyDown={(event) => {
              // Enter in the name field creates, through the dialog's one
              // primary action (which lives outside the form).
              if (event.key !== 'Enter' || event.defaultPrevented) return;
              if (event.target.tagName !== 'INPUT') return;
              event.preventDefault();
              submitCreate();
            }}
          >
            <Field
              label="Collection name"
              error={creating.error}
              hint="A name you will recognise: a gear set, a quest kit."
            >
              <TextInput
                autoFocus
                value={creating.name}
                onChange={(event) =>
                  setCreating((prev) =>
                    prev ? { ...prev, name: event.target.value, error: null } : prev
                  )
                }
              />
            </Field>
          </form>
        </Modal>
      )}

      {renaming && (
        <Modal
          title="Rename collection"
          icon={<FolderIcon size={20} />}
          onClose={() => setRenaming(null)}
          busy={renaming.saving}
          footer={
            <>
              <button
                type="button"
                className="ds-btn"
                onClick={() => setRenaming(null)}
                disabled={renaming.saving}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="collection-rename-form"
                className="ds-btn ds-btn--primary"
                disabled={renaming.saving}
              >
                {renaming.saving && <span className="ds-btn-spinner" aria-hidden="true" />}
                {renaming.saving ? 'Renaming…' : 'Rename'}
              </button>
            </>
          }
        >
          <form
            id="collection-rename-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              saveRename();
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.defaultPrevented) return;
              if (event.target.tagName !== 'INPUT') return;
              event.preventDefault();
              saveRename();
            }}
          >
            <Field
              label="Collection name"
              error={renaming.error}
            >
              <TextInput
                autoFocus
                value={renaming.draft}
                onChange={(event) =>
                  setRenaming((prev) =>
                    prev ? { ...prev, draft: event.target.value, error: null } : prev
                  )
                }
              />
            </Field>
          </form>
        </Modal>
      )}

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Delete collection?"
          message={`This permanently deletes ${deleteConfirm.collection_name} and every item in it. This can’t be undone.`}
          confirmLabel="Delete collection"
          busy={deleting}
          onConfirm={handleDelete}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default Collections;
