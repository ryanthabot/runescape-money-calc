import { useCallback, useEffect, useId, useRef, useState } from 'react';
import EmptyState from './EmptyState';
import { useMultiSort, SortableTh, SortChips, sortKeysToString } from './useMultiSort';
import { ChevronDownIcon } from './icons';
import '../styles/DataTable.css';

// The shared data table (Goal 4): one column list renders either a dense
// table or a card grid, and both share the multi-key sort of useMultiSort
// (header buttons in the table, a row of sort buttons over the cards).
//
// The table never sorts `rows` itself: some pages sort on the server and some
// in memory, so the owner keeps that decision and hears about every change
// through onSortChange(sortKeys, sortKeysToString(sortKeys)).
//
// columns: [{ key, label, numeric, sortable, render(row),
//             card: 'title' | 'emphasis' | 'line' | 'actions' | 'none', className(row) }]
// `card` puts a column in the card arrangement: one title heading, one
// emphasis figure (its label above it), the rest as label/value lines, the
// row's actions at the foot, and 'none' keeps a column in the table only.
//
// - arrangement: 'table' (default) or 'cards'
// - onArrangementChange: with it the table shows a Table | Cards switch and
//   reports the player's choice; the page owns the value
// - defaultSort: module-level [{ name, direction }] for useMultiSort
// - onRowClick(row), selectedKey: the open row, marked aria-current="true".
//   Every row also gets a details button, so the keyboard can open it;
//   rowActionLabel names that button and rowActionHeader its column when the
//   row does something other than open details (a picker picks its item).
// - canOpenRow(row): with it, a row it rejects presents no action at all —
//   not clickable, no details button, no keyboard stop (a price table's
//   unresolved drop has no item id, so nothing to open).
// - sortable (default true): false for a table whose order is the page's — a
//   ledger, a list being edited — which then shows no sort controls and no
//   sort buttons in its headers, whatever the columns say. The toolbar stays
//   when the table has something else to hold: the view switch, or a summary.
//   Its `summary` and its Table | Cards switch still show: neither depends on
//   sorting.
// - maxSortKeys: how many columns may sort at once (the default is the
//   multi-key stack's four). A route that sorts by one key only takes `1`: a
//   new key then replaces the one before it, and the hint says so.
// - loading, loadingLabel, empty, error: the skeleton state, the node shown
//   when there are no rows, and the node (with its Retry) shown instead of
//   everything when the owner's request failed
// - summary: a node the page shows at the end of the toolbar, over rows only —
//   how many rows there are, say (a page makes it a live region itself)
// - footer: a node under the rows — the totals of a working (a `tfoot` in the
//   table, a line after the cards), never sorted and never clicked
// - onEndReached, loadingMore: with a handler the component owns the scroll
//   container and the sentinel that calls it
// - loadMoreError: the node shown where "Loading more…" sits when the next
//   chunk failed instead — under the rows, which stay (the owner's
//   `ErrorState` with a Retry for that chunk); the owner keeps the sentinel
//   quiet while it shows
// - scrollToRow: one request to bring one row into view, as `{ key }` — one
//   scroll per request object: a new object asks again, the same object is
//   already done. The row is found by its `data-row-key`, so the active sort
//   is whatever it is, and `scrollIntoView({ block: 'nearest' })` moves only
//   what hides it (the component's own frame, or the page for a list that
//   scrolls with the page). A page that chases pages until a just-saved row
//   is on the list hands the row over when it lands (MyMethods, #1173).
//   jsdom (component tests) does not implement scrollIntoView; there the
//   scroll is skipped.
// - A long list is windowed with no prop: past a few hundred rows only the
//   slice around the scroll viewport is mounted (both arrangements; the cards
//   only when the component owns their scroll with onEndReached), and spacer
//   rows or the grid's padding reserve the rest, so the scrollbar and the
//   sentinel still measure the whole list. Short lists render whole.
//
// A column's `card` role (section 6.19 for the last one):
// - 'title': the card's heading (one column)
// - 'emphasis': the figure the card leads with, its label above (one column)
// - 'line': a line of the card's receipt, the column's label then its value
// - 'none': the table only
// - 'actions': the row's own controls — at the trailing edge of the table
//   row, and at the foot of the card with no label over them. The page puts
//   its small buttons in a `.rs-row-actions`; while a row is edited the same
//   place holds its Save and Cancel.

