import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import DataTable, { windowRange } from '../components/DataTable';

// The regression pin for #875: a long list (the Screener loads 7,312 items in
// chunks of 200) must not mount every loaded row. The component windows the
// rendered slice around its scroll viewport; the exact numbers are its own,
// so these tests pin what the player needs: far fewer nodes than rows, the
// right rows around the scroll, and the whole list still reserved.

const COLUMNS = [
  { key: 'name', label: 'Item', sortable: true, card: 'title' },
  { key: 'price', label: 'Price', numeric: true, sortable: true, card: 'emphasis' },
  { key: 'volume', label: 'Volume', numeric: true, sortable: true, card: 'line' },
];

const TOTAL = 7312;

const manyRows = (count) =>
  Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    name: `Item ${i + 1}`,
    price: 100 + i,
    volume: 1000 + i,
  }));

const rowKey = (row) => row.id;

function renderTable(props = {}) {
  return render(
    <DataTable
      columns={COLUMNS}
      rows={manyRows(TOTAL)}
      rowKey={rowKey}
      caption="Long list"
      {...props}
    />
  );
}

// jsdom has no layout: the scroll frame reports a viewport only when the test
// gives it one, and the component falls back to its default row height.
function scrollTo(container, top, viewport = 400) {
  const scroll = container.querySelector('.data-table-scroll');
  Object.defineProperty(scroll, 'clientHeight', { configurable: true, value: viewport });
  scroll.scrollTop = top;
  fireEvent.scroll(scroll);
  return scroll;
}

const tableRows = (container) => [...container.querySelectorAll('tbody tr.data-table-row')];
const cardItems = (container) => [...container.querySelectorAll('.data-table-card-item')];
const spacers = (container) => [...container.querySelectorAll('tbody tr.data-table-spacer')];

describe('windowRange', () => {
  it('mounts the rows around the viewport and reserves the rest', () => {
    const range = windowRange({
      count: 1000,
      scrollTop: 3200,
      viewportHeight: 320,
      itemHeight: 32,
      overscan: 4,
    });
    expect(range.start).toBe(96); // 100 - 4
    expect(range.end).toBe(115); // 100 + (ceil(320/32) + 1) + 4
    expect(range.top).toBe(96 * 32);
    expect(range.bottom).toBe((1000 - 115) * 32);
  });

  it('counts grid items per row and keeps the slice on row boundaries', () => {
    const range = windowRange({
      count: 100,
      scrollTop: 300,
      viewportHeight: 200,
      itemHeight: 100,
      perRow: 3,
      overscan: 1,
    });
    expect(range.start % 3).toBe(0);
    expect(range.end % 3).toBe(0);
    expect(range.start).toBe(6); // row 3 minus one row, x3
    expect(range.top).toBe(2 * 100);
  });

  it('shows the whole list when it fits, and clamps past the end', () => {
    expect(
      windowRange({ count: 5, scrollTop: 0, viewportHeight: 600, itemHeight: 32 })
    ).toMatchObject({ start: 0, end: 5, top: 0, bottom: 0 });

    const atEnd = windowRange({
      count: 100,
      scrollTop: 999999,
      viewportHeight: 300,
      itemHeight: 30,
    });
    expect(atEnd.end).toBe(100);
    expect(atEnd.bottom).toBe(0);
  });

  it('has nothing to window without rows, a viewport or an item height', () => {
    expect(windowRange({ count: 0, viewportHeight: 600, itemHeight: 32 })).toEqual({
      start: 0,
      end: 0,
      top: 0,
      bottom: 0,
    });
    expect(windowRange({ count: 50, viewportHeight: 0, itemHeight: 32 }).end).toBe(50);
    expect(windowRange({ count: 50, viewportHeight: 600, itemHeight: 0 }).end).toBe(50);
  });
});

