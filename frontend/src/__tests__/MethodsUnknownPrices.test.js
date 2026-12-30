import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Methods from '../pages/Methods';

// A bare method, for the fixtures below.
const method = (overrides) => ({ id: 90, name: 'Method', inputs: [], outputs: [], requirements: [], ...overrides });

// The backend (issue 243) answers null economics with prices_known: false
// when any entry price is unknown, and (issue #397, shown by #461) the
// after-tax figures beside the before-tax ones: taxPerIteration,
// profitPerIterationAfterTax and profitPerHourAfterTax. The page must reuse
// the missing-data marker (—) everywhere, never fold an unknown price in as
// 0 gp, and must show the after-tax figures beside the before-tax ones.

// A Grand Exchange sale pays floor(2% of the unit price) per item; nothing
// below 50 gp does (backend/src/services/geTax.js).
const UNPRICED_METHOD = {
  id: 91,
  slug: 'relic-barrow',
  name: 'Relic barrow',
  source: 'wiki-mmg',
  members: true,
  skill: 'Smithing',
  category: 'processing',
  description: '',
  requirements: [],
  wiki_url: null,
  intensity: 'Low',
  stated_profit: 500000,
  inputs: [
    { id: 7777, name: 'Unpriced relic', quantity: 1, price: null, total: null, wiki_url: null }
  ],
  outputs: [
    // The output is priced, so the route works its own tax out; the method's
    // figures stay null because an input is not.
    { id: 2353, name: 'Steel bar', quantity: 1, price: 1324, total: 1324, wiki_url: null, tax: 26, totalAfterTax: 1298 }
  ],
  prices_known: false,
  profitPerIteration: null,
  taxPerIteration: null,
  profitPerIterationAfterTax: null,
  profitPerHour: null,
  profitPerHourAfterTax: null,
  xpPerHour: 1750,
  base_xp: 17.5,
  iterations_per_hour: 100
};

// Fully priced: a steel bar sells for 1,324 gp, so the sale pays 26 gp of tax
// (floor(1,324 × 2%)) and the after-tax figures sit 26 gp below the rest.
const PRICED_METHOD = {
  id: 92,
  slug: 'steel-bars-priced',
  name: 'Steel bars priced',
  source: 'seed',
  members: false,
  skill: 'Smithing',
  category: 'processing',
  description: '',
  requirements: [],
  wiki_url: null,
  intensity: null,
  stated_profit: null,
  inputs: [
    { id: 440, name: 'Iron ore', quantity: 1, price: 545, total: 545, wiki_url: null },
    { id: 453, name: 'Coal', quantity: 2, price: 167, total: 334, wiki_url: null }
  ],
  outputs: [
    {
      id: 2353,
      name: 'Steel bar',
      quantity: 1,
      price: 1324,
      total: 1324,
      wiki_url: null,
      tax: 26,
      totalAfterTax: 1298
    }
  ],
  prices_known: true,
  profitPerIteration: 445,
  taxPerIteration: 26,
  profitPerIterationAfterTax: 419,
  profitPerHour: 111250,
  profitPerHourAfterTax: 104750,
  xpPerHour: 43750,
  base_xp: 17.5,
  iterations_per_hour: 250
};

// The same answer without the after-tax fields (an older route): every
// after-tax figure is unknown and must read as the em dash, never as the
// before-tax figure and never as 0.
const BEFORE_TAX_ONLY_METHOD = { ...PRICED_METHOD, id: 93, name: 'Before tax only' };
delete BEFORE_TAX_ONLY_METHOD.taxPerIteration;
delete BEFORE_TAX_ONLY_METHOD.profitPerIterationAfterTax;
delete BEFORE_TAX_ONLY_METHOD.profitPerHourAfterTax;
BEFORE_TAX_ONLY_METHOD.outputs = BEFORE_TAX_ONLY_METHOD.outputs.map((entry) => {
  const rest = { ...entry };
  delete rest.tax;
  delete rest.totalAfterTax;
  return rest;
});

