import { useEffect, useRef } from 'react';
import EmptyState from './EmptyState';
import SkeletonList from './SkeletonList';
import { useMultiSort, SortableTh, SortChips, sortKeysToString } from './useMultiSort';
import '../styles/DataTable.css';

// The shared data table (Goal 4): one column list renders either a dense
// table or a card grid, and both share the multi-key sort of useMultiSort
// (header buttons in the table, a toolbar in the cards).
//
// The table never sorts `rows` itself: some pages sort on the server and some
// in memory, so the owner keeps that decision and hears about every change
// through onSortChange(sortKeys, sortKeysToString(sortKeys)).
//
// columns: [{ key, label, numeric, sortable, render(row),
//             card: 'title' | 'emphasis' | 'line' | 'none', className(row) }]
// `card` puts a column in the card arrangement: one title heading, one
// emphasis figure, any number of label/value lines, and 'none' keeps a
// column in the table only.
//
// - arrangement: 'table' (default) or 'cards'
// - defaultSort: module-level [{ name, direction }] for useMultiSort
// - onRowClick(row), selectedKey: the open row, marked aria-current="true"
// - loading, empty: the skeleton state and the node shown when there are no rows
// - onEndReached, loadingMore: with a handler the component owns the scroll
//   container and the sentinel that calls it

const FALLBACK_SORT = [{ name: 'name', direction: 'asc' }];
const SORT_HINT = 'Click a column to sort — click several to combine';

function LoadingMore() {
  return (
    <div className="data-table-loading-more" role="status">
      <span className="loading-spinner" aria-hidden="true" />
      <span>Loading more…</span>
    </div>
  );
}

// The cards' sort controls: the same buttons as the table's header cells, so
// a key can be added, flipped and removed identically in both arrangements.
function SortToolbar({ columns, sort }) {
  const sortableColumns = columns.filter((column) => column.sortable);
  if (sortableColumns.length === 0) return null;
  return (
    <div className="data-table-sort-toolbar" role="group" aria-label="Sort columns">
      {sortableColumns.map((column) => {
        const isSorted = sort.sortKeys.some((entry) => entry.name === column.key);
        return (
          <button
            key={column.key}
            type="button"
            className={`data-table-sort-button${isSorted ? ' is-sorted' : ''}`}
            onClick={() => sort.handleHeaderClick(column.key)}
            title={
              isSorted ? 'Click to change direction, again to remove' : `Add ${column.label} to the sort`
            }
          >
            {column.label}
            {sort.sortIndicator(column.key)}
          </button>
        );
      })}
    </div>
  );
}

