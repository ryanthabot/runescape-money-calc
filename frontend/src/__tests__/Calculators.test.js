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
        current: { price: 18724 },
        highAlch: 12480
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

// The answer block: the one whose heading is the chosen item.
const answerBlock = () => screen.getByRole('heading', { level: 3, name: 'Rune sword' }).closest('section');

describe('Calculators (alchemiser)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    api.searchItems.mockResolvedValue(SEARCH_RESULTS);
    api.getAlchemiserCalc.mockResolvedValue({ data: RESULT });
  });

  // First in the file: React logs a key-spread warning once per component shape,
  // so an earlier render would hide it.
  it('spreads no key into the working lines, so React logs no key warning', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderPage();
      await searchAndPick();
      await screen.findAllByText('Profit per hour');

      const messages = errorSpy.mock.calls.map((args) => args.join(' '));
      expect(messages.filter((message) => /key/.test(message))).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('searches, picks an item and shows the machine economics with kinds and ages', async () => {
    renderPage();
    await searchAndPick();

    expect(await screen.findAllByText('Profit per hour')).toHaveLength(2);
    expect(within(answerBlock()).getByText('Profit per item')).toBeInTheDocument();
    expect(api.getAlchemiserCalc).toHaveBeenCalledWith({ itemId: 1342 });

    // The answer is the item's own: its name heads the block and links to its page.
    expect(screen.getByRole('link', { name: 'Rune sword' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/Rune_sword'
    );

    // Kinds and ages are on every line of the working.
    expect(screen.getAllByText('wiki-stated').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/guide price \(daily\) · 5 min ago/)).toHaveLength(3);
    expect(screen.getAllByText('live-computed').length).toBeGreaterThanOrEqual(2);

    // The documented constants show their source, not a guess.
    expect(screen.getByText(/65 an hour · 8\.125 per item/)).toBeInTheDocument();
    expect(screen.getByText(/wiki.s own figure is about 162 gp per item in charges/)).toBeInTheDocument();

    // The picker row shows the two figures the calculator turns on.
    expect(screen.getByText('Alch 12.5k gp · GE 18.7k gp')).toBeInTheDocument();
  });

  it('starts on the wiki default named in the hint, applies an edit and resets', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    // On the wiki's default the field is empty and shows the figure as ghost
    // text, where a typed one goes; the hint states the same figure, and
    // nothing offers a reset.
    const input = screen.getByLabelText(/machine charge cost/i);
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('placeholder', '20 (wiki default)');
    expect(screen.queryByRole('button', { name: /reset to wiki default/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Using the wiki-stated estimate of 20 gp per charge/)).toBeInTheDocument();

    // A decimal assumption stays decimal: 19.5 is sent, never the rounded 20.
    await userEvent.type(input, '19.5');

    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342, charge_cost: 19.5 }),
      { timeout: 2000 }
    );
    expect(screen.getByText(/Using your assumption of 19\.5 gp per charge/)).toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid');

    await userEvent.click(screen.getByRole('button', { name: /reset to wiki default/i }));
    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342 }),
      { timeout: 2000 }
    );
    // Reset remounts the field to clear its text, so the old node is gone; the
    // new one holds the wiki's figure as ghost text again and takes the focus.
    const resetField = screen.getByLabelText(/machine charge cost/i);
    expect(resetField).toHaveValue('');
    expect(resetField).toHaveAttribute('placeholder', '20 (wiki default)');
    expect(resetField).toHaveFocus();
    expect(screen.getByText(/Using the wiki-stated estimate of 20 gp per charge/)).toBeInTheDocument();
  });

  it('wears the shared field anatomy and marks only a figure of the player’s own', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    // The label is the shared Field label, tied to the control by its id (not
    // wrapping it, so the control's own message never becomes part of its
    // name), and the control is the shared form control.
    const input = screen.getByLabelText(/machine charge cost/i);
    const label = screen.getByText('Machine charge cost (gp per charge)');
    expect(label).toHaveClass('ds-field-label-text');
    expect(label).toHaveAttribute('for', 'charge-cost');
    expect(label.closest('.ds-field')).not.toBeNull();
    expect(input).toHaveClass('ds-input', 'calc-charge-input');
    expect(input).not.toHaveClass('calc-input');

    // The default: the wiki's figure is the field's ghost text, the hint under
    // it names the figure in use, and nothing is marked as the player's.
    const hint = screen.getByText(/Using the wiki-stated estimate of 20 gp per charge/);
    expect(hint).toHaveClass('ds-field-hint');
    expect(input).toHaveAttribute('aria-describedby', hint.id);
    expect(input).not.toHaveClass('calc-charge-input--set');

    // A valid figure of the player's is marked, and the action beside the
    // control is the one button family, in the control's row.
    await userEvent.type(input, '19.5');
    expect(input).toHaveClass('calc-charge-input--set');
    const reset = screen.getByRole('button', { name: /reset to wiki default/i });
    expect(reset).toHaveClass('ds-btn');
    expect(reset.closest('.calc-control-row')).toBe(input.closest('.calc-control-row'));

    // A figure the backend would refuse is not the player's in use, so it
    // carries the error alone; the action stays, since there is text to clear.
    await userEvent.clear(input);
    await userEvent.type(input, '2b');
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'), { timeout: 2000 });
    expect(input).not.toHaveClass('calc-charge-input--set');
    expect(screen.getByRole('button', { name: /reset to wiki default/i })).toBeInTheDocument();

    // Emptied, the field is back on the wiki's figure: nothing is marked and
    // there is nothing left to reset. The hint naming that figure returns once
    // the emptied field has been applied.
    await userEvent.clear(input);
    expect(input).not.toHaveClass('calc-charge-input--set');
    expect(screen.queryByRole('button', { name: /reset to wiki default/i })).not.toBeInTheDocument();
    expect(await screen.findByText(/Using the wiki-stated estimate of 20 gp per charge/)).toBeInTheDocument();
  });

  it.each([
    ['500k', 500000],
    ['2.5m', 2500000],
    ['1,234,567', 1234567],
    ['1b', 1e9]
  ])('accepts the short money form %s as %d gp per charge', async (text, value) => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    const input = screen.getByLabelText(/machine charge cost/i);
    await userEvent.type(input, text);

    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342, charge_cost: value }),
      { timeout: 2000 }
    );
    // The hint speaks the app's money format, not the typed shorthand; it
    // shares its line with the wiki's own per-item figure.
    expect(
      screen.getByText(
        new RegExp(`Using your assumption of ${value.toLocaleString('en-US')} gp per charge`)
      )
    ).toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('returns to the wiki default when the field is emptied', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    const input = screen.getByLabelText(/machine charge cost/i);
    await userEvent.type(input, '25');
    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342, charge_cost: 25 }),
      { timeout: 2000 }
    );

    await userEvent.clear(input);
    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342 }),
      { timeout: 2000 }
    );
    expect(screen.getByText(/Using the wiki-stated estimate of 20 gp per charge/)).toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it.each([
    ['-500k'],
    ['2b']
  ])('refuses %s at the field and sends nothing', async (text) => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    const input = screen.getByLabelText(/machine charge cost/i);
    await userEvent.type(input, text);

    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'), { timeout: 2000 });
    // The bounds message names the accepted range, in the control's own
    // message line under the control's row; the shared field's parse message
    // covers the formats. It is the control's only description while the
    // entry is wrong: the hint, which would name a figure not in use, is gone.
    const message = screen.getByRole('alert');
    expect(message).toHaveTextContent('from 0 to 1b gp');
    expect(message).toHaveClass('money-input-error');
    expect(message.closest('.calc-control-row')).toBe(input.closest('.calc-control-row'));
    expect(input).toHaveAttribute('aria-describedby', 'charge-cost-error');
    expect(screen.queryByText(/Using (your assumption|the wiki-stated estimate)/)).not.toBeInTheDocument();
    // The last request is still the one for the default.
    expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342 });
    // What was computed for that default stays on screen, and says which entry
    // it used. The field flags the entry at once; the debounce applies it, so
    // the notice follows a beat later.
    expect(within(answerBlock()).getByText('Profit per hour')).toBeInTheDocument();
    expect(
      await screen.findByText(/These figures use 20 gp per charge, from the last answer the page received/)
    ).toBeInTheDocument();
  });

  it('answers an entry that is not a number at the field and never sends it', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    const input = screen.getByLabelText(/machine charge cost/i);
    await userEvent.type(input, 'free');

    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'), { timeout: 2000 });
    expect(screen.getByRole('alert')).toHaveTextContent('Enter gp as a number');
    // The last request is still the one for the default.
    expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342 });
    // What was computed for that default stays on screen, and says which entry
    // it used. The field flags the entry at once; the debounce applies it, so
    // the notice follows a beat later.
    expect(within(answerBlock()).getByText('Profit per hour')).toBeInTheDocument();
    expect(
      await screen.findByText(/These figures use 20 gp per charge, from the last answer the page received/)
    ).toBeInTheDocument();
  });

  it('keeps the figures on screen while an edited assumption is recomputed', async () => {
    api.getAlchemiserCalc.mockResolvedValueOnce({ data: RESULT });
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');
    api.getAlchemiserCalc.mockReturnValueOnce(new Promise(() => {}));

    const input = screen.getByLabelText(/machine charge cost/i);
    await userEvent.clear(input);
    await userEvent.type(input, '0');

    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342, charge_cost: 0 }),
      { timeout: 2000 }
    );
    expect(answerBlock().querySelector('.calc-block-content')).toHaveAttribute('aria-busy', 'true');
    expect(within(answerBlock()).getByText('-6,641 gp')).toBeInTheDocument();
    expect(screen.queryByText('Pick an item to alchemise')).not.toBeInTheDocument();
  });

  it('applies a charge cost typed before the item is picked', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/machine charge cost/i), '15');
    await searchAndPick();

    await waitFor(
      () => expect(api.getAlchemiserCalc).toHaveBeenLastCalledWith({ itemId: 1342, charge_cost: 15 }),
      { timeout: 2000 }
    );
  });

  it('keeps the wiki’s constants on screen while another item’s answer fails', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    api.searchItems.mockResolvedValue({
      data: {
        items: [{ id: 884, name: 'Iron arrow', icon: null, wiki_url: null, current: { price: 45 }, highAlch: 1 }]
      }
    });
    api.getAlchemiserCalc.mockRejectedValueOnce(new Error('No Grand Exchange price for this item'));
    const search = screen.getByRole('textbox', { name: /search items/i });
    await userEvent.clear(search);
    await userEvent.type(search, 'iron arrow');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
    await userEvent.click(await screen.findByRole('button', { name: /Iron arrow/ }));

    expect(await screen.findByText('No Grand Exchange price for this item')).toBeInTheDocument();
    // The machine's figures are the wiki's whatever the item, so they stay put.
    expect(screen.getByText('Fixed by the wiki')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('shows an error with a retry when the calculation fails', async () => {
    api.getAlchemiserCalc.mockRejectedValueOnce(new Error('No Grand Exchange price for this item'));
    renderPage();
    await searchAndPick();
    expect(await screen.findByText('No Grand Exchange price for this item')).toBeInTheDocument();

    // Errors offer a retry.
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findAllByText('Profit per hour');
  });

  it('keeps the last answer under the error when a recalculation fails, and Retry recovers', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');
    api.getAlchemiserCalc.mockRejectedValueOnce(new Error('The item catalogue could not be reached.'));

    const input = screen.getByLabelText(/machine charge cost/i);
    await userEvent.clear(input);
    await userEvent.type(input, '0');

    expect(await screen.findByText('The item catalogue could not be reached.')).toBeInTheDocument();
    expect(within(answerBlock()).getByText('-6,641 gp')).toBeInTheDocument();
    expect(
      screen.getByText(/These figures use 20 gp per charge, from the last answer the page received/)
    ).toBeInTheDocument();
    // Not the item's fault: nothing points at picking another one.
    expect(screen.queryByText('Or pick a different item.')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.queryByText('The item catalogue could not be reached.')).not.toBeInTheDocument()
    );
    expect(within(answerBlock()).getByText('-53,124 gp')).toBeInTheDocument();
    expect(screen.queryByText(/These figures use/)).not.toBeInTheDocument();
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
    // gp figures keep the app's thousands separators, the backend's included.
    expect(screen.getByRole('alert')).toHaveTextContent('500,000 gp');
  });

  it('says so when the prices are stale', async () => {
    api.getAlchemiserCalc.mockResolvedValue({
      data: {
        ...RESULT,
        ge_price: { ...RESULT.ge_price, age_seconds: 3 * 24 * 60 * 60 }
      }
    });
    renderPage();
    await searchAndPick();
    expect(await screen.findByText(/Prices are stale/)).toHaveTextContent('3 days ago');
  });

  it('links the Alchemiser wiki page, attributes the wiki and says what it does not cover', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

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

  it('teaches the next step before anything is picked, without pretending to have figures', async () => {
    renderPage();
    expect(screen.getByText('Pick an item to alchemise')).toBeInTheDocument();
    expect(api.getAlchemiserCalc).not.toHaveBeenCalled();

    // The working is drawn as an outline and hidden from assistive technology:
    // there are no figures yet to read.
    expect(screen.getByText('High Alch value').closest('dl')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getAllByText('—', { selector: '.calc-line-amount' })).toHaveLength(8);
  });

  it.each([
    ['cards', '.card'],
    ['ledger', '.calc-block--ledger'],
    ['panels', '.panel']
  ])('renders the %s layout through shared components', (layout, selector) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    const { container } = renderPage();
    expect(container.querySelector(selector)).not.toBeNull();
    expect(within(container).getByText('Item')).toBeInTheDocument();
    expect(within(container).getByText('Assumptions')).toBeInTheDocument();
    expect(within(container).getByText('How it is worked out')).toBeInTheDocument();
    expect(within(container).getByText('Sources and limits')).toBeInTheDocument();
  });
});
