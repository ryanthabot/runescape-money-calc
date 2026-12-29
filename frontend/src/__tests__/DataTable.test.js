import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, cleanup, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync, readdirSync, statSync } from 'fs';
import { basename, join, relative, sep } from 'path';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import { MockIntersectionObserver } from '../test/intersectionObserverMock';

const COLUMNS = [
  { key: 'name', label: 'Item', sortable: true, card: 'title' },
  {
    key: 'price',
    label: 'Price',
    numeric: true,
    sortable: true,
    card: 'emphasis',
    render: (row) => `${row.price} gp`,
  },
  { key: 'volume', label: 'Volume', numeric: true, sortable: true, card: 'line' },
  {
    key: 'profit',
    label: 'Profit',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (row) => `${row.profit > 0 ? '+' : ''}${row.profit} gp`,
  },
  { key: 'notes', label: 'Notes', card: 'none', render: (row) => row.notes },
];

const ROWS = [
  { id: 1, name: 'Abyssal whip', price: 142350, volume: 1240, profit: 1200, notes: 'drop' },
  { id: 2, name: 'Rune platebody', price: 38720, volume: 860, profit: -400, notes: 'smith' },
  { id: 3, name: 'Coal', price: 285, volume: 42000, profit: 10, notes: 'mine' },
];

const DEFAULT_SORT = [{ name: 'name', direction: 'asc' }];
const rowKey = (row) => row.id;

function tableProps(props = {}) {
  return {
    columns: COLUMNS,
    rows: ROWS,
    rowKey,
    caption: 'Sample items',
    defaultSort: DEFAULT_SORT,
    ...props,
  };
}

function renderTable(props = {}) {
  return render(<DataTable {...tableProps(props)} />);
}

// The header button of a column, scoped to the table so the chips row and
// the cards toolbar never make the query ambiguous.
function headerButton(label) {
  return within(screen.getByRole('table')).getByRole('button', { name: new RegExp(`^${label}`) });
}

function chipsRow() {
  return screen.getByText('Sorted by').parentElement;
}

function selectorsOf(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = new Set();
  let prelude = '';
  for (const char of clean) {
    if (char === '{') {
      const rule = prelude.trim();
      if (rule && !rule.startsWith('@')) {
        for (const part of rule.split(',')) {
          const selector = part.trim().replace(/\s+/g, ' ');
          if (selector && !/^(from|to|\d+(\.\d+)?%)$/.test(selector)) selectors.add(selector);
        }
      }
      prelude = '';
    } else if (char === '}' || char === ';') {
      prelude = '';
    } else {
      prelude += char;
    }
  }
  return selectors;
}