function DataTable({
  columns = [],
  rows = [],
  rowKey = (row) => row.id,
  caption,
  arrangement = 'table',
  defaultSort = FALLBACK_SORT,
  onSortChange,
  onRowClick,
  selectedKey,
  loading = false,
  empty = <EmptyState title="Nothing to show" hint="There are no rows yet." />,
  onEndReached,
  loadingMore = false,
  className = '',
}) {
  const isCards = arrangement === 'cards';
  const initialSort = Array.isArray(defaultSort) && defaultSort.length > 0 ? defaultSort : FALLBACK_SORT;
  const sort = useMultiSort(initialSort);

  // Report real sort changes (never the mount) with the stack and its
  // serialized form, so the owner can sort on the server or in memory.
  const lastSortRef = useRef(null);
  useEffect(() => {
    const serialized = sortKeysToString(sort.sortKeys);
    if (lastSortRef.current === null) {
      lastSortRef.current = serialized;
      return;
    }
    if (serialized === lastSortRef.current) return;
    lastSortRef.current = serialized;
    onSortChange?.(sort.sortKeys, serialized);
  }, [sort.sortKeys, onSortChange]);

  // Infinite scroll: observe a 1px sentinel inside the component's own
  // scroll container, so the owner only appends rows. The sentinel renders
  // with the rows (never during loading or empty), so the observer is created
  // and destroyed with the node: a skeleton-first load and a refresh both
  // re-attach it to the current sentinel instead of a detached one.
  const scrollRef = useRef(null);
  const sentinelRef = useRef(null);
  const hasOnEndReached = typeof onEndReached === 'function';
  const sentinelPresent = hasOnEndReached && !loading && rows.length > 0;
  const onEndReachedRef = useRef(onEndReached);
  useEffect(() => {
    onEndReachedRef.current = onEndReached;
  }, [onEndReached]);
  useEffect(() => {
    if (!sentinelPresent) return undefined;
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onEndReachedRef.current?.();
      },
      { root: scrollRef.current, rootMargin: '200px 0px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinelPresent, arrangement]);

  const isOpen = (row) =>
    selectedKey !== undefined && selectedKey !== null && rowKey(row) === selectedKey;

  const cellClasses = (column, row) =>
    [column.numeric ? 'data-table-num' : null, column.className ? column.className(row) : null]
      .filter(Boolean)
      .join(' ') || undefined;

  const renderCell = (column, row) => (column.render ? column.render(row) : row[column.key]);

  const titleColumn = columns.find((column) => column.card === 'title');
  const emphasisColumn = columns.find((column) => column.card === 'emphasis');
  const lineColumns = columns.filter((column) => column.card === 'line');

  const captionNode = (
    <caption className={`data-table-caption${caption ? '' : ' data-table-caption--hidden'}`}>
      {caption || 'Data table'}
    </caption>
  );

  const table = (
    <div className="data-table-scroll" ref={scrollRef}>
      <table className="data-table-table">
        {captionNode}
        <thead>
          <tr>
            {columns.map((column) =>
              column.sortable ? (
                <SortableTh
                  key={column.key}
                  columnKey={column.key}
                  label={column.label}
                  sort={sort}
                  className={column.numeric ? 'data-table-num' : 'data-table-text'}
                />
              ) : (
                <th
                  key={column.key}
                  scope="col"
                  className={column.numeric ? 'data-table-num' : 'data-table-text'}
                >
                  {column.label}
                </th>
              )
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const key = rowKey(row);
            const open = isOpen(row);
            return (
              <tr
                key={key ?? index}
                className={`data-table-row${open ? ' is-open' : ''}${onRowClick ? ' is-clickable' : ''}`}
                aria-current={open ? 'true' : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map((column) => (
                  <td key={column.key} className={cellClasses(column, row)}>
                    {renderCell(column, row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {loadingMore && <LoadingMore />}
      {hasOnEndReached && <div ref={sentinelRef} className="data-table-sentinel" aria-hidden="true" />}
    </div>
  );

  const cards = (
    <div
      className={`data-table-cards-wrap${hasOnEndReached ? ' data-table-scroll' : ''}`}
      ref={hasOnEndReached ? scrollRef : undefined}
    >
      <ul className="data-table-cards" aria-label={caption || 'Rows'}>
        {rows.map((row, index) => {
          const key = rowKey(row);
          const open = isOpen(row);
          return (
            <li key={key ?? index} className="data-table-card-item">
              <article
                className={`data-table-card${open ? ' is-open' : ''}${onRowClick ? ' is-clickable' : ''}`}
                aria-current={open ? 'true' : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {titleColumn && (
                  <h3 className="data-table-card-title">
                    {onRowClick ? (
                      <button
                        type="button"
                        className="data-table-card-title-button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onRowClick(row);
                        }}
                      >
                        {renderCell(titleColumn, row)}
                      </button>
                    ) : (
                      renderCell(titleColumn, row)
                    )}
                  </h3>
                )}
                {emphasisColumn && (
                  <div
                    className={`data-table-card-emphasis${
                      emphasisColumn.numeric ? ' data-table-num' : ''
                    }`}
                  >
                    {renderCell(emphasisColumn, row)}
                  </div>
                )}
                {lineColumns.length > 0 && (
                  <dl className="data-table-card-lines">
                    {lineColumns.map((column) => (
                      <div className="data-table-card-line" key={column.key}>
                        <dt>{column.label}</dt>
                        <dd className={cellClasses(column, row)}>{renderCell(column, row)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </article>
            </li>
          );
        })}
      </ul>
      {loadingMore && <LoadingMore />}
      {hasOnEndReached && <div ref={sentinelRef} className="data-table-sentinel" aria-hidden="true" />}
    </div>
  );

  return (
    <div className={`data-table data-table--${isCards ? 'cards' : 'table'} ${className}`.trim()}>
      <SortChips columns={columns} sort={sort} hint={SORT_HINT} />
      {isCards && <SortToolbar columns={columns} sort={sort} />}
      {loading ? (
        <SkeletonList rows={6} label="Loading data" />
      ) : rows.length === 0 ? (
        empty
      ) : isCards ? (
        cards
      ) : (
        table
      )}
    </div>
  );
}

export default DataTable;
