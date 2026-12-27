import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getSavedItems, getSavedGroups, updateSavedItem, deleteSavedItem,
  getApiErrorMessage
} from '../api';
import { formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Chip } from '../components/Chip';
import { Field, Fieldset, TextInput } from '../components/FormControls';
import { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import Money from '../components/Money';
import PageHeader from '../components/PageHeader';
import Panel from '../components/Panel';
import PendingFigure from '../components/PendingFigure';
import SkeletonStats from '../components/SkeletonStats';
import Stat from '../components/Stat';
import UnknownFigure from '../components/UnknownFigure';
import { StarIcon, TrashIcon } from '../components/icons';
import { cataloguePrice } from '../priceKind';
import { sortRows } from '../sortRows';
import { useCataloguePrices } from '../useCataloguePrices';
import { useEditFocus } from '../useEditFocus';
import '../styles/SavedItems.css';

// Saved Items, in the direction (docs/design/direction.md, section 6.19): the
// shared page header; a strip of three Stats (how many items, how many of
// them have a price, and the guide price total of the rows the group filter
// shows); the group filter as a row of chips on the shared toolbar; and the
// list as the shared DataTable in the layout's own arrangement. The item's
// name is its wiki link, as before; the row's Edit changes its quantity and
// group in place, and its delete asks first. An unknown figure is the em dash
// or its shape while it loads — never 0.

// The route's order: by group (ungrouped last), then newest first. A sort by
// the group column is that order (a missing figure stays last), and rows that
// compare equal keep it.
const DEFAULT_SORT = [{ name: 'group_name', direction: 'asc' }];

// An answer belongs to one attempt: kept but never shown once a newer request
// exists, so a retry reads as loading until its own answer lands.
const NO_LIST = Object.freeze({
  attempt: null,
  status: 'loading',
  items: [],
  groups: [],
  error: null
});

const ALL = 'all';
const UNGROUPED = 'ungrouped';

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

function SavedItems() {
  const navigate = useNavigate();
  const rootRef = useRef(null);

  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this
  // visit.
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The shell's data status: the page's own chip ages its guide prices
  // against it.
  const { status } = useMarketStatus();

  // The list, read once on mount and again after every change.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  useEffect(() => {
    let cancelled = false;
    Promise.all([getSavedItems(), getSavedGroups()]).then(
      ([itemsRes, groupsRes]) => {
        if (cancelled) return;
        setList({
          attempt,
          status: 'ready',
          items: itemsRes.data.items || [],
          groups: groupsRes.data.groups || [],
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
          error: getApiErrorMessage(err, 'Failed to load saved items')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  // The answer on screen is the one to the latest request. While a re-read
  // is out the last answer stays, so the rows never flash to a skeleton after
  // a change; the first read, and a retry after a failure, read as loading.
  const current =
    list.attempt === attempt
      ? list
      : list.status === 'ready'
        ? { ...list, attempt, refreshing: true }
        : NO_LIST;
  const items = current.status === 'ready' ? current.items : [];
  const groups = current.status === 'ready' ? current.groups : [];

  // Prices are a second request, so the list paints at once with a
  // placeholder per figure instead of waiting for the catalogue. One id per
  // distinct item, however many saved rows share it.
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
  // A row's line total is price × quantity; null when its price is unknown,
  // so an unknown id can never quietly count as zero.
  const lineTotal = (item) => {
    const price = priceOf(item);
    return price === null ? null : price * item.quantity;
  };

  // The group filter. A group that is no longer there (its last row was
  // deleted or moved) falls back to every group.
  const [chosenGroup, setGroup] = useState(ALL);
  const group =
    chosenGroup !== ALL && chosenGroup !== UNGROUPED && !groups.includes(chosenGroup)
      ? ALL
      : chosenGroup;
  const filteredItems =
    group === ALL
      ? items
      : group === UNGROUPED
        ? items.filter((item) => !item.group_name)
        : items.filter((item) => item.group_name === group);
  const ungroupedCount = items.filter((item) => !item.group_name).length;
  const countIn = (name) => items.filter((item) => item.group_name === name).length;

  // Sorting is the table's own, in memory: a click on a header, the chips
  // above it, Reset. The outcome of a change is said once, under the header.
  const [sortKeys, setSortKeys] = useState(DEFAULT_SORT);
  const [notice, setNotice] = useState(null);
  const rows = sortRows(filteredItems, sortKeys, {
    price: priceOf,
    line_total: lineTotal
  });

  // The summary follows the filter and reuses the loaded prices. The header
  // total follows the group filter: only priced rows count toward it.
  const figures = filteredItems.map((item) => cataloguePrice(prices[String(item.api_item_id)]));
  const pricedCount = figures.filter((figure) => figure.value !== null).length;
  const unpricedCount = filteredItems.length - pricedCount;
  const pricesSettled = !pricesLoading && pricesError == null;
  const total =
    pricesSettled && pricedCount > 0
      ? filteredItems.reduce((sum, item) => sum + (lineTotal(item) ?? 0), 0)
      : null;

  const scopeHint =
    group === ALL ? 'in every group' : group === UNGROUPED ? 'ungrouped' : `in ${group}`;
  const pricedHint = !pricesSettled
    ? null
    : unpricedCount === 0
      ? 'at guide prices'
      : unpricedCount === 1
        ? '1 item has no price'
        : `${formatNumber(unpricedCount)} items have no price`;
  const totalHint = !pricesSettled
    ? null
    : unpricedCount === 0
      ? 'every item counted'
      : 'the priced items only';

  const countText =
    group === ALL
      ? plural(items.length, 'item', 'items')
      : `${formatNumber(filteredItems.length)} of ${plural(items.length, 'item', 'items')}`;

  // ---- Edit in place: the row's quantity and group ----

  // null = closed; otherwise the row's id, the draft and whatever went wrong.
  const [editing, setEditing] = useState(null);
  const groupSuggestionsId = useId();
  // When the edit ends the row's Edit button takes the focus back.
  useEditFocus(editing ? editing.id : null, rootRef);

  const startEdit = (item) => {
    setNotice(null);
    setEditing({
      id: item.id,
      name: item.item_name,
      quantity: String(item.quantity),
      groupName: item.group_name || '',
      error: null,
      saveError: null,
      saving: false
    });
  };

  const setEditField = (field, value) => {
    setEditing((prev) =>
      prev ? { ...prev, [field]: value, [field === 'quantity' ? 'error' : 'saveError']: null } : prev
    );
  };

  const cancelEdit = () => setEditing(null);

  const saveEdit = async () => {
    if (!editing || editing.saving) return;
    const quantity = readQuantity(editing.quantity);
    if (quantity === null) {
      setEditing((prev) => (prev ? { ...prev, error: 'Enter a quantity of 1 or more' } : prev));
      return;
    }
    const groupName = editing.groupName.trim();
    try {
      setEditing((prev) => (prev ? { ...prev, saving: true } : prev));
      await updateSavedItem(editing.id, { quantity, group_name: groupName || null });
      setEditing(null);
      setNotice({ type: 'success', text: `Saved changes to ${editing.name}.` });
      refresh();
    } catch (err) {
      console.error('Update error:', err);
      setEditing((prev) =>
        prev
          ? { ...prev, saving: false, saveError: getApiErrorMessage(err, 'Could not save the item') }
          : prev
      );
    }
  };

  // ---- Delete and export ----

  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    try {
      setDeleting(true);
      await deleteSavedItem(deleteConfirm.id);
      setDeleteConfirm(null);
      setNotice({ type: 'success', text: `Deleted ${deleteConfirm.item_name}.` });
      refresh();
    } catch (err) {
      console.error('Delete error:', err);
      setDeleteConfirm(null);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to delete item') });
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = () => {
    const dataStr = JSON.stringify(items, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'saved_items.json';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // ---- The table ----

  const isEditing = (item) => editing !== null && editing.id === item.id;
  const editKeys = (event) => {
    if (event.key === 'Enter') {
      // Enter in either field saves; Escape leaves the row as it was.
      event.preventDefault();
      if (!editing?.saving) saveEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (!editing?.saving) cancelEdit();
    }
  };

  // The unit is in each gp header, so the cells carry the bare figure in
  // full: a player checks an exact price in their own ledger. Each price says
  // its kind; an unknown one is the em dash in the muted ink with the reason
  // beside it. In a card the line total leads and the rest follow.
  const columns = [
    {
      key: 'item_name',
      label: 'Item',
      sortable: true,
      card: 'title',
      // The item's name is its wiki link, as before; the row's own actions
      // are the buttons in the last column.
      render: (item) => (
        <>
          <ItemIcon src={itemIconUrl(item.item_name)} name={item.item_name} className="item-icon" />
          <ItemName className="item-name" name={item.item_name} wikiUrl={item.wiki_url} />
        </>
      )
    },
    {
      key: 'quantity',
      label: 'Qty',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) =>
        isEditing(item) ? (
          <Field
            label="Quantity"
            error={editing.error}
            className="saved-edit-field saved-edit-quantity"
          >
            <TextInput
              autoFocus
              size="sm"
              inputMode="numeric"
              value={editing.quantity}
              onChange={(event) => setEditField('quantity', event.target.value)}
              onKeyDown={editKeys}
            />
          </Field>
        ) : (
          formatNumber(item.quantity)
        )
    },
    {
      key: 'group_name',
      label: 'Group',
      sortable: true,
      card: 'line',
      className: () => 'saved-group',
      render: (item) =>
        isEditing(item) ? (
          <Field
            label="Group"
            error={editing.saveError}
            hint="Leave empty for no group"
            className="saved-edit-field"
          >
            <TextInput
              size="sm"
              value={editing.groupName}
              list={groupSuggestionsId}
              placeholder="New or existing group"
              onChange={(event) => setEditField('groupName', event.target.value)}
              onKeyDown={editKeys}
            />
          </Field>
        ) : (
          item.group_name || <span className="rs-none">None</span>
        )
    },
    {
      key: 'price',
      label: 'Guide price (gp)',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (item) =>
        pricesLoading ? (
          <PendingFigure />
        ) : (
          <Money value={priceOf(item)} showUnit={false} />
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
        const figure = cataloguePrice(prices[String(item.api_item_id)]);
        return figure.value === null ? (
          <span className="rs-figure--unknown">{figure.kind}</span>
        ) : (
          figure.kind
        );
      }
    },
    {
      key: 'line_total',
      label: 'Line total (gp)',
      numeric: true,
      sortable: true,
      card: 'emphasis',
      render: (item) =>
        pricesLoading ? (
          <PendingFigure />
        ) : (
          <Money value={lineTotal(item)} showUnit={false} />
        )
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
              onClick={saveEdit}
              disabled={editing.saving}
            >
              {editing.saving && <span className="ds-btn-spinner" aria-hidden="true" />}
              {editing.saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              onClick={cancelEdit}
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
              aria-label={`Edit ${item.item_name}`}
              title="Edit quantity and group"
              onClick={() => startEdit(item)}
            >
              Edit
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              aria-label={`Delete ${item.item_name}`}
              title="Delete"
              onClick={() => setDeleteConfirm(item)}
            >
              <TrashIcon size={16} />
            </button>
          </span>
        )
    }
  ];

  return (
    <div className="saved-page" ref={rootRef}>
      <PageHeader
        title="Saved Items"
        subtitle="What the items you saved are worth, side by side, at guide prices."
        attribution
        meta={<PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />}
        actions={
          items.length > 0 ? (
            <button type="button" className="ds-btn" onClick={handleExport}>
              Export items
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

      {/* The strip appears with the list and stays while prices are read
          again: its shape holds until the prices can be counted. */}
      {items.length > 0 &&
        (pricesLoading ? (
          <SkeletonStats count={3} label="Loading prices" />
        ) : (
          <ul className="stat-strip saved-summary" aria-label="Saved items summary">
            <li>
              <Stat label="Items" value={formatNumber(filteredItems.length)} hint={scopeHint} />
            </li>
            <li>
              <Stat
                label="Priced"
                value={pricesError ? <UnknownFigure /> : formatNumber(pricedCount)}
                hint={pricesError ? 'prices unavailable' : pricedHint}
              />
            </li>
            <li>
              {/* A live region: the total follows the group filter, and a
                  player using assistive technology should hear it move. */}
              <Stat
                label="Guide price total"
                value={
                  <span role="status">
                    {total === null ? <UnknownFigure /> : <Money value={total} emphasis />}
                  </span>
                }
                hint={totalHint}
              />
            </li>
          </ul>
        ))}

      {/* A failed price request keeps the list and offers one Retry. */}
      {pricesError && <ErrorState message={pricesError} onRetry={retryPrices} />}

      {items.length > 0 && (
        <Panel label="Filters" className="saved-filters">
          <div className="ds-toolbar">
            <Fieldset inline label="Filter by group">
              <Chip pressed={group === ALL} meta={formatNumber(items.length)} onClick={() => setGroup(ALL)}>
                All
              </Chip>
              {ungroupedCount > 0 && (
                <Chip
                  pressed={group === UNGROUPED}
                  meta={formatNumber(ungroupedCount)}
                  onClick={() => setGroup(UNGROUPED)}
                >
                  Ungrouped
                </Chip>
              )}
              {groups.map((name) => (
                <Chip
                  key={name}
                  pressed={group === name}
                  meta={formatNumber(countIn(name))}
                  onClick={() => setGroup(name)}
                >
                  {name}
                </Chip>
              ))}
            </Fieldset>
          </div>
        </Panel>
      )}

      <DataTable
        className="saved-table"
        columns={columns}
        rows={rows}
        rowKey={(item) => item.id}
        caption="Saved items"
        defaultSort={DEFAULT_SORT}
        onSortChange={setSortKeys}
        arrangement={arrangement}
        onArrangementChange={setView}
        loading={current.status === 'loading'}
        loadingLabel="Loading saved items"
        error={
          current.status === 'error' ? <ErrorState message={current.error} onRetry={refresh} /> : null
        }
        empty={
          <EmptyState
            icon={StarIcon}
            title="No saved items yet"
            hint="Search the Grand Exchange and save items to price them side by side."
            actionLabel="Search items"
            onAction={() => navigate('/search')}
          />
        }
        summary={items.length > 0 ? <span aria-live="polite">{countText}</span> : null}
      />

      {/* The group field's suggestions: the groups the saved items already
          use. */}
      <datalist id={groupSuggestionsId}>
        {groups.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Delete saved item?"
          message={`This removes ${deleteConfirm.item_name} from your saved list. The Grand Exchange listing is not affected.`}
          confirmLabel="Delete item"
          busy={deleting}
          onConfirm={handleDelete}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default SavedItems;
