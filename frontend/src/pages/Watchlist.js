import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getWatchlist, addToWatchlist, updateWatchlistItem, removeFromWatchlist,
  getApiErrorMessage
} from '../api';
import { formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, TextInput } from '../components/FormControls';
import ItemPicker from '../components/ItemPicker';
import Modal from '../components/Modal';
import Note from '../components/Note';
import { PageDataStatus } from '../components/DataStatus';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import Money from '../components/Money';
import PageHeader from '../components/PageHeader';
import UnknownFigure from '../components/UnknownFigure';
import WikiLink from '../components/WikiLink';
import {
  CheckIcon, ChevronDownIcon, ChevronUpIcon, EyeIcon, PlusIcon, SearchIcon, TrashIcon
} from '../components/icons';
import { formatDateWords, fromStoredUtc } from '../dateTime';
import { pricesFetchedAt, watchlistPrice } from '../priceKind';
import { useEditFocus } from '../useEditFocus';
import '../styles/Watchlist.css';

// The Watchlist, in the direction (docs/design/direction.md, section 6.18):
// the items the player tracks, in the order they chose, with a note each and
// the price right now. The shared page header offers Add item, which opens
// the shared ItemPicker in the shared dialog; the list is the shared DataTable
// in the layout's own arrangement, and its order is the player's, so the
// table does not sort. A row's order buttons swap it with its neighbour, its
// note is edited in place, and its removal asks first. The item's name opens
// the item's own page and the glyph beside it the wiki page. Every price
// says its kind and its age; an unknown one is the em dash, never 0.

// An answer belongs to one attempt: kept but never shown once a newer request
// exists, so a retry reads as loading until its own answer lands.
const NO_LIST = Object.freeze({ attempt: null, status: 'loading', items: [], error: null });

// The item page a watched item's name opens (the address names the item).
const itemPage = (id) => `/search?item=${id}`;

// The add dialog's answers: what the API said, and where it is said.
const DUPLICATE = 'duplicate';
const NOT_FOUND = 'not-found';
const FAILED = 'failed';