const FALLBACK_SORT = [{ name: 'name', direction: 'asc' }];
const TABLE_SORT_HINT = 'Click a column to sort — click several to combine';
const SINGLE_TABLE_SORT_HINT = 'Click a column to sort — click again to reverse';
const CARDS_SORT_HINT = 'Click to sort — click several to combine';
const SINGLE_CARDS_SORT_HINT = 'Click to sort — click again to reverse';

// --- Windowing ---------------------------------------------------------------
// A long list mounts only the slice around the scroll viewport; the rows above
// and below it are reserved by spacer rows (the table) or the grid's padding
// (the cards), so the scrollbar and the sentinel still measure the whole list.
// A list at or under this many rows renders whole: no listener, no spacers.
const WINDOW_MIN_ROWS = 400;
// Rows kept mounted above and below the viewport, so a fast scroll finds its
// rows already rendered.
const WINDOW_OVERSCAN = 8;
// Until a mounted row can be measured, the window estimates. jsdom has no
// layout, so the component tests run on these.
const FALLBACK_ROW_HEIGHT = 32;
const FALLBACK_CARD_HEIGHT = 180;
const FALLBACK_VIEWPORT_HEIGHT = 600;

// The slice a scroll viewport needs: the first index to mount, the index after
// the last, and the heights the spacers reserve above and below. `perRow` is
// how many items share one grid row (1 in the table); the slice always starts
// and ends on a row boundary. `scrollHeight` is the scroll frame's full
// content height: when the viewport reaches its end (the scrollbar at its
// stop), the slice mounts through the last row, so a sub-pixel error in the
// measured row height the reservation is sized from cannot leave the last row
// unmounted past the scrollbar's end.
export function windowRange({
  count,
  scrollTop = 0,
  viewportHeight,
  itemHeight,
  perRow = 1,
  overscan = WINDOW_OVERSCAN,
  scrollHeight = 0
}) {
  if (!(count > 0) || !(itemHeight > 0) || !(viewportHeight > 0)) {
    return { start: 0, end: count, top: 0, bottom: 0 };
  }
  const columns = Math.max(1, Math.floor(perRow) || 1);
  const totalRows = Math.ceil(count / columns);
  const firstRow = Math.min(totalRows - 1, Math.max(0, Math.floor(scrollTop / itemHeight)));
  const visibleRows = Math.ceil(viewportHeight / itemHeight) + 1;
  const startRow = Math.max(0, firstRow - overscan);
  const atContentEnd = scrollHeight > 0 && scrollTop + viewportHeight >= scrollHeight - itemHeight;
  const endRow = atContentEnd ? totalRows : Math.min(totalRows, firstRow + visibleRows + overscan);
  return {
    start: startRow * columns,
    end: Math.min(count, endRow * columns),
    top: startRow * itemHeight,
    bottom: (totalRows - endRow) * itemHeight
  };
}

// The arrangement a data page opens on in each app layout (vision, Goal 4):
// Ledger and Panels read as dense tables, Cards as a card grid.
export function arrangementForLayout(layout) {
  return layout === 'cards' ? 'cards' : 'table';
}

function LoadingMore() {
  return (
    <div className="data-table-loading-more" role="status">
      <span className="loading-spinner" aria-hidden="true" />
      <span>Loading more…</span>
    </div>
  );
}

// What is happening with the next chunk, in the place that chunk would land:
// the status line while it is out, or the owner's node when it failed. The
// rows above stay for both.
function LoadMoreSlot({ loadingMore, error }) {
  if (loadingMore) return <LoadingMore />;
  if (error == null) return null;
  return <div className="data-table-load-more">{error}</div>;
}

