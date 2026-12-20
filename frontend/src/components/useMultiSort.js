import { useCallback, useState } from 'react';

// Multi-column sorting for the market-style tables (High Alch, Shop Deals).
// Click a header to make it the next sort key, click again to flip its
// direction, a third time to drop it — so clicking Volume then Profit yields
// "highest volume, then highest profit". Clicking a secondary key promotes it
// back to primary; an empty stack falls back to the page default.
//
// Header styles (.th-sortable, .sort-badge, .sort-chip…) live in DataTable.css,
// scoped under .data-table: SortableTh and SortChips render only inside the
// shared DataTable, which imports that stylesheet.

const MAX_SORT_KEYS = 4;

// Serialize the stack for endpoints that accept multi-key sort strings
// ("name,-volume" = name asc, volume desc).
export function sortKeysToString(sortKeys) {
  return sortKeys
    .map((entry) => (entry.direction === 'asc' ? `-${entry.name}` : entry.name))
    .join(',');
}

// `defaultSort` should be a module-level constant: [{name, direction}].
// `onChange` fires after every click/reset so pages can reset pagination.
// `maxKeys` caps the stack (the default is MAX_SORT_KEYS): a route that sorts
// by one key only takes `1`, and a new key then replaces the one before it.
export function useMultiSort(defaultSort, onChange, { maxKeys = MAX_SORT_KEYS } = {}) {
  const [sortKeys, setSortKeys] = useState(() => defaultSort.map((k) => ({ ...k })));

  const isDefault =
    sortKeys.length === 1 &&
    sortKeys[0].name === defaultSort[0].name &&
    sortKeys[0].direction === defaultSort[0].direction;

  const handleHeaderClick = useCallback(
    (columnKey) => {
      setSortKeys((current) => {
        const index = current.findIndex((entry) => entry.name === columnKey);
        let next;
        if (index === -1) {
          next = [{ name: columnKey, direction: 'desc' }, ...current].slice(0, maxKeys);
        } else if (index === 0) {
          if (current[0].direction === 'desc') {
            next = current.map((entry, i) => (i === 0 ? { ...entry, direction: 'asc' } : entry));
          } else {
            next = current.slice(1);
          }
        } else {
          const promoted = current[index];
          next = [promoted, ...current.filter((_, i) => i !== index)];
        }
        if (next.length === 0) next = defaultSort.map((k) => ({ ...k }));
        return next;
      });
      if (onChange) onChange();
    },
    [defaultSort, onChange, maxKeys]
  );

  const reset = useCallback(() => {
    setSortKeys(defaultSort.map((k) => ({ ...k })));
    if (onChange) onChange();
  }, [defaultSort, onChange]);

  const sortIndicator = useCallback(
    (columnKey) => {
      const index = sortKeys.findIndex((entry) => entry.name === columnKey);
      if (index === -1) return null;
      const entry = sortKeys[index];
      const arrow = entry.direction === 'desc' ? '▼' : '▲';
      return sortKeys.length > 1 ? (
        <span className="sort-badge">
          {index + 1}
          {arrow}
        </span>
      ) : (
        <span className="sort-badge">{arrow}</span>
      );
    },
    [sortKeys]
  );

  const ariaSort = useCallback(
    (columnKey) => {
      const entry = sortKeys.find((k) => k.name === columnKey);
      if (!entry) return undefined;
      return entry.direction === 'desc' ? 'descending' : 'ascending';
    },
    [sortKeys]
  );

  return { sortKeys, isDefault, handleHeaderClick, reset, sortIndicator, ariaSort };
}

// Clickable sortable header cell. `sort` is the object returned by
// useMultiSort; `columns`-style {key, label} pairs stay in the page.
export function SortableTh({ columnKey, label, sort, className = 'col-num' }) {
  const isSorted = sort.sortKeys.some((entry) => entry.name === columnKey);
  return (
    <th
      scope="col"
      className={`${className} th-sortable${isSorted ? ' is-sorted' : ''}`}
      aria-sort={sort.ariaSort(columnKey)}
    >
      <button
        type="button"
        className="th-sort-button"
        onClick={() => sort.handleHeaderClick(columnKey)}
        title={
          isSorted ? 'Click to change direction, again to remove' : `Add ${label} to the sort`
        }
      >
        {label}
        {sort.sortIndicator(columnKey)}
      </button>
    </th>
  );
}

// Active-sort summary chips shown above the table. `columns` is the page's
// [{key, label}] list used to resolve chip labels.
export function SortChips({ columns, sort, hint = 'Click table headers to sort — click several to combine' }) {
  return (
    <div className="sort-status-row" aria-live="polite">
      <span className="sort-status-label">Sorted by</span>
      {sort.sortKeys.map((entry, index) => {
        const column = columns.find((c) => c.key === entry.name);
        return (
          <button
            key={entry.name}
            type="button"
            className="sort-chip"
            onClick={() => sort.handleHeaderClick(entry.name)}
            title="Click to change direction, again to remove"
          >
            {column ? column.label : entry.name}
            <span className="sort-chip-arrow">{entry.direction === 'desc' ? '▼' : '▲'}</span>
            {sort.sortKeys.length > 1 && <span className="sort-chip-rank">{index + 1}</span>}
          </button>
        );
      })}
      {!sort.isDefault && (
        <button type="button" className="sort-reset" onClick={sort.reset}>
          Reset
        </button>
      )}
      <span className="sort-hint">{hint}</span>
    </div>
  );
}
