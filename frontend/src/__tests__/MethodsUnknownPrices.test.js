import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Methods from '../pages/Methods';

// The backend (issue 243) answers null economics with prices_known: false
// when any entry price is unknown. The page must reuse the missing-data
// marker (—) everywhere, never fold an unknown price in as 0 gp.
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
    { id: 2353, name: 'Steel bar', quantity: 1, price: 1324, total: 1324, wiki_url: null }
  ],
  prices_known: false,
  profitPerIteration: null,
  profitPerHour: null,
  xpPerHour: 1750,
  base_xp: 17.5,
  iterations_per_hour: 100
};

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
    { id: 2353, name: 'Steel bar', quantity: 1, price: 1324, total: 1324, wiki_url: null }
  ],
  prices_known: true,
  profitPerIteration: 445,
  profitPerHour: 111250,
  xpPerHour: 43750,
  base_xp: 17.5,
  iterations_per_hour: 250
};

function mathRowValue(detail, labelPattern) {
  const row = Array.from(detail.querySelectorAll('.math-row')).find((r) =>
    labelPattern.test(r.textContent)
  );
  expect(row, `no math row for ${labelPattern}`).not.toBeUndefined();
  // The value is the second span; the label is the first.
  return row.querySelectorAll('span')[row.querySelectorAll('span').length - 1].textContent;
}

describe('Methods page with unknown prices (issue 243)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getMethodsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
    api.getMethods.mockResolvedValue({
      data: { methods: [UNPRICED_METHOD, PRICED_METHOD], total: 2 }
    });
  });

  it('shows the missing marker in the list row instead of a folded figure', async () => {
    render(
      <MemoryRouter>
        <Methods />
      </MemoryRouter>
    );

    const unpricedRow = await screen.findByRole('button', { name: /Relic barrow/ });
    // Inputs are unknown (—), outputs are fully priced (1.32k gp).
    expect(unpricedRow.querySelector('.method-row-values').textContent).toBe(
      'IN — → OUT 1.32k gp'
    );
    const profit = unpricedRow.querySelector('.method-row-profit');
    expect(profit.textContent).toBe('—');
    expect(profit.className).toContain('trend-neutral');

    // A fully priced neighbour keeps its exact figures.
    const pricedRow = screen.getByRole('button', { name: /Steel bars priced/ });
    expect(pricedRow.querySelector('.method-row-profit').textContent).toContain('111k');
  });

  it('renders the detail math with the missing marker, never a fabricated figure', async () => {
    const { container } = render(
      <MemoryRouter>
        <Methods />
      </MemoryRouter>
    );

    await userEvent.click(await screen.findByRole('button', { name: /Relic barrow/ }));
    const detail = container.querySelector('.method-detail');
    expect(detail).not.toBeNull();

    // The unpriced line keeps — for price and total.
    const relicRow = Array.from(detail.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent.includes('Unpriced relic')
    );
    expect(relicRow.textContent).toContain('—');
    expect(relicRow.textContent).not.toContain('0 gp');

    // The inputs total is missing, not zero; the known outputs still sum.
    const totals = Array.from(detail.querySelectorAll('.io-total-row')).map(
      (tr) => tr.textContent
    );
    expect(totals.some((t) => t.includes('Inputs total') && t.includes('—'))).toBe(true);
    expect(totals.some((t) => t.includes('Outputs total') && t.includes('1,324 gp'))).toBe(true);

    // Math: known output sum − missing input sum stays missing.
    expect(mathRowValue(detail, /profit per iteration/)).toBe('1,324 gp − — = —');
    expect(mathRowValue(detail, /iterations\/hr/)).toBe('—/hr');
    // XP never depended on prices: stays exact.
    expect(mathRowValue(detail, /XP per hour/)).toBe('1,750 xp/hr');
    // The wiki's stated profit cross-check survives next to the gap.
    expect(mathRowValue(detail, /Wiki estimate/)).toBe('500,000 gp/hr');

    // Nothing in the detail presents a folded exact figure: no table cell
    // reads '0 gp' (a folded unknown) and the folded hourly is gone.
    const cells = Array.from(detail.querySelectorAll('td')).map((td) => td.textContent);
    expect(cells).not.toContain('0 gp');
    expect(detail.textContent).not.toContain('132,400');
  });

  it('keeps exact economics for a method whose prices are all known', async () => {
    const { container } = render(
      <MemoryRouter>
        <Methods />
      </MemoryRouter>
    );

    const pane = () => container.querySelector('.methods-list-pane');
    await userEvent.click(await screen.findByRole('button', { name: /Steel bars priced/ }));
    const detail = container.querySelector('.method-detail');
    expect(detail).not.toBeNull();

    expect(mathRowValue(detail, /profit per iteration/)).toBe('1,324 gp − 879 gp = 445 gp');
    expect(mathRowValue(detail, /iterations\/hr/)).toBe('111,250 gp/hr');
    // The list row keeps its exact compact profit (scoped to the list pane:
    // the open tab's close button also matches the name).
    const pricedRow = within(pane()).getByRole('button', { name: /Steel bars priced/ });
    expect(pricedRow.querySelector('.method-row-profit').textContent).toContain('111k');
  });
});