// Table | Cards: real radios, so the group is one tab stop and the arrow
// keys move between the two.
function ViewSwitch({ name, value, onChange }) {
  return (
    <fieldset className="data-table-view-switch">
      <legend className="data-table-visually-hidden">View</legend>
      {[
        ['table', 'Table'],
        ['cards', 'Cards'],
      ].map(([option, label]) => (
        <label key={option} className="data-table-view-option">
          <input
            type="radio"
            name={name}
            value={option}
            checked={value === option}
            onChange={(event) => onChange(event.target.value)}
          />
          <span className="data-table-view-text">{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

// The cards' sort controls: the same actions as the table's header cells, so
// a key can be added, flipped and removed identically in both arrangements.
function SortButtons({ columns, sort, hint }) {
  const sortableColumns = columns.filter((column) => column.sortable);
  if (sortableColumns.length === 0) return null;
  return (
    <div className="data-table-sort" role="group" aria-label="Sort columns">
      <span className="data-table-sort-label" aria-hidden="true">
        Sort by
      </span>
      {sortableColumns.map((column) => {
        const isSorted = sort.sortKeys.some((entry) => entry.name === column.key);
        return (
          <button
            key={column.key}
            type="button"
            className={`data-table-sort-button${isSorted ? ' is-sorted' : ''}`}
            aria-pressed={isSorted}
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
      {!sort.isDefault && (
        <button type="button" className="sort-reset" onClick={sort.reset}>
          Reset
        </button>
      )}
      {hint && <span className="sort-hint">{hint}</span>}
    </div>
  );
}

// Loading state shaped like the table it replaces: a header row and body
// rows, the numeric columns ending where the figures will.
function TableSkeleton({ columns, rows = 10, label }) {
  return (
    <div className="data-table-skeleton" role="status" aria-label={label}>
      {[...Array(rows + 1)].map((_, row) => (
        <div
          key={row}
          className={`data-table-skeleton-row${row === 0 ? ' is-head' : ''}`}
          aria-hidden="true"
        >
          {columns.map((column, cell) => (
            <span
              key={column.key}
              className={`skeleton-line data-table-skeleton-bar${column.numeric ? ' is-end' : ''}${
                cell === 0 ? ' is-first' : ''
              }${!column.numeric && cell === columns.length - 1 ? ' is-last' : ''}`}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

// Loading state shaped like the card grid it replaces: one line for each of
// the columns the cards list, and the bar of the row's actions at the foot
// when the cards carry them.
function CardSkeleton({ lines = 4, actions = false, label }) {
  return (
    <div className="data-table-skeleton" role="status" aria-label={label}>
      <div className="data-table-skeleton-cards" aria-hidden="true">
        {[...Array(6)].map((_, row) => (
          <div key={row} className="data-table-skeleton-card">
            <span className="skeleton-avatar" />
            <span className="skeleton-line data-table-skeleton-title" />
            <span className="skeleton-line data-table-skeleton-label" />
            <span className="skeleton-line data-table-skeleton-figure" />
            {[...Array(lines)].map((__, line) => (
              <span
                key={line}
                className={`skeleton-line data-table-skeleton-short${line % 2 ? ' is-short' : ''}`}
              />
            ))}
            {actions && <span className="skeleton-line data-table-skeleton-actions" />}
          </div>
        ))}
      </div>
    </div>
  );
}

function DataTable({
  columns = [],
  rows = [],
  rowKey = (row) => row.id,
  caption,
  arrangement = 'table',
  onArrangementChange,
  defaultSort = FALLBACK_SORT,
  onSortChange,
  onRowClick,
  canOpenRow,
  selectedKey,
  rowActionLabel = 'View details',
  rowActionHeader = 'Details',
  sortable = true,
  loading = false,
  loadingLabel = 'Loading data',
  error,
  empty = <EmptyState title="Nothing to show" hint="There are no rows yet." />,
  onEndReached,
  loadingMore = false,
  loadMoreError = null,
  scrollToRow = null,
  summary = null,
  footer = null,
  maxSortKeys,
  className = '',
}) {
  const isCards = arrangement === 'cards';
  const initialSort = Array.isArray(defaultSort) && defaultSort.length > 0 ? defaultSort : FALLBACK_SORT;
  const singleKey = maxSortKeys === 1;
  const sort = useMultiSort(initialSort, undefined, { maxKeys: maxSortKeys });
  const baseId = useId();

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

  // --- Windowing -------------------------------------------------------------
  // The scroll frame is the component's own (the table's wrapper always, the
  // cards' when it scrolls for the sentinel), so a long list mounts only the
  // slice around its viewport. Metrics come from the mounted rows: one item's
  // height, how many cards share a grid row, and the viewport height. A ref
  // keeps them for the scroll handler; the state re-renders the slice once a
  // measurement actually changes.
  const windowing = rows.length > WINDOW_MIN_ROWS && (!isCards || hasOnEndReached);
  const [metrics, setMetrics] = useState({ itemHeight: 0, perRow: 1, viewportHeight: 0 });
  const metricsRef = useRef(metrics);
  const [scrollTop, setScrollTop] = useState(0);
  const resizeObserverRef = useRef(null);
  const scrollListenerRef = useRef(null);

  const measure = useCallback(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const items = scroll.querySelectorAll(
      isCards ? '.data-table-card-item' : 'tbody .data-table-row'
    );
    const first = items[0];
    // Fractional heights (getBoundingClientRect), not offsetHeight: the
    // reserve is sized from these, and an integer-rounded estimate overshoots
    // the real layout by ~1px per row — over a 7,312-row list that is
    // thousands of pixels of phantom scrollbar, and at the scrollbar's stop
    // the end clamp and the shrink-clamp fight each other over it.
    let itemHeight = first ? first.getBoundingClientRect().height : 0;
    let perRow = 1;
    if (isCards && first && first.offsetWidth > 0) {
      // One entry per mounted grid row: the widest set of cards sharing a
      // top is the column count, and the median row height is the estimate
      // the reserved space is sized from.
      const gridRows = new Map();
      const counts = new Map();
      for (const item of items) {
        gridRows.set(item.offsetTop, item.getBoundingClientRect().height);
        counts.set(item.offsetTop, (counts.get(item.offsetTop) || 0) + 1);
      }
      perRow = Math.max(1, ...counts.values());
      const heights = [...gridRows.values()].sort((a, b) => a - b);
      itemHeight = heights[Math.floor(heights.length / 2)] || itemHeight;
    }
    const next = { itemHeight, perRow, viewportHeight: scroll.clientHeight || 0 };
    const prev = metricsRef.current;
    if (
      next.itemHeight === prev.itemHeight &&
      next.perRow === prev.perRow &&
      next.viewportHeight === prev.viewportHeight
    ) {
      return;
    }
    metricsRef.current = next;
    setMetrics(next);
  }, [isCards]);

  // The scroll frame's ref: keeps scrollRef for the sentinel, follows the
  // node's scroll while the window is on, and measures the frame (re-seeding
  // the scroll position a list that just grew past the threshold was at). It
  // is re-attached when the window turns on or the frame remounts, so the
  // listener always belongs to the node on screen.
  const setScrollNode = useCallback(
    (node) => {
      const previous = scrollListenerRef.current;
      if (previous) {
        previous.node.removeEventListener('scroll', previous.handler);
        scrollListenerRef.current = null;
      }
      if (resizeObserverRef.current) {
        resizeObserverRef.current.disconnect();
        resizeObserverRef.current = null;
      }
      scrollRef.current = node;
      if (!node) return;
      setScrollTop(node.scrollTop);
      if (!windowing) return;
      const handler = () => setScrollTop(node.scrollTop);
      node.addEventListener('scroll', handler, { passive: true });
      scrollListenerRef.current = { node, handler };
      measure();
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        resizeObserverRef.current = observer;
      }
    },
    [measure, windowing]
  );

  const range = windowing
    ? windowRange({
        count: rows.length,
        scrollTop,
        viewportHeight: metrics.viewportHeight || FALLBACK_VIEWPORT_HEIGHT,
        itemHeight: metrics.itemHeight || (isCards ? FALLBACK_CARD_HEIGHT : FALLBACK_ROW_HEIGHT),
        perRow: isCards ? metrics.perRow : 1,
        scrollHeight: scrollRef.current?.scrollHeight || 0
      })
    : null;
  // The rendered slice; the index is the row's own, so title ids and the
  // sorted-column marks stay those of the whole list.
  const visibleRows = range ? rows.slice(range.start, range.end) : rows;
  const firstIndex = range ? range.start : 0;

  // --- Bring one row into view -------------------------------------------------
  // scrollToRow is a request: when its identity changes, the row its `key`
  // names is scrolled into view — the page that chased pages until a
  // just-saved row was on the list hands the row over here (MyMethods'
  // save-chase, #1173/#1245). The row is found by its `data-row-key`, so the
  // active sort is whatever it is. The request is consumed once the row is
  // located, so the list's later refreshes never yank the view back; a row
  // the slice window has not mounted moves the frame near it, and the run
  // that follows (the window moved) finishes the scroll. jsdom (component
  // tests) does not implement scrollIntoView.
  const rootRef = useRef(null);
  const scrolledForRef = useRef(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const rowKeyRef = useRef(rowKey);
  rowKeyRef.current = rowKey;
  const windowingRef = useRef(windowing);
  windowingRef.current = windowing;
  const isCardsRef = useRef(isCards);
  isCardsRef.current = isCards;
  useEffect(() => {
    if (!scrollToRow || scrollToRow === scrolledForRef.current) return;
    const index = rowsRef.current.findIndex((row) => rowKeyRef.current(row) === scrollToRow.key);
    if (index < 0) return; // not on the list (yet) — the owner keeps chasing
    const root = rootRef.current;
    if (!root) return;
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(String(scrollToRow.key))
        : String(scrollToRow.key);
    const element = root.querySelector(`[data-row-key="${escaped}"]`);
    if (!element && windowingRef.current) {
      const scroll = scrollRef.current;
      if (scroll) {
        const height =
          metricsRef.current.itemHeight ||
          (isCardsRef.current ? FALLBACK_CARD_HEIGHT : FALLBACK_ROW_HEIGHT);
        const columns = isCardsRef.current ? Math.max(1, metricsRef.current.perRow || 1) : 1;
        scroll.scrollTop = Math.max(0, Math.floor(index / columns) * height - scroll.clientHeight / 2);
      }
      return;
    }
    scrolledForRef.current = scrollToRow;
    // jsdom (component tests) does not implement scrollIntoView.
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }, [scrollToRow, range]);

  const isOpen = (row) =>
    selectedKey !== undefined && selectedKey !== null && rowKey(row) === selectedKey;

  // A row the owner cannot open (a price table's unresolved drop: no item id)
  // presents no action at all: not clickable, no details button, no keyboard
  // stop that would do nothing. The action column itself stays, for the rows
  // beside it that can open.
  const openable = (row) => (canOpenRow ? canOpenRow(row) : true);

  const renderCell = (column, row) => (column.render ? column.render(row) : row[column.key]);

  const titleColumn = columns.find((column) => column.card === 'title');
  const emphasisColumn = columns.find((column) => column.card === 'emphasis');
  const lineColumns = columns.filter((column) => column.card === 'line');
  const actionsColumn = columns.find((column) => column.card === 'actions');
  // The sorted column's wash only means something where the table sorts.
  const sortedKey = sortable ? sort.sortKeys[0]?.name : undefined;

  // The owner's own classes (a profit's tone, a column's width) go wherever
  // the value is shown; the alignment and figure classes are per arrangement.
  const ownClasses = (column, row) => (column.className ? column.className(row) : null);

  const joined = (...classes) => classes.filter(Boolean).join(' ') || undefined;

  const cellClasses = (column, row) =>
    joined(
      column.numeric ? 'data-table-num' : null,
      column === emphasisColumn ? 'data-table-emphasis' : null,
      column === actionsColumn ? 'data-table-actions' : null,
      column.key === sortedKey ? 'is-sorted' : null,
      ownClasses(column, row)
    );

  const titleId = (index) => `${baseId}-title-${index}`;

  // One control per row to open it, in both arrangements. It is the keyboard
  // path (a row or card is not itself focusable) and it names the row.
  const detailsButton = (row, index) => (
    <button
      type="button"
      className="data-table-details"
      aria-label={rowActionLabel}
      aria-describedby={titleColumn ? titleId(index) : undefined}
      onClick={(event) => {
        event.stopPropagation();
        onRowClick(row);
      }}
    >
      <ChevronDownIcon size={16} className="data-table-chevron" />
    </button>
  );

  const captionNode = (
    <caption className="data-table-visually-hidden">{caption || 'Data table'}</caption>
  );

  const table = (
    <div
      className="data-table-scroll"
      ref={setScrollNode}
      tabIndex={0}
      aria-label={caption || 'Data table'}
    >
      <table
        className="data-table-table"
        aria-rowcount={range ? rows.length + 1 : undefined}
      >
        {captionNode}
        <thead>
          <tr>
            {columns.map((column) =>
              sortable && column.sortable ? (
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
            {onRowClick && (
              <th scope="col" className="data-table-row-action">
                <span className="data-table-visually-hidden">{rowActionHeader}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {range && (
            <tr className="data-table-spacer" aria-hidden="true">
              <td colSpan={columns.length + (onRowClick ? 1 : 0)} style={{ height: range.top }} />
            </tr>
          )}
          {visibleRows.map((row, offset) => {
            const index = firstIndex + offset;
            const key = rowKey(row);
            const open = isOpen(row);
            const clickable = onRowClick && openable(row);
            return (
              <tr
                key={key ?? index}
                ref={windowing && offset === 0 ? measure : undefined}
                className={`data-table-row${open ? ' is-open' : ''}${clickable ? ' is-clickable' : ''}`}
                aria-current={open ? 'true' : undefined}
                aria-rowindex={range ? index + 2 : undefined}
                data-row-key={key}
                onClick={clickable ? () => onRowClick(row) : undefined}
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    id={column === titleColumn ? titleId(index) : undefined}
                    className={cellClasses(column, row)}
                  >
                    {column === titleColumn ? (
                      <div className="data-table-cell-title">{renderCell(column, row)}</div>
                    ) : (
                      renderCell(column, row)
                    )}
                  </td>
                ))}
                {onRowClick && (
                  <td className="data-table-row-action">
                    {clickable ? detailsButton(row, index) : null}
                  </td>
                )}
              </tr>
            );
          })}
          {range && (
            <tr className="data-table-spacer" aria-hidden="true">
              <td colSpan={columns.length + (onRowClick ? 1 : 0)} style={{ height: range.bottom }} />
            </tr>
          )}
        </tbody>
        {footer != null && <tfoot>{footer}</tfoot>}
      </table>
      <LoadMoreSlot loadingMore={loadingMore} error={loadMoreError} />
      {hasOnEndReached && <div ref={sentinelRef} className="data-table-sentinel" aria-hidden="true" />}
    </div>
  );

  const cards = (
    <div
      className={`data-table-cards-wrap${hasOnEndReached ? ' data-table-scroll' : ''}`}
      ref={hasOnEndReached ? setScrollNode : undefined}
      tabIndex={hasOnEndReached ? 0 : undefined}
      aria-label={hasOnEndReached ? caption || 'Rows' : undefined}
    >
      <ul
        className="data-table-cards"
        aria-label={caption || 'Rows'}
        style={range ? { paddingTop: range.top, paddingBottom: range.bottom } : undefined}
      >
        {visibleRows.map((row, offset) => {
          const index = firstIndex + offset;
          const key = rowKey(row);
          const open = isOpen(row);
          const clickable = onRowClick && openable(row);
          return (
            <li
              key={key ?? index}
              ref={windowing && offset === 0 ? measure : undefined}
              className="data-table-card-item"
              aria-setsize={range ? rows.length : undefined}
              aria-posinset={range ? index + 1 : undefined}
              data-row-key={key}
            >
              <article
                className={`data-table-card${open ? ' is-open' : ''}${clickable ? ' is-clickable' : ''}`}
                aria-current={open ? 'true' : undefined}
                onClick={clickable ? () => onRowClick(row) : undefined}
              >
                {(titleColumn || clickable) && (
                  <div className="data-table-card-head">
                    {titleColumn && (
                      <h3 className="data-table-card-title" id={titleId(index)}>
                        {renderCell(titleColumn, row)}
                      </h3>
                    )}
                    {clickable && detailsButton(row, index)}
                  </div>
                )}
                {emphasisColumn && (
                  <div
                    className={joined('data-table-card-emphasis', ownClasses(emphasisColumn, row))}
                  >
                    <span className="data-table-card-emphasis-label">{emphasisColumn.label}</span>
                    <span className="data-table-card-emphasis-value">
                      {renderCell(emphasisColumn, row)}
                    </span>
                  </div>
                )}
                {lineColumns.length > 0 && (
                  <dl className="data-table-card-lines">
                    {lineColumns.map((column) => (
                      <div key={column.key} className="data-table-card-line">
                        <dt>{column.label}</dt>
                        <dd className={joined(column.numeric ? 'data-table-figure' : null, ownClasses(column, row))}>
                          {renderCell(column, row)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {actionsColumn && (
                  <div className="data-table-card-actions">{renderCell(actionsColumn, row)}</div>
                )}
              </article>
            </li>
          );
        })}
      </ul>
      {footer != null && <div className="data-table-cards-footer">{footer}</div>}
      <LoadMoreSlot loadingMore={loadingMore} error={loadMoreError} />
      {hasOnEndReached && <div ref={sentinelRef} className="data-table-sentinel" aria-hidden="true" />}
    </div>
  );

  // The toolbar holds the sort controls, the page's summary and the view
  // switch. The sort controls and the switch only make sense over rows (and
  // the sort controls only where the table sorts); they also stay through a
  // re-query so the control just used does not jump. A table that does not
  // sort but switches arrangement still gets the toolbar, for the switch.
  const switchable = typeof onArrangementChange === 'function';
  const hasToolbar =
    !error &&
    (loading || rows.length > 0) &&
    (sortable || switchable || summary != null);

  return (
    <div
      ref={rootRef}
      className={`data-table data-table--${isCards ? 'cards' : 'table'} ${className}`.trim()}
    >
      {hasToolbar && (
        <div className="data-table-toolbar">
          {/* Without sort controls an empty start slot still takes the free
              width, so the switch keeps its place at the end. */}
          {!sortable && (
            <div className="data-table-toolbar-start" aria-hidden="true" />
          )}
          {sortable && (
            <div className="data-table-toolbar-start">
              {isCards ? (
                <SortButtons
                  columns={columns}
                  sort={sort}
                  hint={singleKey ? SINGLE_CARDS_SORT_HINT : CARDS_SORT_HINT}
                />
              ) : (
                <SortChips
                  columns={columns}
                  sort={sort}
                  hint={singleKey ? SINGLE_TABLE_SORT_HINT : TABLE_SORT_HINT}
                />
              )}
            </div>
          )}
          {summary != null && <div className="data-table-summary">{summary}</div>}
          {switchable && (
            <ViewSwitch name={`${baseId}-view`} value={arrangement} onChange={onArrangementChange} />
          )}
        </div>
      )}
      {loading ? (
        isCards ? (
          <CardSkeleton
            lines={lineColumns.length}
            actions={actionsColumn != null}
            label={loadingLabel}
          />
        ) : (
          <TableSkeleton columns={columns} label={loadingLabel} />
        )
      ) : error ? (
        error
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