describe('DataTable windowing (#875)', () => {
  it('mounts only a window of a long table, not every loaded row', () => {
    const { container } = renderTable();
    expect(tableRows(container).length).toBeGreaterThan(0);
    expect(tableRows(container).length).toBeLessThan(200);
    expect(screen.queryByText('Item 1')).toBeInTheDocument();
    expect(screen.queryByText(`Item ${TOTAL}`)).not.toBeInTheDocument();
  });

  it('mounts only a window of a long card grid', () => {
    const { container } = renderTable({ arrangement: 'cards', onEndReached: () => {} });
    expect(cardItems(container).length).toBeGreaterThan(0);
    expect(cardItems(container).length).toBeLessThan(200);
  });

  it('keeps every row reachable: the spacers reserve the whole list', () => {
    const { container } = renderTable();
    const [top, bottom] = spacers(container);
    expect(top).toBeDefined();
    expect(bottom).toBeDefined();
    const mounted = tableRows(container).length;
    const reserved =
      (parseInt(top.querySelector('td').style.height, 10) || 0) +
      (parseInt(bottom.querySelector('td').style.height, 10) || 0) +
      mounted * 32; // the fallback height jsdom measures nothing against
    expect(reserved).toBe(TOTAL * 32);
  });

  it('moves the window with the scroll, keeping rows in the list order', () => {
    const { container } = renderTable();
    expect(screen.queryByText('Item 1001')).not.toBeInTheDocument();

    scrollTo(container, 32 * 1000);
    expect(screen.getByText('Item 1001')).toBeInTheDocument();
    expect(screen.queryByText('Item 1')).not.toBeInTheDocument();

    const names = tableRows(container).map((row) => row.querySelector('td').textContent);
    const indexes = names.map((name) => Number(name.replace('Item ', '')));
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
    expect(indexes[0]).toBeLessThanOrEqual(1001);
    expect(indexes[indexes.length - 1]).toBeGreaterThanOrEqual(1001);
  });

  it('keeps the window where it was when the next chunk appends', () => {
    const rows = manyRows(1000);
    const { container, rerender } = render(
      <DataTable columns={COLUMNS} rows={rows} rowKey={rowKey} caption="Long list" />
    );
    scrollTo(container, 32 * 500);
    const firstMounted = tableRows(container)[0].textContent;
    const mountedBefore = tableRows(container).length;
    const [, bottomBefore] = spacers(container);
    const bottomHeight = parseInt(bottomBefore.querySelector('td').style.height, 10);

    rerender(
      <DataTable
        columns={COLUMNS}
        rows={[...rows, ...manyRows(200).map((row) => ({ ...row, id: row.id + 1000 }))]}
        rowKey={rowKey}
        caption="Long list"
      />
    );
    expect(tableRows(container)[0].textContent).toBe(firstMounted);
    expect(tableRows(container).length).toBe(mountedBefore);
    const [, bottomAfter] = spacers(container);
    expect(parseInt(bottomAfter.querySelector('td').style.height, 10)).toBe(bottomHeight + 200 * 32);
  });

  it('stays bounded when the arrangement switches with the whole list loaded', () => {
    const rows = manyRows(2000);
    const { container, rerender } = render(
      <DataTable columns={COLUMNS} rows={rows} rowKey={rowKey} caption="Long list" />
    );
    expect(tableRows(container).length).toBeLessThan(200);

    rerender(
      <DataTable
        columns={COLUMNS}
        rows={rows}
        rowKey={rowKey}
        caption="Long list"
        arrangement="cards"
        onEndReached={() => {}}
      />
    );
    expect(cardItems(container).length).toBeGreaterThan(0);
    expect(cardItems(container).length).toBeLessThan(200);

    rerender(<DataTable columns={COLUMNS} rows={rows} rowKey={rowKey} caption="Long list" />);
    expect(tableRows(container).length).toBeGreaterThan(0);
    expect(tableRows(container).length).toBeLessThan(200);
  });

  it('windows the cards by grid row, reserving the rest as padding', () => {
    const { container } = renderTable({ arrangement: 'cards', onEndReached: () => {} });
    const list = container.querySelector('.data-table-cards');
    expect(parseInt(list.style.paddingBottom, 10)).toBeGreaterThan(0);

    scrollTo(container, 180 * 100, 600);
    expect(screen.queryByRole('heading', { name: 'Item 1' })).not.toBeInTheDocument();
    // 100 - 8 overscan is the first mounted grid row.
    expect(within(cardItems(container)[0]).getByRole('heading', { name: 'Item 93' })).toBeInTheDocument();
  });

  it('keeps each row’s title id on the row it names, and the selection marks it', () => {
    const onRowClick = vi.fn();
    const { container } = renderTable({ onRowClick, selectedKey: 1001 });
    scrollTo(container, 32 * 1000);

    const row = screen.getByText('Item 1001').closest('tr');
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(row).toHaveAttribute('aria-rowindex', '1002');
    const details = within(row).getByRole('button', { name: 'View details' });
    const title = document.getElementById(details.getAttribute('aria-describedby'));
    expect(title).toHaveTextContent('Item 1001');
    fireEvent.click(details);
    expect(onRowClick).toHaveBeenCalledWith(expect.objectContaining({ id: 1001 }));
    expect(container.querySelector('table')).toHaveAttribute('aria-rowcount', String(TOTAL + 1));
  });

  it('still mounts a short list whole, with no spacers', () => {
    render(
      <DataTable
        columns={COLUMNS}
        rows={manyRows(3)}
        rowKey={rowKey}
        caption="Short list"
        onEndReached={() => {}}
      />
    );
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(tableRows(document.body)).toHaveLength(3);
    expect(spacers(document.body)).toHaveLength(0);
  });
});
