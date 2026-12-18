import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Calculators from '../pages/Calculators';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const SEARCH_RESULTS = {
  data: {
    items: [
      {
        id: 1342,
        name: 'Rune sword',
        icon: null,
        wiki_url: 'https://runescape.wiki/w/Rune_sword',
        current: { price: 18724 }
      }
    ]
  }
};

const RESULT = {
  item: {
    id: 1342,
    name: 'Rune sword',
    icon: null,
    wiki_url: 'https://runescape.wiki/w/Rune_sword',
    members: false
  },
  high_alch: { value: 12480, kind: 'wiki-stated' },
  ge_price: {
    value: 18724,
    kind: 'guide price (daily)',
    fetched_at: '2026-12-18T00:00:00.000Z',
    age_seconds: 300
  },
  nature_rune: {
    id: 562,
    name: 'Nature rune',
    price: 214,
    kind: 'guide price (daily)',
    fetched_at: '2026-12-18T00:00:00.000Z',
    age_seconds: 300
  },
  fire_rune: {
    id: 554,
    name: 'Fire rune',
    price: 4,
    kind: 'guide price (daily)',
    fetched_at: '2026-12-18T00:00:00.000Z',
    age_seconds: 300
  },
  charges: {
    per_item: 8.125,
    per_hour: 65,
    items_per_hour: 8,
    cost: 162.5,
    cost_default: 20,
    cost_kind: 'wiki-stated',
    wiki_stated_cost_per_item: 161.9
  },
  costs: { item: 18724, nature: 214, fire: 20, charges: 162.5, total: 19120.5 },
  profit_per_item: -6640.5,
  profit_per_hour: -53124,
  profit_kind: 'live-computed',
  machine_usable: true,
  warnings: [],
  assumptions: {
    items_per_hour: 8,
    machine_charges_per_hour: 65,
    nature_runes_per_item: 1,
    fire_runes_per_item: 5,
    max_ge_price: 500000,
    charge_cost_gp: 20
  },
  wiki: { page: 'Alchemiser', url: 'https://runescape.wiki/w/Alchemiser', accessed: '2026-12-18' }
};

function renderPage() {
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <Calculators />
      </LayoutProvider>
    </MemoryRouter>
  );
}

async function searchAndPick() {
  await userEvent.type(screen.getByRole('textbox', { name: /search items/i }), 'rune sword');
  await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
  await userEvent.click(await screen.findByRole('button', { name: /Rune sword/ }));
}

describe('Calculators (alchemiser)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.searchItems.mockResolvedValue(SEARCH_RESULTS);
    api.getAlchemiserCalc.mockResolvedValue({ data: RESULT });
  });

  it('searches, picks an item and shows the machine economics with kinds and ages', async () => {
    renderPage();
    await searchAndPick();

    expect(await screen.findByText('Profit per hour')).toBeInTheDocument();
    expect(api.getAlchemiserCalc).toHaveBeenCalledWith({ itemId: 1342 });

    // Kinds and ages are on the figures.
    expect(screen.getByText('wiki-stated')).toBeInTheDocument();
    expect(screen.getAllByText(/guide price \(daily\) · 5 min ago/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('live-computed').length).toBeGreaterThan(0);

    // The documented constants show their source, not a guess.
    expect(screen.getByText('8.125')).toBeInTheDocument();
    expect(screen.getByText(/wiki-documented · 8 items\/hr/)).toBeInTheDocument();
    expect(screen.getByText(/wiki.s own figure is about 162 gp per item in charges/)).toBeInTheDocument();
  });

  it('applies an edited charge-cost assumption and resets to the wiki default', async () => {
    renderPage();
    await searchAndPick();
    await screen.findByText('Profit per hour');

    const input = screen.getByLabelText(/machine charge cost/i);
    await userEvent.clear(input);
    await userEvent.type(input, '0');

    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342, charge_cost: '0' }),
      { timeout: 2000 }
    );

    await userEvent.click(screen.getByRole('button', { name: /reset to wiki default/i }));
    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342 }),
      { timeout: 2000 }
    );
  });

  it('shows an error with a retryable message when the calculation fails', async () => {
    api.getAlchemiserCalc.mockRejectedValueOnce(new Error('No Grand Exchange price for this item'));
    renderPage();
    await searchAndPick();
    expect(await screen.findByText('No Grand Exchange price for this item')).toBeInTheDocument();
  });

  it('warns when the item is above the machine’s Grand Exchange cap', async () => {
    api.getAlchemiserCalc.mockResolvedValue({
      data: {
        ...RESULT,
        machine_usable: false,
        warnings: ['The alchemiser cannot process items worth more than 500000 gp on the Grand Exchange']
      }
    });
    renderPage();
    await searchAndPick();
    expect(await screen.findByText('Cannot process')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/500000 gp/);
  });

  it('links the Alchemiser wiki page, attributes the wiki and says what it does not cover', async () => {
    renderPage();
    await searchAndPick();
    await screen.findByText('Profit per hour');

    const wikiLink = screen.getByRole('link', { name: /The Alchemiser on the RuneScape Wiki/ });
    expect(wikiLink).toHaveAttribute('href', 'https://runescape.wiki/w/Alchemiser');
    expect(screen.getByText('Data from the RuneScape Wiki')).toBeInTheDocument();

    expect(screen.getByText('What this does not cover')).toBeInTheDocument();
    expect(screen.getByText(/Alchemiser mk\. II/)).toBeInTheDocument();
    expect(screen.getByText(/Junk chance/)).toBeInTheDocument();
    expect(screen.getByText(/Charge-drain variance/)).toBeInTheDocument();

    // It points at Methods instead of duplicating one.
    expect(screen.getByRole('link', { name: 'Methods' })).toHaveAttribute('href', '/methods');
  });

  it.each([
    ['cards', '.card'],
    ['ledger', '.calc-block--ledger'],
    ['panels', '.panel']
  ])('renders the %s layout through shared components', (layout, selector) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    const { container } = renderPage();
    expect(container.querySelector(selector)).not.toBeNull();
    expect(within(container).getByText('Choose an item')).toBeInTheDocument();
  });
});