describe('DataTable', () => {
  const user = userEvent.setup();

  beforeEach(() => {
    MockIntersectionObserver.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders a real table with a caption and scoped headers', () => {
    renderTable();
    const table = screen.getByRole('table');
    const caption = within(table).getByText('Sample items');
    expect(caption.tagName).toBe('CAPTION');
    for (const header of within(table).getAllByRole('columnheader')) {
      expect(header).toHaveAttribute('scope', 'col');
    }
    // Numeric columns right-align through the component's own class.
    const firstRow = screen.getByRole('row', { name: /Abyssal whip/ });
    expect(within(firstRow).getAllByRole('cell')[1]).toHaveClass('data-table-num');
  });

  it('follows the multi-key header semantics and reports every change', async () => {
    const onSortChange = vi.fn();
    renderTable({ onSortChange });
    expect(onSortChange).not.toHaveBeenCalled();

    await user.click(headerButton('Volume')); // added as primary, desc
    expect(onSortChange).toHaveBeenNthCalledWith(
      1,
      [
        { name: 'volume', direction: 'desc' },
        { name: 'name', direction: 'asc' },
      ],
      'volume,-name'
    );

    await user.click(headerButton('Volume')); // flipped to asc
    expect(onSortChange).toHaveBeenNthCalledWith(
      2,
      [
        { name: 'volume', direction: 'asc' },
        { name: 'name', direction: 'asc' },
      ],
      '-volume,-name'
    );

    await user.click(headerButton('Volume')); // removed, default again
    expect(onSortChange).toHaveBeenNthCalledWith(3, [{ name: 'name', direction: 'asc' }], '-name');

    await user.click(headerButton('Volume'));
    await user.click(headerButton('Profit')); // second key
    await user.click(headerButton('Volume')); // secondary promoted back
    expect(onSortChange).toHaveBeenNthCalledWith(
      6,
      [
        { name: 'volume', direction: 'desc' },
        { name: 'profit', direction: 'desc' },
        { name: 'name', direction: 'asc' },
      ],
      'volume,profit,-name'
    );

    await user.click(within(chipsRow()).getByRole('button', { name: 'Reset' }));
    expect(onSortChange).toHaveBeenNthCalledWith(7, [{ name: 'name', direction: 'asc' }], '-name');
    expect(onSortChange).toHaveBeenCalledTimes(7);
  });

  it('sets aria-sort on sorted headers only', async () => {
    renderTable();
    const table = screen.getByRole('table');
    const itemHeader = within(table).getByRole('columnheader', { name: /^Item/ });
    const volumeHeader = within(table).getByRole('columnheader', { name: /^Volume/ });
    const notesHeader = within(table).getByRole('columnheader', { name: 'Notes' });

    expect(itemHeader).toHaveAttribute('aria-sort', 'ascending');
    expect(volumeHeader).not.toHaveAttribute('aria-sort');
    expect(notesHeader).not.toHaveAttribute('aria-sort');

    await user.click(headerButton('Volume'));
    expect(volumeHeader).toHaveAttribute('aria-sort', 'descending');
    expect(itemHeader).toHaveAttribute('aria-sort', 'ascending');
  });

  it('shows the active sort as ranked chips with a Reset control', async () => {
    renderTable();
    const chips = chipsRow();
    expect(within(chips).getByRole('button', { name: /^Item/ })).toHaveTextContent('Item▲');
    expect(within(chips).queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();

    await user.click(headerButton('Volume'));
    expect(within(chips).getByRole('button', { name: /^Volume/ })).toHaveTextContent('Volume▼1');
    expect(within(chips).getByRole('button', { name: /^Item/ })).toHaveTextContent('Item▲2');

    await user.click(within(chips).getByRole('button', { name: 'Reset' }));
    expect(within(chips).getByRole('button', { name: /^Item/ })).toHaveTextContent('Item▲');
    expect(within(chips).queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
  });

  it('clicks rows and marks the open one', async () => {
    const onRowClick = vi.fn();
    const { rerender } = renderTable({ onRowClick, selectedKey: 2 });

    const openRow = screen.getByRole('row', { name: /Rune platebody/ });
    expect(openRow).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).not.toHaveAttribute('aria-current');

    await user.click(screen.getByRole('row', { name: /Abyssal whip/ }));
    expect(onRowClick).toHaveBeenCalledWith(ROWS[0]);

    rerender(<DataTable {...tableProps({ onRowClick, selectedKey: 1 })} />);
    expect(screen.getByRole('row', { name: /Abyssal whip/ })).toHaveAttribute('aria-current', 'true');
  });

  it('gives every row a details button: the keyboard way in, named by its row', async () => {
    const onRowClick = vi.fn();
    renderTable({ onRowClick });
    const firstRow = screen.getByRole('row', { name: /Abyssal whip/ });
    const details = within(firstRow).getByRole('button', { name: 'View details' });

    expect(details).toHaveAccessibleDescription('Abyssal whip');
    // The header names the column for screen readers without showing text.
    expect(within(screen.getAllByRole('columnheader').at(-1)).getByText('Details')).toBeInTheDocument();

    await user.click(details);
    expect(onRowClick).toHaveBeenCalledTimes(1); // no double fire from the row
  });

  // A row the owner cannot open (a price table's unresolved drop: no item id)
  // must not look, announce or stop the keyboard as openable — clicking it
  // would do nothing (#897).
  it('a row canOpenRow rejects is not clickable and carries no details button, in both arrangements', async () => {
    const onRowClick = vi.fn();
    const canOpenRow = (row) => row.id != null;
    const rows = [
      ...ROWS,
      { id: null, name: 'Unresolved drop', price: 0, volume: 0, profit: 0, notes: 'unpriced' },
    ];
    const props = { rows, rowKey: (row) => row.id ?? row.name, onRowClick, canOpenRow };
    const { rerender } = renderTable(props);

    const openable = screen.getByRole('row', { name: /Abyssal whip/ });
    expect(openable).toHaveClass('is-clickable');
    expect(within(openable).getByRole('button', { name: 'View details' })).toBeInTheDocument();

    const closed = screen.getByRole('row', { name: /Unresolved drop/ });
    expect(closed).not.toHaveClass('is-clickable');
    expect(within(closed).queryByRole('button')).not.toBeInTheDocument();
    await user.click(closed);
    expect(onRowClick).not.toHaveBeenCalled();

    // The cards arrangement agrees.
    rerender(<DataTable {...tableProps({ ...props, arrangement: 'cards' })} />);
    const card = screen.getByText('Unresolved drop').closest('article');
    expect(card).not.toHaveClass('is-clickable');
    // The head stays: it holds the title, even without a details button.
    expect(card.querySelector('.data-table-card-head')).not.toBeNull();
    expect(within(card).getByRole('heading', { name: 'Unresolved drop' })).toBeInTheDocument();
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
    await user.click(card);
    expect(onRowClick).not.toHaveBeenCalled();
    // The openable rows keep their way in beside it.
    const openCard = screen.getByText('Abyssal whip').closest('article');
    expect(openCard).toHaveClass('is-clickable');
    expect(within(openCard).getByRole('button', { name: 'View details' })).toBeInTheDocument();
  });

  // The cards' head holds the title and the details button. A row canOpenRow
  // rejects has no button, so without a title column the head would be empty —
  // a gap the card should not have (#1042).
  it('a rejected card draws no empty head when no column is the title', () => {
    const onRowClick = vi.fn();
    const canOpenRow = (row) => row.id != null;
    const columns = [
      { key: 'price', label: 'Price', numeric: true, card: 'emphasis' },
      { key: 'volume', label: 'Volume', numeric: true, card: 'line' },
    ];
    const rows = [
      { id: 1, price: 142350, volume: 1240 },
      { id: null, price: 0, volume: 0 },
    ];
    render(
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id ?? 'unresolved'}
        arrangement="cards"
        onRowClick={onRowClick}
        canOpenRow={canOpenRow}
      />
    );

    const [openCard, closedCard] = screen.getAllByRole('article');
    // The openable card keeps its head: the details button lives there.
    expect(openCard.querySelector('.data-table-card-head')).not.toBeNull();
    expect(within(openCard).getByRole('button', { name: 'View details' })).toBeInTheDocument();
    // The rejected one draws no head at all.
    expect(closedCard.querySelector('.data-table-card-head')).toBeNull();
  });

  it('marks the sorted column down the body and the emphasis column', () => {
    renderTable();
    const cells = within(screen.getByRole('row', { name: /Abyssal whip/ })).getAllByRole('cell');
    expect(cells[0]).toHaveClass('is-sorted'); // name is the default sort
    expect(cells[1]).toHaveClass('data-table-emphasis'); // card: 'emphasis'
    expect(cells[2]).not.toHaveClass('is-sorted');
  });

  it('renders the cards arrangement with the same controls and row click', async () => {
    const onRowClick = vi.fn();
    const onSortChange = vi.fn();
    renderTable({ arrangement: 'cards', onRowClick, onSortChange, selectedKey: 2 });

    const cards = screen.getAllByRole('article');
    expect(cards).toHaveLength(ROWS.length);
    expect(cards[1]).toHaveAttribute('aria-current', 'true');

    const first = cards[0];
    expect(within(first).getByRole('heading', { level: 3, name: 'Abyssal whip' })).toBeInTheDocument();
    // The emphasis figure carries its column's label above it.
    expect(within(first).getByText('Price')).toBeInTheDocument();
    expect(within(first).getByText('142350 gp')).toBeInTheDocument();
    expect(within(first).getByText('Volume')).toBeInTheDocument();
    expect(within(first).getByText('1240')).toBeInTheDocument();
    expect(within(first).queryByText('drop')).not.toBeInTheDocument(); // card: 'none'

    await user.click(first);
    expect(onRowClick).toHaveBeenCalledWith(ROWS[0]);

    // A card's title may hold a link, so it is never itself a button: the
    // details button opens the card and does not double fire.
    expect(within(first).queryByRole('button', { name: 'Abyssal whip' })).not.toBeInTheDocument();
    const details = within(first).getByRole('button', { name: 'View details' });
    expect(details).toHaveAccessibleDescription('Abyssal whip');
    await user.click(details);
    expect(onRowClick).toHaveBeenCalledTimes(2);

    const toolbar = screen.getByRole('group', { name: 'Sort columns' });
    const volume = within(toolbar).getByRole('button', { name: /^Volume/ });
    expect(volume).toHaveAttribute('aria-pressed', 'false');
    await user.click(volume);
    expect(onSortChange).toHaveBeenLastCalledWith(
      [
        { name: 'volume', direction: 'desc' },
        { name: 'name', direction: 'asc' },
      ],
      'volume,-name'
    );
    expect(within(toolbar).getByRole('button', { name: /^Volume/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await user.click(within(toolbar).getByRole('button', { name: 'Reset' }));
    expect(onSortChange).toHaveBeenLastCalledWith([{ name: 'name', direction: 'asc' }], '-name');
  });

  it('shows the loading skeleton under the page\'s label, shaped like the arrangement', () => {
    const { rerender } = renderTable({ loading: true, loadingLabel: 'Loading deals' });
    expect(screen.getByRole('status', { name: 'Loading deals' })).toBeInTheDocument();
    // One bar per column: the table's shape, without a table role.
    expect(document.querySelectorAll('.data-table-skeleton-bar').length % COLUMNS.length).toBe(0);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    rerender(<DataTable {...tableProps({ loading: true, arrangement: 'cards' })} />);
    expect(screen.getByRole('status', { name: 'Loading data' })).toBeInTheDocument();
    expect(document.querySelectorAll('.data-table-skeleton-card')).toHaveLength(6);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows the error node instead of rows or the empty state, without the sort controls', () => {
    const { rerender } = renderTable({
      rows: [],
      error: <p role="alert">Upstream unavailable</p>,
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Upstream unavailable');
    expect(screen.queryByText('Nothing to show')).not.toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    // A retry in flight is a load again: the skeleton replaces the error.
    rerender(
      <DataTable
        {...tableProps({
          rows: [],
          loading: true,
          error: <p role="alert">Upstream unavailable</p>,
        })}
      />
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading data' })).toBeInTheDocument();
  });

  it('keeps the sort controls through a re-query but drops them over an empty table', () => {
    const { rerender } = renderTable({ rows: [], loading: true });
    expect(screen.getByText('Sorted by')).toBeInTheDocument();

    rerender(<DataTable {...tableProps({ rows: [], empty: <p>No items found</p> })} />);
    expect(screen.getByText('No items found')).toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('a table in the page’s order (sortable false) has no sort controls and plain headers', async () => {
    renderTable({ sortable: false });
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    expect(screen.queryByText('Sort by')).not.toBeInTheDocument();
    // Whatever the columns say: no header button, no aria-sort.
    expect(within(screen.getByRole('table')).queryByRole('button')).not.toBeInTheDocument();
    for (const header of screen.getAllByRole('columnheader')) {
      expect(header).not.toHaveAttribute('aria-sort');
    }
    expect(within(screen.getByRole('table')).getByRole('columnheader', { name: 'Volume' })).toBeInTheDocument();

    // The rows stay in the order the page gave, and nothing is marked sorted.
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0].textContent)).toEqual(ROWS.map((row) => row.name));
    expect(document.querySelector('.is-sorted')).toBeNull();
    // The state is not even kept through a load: a skeleton has no toolbar.
    const { rerender } = renderTable({ sortable: false, loading: true });
    expect(screen.getByRole('status', { name: 'Loading data' })).toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).not.toBeInTheDocument();
    rerender(<DataTable {...tableProps({ sortable: false, arrangement: 'cards' })} />);
    expect(screen.queryByRole('group', { name: 'Sort columns' })).not.toBeInTheDocument();
  });

  it('rowActionLabel names each row’s button and rowActionHeader its column', async () => {
    const onRowClick = vi.fn();
    renderTable({ onRowClick, rowActionLabel: 'Pick this item', rowActionHeader: 'Pick' });
    const firstRow = screen.getByRole('row', { name: /Abyssal whip/ });
    const pick = within(firstRow).getByRole('button', { name: 'Pick this item' });
    expect(pick).toHaveAccessibleDescription('Abyssal whip');
    expect(within(screen.getAllByRole('columnheader').at(-1)).getByText('Pick')).toBeInTheDocument();
    await user.click(pick);
    expect(onRowClick).toHaveBeenCalledWith(ROWS[0]);
  });

  it('offers a Table | Cards switch only to a page that listens for it', async () => {
    const onArrangementChange = vi.fn();
    const { rerender } = renderTable();
    expect(screen.queryByRole('group', { name: 'View' })).not.toBeInTheDocument();

    rerender(<DataTable {...tableProps({ onArrangementChange })} />);
    const view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('radio', { name: 'Table' })).toBeChecked();
    expect(within(view).getByRole('radio', { name: 'Cards' })).not.toBeChecked();

    await user.click(within(view).getByRole('radio', { name: 'Cards' }));
    expect(onArrangementChange).toHaveBeenCalledWith('cards');
  });

  it('reads the app layout as an arrangement: Cards a card grid, the others a table', () => {
    expect(arrangementForLayout('cards')).toBe('cards');
    expect(arrangementForLayout('ledger')).toBe('table');
    expect(arrangementForLayout('panels')).toBe('table');
  });

  it('observes the sentinel only with onEndReached and calls it when visible', () => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    const withoutHandler = renderTable();
    expect(MockIntersectionObserver.instances).toHaveLength(0);
    withoutHandler.unmount();

    const onEndReached = vi.fn();
    const { unmount } = renderTable({ onEndReached });
    expect(MockIntersectionObserver.instances).toHaveLength(1);
    const observer = MockIntersectionObserver.instances[0];
    expect(observer.options.root).toHaveClass('data-table-scroll');
    expect(observer.observed).toHaveLength(1);

    act(() => observer.callback([{ isIntersecting: true }]));
    expect(onEndReached).toHaveBeenCalledTimes(1);

    act(() => observer.callback([{ isIntersecting: false }]));
    expect(onEndReached).toHaveBeenCalledTimes(1);

    unmount();
    expect(observer.disconnect).toHaveBeenCalled();
  });

  it('attaches the observer when rows arrive after a skeleton-first load', () => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const onEndReached = vi.fn();
    const { rerender } = renderTable({ rows: [], loading: true, onEndReached });
    expect(MockIntersectionObserver.instances).toHaveLength(0);

    rerender(<DataTable {...tableProps({ onEndReached })} />);
    expect(MockIntersectionObserver.instances).toHaveLength(1);
    const observer = MockIntersectionObserver.instances[0];
    expect(observer.observed).toHaveLength(1);

    act(() => observer.callback([{ isIntersecting: true }]));
    expect(onEndReached).toHaveBeenCalledTimes(1);
  });

  it('re-observes the new sentinel after a refresh', () => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const onEndReached = vi.fn();
    const { rerender } = renderTable({ onEndReached });
    expect(MockIntersectionObserver.instances).toHaveLength(1);
    const first = MockIntersectionObserver.instances[0];
    const firstSentinel = first.observed[0];

    rerender(<DataTable {...tableProps({ rows: [], loading: true, onEndReached })} />);
    expect(first.disconnect).toHaveBeenCalled();
    expect(MockIntersectionObserver.instances).toHaveLength(1);

    rerender(<DataTable {...tableProps({ onEndReached })} />);
    expect(MockIntersectionObserver.instances).toHaveLength(2);
    const second = MockIntersectionObserver.instances[1];
    expect(second.observed).toHaveLength(1);
    expect(second.observed[0]).not.toBe(firstSentinel);

    act(() => second.callback([{ isIntersecting: true }]));
    expect(onEndReached).toHaveBeenCalledTimes(1);
  });

  it('shows a status line while loading more', () => {
    renderTable({ onEndReached: vi.fn(), loadingMore: true });
    expect(screen.getByRole('status')).toHaveTextContent('Loading more…');
  });

  // The end of the list when the next chunk failed instead: the owner's node
  // takes the loading line's place under the rows, which stay (a failed
  // append is the list's own failure, never the page's — #698).
  it('shows the owner’s node under the rows when the next chunk failed, in both arrangements', () => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const failed = <div role="alert">The rest of this list did not load.</div>;
    const { rerender } = renderTable({ onEndReached: vi.fn(), loadMoreError: failed });

    const alert = screen.getByRole('alert');
    expect(alert.closest('.data-table-load-more')).not.toBeNull();
    expect(alert.closest('.data-table-scroll')).not.toBeNull();
    expect(screen.getAllByRole('row')).toHaveLength(ROWS.length + 1); // the rows and the header
    expect(screen.queryByRole('status')).toBeNull();
    // The sentinel stays, and is still observed: the owner keeps it quiet.
    expect(MockIntersectionObserver.instances).toHaveLength(1);
    expect(MockIntersectionObserver.instances[0].observed[0]).toHaveClass('data-table-sentinel');

    // A chunk that is out wins: the line shows while it loads.
    rerender(<DataTable {...tableProps({ onEndReached: vi.fn(), loadingMore: true, loadMoreError: failed })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading more…');
    expect(screen.queryByRole('alert')).toBeNull();

    // The cards arrangement: the same slot under the grid.
    rerender(<DataTable {...tableProps({ arrangement: 'cards', onEndReached: vi.fn(), loadMoreError: failed })} />);
    expect(screen.getByRole('alert').closest('.data-table-load-more')).not.toBeNull();
    expect(screen.getAllByRole('article')).toHaveLength(ROWS.length);

    // With no rows there is no slot: the empty state is the whole story.
    rerender(<DataTable {...tableProps({ rows: [], loadMoreError: failed })} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('puts a footer node under the rows as the table’s footer, with no control in it', () => {
    renderTable({
      footer: (
        <tr>
          <th scope="row" colSpan={2}>
            Total
          </th>
          <td className="data-table-num">3 items</td>
        </tr>
      ),
    });
    const footer = screen.getByRole('table').querySelector('tfoot');
    expect(footer).not.toBeNull();
    expect(within(footer).getByText('Total')).toHaveAttribute('scope', 'row');
    expect(footer).toHaveTextContent('Total3 items');
    expect(footer.querySelectorAll('button')).toHaveLength(0);
  });

  it('shows the same footer after the cards, and none without a node', () => {
    const footer = <span>Total: 3 items</span>;
    const { container, unmount } = render(
      <DataTable {...tableProps({ arrangement: 'cards', footer })} />
    );
    expect(container.querySelector('.data-table-cards-footer')).toHaveTextContent('Total: 3 items');
    unmount();

    const { container: bare } = renderTable();
    expect(bare.querySelector('tfoot')).toBeNull();
    expect(bare.querySelector('.data-table-cards-footer')).toBeNull();
  });

  it('sorts by one key at a time when maxSortKeys is 1, and says so in the hint', async () => {
    const onSortChange = vi.fn();
    renderTable({ maxSortKeys: 1, onSortChange });
    expect(screen.getByText('Click a column to sort — click again to reverse')).toBeInTheDocument();

    await userEvent.click(headerButton('Price'));
    expect(onSortChange).toHaveBeenLastCalledWith([{ name: 'price', direction: 'desc' }], 'price');
    // Another header replaces the key instead of joining a stack.
    await userEvent.click(headerButton('Volume'));
    expect(onSortChange).toHaveBeenLastCalledWith([{ name: 'volume', direction: 'desc' }], 'volume');
    expect(within(chipsRow()).queryByRole('button', { name: /^Price/ })).toBeNull();
    // The second click flips the key, the third drops it: the default again.
    await userEvent.click(headerButton('Volume'));
    expect(onSortChange).toHaveBeenLastCalledWith([{ name: 'volume', direction: 'asc' }], '-volume');
    await userEvent.click(headerButton('Volume'));
    expect(onSortChange).toHaveBeenLastCalledWith([{ name: 'name', direction: 'asc' }], '-name');
  });

  it('carries the cards’ hint of the one-key sort too', () => {
    renderTable({ maxSortKeys: 1, arrangement: 'cards' });
    expect(screen.getByText('Click to sort — click again to reverse')).toBeInTheDocument();
    expect(screen.queryByText('Click to sort — click several to combine')).toBeNull();
  });

  it('keeps the toolbar for the view switch on a table that does not sort, with no sort control in it', () => {
    const onArrangementChange = vi.fn();
    const { container, unmount } = renderTable({ sortable: false, onArrangementChange });
    expect(container.querySelector('.data-table-toolbar')).not.toBeNull();
    expect(screen.getByRole('radio', { name: 'Table' })).toBeInTheDocument();
    expect(screen.queryByText('Sorted by')).toBeNull();
    expect(screen.queryByText('Sort by')).toBeNull();
    expect(screen.getByRole('table').querySelectorAll('th button')).toHaveLength(0);

    // Nothing to hold: a table that neither sorts nor switches draws none.
    unmount();
    const bare = renderTable({ sortable: false });
    expect(bare.container.querySelector('.data-table-toolbar')).toBeNull();
  });

  function stylesheets(dir) {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? stylesheets(full) : [full];
    });
  }

  it('defines no selector another stylesheet defines', () => {
    const stylesDir = join(__dirname, '..', 'styles');
    const own = selectorsOf(readFileSync(join(stylesDir, 'DataTable.css'), 'utf8'));
    expect(own.size).toBeGreaterThan(0);

    const others = new Set();
    for (const file of stylesheets(stylesDir)) {
      if (!file.endsWith('.css')) continue;
      if (file === join(stylesDir, 'DataTable.css')) continue;
      for (const selector of selectorsOf(readFileSync(file, 'utf8'))) {
        others.add(selector);
      }
    }

    expect([...own].filter((selector) => others.has(selector))).toEqual([]);
  });

  function layoutStylesheets() {
    const layoutsDir = join(__dirname, '..', 'styles', 'layouts');
    const devLayoutsDir = join(__dirname, '..', 'dev', 'layouts');
    return [
      // Runtime layouts: one directory per layout.
      ...stylesheets(layoutsDir)
        .filter((file) => file.endsWith('.css'))
        .map((file) => ({ file, layout: relative(layoutsDir, file).split(sep)[0] })),
      // The dev showcase keeps one flat file per layout, so the file names it.
      ...stylesheets(devLayoutsDir)
        .filter((file) => file.endsWith('.css'))
        .map((file) => ({ file, layout: basename(file, '.css') })),
    ];
  }

  it('scopes every layout stylesheet selector to its html[data-layout] prefix', () => {
    const layoutFiles = layoutStylesheets();
    expect(layoutFiles.length).toBeGreaterThan(0);

    for (const { file, layout } of layoutFiles) {
      const prefix = `html[data-layout='${layout}']`;
      const selectors = selectorsOf(readFileSync(file, 'utf8'));
      expect(selectors.size).toBeGreaterThan(0);
      for (const selector of selectors) {
        expect(selector.startsWith(prefix), `${file}: ${selector}`).toBe(true);
      }
    }
  });

  it('checks the dev showcase layout stylesheets', () => {
    const devLayoutsDir = join(__dirname, '..', 'dev', 'layouts');
    const devFiles = stylesheets(devLayoutsDir).filter((file) => file.endsWith('.css'));
    expect(devFiles.length).toBeGreaterThan(0);

    const guarded = layoutStylesheets().map(({ file }) => file);
    expect(devFiles.filter((file) => !guarded.includes(file))).toEqual([]);
  });
});

// The page's summary (how many rows there are) has a place at the end of the
// toolbar, so a page need not spend a row of its own on it.
describe('DataTable summary', () => {
  it('is shown at the end of the toolbar, over rows only', () => {
    const { rerender } = renderTable({ summary: <span>7,312 items</span> });
    const summary = screen.getByText('7,312 items');
    expect(summary.closest('.data-table-summary')).not.toBeNull();
    expect(summary.closest('.data-table-toolbar')).not.toBeNull();

    // The toolbar is for acting on rows. With none, or after a failure, it
    // goes — and the summary with it. Through a re-query it stays, so the
    // control just used does not jump.
    rerender(<DataTable {...tableProps({ summary: <span>0 items</span>, rows: [] })} />);
    expect(screen.queryByText('0 items')).toBeNull();
    rerender(
      <DataTable
        {...tableProps({ summary: <span>3 items</span>, error: <div role="alert">No answer</div> })}
      />
    );
    expect(screen.queryByText('3 items')).toBeNull();
  });

  it('sits between the sort controls and the view switch', () => {
    renderTable({ summary: <span>3 items</span>, onArrangementChange: () => {} });
    const toolbar = screen.getByText('Sorted by').closest('.data-table-toolbar');
    const order = [...toolbar.children].map((child) => child.className);
    expect(order).toEqual([
      'data-table-toolbar-start',
      'data-table-summary',
      expect.stringMatching(/^data-table-view-switch/)
    ]);
  });

  it('is not there when a page passes none', () => {
    renderTable();
    expect(document.querySelector('.data-table-summary')).not.toBeInTheDocument();
  });
});

// A list in the page's own order (a ledger, the trade log) sorts nothing,
// but still says how many rows it holds and still offers the switch.
describe('DataTable toolbar on a list that does not sort', () => {
  it('shows no sort controls, but the summary and the Table | Cards switch', () => {
    const { container } = renderTable({
      sortable: false,
      summary: <span>12 trades</span>,
      onArrangementChange: vi.fn()
    });
    expect(screen.getByText('12 trades').closest('.data-table-summary')).not.toBeNull();
    expect(screen.getByRole('group', { name: 'View' })).toBeInTheDocument();
    // No chips row, no header buttons, no sort hint.
    expect(screen.queryByText('Sorted by')).toBeNull();
    expect(within(screen.getByRole('table')).queryAllByRole('button')).toHaveLength(0);
    expect(container.querySelector('.sort-reset')).toBeNull();
    // The column headers are plain cells.
    expect(screen.getByRole('columnheader', { name: 'Price' })).toBeInTheDocument();
  });

  it('draws no toolbar when there is no summary and no switch either', () => {
    const { container } = renderTable({ sortable: false });
    expect(container.querySelector('.data-table-toolbar')).toBeNull();
    expect(screen.getByRole('table')).toBeInTheDocument();
  });

  it('keeps the toolbar through a re-query, and drops it with an error', () => {
    const { rerender } = renderTable({ sortable: false, summary: <span>3 trades</span>, onArrangementChange: vi.fn() });
    rerender(<DataTable {...tableProps({ sortable: false, rows: [], loading: true, summary: <span>3 trades</span>, onArrangementChange: vi.fn() })} />);
    expect(document.querySelector('.data-table-toolbar')).not.toBeNull();
    rerender(
      <DataTable
        {...tableProps({ sortable: false, summary: <span>3 trades</span>, onArrangementChange: vi.fn(), error: <div role="alert">No answer</div> })}
      />
    );
    expect(document.querySelector('.data-table-toolbar')).toBeNull();
  });
});

// The row's own controls (docs/design/direction.md, section 6.19): a column
// with `card: 'actions'` is the trailing column of the table, right-aligned,
// and the foot of the card with no label over it.
describe('DataTable actions column', () => {
  const ACTION_COLUMNS = [
    { key: 'name', label: 'Item', sortable: true, card: 'title' },
    { key: 'price', label: 'Price', numeric: true, sortable: true, card: 'emphasis' },
    { key: 'volume', label: 'Volume', numeric: true, card: 'line' },
    {
      key: 'actions',
      label: 'Actions',
      card: 'actions',
      render: (row) => (
        <span className="rs-row-actions">
          <button type="button">Edit {row.name}</button>
          <button type="button">Remove {row.name}</button>
        </span>
      )
    }
  ];

  it('is the last column of the table, right-aligned, headed by its label', () => {
    render(<DataTable columns={ACTION_COLUMNS} rows={ROWS} rowKey={rowKey} caption="Sample" sortable={false} />);
    const headers = screen.getAllByRole('columnheader');
    expect(headers.at(-1)).toHaveTextContent('Actions');
    const cells = within(screen.getByRole('row', { name: /Abyssal whip/ })).getAllByRole('cell');
    expect(cells.at(-1)).toHaveClass('data-table-actions');
    expect(within(cells.at(-1)).getByRole('button', { name: 'Edit Abyssal whip' })).toBeInTheDocument();
    // Not a figure: the column carries no numeric class.
    expect(cells.at(-1)).not.toHaveClass('data-table-num');
  });

  it('is the foot of the card, after the receipt, with no label over the buttons', () => {
    render(
      <DataTable columns={ACTION_COLUMNS} rows={ROWS} rowKey={rowKey} caption="Sample" arrangement="cards" sortable={false} />
    );
    const card = screen.getAllByRole('article')[0];
    const foot = card.querySelector('.data-table-card-actions');
    expect(foot).not.toBeNull();
    expect(within(foot).getByRole('button', { name: 'Remove Abyssal whip' })).toBeInTheDocument();
    // No dt names it: the receipt above holds the lines, and only those.
    expect(foot.querySelectorAll('dt')).toHaveLength(0);
    expect(within(foot).queryByText('Actions')).not.toBeInTheDocument();
    expect(card.querySelector('.data-table-card-lines').compareDocumentPosition(foot)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it('is never a sort control, and cards without the column draw no foot', () => {
    render(
      <DataTable columns={ACTION_COLUMNS} rows={ROWS} rowKey={rowKey} caption="Sample" arrangement="cards" />
    );
    const toolbar = screen.getByRole('group', { name: 'Sort columns' });
    expect(within(toolbar).queryByRole('button', { name: /^Actions/ })).not.toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: /^Price/ })).toBeInTheDocument();

    cleanup();
    renderTable({ arrangement: 'cards' });
    expect(document.querySelector('.data-table-card-actions')).toBeNull();
  });

  it('holds its shape while the cards load', () => {
    render(
      <DataTable columns={ACTION_COLUMNS} rows={[]} rowKey={rowKey} caption="Sample" arrangement="cards" loading loadingLabel="Loading" sortable={false} />
    );
    expect(document.querySelectorAll('.data-table-skeleton-actions')).toHaveLength(6);
  });
});

// #1245: a page that chases pages until a just-saved row is on the list hands
// the row to `scrollToRow` as one request, and the table brings it into view.
// The row is found by its `data-row-key`, so the active sort is whatever it
// is; one request scrolls once, and later re-queries never yank the view
// back. jsdom does not implement scrollIntoView, so the stub records who was
// asked to scroll.
describe('DataTable scroll to row', () => {
  const scrollCalls = [];

  function stubScrollIntoView() {
    scrollCalls.length = 0;
    HTMLElement.prototype.scrollIntoView = function scrollIntoViewStub(options) {
      scrollCalls.push({ element: this, options });
    };
  }

  afterEach(() => {
    delete HTMLElement.prototype.scrollIntoView;
    cleanup();
  });

  it('marks every rendered row and card with its data-row-key', () => {
    renderTable();
    expect(screen.getByRole('row', { name: /Coal/ })).toHaveAttribute('data-row-key', '3');
    cleanup();
    renderTable({ arrangement: 'cards' });
    expect(screen.getByText('Coal').closest('li')).toHaveAttribute('data-row-key', '3');
  });

  it('brings the requested row into view once, then rests through re-queries', () => {
    stubScrollIntoView();
    const { rerender } = renderTable();
    expect(scrollCalls).toHaveLength(0);

    const request = { key: 3 };
    rerender(<DataTable {...tableProps({ scrollToRow: request })} />);
    const row = screen.getByRole('row', { name: /Coal/ });
    expect(scrollCalls).toEqual([{ element: row, options: { block: 'nearest' } }]);

    // The same request again — the list re-renders after a refresh — never
    // asks for a second scroll.
    rerender(
      <DataTable
        {...tableProps({
          rows: [...ROWS, { id: 4, name: 'Iron ore', price: 5, volume: 1, profit: 1, notes: 'mine' }],
          scrollToRow: request,
        })}
      />
    );
    expect(scrollCalls).toHaveLength(1);

    // A new request asks again, even for the row it named before.
    rerender(<DataTable {...tableProps({ scrollToRow: { key: 3 } })} />);
    expect(scrollCalls).toHaveLength(2);
    expect(scrollCalls[1].element).toBe(row);
  });

  it('finds the row wherever the page\u2019s own sort put it', () => {
    stubScrollIntoView();
    const { rerender } = renderTable();
    // The page sorts in memory and hands the order back: the chased row is
    // last here, where the default order had it first.
    const reordered = [...ROWS].reverse();
    rerender(<DataTable {...tableProps({ rows: reordered, scrollToRow: { key: 1 } })} />);
    const row = screen.getByRole('row', { name: /Abyssal whip/ });
    expect(scrollCalls).toEqual([{ element: row, options: { block: 'nearest' } }]);
  });

  it('brings the requested card into view', () => {
    stubScrollIntoView();
    const { rerender } = renderTable({ arrangement: 'cards' });
    rerender(<DataTable {...tableProps({ arrangement: 'cards', scrollToRow: { key: 2 } })} />);
    const card = screen.getByText('Rune platebody').closest('li');
    expect(scrollCalls).toEqual([{ element: card, options: { block: 'nearest' } }]);
  });

  it('does nothing for a key that is not on the list, and never without the API', () => {
    // No stub: jsdom's missing scrollIntoView is skipped, not thrown over.
    renderTable({ scrollToRow: { key: 99 } });
    expect(screen.getByRole('row', { name: /Coal/ })).toBeInTheDocument();
    expect(HTMLElement.prototype.scrollIntoView).toBeUndefined();
  });

  it('moves the windowed frame so a slice beyond it mounts, then scrolls', () => {
    stubScrollIntoView();
    const rows = Array.from({ length: 500 }, (_, i) => ({
      id: i + 1,
      name: `Item ${i + 1}`,
      price: 100 + i,
      volume: 1,
      profit: 1,
      notes: 'bulk',
    }));
    const { rerender, container } = render(
      <DataTable columns={COLUMNS} rows={rows} rowKey={rowKey} caption="Long list" />
    );
    const frame = container.querySelector('.data-table-scroll');
    // The slice at the top is mounted; row 450 is not.
    expect(container.querySelector('[data-row-key="450"]')).toBeNull();

    rerender(
      <DataTable columns={COLUMNS} rows={rows} rowKey={rowKey} caption="Long list" scrollToRow={{ key: 450 }} />
    );
    // The row's slice is not mounted yet, so the frame is moved near it — the
    // browser's scroll event (jsdom: fired by hand) moves the window, and the
    // run that follows scrolls the row the rest of the way into view.
    expect(frame.scrollTop).toBeGreaterThan(0);
    fireEvent.scroll(frame);
    const row = container.querySelector('[data-row-key="450"]');
    expect(row).not.toBeNull();
    expect(scrollCalls).toEqual([{ element: row, options: { block: 'nearest' } }]);
  });
});