function Watchlist() {
  const rootRef = useRef(null);

  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this
  // visit.
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);
  const isCards = arrangement === 'cards';

  // The list, read once on mount and again after every change.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  useEffect(() => {
    let cancelled = false;
    getWatchlist().then(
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
          error: getApiErrorMessage(err, 'Failed to load watchlist')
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

  // ---- Add: the shared picker in the shared dialog ----

  // null = closed; otherwise whether a pick is out and what the API answered.
  const [adding, setAdding] = useState(null);

  const openAdd = () => {
    setNotice(null);
    setAdding({ busy: false, message: null });
  };

  const watch = async (picked) => {
    setAdding((prev) => (prev ? { ...prev, busy: true, message: null } : prev));
    try {
      await addToWatchlist({ api_item_id: picked.id });
      setAdding(null);
      setNotice({ type: 'success', text: `Added ${picked.name} to your watchlist.` });
      refresh();
    } catch (err) {
      console.error('Add error:', err);
      const code = err?.response?.status;
      if (code === 409) {
        // Already watched: a fact, said quietly, and the search stays open.
        setAdding((prev) =>
          prev
            ? {
                ...prev,
                busy: false,
                message: { kind: DUPLICATE, text: `${picked.name} is already on your watchlist.` }
              }
            : prev
        );
      } else if (code === 404) {
        // An item the catalogue does not know: the API's own answer.
        setAdding((prev) =>
          prev
            ? { ...prev, busy: false, message: { kind: NOT_FOUND, text: getApiErrorMessage(err, 'Item not found') } }
            : prev
        );
      } else {
        setAdding((prev) =>
          prev
            ? {
                ...prev,
                busy: false,
                message: {
                  kind: FAILED,
                  text: getApiErrorMessage(err, 'Could not add the item'),
                  retry: () => watch(picked)
                }
              }
            : prev
        );
      }
    }
  };

  // ---- Note, edited in place ----

  // null = closed; otherwise the row's id, the draft and whatever went wrong.
  const [editing, setEditing] = useState(null);
  // When the edit ends the row's Edit note button takes the focus back.
  useEditFocus(editing ? editing.id : null, rootRef);

  const startEdit = (item) => {
    setNotice(null);
    setEditing({ id: item.id, name: item.item_name, note: item.note || '', error: null, saving: false });
  };

  const saveNote = async () => {
    if (!editing || editing.saving) return;
    const note = editing.note.trim();
    const stored = items.find((item) => item.id === editing.id);
    // A note that did not change is not sent.
    if (stored && note === (stored.note || '').trim()) {
      setEditing(null);
      return;
    }
    try {
      setEditing((prev) => (prev ? { ...prev, saving: true } : prev));
      await updateWatchlistItem(editing.id, { note: note || null });
      setEditing(null);
      setNotice({ type: 'success', text: `Note saved for ${editing.name}.` });
      refresh();
    } catch (err) {
      console.error('Note error:', err);
      setEditing((prev) =>
        prev ? { ...prev, saving: false, error: getApiErrorMessage(err, 'Could not save the note') } : prev
      );
    }
  };

  const noteKeys = (event) => {
    if (event.key === 'Enter') {
      // Enter saves; Escape leaves the note as it was.
      event.preventDefault();
      if (!editing?.saving) saveNote();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (!editing?.saving) setEditing(null);
    }
  };

  // ---- Order: a row swaps with its neighbour ----

  // The id of the row being moved, or null.
  const [moving, setMoving] = useState(null);
  const [moveError, setMoveError] = useState(null);

  const move = async (item, direction) => {
    if (moving !== null) return;
    const index = items.findIndex((row) => row.id === item.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= items.length) return;
    const order = [...items];
    [order[index], order[target]] = [order[target], order[index]];
    // Positions are the list's own numbers, 1 to n in the order on screen;
    // only the rows whose number changed are written. The route's index on
    // position is not unique, so no step can fail on a clash, and a list left
    // half-moved by a failure is numbered whole again by the next move.
    const changes = order
      .map((row, position) => ({ id: row.id, position: position + 1, was: row.position }))
      .filter((change) => change.position !== change.was);
    setNotice(null);
    setMoveError(null);
    setMoving(item.id);
    try {
      for (const change of changes) {
        await updateWatchlistItem(change.id, { position: change.position });
      }
      setNotice({ type: 'success', text: `${item.item_name} moved ${direction < 0 ? 'up' : 'down'}.` });
    } catch (err) {
      console.error('Move error:', err);
      setMoveError({
        message: getApiErrorMessage(err, `Could not move ${item.item_name}`),
        retry: () => move(item, direction)
      });
    } finally {
      setMoving(null);
      // The list is read again either way, so the screen never disagrees with
      // what was stored.
      refresh();
    }
  };

  // ---- Remove ----

  const [removeConfirm, setRemoveConfirm] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState(null);

  const handleRemove = async () => {
    if (!removeConfirm) return;
    try {
      setRemoving(true);
      await removeFromWatchlist(removeConfirm.id);
      setRemoveConfirm(null);
      setNotice({ type: 'success', text: `Removed ${removeConfirm.item_name} from your watchlist.` });
      refresh();
    } catch (err) {
      console.error('Remove error:', err);
      setRemoveConfirm(null);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to remove the item') });
    } finally {
      setRemoving(false);
    }
  };

  // ---- The table ----

  const isEditing = (item) => editing !== null && editing.id === item.id;
  const indexOf = new Map(items.map((item, index) => [item.id, index]));
  const busyRow = moving !== null;

  // The order controls and the row's number, at the row's leading edge: a
  // column of the table, and part of a card's head.
  const orderControls = (item) => {
    const index = indexOf.get(item.id) ?? 0;
    return (
      <span className="watchlist-order">
        <button
          type="button"
          className="ds-btn ds-btn--sm"
          aria-label={`Move ${item.item_name} up`}
          title="Move up"
          disabled={busyRow || index === 0}
          onClick={() => move(item, -1)}
        >
          <ChevronUpIcon size={16} />
        </button>
        <button
          type="button"
          className="ds-btn ds-btn--sm"
          aria-label={`Move ${item.item_name} down`}
          title="Move down"
          disabled={busyRow || index === items.length - 1}
          onClick={() => move(item, 1)}
        >
          <ChevronDownIcon size={16} />
        </button>
        <span className="watchlist-ordinal" aria-hidden="true">
          {formatNumber(index + 1)}
        </span>
      </span>
    );
  };

  // The unit is in the price header, so the cell carries the bare figure in
  // full. Each price says its kind and age in the working line's grammar. In
  // a card the price leads, the note and the rest follow as a receipt, and
  // the row's buttons close it.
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
      // A card's head reads in two lines (Watchlist.css): the order controls
      // with the wiki glyph at the far end, then the item across the card.
      render: (item) => (
        <>
          {isCards && orderControls(item)}
          <span className="watchlist-item">
            <ItemIcon src={itemIconUrl(item.item_name)} name={item.item_name} className="item-icon" />
            {/* The name opens the item's own page; the wiki page is the glyph
                beside it, through the shared guard. */}
            <Link className="watchlist-item-name" to={itemPage(item.api_item_id)}>
              {item.item_name}
            </Link>
          </span>
          <WikiLink
            href={item.wiki_url}
            label=""
            className="rs-icon-link"
            aria-label={`${item.item_name} on the RuneScape Wiki`}
            title="View on the wiki"
          />
        </>
      )
    },
    {
      key: 'note',
      label: 'Note',
      card: 'line',
      className: () => 'watchlist-note',
      render: (item) =>
        isEditing(item) ? (
          <Field label="Note" error={editing.error} className="watchlist-note-field">
            <TextInput
              autoFocus
              size="sm"
              value={editing.note}
              placeholder="What are you watching for?"
              onChange={(event) =>
                setEditing((prev) => (prev ? { ...prev, note: event.target.value, error: null } : prev))
              }
              onKeyDown={noteKeys}
            />
          </Field>
        ) : item.note ? (
          item.note
        ) : (
          <span className="rs-none">No note</span>
        )
    },
    {
      key: 'price',
      label: 'Price (gp)',
      numeric: true,
      card: 'emphasis',
      render: (item) => <Money value={watchlistPrice(item.price).value} showUnit={false} />
    },
    {
      // The label keeps to one line in a card's receipt (the spaces do not
      // break), where the figure beside it is long.
      key: 'kind',
      label: 'Kind\u00A0·\u00A0age',
      card: 'line',
      render: (item) => {
        const price = watchlistPrice(item.price);
        return price.value === null ? (
          <span className="rs-figure--unknown">{price.kindAndAge}</span>
        ) : (
          price.kindAndAge
        );
      }
    },
    {
      key: 'added',
      label: 'Added',
      card: 'line',
      render: (item) => {
        const day = formatDateWords(fromStoredUtc(item.created_at));
        return day === null ? <UnknownFigure /> : day;
      }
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
              onClick={saveNote}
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
              aria-label={
                item.note ? `Edit note for ${item.item_name}` : `Add note for ${item.item_name}`
              }
              onClick={() => startEdit(item)}
            >
              {item.note ? 'Edit note' : 'Add note'}
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              aria-label={`Remove ${item.item_name} from the watchlist`}
              title="Remove"
              onClick={() => setRemoveConfirm(item)}
            >
              <TrashIcon size={16} />
            </button>
          </span>
        )
    }
  ];

  const countText = `${formatNumber(items.length)} ${items.length === 1 ? 'item' : 'items'}`;

  // The chip ages the figures by the oldest price on the page.
  const fetchedAt = pricesFetchedAt(items.map((item) => item.price));

  return (
    <div className="watchlist-page" ref={rootRef}>
      <PageHeader
        title="Watchlist"
        subtitle="The items you are tracking, in your order, each with a note and its price right now."
        attribution
        meta={<PageDataStatus updatedAt={fetchedAt} label="Guide prices" />}
        // Offered once on a screen: with nothing watched yet the empty state
        // carries Add item.
        actions={
          items.length > 0 ? (
            <button type="button" className="ds-btn ds-btn--primary" onClick={openAdd}>
              <PlusIcon size={16} />
              Add item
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

      {moveError && <ErrorState message={moveError.message} onRetry={moveError.retry} />}

      <DataTable
        className="watchlist-table"
        columns={columns}
        rows={items}
        rowKey={(item) => item.id}
        caption="Watchlist"
        sortable={false}
        arrangement={arrangement}
        onArrangementChange={setView}
        loading={current.status === 'loading'}
        loadingLabel="Loading your watchlist"
        error={current.status === 'error' ? <ErrorState message={current.error} onRetry={refresh} /> : null}
        empty={
          <EmptyState
            icon={EyeIcon}
            title="Nothing watched yet"
            hint="Add an item to follow its price here, in the order you choose, with a note of your own."
            actionLabel="Add item"
            onAction={openAdd}
          />
        }
        summary={items.length > 0 ? <span aria-live="polite">{countText}</span> : null}
      />

      {adding && (
        <Modal
          size="lg"
          title="Add to watchlist"
          icon={<EyeIcon size={20} />}
          onClose={() => setAdding(null)}
          busy={adding.busy}
        >
          {adding.message?.kind === DUPLICATE && (
            <Note role="status" icon={<CheckIcon size={16} />}>
              {adding.message.text}
            </Note>
          )}
          {adding.message?.kind === NOT_FOUND && (
            <p className="error-message watchlist-add-error" role="alert">
              {adding.message.text}
            </p>
          )}
          {adding.message?.kind === FAILED && (
            <ErrorState message={adding.message.text} onRetry={adding.message.retry} />
          )}
          <ItemPicker
            onPick={watch}
            onClose={() => setAdding(null)}
            pickLabel="Watch this item"
            intro={
              <EmptyState
                icon={SearchIcon}
                title="Search for an item to watch"
                hint="Type part of an item's name, then press Enter or Search, and pick it from the answers."
              />
            }
          />
        </Modal>
      )}

      {removeConfirm !== null && (
        <ConfirmModal
          title="Remove from watchlist?"
          message={`${removeConfirm.item_name} and its note leave your watchlist. You can add it again any time.`}
          confirmLabel="Remove"
          busy={removing}
          onConfirm={handleRemove}
          onCancel={() => setRemoveConfirm(null)}
        />
      )}
    </div>
  );
}

export default Watchlist;