// The page reads the app layout (Ledger: the table arrangement, so a row's
// cells can be checked one by one). Outside the shell it has no data status
// to compare its own figures with.
function renderMethods() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <Methods />
      </LayoutProvider>
    </MemoryRouter>
  );
}

const rows = (container) => [...container.querySelectorAll('tbody tr')];
const rowOf = (container, name) => {
  const row = rows(container).find((tr) => tr.textContent.includes(name));
  expect(row, `no row for ${name}`).not.toBeUndefined();
  return row;
};
// A list row's cells, by their column header.
const cellsByHeader = (container, row) => {
  // A sortable header carries its arrow (▲/▼) in its text; the name is the rest.
  const headers = [...container.querySelectorAll('thead th')].map((th) =>
    th.textContent.replace(/[▲▼]/g, '').trim()
  );
  const cells = [...row.querySelectorAll('td')];
  return Object.fromEntries(headers.map((header, index) => [header, cells[index]]));
};
// The row of the named method, and the button in it that opens the method.
const listRoot = (container) => container.querySelector('.methods-list');
const openButton = (container, name) =>
  within(rowOf(listRoot(container), name)).getByRole('button', { name: 'Open this method' });
// The strip's tile whose label starts with these words.
const tileByLabel = (detail, label) =>
  within(detail)
    .getAllByText((content, element) => element.classList.contains('stat-label') && content.startsWith(label))
    .at(-1)
    .closest('.stat');
const tileValue = (detail, label) => tileByLabel(detail, label).querySelector('.stat-value');

