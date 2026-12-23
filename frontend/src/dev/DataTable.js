import { useState } from 'react';
import DataTable from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { SearchXIcon } from '../components/icons';
import { formatGp, formatNumber } from '../money';
import { SAMPLE_ITEMS } from '../mockups/sampleData';

// Sample columns: the same list drives the table and the cards. `card` says
// where a column lands in the cards arrangement ('none' keeps it table-only).
const COLUMNS = [
  { key: 'name', label: 'Item', card: 'title' },
  {
    key: 'price',
    label: 'Price',
    numeric: true,
    sortable: true,
    card: 'emphasis',
    render: (item) => formatGp(item.price, { compact: true }),
  },
  {
    key: 'volume',
    label: 'Volume',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => formatNumber(item.volume, { compact: true }),
  },
  {
    key: 'highAlch',
    label: 'High alch',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => formatGp(item.highAlch, { compact: true }),
  },
  {
    key: 'buyLimit',
    label: 'Buy limit',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (item) => formatNumber(item.buyLimit, { compact: true }),
  },
  {
    key: 'members',
    label: 'Members',
    card: 'line',
    render: (item) => (item.members ? 'Yes' : 'No'),
  },
];

// Module-level constant: useMultiSort expects a stable default.
const DEFAULT_SORT = [{ name: 'price', direction: 'desc' }];

const rowKey = (item) => item.id;

// The mixed case canOpenRow exists for: a price table's unresolved drop has
// no item id and no figures, so there is nothing to open - while the rows
// beside it still open. rowKey falls back to the name for such a row.
const MIXED_ITEMS = [
  ...SAMPLE_ITEMS.slice(0, 3),
  {
    id: null,
    name: 'Unresolved drop',
    icon: null,
    price: null,
    trend: 'neutral',
    volume: null,
    highAlch: null,
    buyLimit: null,
    members: true,
  },
];
const mixedRowKey = (item) => item.id ?? item.name;
const canOpenRow = (item) => item.id != null;

export default function DevDataTable() {
  const [selectedKey, setSelectedKey] = useState(null);
  const onRowClick = (item) => setSelectedKey((current) => (current === item.id ? null : item.id));

  // The first table shows the view switch a page gets when it listens for
  // the player's choice; the other sections pin one arrangement each.
  const [arrangement, setArrangement] = useState('table');

  return (
    <div className="dev-components">
      <h1>Shared data table</h1>

      <section aria-labelledby="data-table-table-heading">
        <h2 id="data-table-table-heading">With the view switch</h2>
        <DataTable
          columns={COLUMNS}
          rows={SAMPLE_ITEMS}
          rowKey={rowKey}
          caption="Sample items"
          defaultSort={DEFAULT_SORT}
          arrangement={arrangement}
          onArrangementChange={setArrangement}
          selectedKey={selectedKey}
          onRowClick={onRowClick}
        />
      </section>

      <section aria-labelledby="data-table-cards-heading">
        <h2 id="data-table-cards-heading">Cards arrangement</h2>
        <DataTable
          arrangement="cards"
          columns={COLUMNS}
          rows={SAMPLE_ITEMS}
          rowKey={rowKey}
          caption="Sample items"
          defaultSort={DEFAULT_SORT}
          selectedKey={selectedKey}
          onRowClick={onRowClick}
        />
      </section>

      <section aria-labelledby="data-table-can-open-row-heading">
        <h2 id="data-table-can-open-row-heading">Rows that cannot open (canOpenRow)</h2>
        <p>
          With <code>canOpenRow</code>, a row it rejects presents no action at all: it is not
          clickable, has no details button and no keyboard stop that would do nothing. The action
          column stays for the rows beside it that can open. Here the unresolved drop has no item
          id, so there is nothing to open.
        </p>
        <DataTable
          columns={COLUMNS}
          rows={MIXED_ITEMS}
          rowKey={mixedRowKey}
          caption="Mixed sample items (table)"
          defaultSort={DEFAULT_SORT}
          selectedKey={selectedKey}
          onRowClick={onRowClick}
          canOpenRow={canOpenRow}
        />
        <DataTable
          arrangement="cards"
          columns={COLUMNS}
          rows={MIXED_ITEMS}
          rowKey={mixedRowKey}
          caption="Mixed sample items (cards)"
          defaultSort={DEFAULT_SORT}
          selectedKey={selectedKey}
          onRowClick={onRowClick}
          canOpenRow={canOpenRow}
        />
      </section>

      <section aria-labelledby="data-table-loading-heading">
        <h2 id="data-table-loading-heading">Loading state</h2>
        <DataTable
          columns={COLUMNS}
          rows={[]}
          rowKey={rowKey}
          caption="Loading sample items"
          defaultSort={DEFAULT_SORT}
          loading
        />
      </section>

      <section aria-labelledby="data-table-empty-heading">
        <h2 id="data-table-empty-heading">Empty state</h2>
        <DataTable
          columns={COLUMNS}
          rows={[]}
          rowKey={rowKey}
          caption="No sample items"
          defaultSort={DEFAULT_SORT}
          empty={
            <EmptyState
              icon={SearchXIcon}
              title="No sample items"
              hint="The sample data is empty in this state."
            />
          }
        />
      </section>

      <section aria-labelledby="data-table-error-heading">
        <h2 id="data-table-error-heading">Error state</h2>
        <DataTable
          columns={COLUMNS}
          rows={[]}
          rowKey={rowKey}
          caption="Sample items"
          defaultSort={DEFAULT_SORT}
          error={<ErrorState message="The sample items could not be loaded." onRetry={() => {}} />}
        />
      </section>

      <section aria-labelledby="data-table-load-more-error-heading">
        <h2 id="data-table-load-more-error-heading">Infinite scroll: a failed next chunk</h2>
        <p>
          The next chunk failed: the rows stay and the owner&apos;s error node takes the loading
          line&apos;s place under them, with a Retry for that chunk.
        </p>
        <DataTable
          columns={COLUMNS}
          rows={SAMPLE_ITEMS}
          rowKey={rowKey}
          caption="Sample items"
          defaultSort={DEFAULT_SORT}
          onEndReached={() => {}}
          loadMoreError={
            <ErrorState message="The rest of this list did not load." onRetry={() => {}}>
              <p className="error-state-detail">Upstream unavailable</p>
            </ErrorState>
          }
        />
      </section>

      <section aria-labelledby="data-table-max-height-heading">
        <h2 id="data-table-max-height-heading">
          Scroll container height (--data-table-max-height, default 70vh)
        </h2>
        <p>
          The scroll container is sized by the <code>--data-table-max-height</code> CSS
          variable (default <code>70vh</code>). Override it on any ancestor; here it is
          set to a short <code>120px</code> so the table scrolls.
        </p>
        <div style={{ '--data-table-max-height': '120px' }}>
          <DataTable
            columns={COLUMNS}
            rows={SAMPLE_ITEMS}
            rowKey={rowKey}
            caption="--data-table-max-height (default 70vh)"
            defaultSort={DEFAULT_SORT}
          />
        </div>
      </section>
    </div>
  );
}