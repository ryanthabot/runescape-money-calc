import { useRef, useState } from 'react';
import { searchItems, getApiErrorMessage } from '../api';
import DataTable from './DataTable';
import EmptyState from './EmptyState';
import ErrorState from './ErrorState';
import ItemIcon from './ItemIcon';
import ItemName from './ItemName';
import { Field, TextInput } from './FormControls';
import { SearchIcon, SearchXIcon } from './icons';
import { sortRows } from '../sortRows';
import '../styles/ItemPicker.css';

const NAME_SORT = [{ name: 'name', direction: 'asc' }];

const NO_REQUEST = Object.freeze({ term: '', status: 'idle', items: [], error: null });

// An item picker: a search field and the catalogue's answers as the shared
// DataTable. A row, or its pick button, picks the item (`onPick`). `columns`
// are the figures a picker shows beside the item (each may carry `value(row)`,
// what it sorts by); `selectedId` marks the row already chosen. With `onClose`
// the picker also offers Cancel, for one that opens inside something else (the
// method editor). `intro` replaces the empty state shown before any search.
//
// Enter in the field searches and never submits a form around the picker: the
// field belongs to no form of its own and the Search button is a plain button.
//
// `request` makes the picker controlled: the owner keeps the request state —
// so it survives the picker unmounting, as the market home's does while an
// item page is open — and hears every change through `onRequestChange`. The
// field opens on the request's term.
//
// `arrangement` and `onArrangementChange` reach the table (the layout's own
// arrangement and the Table | Cards switch); without them the picker is a
// table, as a picker in a dialog is.
function ItemPicker({
  onPick,
  onClose,
  columns = [],
  selectedId,
  pickLabel = 'Pick this item',
  label = 'Search items',
  placeholder = 'Search for an item…',
  intro,
  busyLabel = 'Searching items',
  request: controlledRequest = null,
  onRequestChange,
  className = '',
  arrangement,
  onArrangementChange,
}) {
  const [query, setQuery] = useState(() => (controlledRequest && controlledRequest.term) || '');
  const [ownRequest, setOwnRequest] = useState(NO_REQUEST);
  const request = controlledRequest ?? ownRequest;
  const setRequest = onRequestChange ?? setOwnRequest;
  const [sortKeys, setSortKeys] = useState(NAME_SORT);
  const sequence = useRef(0);

  const search = (term) => {
    const trimmed = term.trim();
    if (!trimmed) return;
    // Whatever was in flight no longer matches the field.
    const seq = ++sequence.current;
    setRequest({ term: trimmed, status: 'loading', items: [], error: null });
    searchItems(trimmed).then(
      (response) => {
        if (seq !== sequence.current) return;
        setRequest({ term: trimmed, status: 'ready', items: response.data.items || [], error: null });
      },
      (err) => {
        if (seq !== sequence.current) return;
        console.error('Item search error:', err);
        setRequest({
          term: trimmed,
          status: 'error',
          items: [],
          error: getApiErrorMessage(err, 'Item search failed'),
        });
      }
    );
  };

  const searching = request.status === 'loading';
  let empty = intro || (
    <EmptyState
      icon={SearchIcon}
      title="Search for an item"
      hint="Type part of an item's name, then press Enter or Search."
    />
  );
  if (request.status === 'ready') {
    empty = (
      <EmptyState
        icon={SearchXIcon}
        title={`No items found for “${request.term}”`}
        hint="Check the spelling or try a broader term."
      />
    );
  }

  const tableColumns = [
    {
      key: 'name',
      label: 'Item',
      sortable: true,
      card: 'title',
      render: (item) => (
        <>
          <ItemIcon src={item.icon} name={item.name} className="item-icon" />
          <ItemName name={item.name} wikiUrl={item.wiki_url} />
        </>
      ),
    },
    ...columns,
  ];
  const getters = Object.fromEntries(
    columns.filter((column) => typeof column.value === 'function').map((column) => [column.key, column.value])
  );
  const rows = sortRows(request.items, sortKeys, getters);

  return (
    <div className={`item-picker ${className}`.trim()}>
      {/* The search landmark is not named after the field inside it: the
          field's own label is the one name a player (and a query) reaches. */}
      <div role="search">
        <Field
          label={label}
          action={
            <>
              <button
                type="button"
                className="ds-btn"
                disabled={searching || !query.trim()}
                onClick={() => search(query)}
              >
                {searching ? 'Searching…' : 'Search'}
              </button>
              {onClose && (
                <button type="button" className="ds-btn" onClick={onClose}>
                  Cancel
                </button>
              )}
            </>
          }
        >
          <TextInput
            icon={<SearchIcon size={16} />}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                search(query);
              }
            }}
            placeholder={placeholder}
          />
        </Field>
      </div>
      <DataTable
        columns={tableColumns}
        rows={rows}
        rowKey={(item) => item.id}
        caption="Search results"
        defaultSort={NAME_SORT}
        onSortChange={setSortKeys}
        loading={searching}
        loadingLabel={busyLabel}
        error={
          request.status === 'error' ? (
            <ErrorState message={request.error} onRetry={() => search(request.term)} />
          ) : null
        }
        empty={empty}
        onRowClick={onPick}
        selectedKey={selectedId}
        rowActionLabel={pickLabel}
        rowActionHeader="Pick"
        arrangement={arrangement}
        onArrangementChange={onArrangementChange}
      />
    </div>
  );
}

export default ItemPicker;