describe('Methods page with unknown prices (issue 243) and the after-tax figures (#461)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getMethodsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
    api.getMethods.mockResolvedValue({
      data: { methods: [UNPRICED_METHOD, PRICED_METHOD], total: 2 }
    });
  });

  it('shows the missing marker in the list row instead of a folded figure, and the after-tax figures beside the rest', async () => {
    const { container } = renderMethods();

    await screen.findAllByRole('button', { name: 'Open this method' });
    const unpriced = cellsByHeader(listRoot(container), rowOf(listRoot(container), 'Relic barrow'));
    for (const header of ['Profit / hour after tax (gp)', 'Profit / hour (gp)', 'Profit / iteration (gp)']) {
      expect(unpriced[header].textContent, header).toBe('—');
      expect(unpriced[header].querySelector('.rs-figure--unknown'), header).not.toBeNull();
    }
    // The wiki's stated figure is the wiki's own and survives beside the gap,
    // in the plain ink.
    expect(unpriced['Wiki stated / hour (gp)'].textContent).toBe('500k');
    expect(unpriced['Wiki stated / hour (gp)'].querySelector('.trend-positive, .trend-negative')).toBeNull();

    // A fully priced neighbour keeps its figures: the after-tax one below the
    // before-tax one, both with their sign, and the tax the route worked out.
    const priced = cellsByHeader(listRoot(container), rowOf(listRoot(container), 'Steel bars priced'));
    expect(priced['Profit / hour after tax (gp)'].textContent).toBe('+105k');
    expect(priced['Profit / hour after tax (gp)'].querySelector('.trend-positive')).not.toBeNull();
    expect(priced['Profit / hour (gp)'].textContent).toBe('+111k');
    expect(priced['Profit / iteration (gp)'].textContent).toBe('+445');
    expect(priced['Wiki stated / hour (gp)'].textContent).toBe('—');
  });

  it('reads an answer without the after-tax fields as unknown after tax, never as the before-tax figure or 0', async () => {
    api.getMethods.mockResolvedValue({
      data: { methods: [BEFORE_TAX_ONLY_METHOD], total: 1 }
    });
    const { container } = renderMethods();

    await screen.findByRole('button', { name: 'Open this method' });
    const row = cellsByHeader(listRoot(container), rowOf(listRoot(container), 'Before tax only'));
    expect(row['Profit / hour after tax (gp)'].textContent).toBe('—');
    expect(row['Profit / hour (gp)'].textContent).toBe('+111k');

    await userEvent.click(screen.getByRole('button', { name: 'Open this method' }));
    const detail = container.querySelector('.method-detail');
    expect(tileValue(detail, 'Profit / hour after tax').textContent).toBe('—');
    expect(tileValue(detail, 'Tax per iteration').textContent).toBe('—');
    expect(tileValue(detail, 'Profit per iteration').textContent).toBe('—');
    expect(tileValue(detail, 'Profit / hour before tax').textContent).toBe('+111,250 gp');
  });

  it('renders the detail with the missing marker, never a fabricated figure', async () => {
    const { container } = renderMethods();

    await screen.findAllByRole('button', { name: 'Open this method' });
    await userEvent.click(openButton(container, 'Relic barrow'));
    const detail = container.querySelector('.method-detail');
    expect(detail).not.toBeNull();

    // The unpriced line keeps — for price and total.
    const relicRow = Array.from(detail.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent.includes('Unpriced relic')
    );
    expect(relicRow.textContent).toContain('—');
    expect(relicRow.textContent).not.toContain('0 gp');

    // The inputs total is missing, not zero; the known outputs still sum.
    const totals = Array.from(detail.querySelectorAll('tfoot th')).map((th) => {
      const cells = [...th.parentElement.querySelectorAll('td')].map((td) => td.textContent);
      return `${th.textContent}: ${cells.join(' / ')}`;
    });
    expect(totals).toContain('Inputs total: —');
    // The outputs are priced, so their own tax is worked out; the method's
    // figures (the tiles below) stay missing because an input is not.
    expect(totals).toContain('Outputs total: 1,324 gp / 26 gp / 1,298 gp');

    // The answers: known output sum − missing input sum stays missing, after
    // tax and before it; the tax is unknown with the prices.
    expect(tileValue(detail, 'Profit per iteration').textContent).toBe('—');
    expect(tileValue(detail, 'Profit / hour after tax').textContent).toBe('—');
    expect(tileValue(detail, 'Profit / hour before tax').textContent).toBe('—');
    expect(tileValue(detail, 'Tax per iteration').textContent).toBe('—');
    // XP never depended on prices: stays exact.
    expect(tileValue(detail, 'XP / hour').textContent).toBe('1,750 xp');
    // The wiki's stated profit cross-check survives next to the gap.
    expect(tileValue(detail, "Wiki's profit / hour").textContent).toBe('500,000 gp');

    // Nothing in the detail presents a folded exact figure: no table cell
    // reads '0 gp' (a folded unknown) and the folded hourly is gone.
    const cells = Array.from(detail.querySelectorAll('td')).map((td) => td.textContent);
    expect(cells).not.toContain('0 gp');
    expect(detail.textContent).not.toContain('132,400');
  });

  it('keeps exact economics for a method whose prices are all known: the after-tax figures below the rest', async () => {
    const { container } = renderMethods();

    await screen.findAllByRole('button', { name: 'Open this method' });
    await userEvent.click(openButton(container, 'Steel bars priced'));
    const detail = container.querySelector('.method-detail');
    expect(detail).not.toBeNull();

    expect(tileValue(detail, 'Profit per iteration').textContent).toBe('+419 gp');
    expect(within(tileByLabel(detail, 'Profit per iteration')).getByText(/before tax/).textContent).toBe(
      'after tax · +445 gp before tax'
    );
    expect(tileValue(detail, 'Profit / hour after tax').textContent).toBe('+104,750 gp');
    expect(tileValue(detail, 'Profit / hour before tax').textContent).toBe('+111,250 gp');
    expect(tileValue(detail, 'Tax per iteration').textContent).toBe('26 gp');
    // Each answer says what kind of figure it is.
    expect(within(tileByLabel(detail, 'Profit / hour after tax')).getByText('live-computed')).toHaveClass(
      'rs-badge'
    );
    expect(within(tileByLabel(detail, "Wiki's profit / hour")).getByText('wiki-stated')).toHaveClass('rs-badge');
    // The line shows its tax and what it comes to after it; the totals agree.
    // (These fixtures carry no basis fields — an older route's shape — so the
    // kind·age and guide cells are the em dash; the price is still shown.)
    const outputs = Array.from(detail.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent.includes('Steel bar')
    );
    const outputCells = [...outputs.querySelectorAll('td')].map((td) => td.textContent);
    expect(outputCells.slice(1)).toEqual(['1', '1,324', '—', '—', '1,324', '26', '1,298']);
    const totals = Array.from(detail.querySelectorAll('tfoot th')).map((th) => {
      const cells = [...th.parentElement.querySelectorAll('td')].map((td) => td.textContent);
      return `${th.textContent}: ${cells.join(' / ')}`;
    });
    expect(totals).toContain('Inputs total: 879 gp');
    expect(totals).toContain('Outputs total: 1,324 gp / 26 gp / 1,298 gp');

    // The list row keeps its exact figures (scoped to the list: the open
    // tab's close button and the detail also carry the name).
    const row = rowOf(container.querySelector('.methods-list'), 'Steel bars priced');
    const listCells = cellsByHeader(container.querySelector('.methods-list'), row);
    expect(listCells['Profit / hour after tax (gp)'].textContent).toBe('+105k');
    expect(listCells['Profit / hour (gp)'].textContent).toBe('+111k');
  });

  it('an output sold under 50 gp owes no tax: its tax is a real 0, while an unpriced line’s is unknown', async () => {
    api.getMethods.mockResolvedValue({
      data: {
        methods: [
          method({
            id: 95,
            name: 'Exempt output',
            inputs: [],
            outputs: [
              { id: 884, name: 'Iron arrow', quantity: 1, price: 45, total: 45, wiki_url: null, tax: 0, totalAfterTax: 45 },
              // The route's shape for an unpriced output: no tax worked out
              // (its 0 means none worked out, not none owed) and no total after tax.
              { id: 1, name: 'Unpriced arrow', quantity: 1, price: null, total: null, wiki_url: null, tax: 0, totalAfterTax: null }
            ],
            prices_known: false,
            profitPerIteration: null,
            taxPerIteration: null,
            profitPerIterationAfterTax: null,
            profitPerHour: null,
            profitPerHourAfterTax: null
          })
        ],
        total: 1
      }
    });
    const { container } = renderMethods();
    await screen.findAllByRole('button', { name: 'Open this method' });
    await userEvent.click(screen.getByRole('button', { name: 'Open this method' }));
    const cellsOf = (name) => {
      const row = [...container.querySelectorAll('.method-detail tbody tr')].find((tr) =>
        tr.textContent.includes(name)
      );
      return [...row.querySelectorAll('td')].map((td) => td.textContent).slice(1);
    };
    // The fixtures carry no basis fields (an older route's shape), so the
    // kind·age and guide cells read as the em dash beside each price.
    expect(cellsOf('Iron arrow')).toEqual(['1', '45', '—', '—', '45', '0', '45']);
    expect(cellsOf('Unpriced arrow')).toEqual(['1', '—', '—', '—', '—', '—', '—']);
    // The strip's tax is the route's own figure: unknown with the prices.
    expect(tileValue(container.querySelector('.method-detail'), 'Tax per iteration').textContent).toBe('—');
  });

  it('opens the clicked method, not the wiki page, and links its name to the wiki', async () => {
    const linked = {
      ...PRICED_METHOD,
      id: 94,
      name: 'Linked method',
      wiki_url: 'https://runescape.wiki/w/Money-making_guide/Smithing'
    };
    api.getMethods.mockResolvedValue({ data: { methods: [linked], total: 1 } });
    const { container } = renderMethods();

    await screen.findByRole('link', { name: 'Linked method' });
    expect(container.querySelector('.method-detail')).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: 'Linked method' }));
    // The link is the target, not the row: nothing opened.
    expect(container.querySelector('.method-detail')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Open this method' }));
    expect(container.querySelector('.method-detail')).not.toBeNull();
    // The detail's header carries the wiki link, as an outline button.
    const header = container.querySelector('.method-header');
    expect(within(header).getByRole('link', { name: 'View on wiki' })).toHaveAttribute(
      'href',
      linked.wiki_url
    );
    expect(within(header).getByRole('link', { name: 'View on wiki' })).toHaveClass('ds-btn');
  });
});
