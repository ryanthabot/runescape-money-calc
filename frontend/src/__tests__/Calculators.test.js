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
  not_covered: [
    'Alchemiser mk. II (108 Invention, no fire runes, a different charge cost).',
    'Boosts, perks or Invention level requirements.',
    'Junk chance or any other item-quality variation.',
    'Charge-drain variance: the wiki documents an hourly budget, not exact per-item drain.',
    'Rune or charge costs beyond the ones shown; the charge cost is your assumption.'
  ],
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
  await userEvent.click(await screen.findByRole('row', { name: /Rune sword/ }));
}

// The result region: the one whose heading is the chosen item.
const answerBlock = () => screen.getByRole('heading', { level: 4, name: 'Rune sword' }).closest('section');

// The per-item working: the shared table under the result.
const workingTable = () => screen.getByRole('table', { name: /How the alchemiser/ });

// The chip at the end of the charge-cost field's label: the kind in use.
const chargeKind = () =>
  within(screen.getByText('Machine charge cost (gp per charge)').parentElement).getByText(
    /^(wiki-stated|user-entered)$/
  );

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

    // The answer is the item's own: its name heads the result and links to
    // its page (the picker row links too, so scope to the result).
    expect(within(answerBlock()).getByRole('link', { name: 'Rune sword' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/Rune_sword'
    );

    // Kinds and ages are on every line of the working.
    expect(screen.getAllByText('wiki-stated').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/guide price \(daily\) · 5 min ago/)).toHaveLength(3);
    expect(screen.getAllByText('live-computed').length).toBeGreaterThanOrEqual(2);

    // The documented constants show their source, not a guess.
    expect(screen.getByText(/65 an hour · 8\.125 per item/)).toBeInTheDocument();
    // The wiki's own per-item figure is in the hint, through the shared Money
    // figure: the sentence reads around it.
    const hint = screen.getByText(/wiki.s own figure is about/);
    expect(within(hint).getByText('162 gp')).toBeInTheDocument();

    // The picker row shows the two figures this calculator turns on: bare
    // compact figures, the unit carried once in each column's header.
    const pickerRow = screen.getByRole('row', { name: /Rune sword/ });
    expect(within(pickerRow).getByText('12.5k')).toBeInTheDocument();
    expect(within(pickerRow).getByText('18.7k')).toBeInTheDocument();
  });

  it('answers in a result strip of two Stats: each figure with its kind', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    // The strip: a Stat per answer, its label above the mono figure and its
    // kind under it. The per-hour figure is the lead, on the raised plate.
    const strip = within(answerBlock()).getByText('Profit per hour').closest('.calc-stats');
    expect(strip).toHaveAttribute('aria-live', 'polite');
    const tiles = within(strip).getAllByText(/^(Profit per hour|Profit per item)$/).map((label) => label.closest('.stat'));
    expect(tiles).toHaveLength(2);
    expect(tiles[0]).toHaveClass('calc-stat-lead');
    expect(within(tiles[0]).getByText('-53,124 gp')).toHaveClass('rs-money', 'trend-negative');
    expect(within(tiles[0]).getByText('live-computed · 8 items an hour')).toBeInTheDocument();
    expect(within(tiles[1]).getByText('-6,641 gp')).toHaveClass('rs-money', 'trend-negative');
    expect(within(tiles[1]).getByText('live-computed')).toBeInTheDocument();
  });

  // --- Issue #1514: the price basis ------------------------------------------

  it('words each priced line through the shared price kinds and carries the basis in the page header', async () => {
    const BASIS =
      'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
      'instant-sell price (what a seller received); an item with no trade in the last 15 minutes ' +
      'uses its guide price.';
    api.getAlchemiserCalc.mockResolvedValue({
      data: {
        ...RESULT,
        // The item bought at its instant-buy price (the trade three minutes
        // old), the runes on the guide price, saying so.
        ge_price: { value: 69841, kind: 'instant-buy', guide_price: 1523456, fetched_at: '2026-12-17T22:15:09.000Z', age_seconds: 190 },
        nature_rune: { id: 562, name: 'Nature rune', value: 214, kind: 'guide', guide_price: 214, fetched_at: '2026-12-18T00:00:00.000Z', age_seconds: 0 },
        fire_rune: { id: 554, name: 'Fire rune', value: 4, kind: 'guide', guide_price: 4, fetched_at: '2026-12-18T00:00:00.000Z', age_seconds: 0 },
        costs: { item: 69841, nature: 214, fire: 20, charges: 162.5, total: 70237.5 },
        profit_per_item: 1762.5,
        profit_per_hour: 14100,
        machine_usable: false,
        warnings: ['The alchemiser cannot process items worth more than 500000 gp on the Grand Exchange'],
        price_basis: {
          basis: 'realtime',
          assumptions: BASIS,
          fetched_at: '2026-12-17T22:28:00.000Z',
          guide_fetched_at: '2026-12-18T00:00:00.000Z',
          counts: { 'instant-buy': 1, 'instant-sell': 0, guide: 2, 'fixed-cost': 0, unknown: 0 }
        },
        assumptions: { ...RESULT.assumptions, prices: BASIS }
      }
    });
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    // The item's line: the shared words for an instant-buy price and the
    // trade's own age; the runes' lines name the guide price.
    expect(screen.getByText('Instant buy · 3 min ago')).toBeInTheDocument();
    expect(screen.getAllByText('Guide price (daily) · just now')).toHaveLength(2);

    // The header carries the basis: the real-time badge (the rule as its
    // tooltip) and the one-sentence note under it, naming the items that
    // fell back to the guide price.
    const badge = screen.getByText('Real-time prices', { selector: '.rs-badge' });
    expect(badge).toHaveAttribute('data-basis', 'realtime');
    expect(badge).toHaveAttribute('title', BASIS);
    expect(
      screen.getByText(
        /Real-time prices: inputs at the instant-buy price, outputs at the instant-sell price; 2 of 3 items had no trade in the last 15 minutes and use the guide price\./
      )
    ).toBeInTheDocument();

    // Sources and limits states the basis in the API's one sentence.
    expect(screen.getByText(BASIS)).toBeInTheDocument();
  });

  it('labels each assumption with its kind: the wiki’s, then the player’s own', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    // The field is empty, so the wiki’s figure is in use.
    expect(chargeKind()).toHaveTextContent('wiki-stated');
    expect(chargeKind()).toHaveClass('rs-badge--neutral');
    // The chip sits beside the label; it is never part of the control's name.
    expect(screen.getByLabelText(/^machine charge cost/i)).toHaveAccessibleName(
      'Machine charge cost (gp per charge)'
    );
    // The constants the wiki fixes are named as a group, with their kind.
    const constants = screen.getByText('Fixed by the wiki').closest('[role="group"]');
    expect(within(constants).getByText('wiki-stated')).toHaveClass('rs-badge');

    // A figure of the player’s own is in use once it is applied.
    await userEvent.type(screen.getByLabelText(/machine charge cost/i), '19.5');
    await waitFor(() => expect(chargeKind()).toHaveTextContent('user-entered'));
    expect(chargeKind()).toHaveClass('rs-badge--gold');
  });

  it('works the answer out in the shared table, each line with its kind and age', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    const table = workingTable();
    // No sort controls: the working is a sum, its order is the page's (the
    // picker above still sorts, so scope to this table's own frame).
    expect(table.closest('.data-table').querySelector('.data-table-toolbar')).toBeNull();
    expect(within(table).queryByRole('button')).not.toBeInTheDocument();
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(9); // the header and the eight lines

    const highAlch = within(table).getByRole('row', { name: /High Alch value/ });
    expect(within(highAlch).getByText('wiki-stated')).toBeInTheDocument();
    expect(within(highAlch).getByText('12,480 gp')).toHaveClass('rs-money');

    const charges = within(table).getByRole('row', { name: /Machine charges \(8\.125\)/ });
    expect(within(charges).getByText('wiki-stated · 20 gp per charge')).toBeInTheDocument();

    // The operator is sighted-only and spoken as its word.
    expect(within(highAlch).getByText('+')).toHaveAttribute('aria-hidden', 'true');
    expect(within(highAlch).getByText(/Plus/)).toHaveClass('calc-sr-only');

    // The two answers are totals, signed, and coloured with their sign.
    const perItem = within(table).getByRole('row', { name: /Profit per item/ });
    const perItemFigure = within(perItem).getByText('-6,641 gp');
    expect(perItemFigure).toHaveClass('rs-money');
    expect(perItemFigure.closest('td')).toHaveClass('calc-line-total', 'trend-negative');
    expect(within(table).getByRole('row', { name: /Items per hour/ })).toHaveTextContent('wiki-stated8');
  });

  it('writes every figure through the shared Money figure, not the gp-figure seam', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    // The result strip's two answers: Money, signed, in the colour of the sign.
    const tiles = within(answerBlock())
      .getAllByText(/^(Profit per hour|Profit per item)$/)
      .map((label) => label.closest('.stat'));
    expect(within(tiles[0]).getByText('-53,124 gp')).toHaveClass('rs-money', 'trend-negative');
    expect(within(tiles[1]).getByText('-6,641 gp')).toHaveClass('rs-money', 'trend-negative');

    // The working table's figures: Money, never the seam's gp-figure span.
    const table = workingTable();
    expect(within(table).getByText('12,480 gp')).toHaveClass('rs-money');
    expect(within(table).getByText('-6,641 gp')).toHaveClass('rs-money', 'trend-negative');

    // The constants block's price cap: a full Money figure in prose.
    const constants = screen.getByText('Fixed by the wiki').closest('[role="group"]');
    expect(within(constants).getByText('500,000 gp')).toHaveClass('rs-money');

    // The picker's two figures: bare compact Money under unit-carrying headers.
    const pickerRow = screen.getByRole('row', { name: /Rune sword/ });
    const pickerTable = pickerRow.closest('table');
    expect(within(pickerTable).getByRole('columnheader', { name: 'High Alch (gp)' })).toBeInTheDocument();
    expect(within(pickerTable).getByRole('columnheader', { name: 'GE price (gp)' })).toBeInTheDocument();
    expect(within(pickerRow).getByText('12.5k')).toHaveClass('rs-money');
    expect(within(pickerRow).getByText('18.7k')).toHaveClass('rs-money');
  });

  it('holds the result’s shape with a stat skeleton while the first answer is calculated', async () => {
    api.getAlchemiserCalc.mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    await userEvent.type(screen.getByRole('textbox', { name: /search items/i }), 'rune sword');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
    await userEvent.click(await screen.findByRole('row', { name: /Rune sword/ }));

    // The strip's shape: one block per answer, inside the result region.
    const region = screen.getByRole('region', { name: 'Result' });
    expect(within(region).getByRole('status', { name: 'Calculating alchemiser profit' })).toBeInTheDocument();
    expect(document.querySelectorAll('.skeleton-stat')).toHaveLength(2);
    expect(screen.queryByText('Pick an item to alchemise')).not.toBeInTheDocument();
    // The working is a table skeleton of the same shape, outside it: one of
    // each, each under the page's own label.
    const skeletons = screen.getAllByRole('status', { name: 'Calculating alchemiser profit' });
    expect(skeletons.filter((node) => node.matches('.data-table-skeleton'))).toHaveLength(1);
    expect(skeletons.filter((node) => node.matches('.skeleton-stats'))).toHaveLength(1);
    expect(screen.queryByText('Profit per hour')).not.toBeInTheDocument();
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
    // The row is the shared field row, and the action is outside the label.
    expect(reset.closest('.ds-field-row')).toBe(input.closest('.ds-field-row'));
    expect(reset.closest('label')).toBeNull();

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
    expect(message.closest('.ds-field-row')).toBe(input.closest('.ds-field-row'));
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
    // The result region says it is busy while its answer is replaced.
    expect(answerBlock()).toHaveAttribute('aria-busy', 'true');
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
    await userEvent.click(await screen.findByRole('row', { name: /Iron arrow/ }));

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

    expect(screen.getAllByText('What this does not cover').length).toBeGreaterThan(0);
    expect(screen.getByText(/Alchemiser mk\. II/)).toBeInTheDocument();
    expect(screen.getByText(/Junk chance/)).toBeInTheDocument();
    expect(screen.getByText(/Charge-drain variance/)).toBeInTheDocument();

    // It points at Methods instead of duplicating one.
    expect(screen.getByRole('link', { name: 'Methods' })).toHaveAttribute('href', '/methods');
  });

  it('renders the alchemiser route’s served not_covered over the pre-answer copy', async () => {
    // The route states the machine's limits; the page renders the served
    // list, not its own copy, once an answer is in.
    api.getAlchemiserCalc.mockResolvedValue({
      data: { ...RESULT, not_covered: ['Limit the machines route states'] }
    });
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    expect(screen.getByText('Limit the machines route states')).toBeInTheDocument();
    expect(screen.queryByText(/Alchemiser mk\. II/)).not.toBeInTheDocument();
  });

  it('teaches the next step before anything is picked, without pretending to have figures', async () => {
    renderPage();
    expect(screen.getByText('Pick an item to alchemise')).toBeInTheDocument();
    expect(api.getAlchemiserCalc).not.toHaveBeenCalled();

    // Nothing is calculated, so there is no working to show and no figure
    // anywhere: no ledger of lines, no total, and no zero standing in.
    expect(screen.queryByText('High Alch value')).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: /How the alchemiser/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/ gp$/)).not.toBeInTheDocument();
    expect(screen.queryByText('Profit per hour')).not.toBeInTheDocument();

    // The picker teaches its own next action.
    expect(screen.getByText('Search for an item')).toBeInTheDocument();
    // The page still says where its numbers come from and what it leaves out.
    expect(screen.getAllByText('What this does not cover').length).toBeGreaterThan(0);
  });

  // --- Issue #1184 ---------------------------------------------------------

  it('shows the em dash, never the catalogue’s 0, in the picker’s GE price cell', async () => {
    // The catalogue writes 0 for an item with no Grand Exchange price; a
    // price is never really zero, so that 0 is an unknown price.
    api.searchItems.mockResolvedValue({
      data: {
        items: [
          SEARCH_RESULTS.data.items[0],
          { id: 402, name: 'Unpriced curio', icon: null, wiki_url: null, current: { price: 0 }, highAlch: 0 }
        ]
      }
    });
    renderPage();
    await userEvent.type(screen.getByRole('textbox', { name: /search items/i }), 'curio');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
    const row = await screen.findByRole('row', { name: /Unpriced curio/ });

    // The GE cell is Money's unknown figure in the muted ink, and no '0'
    // stands in anywhere in the row.
    expect(within(row).getByText('—')).toHaveClass('rs-money', 'rs-figure--unknown');
    expect(within(row).queryByText('0')).not.toBeInTheDocument();
  });

  it('sorts the unpriced item last on the GE price column instead of as a 0', async () => {
    api.searchItems.mockResolvedValue({
      data: {
        items: [
          { id: 402, name: 'Unpriced curio', icon: null, wiki_url: null, current: { price: 0 }, highAlch: 0 },
          { id: 99, name: 'Cheap trinket', icon: null, wiki_url: null, current: { price: 45 }, highAlch: 1 }
        ]
      }
    });
    renderPage();
    await userEvent.type(screen.getByRole('textbox', { name: /search items/i }), 'trinket');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
    const header = await screen.findByRole('columnheader', { name: 'GE price (gp)' });
    // The first click sorts descending, the second ascending: on the way up,
    // the item the catalogue prices at 0 has no price at all, so it stays
    // last behind the cheapest priced one instead of standing in as a 0.
    await userEvent.click(within(header).getByRole('button'));
    await userEvent.click(within(header).getByRole('button'));
    const rows = within(screen.getByRole('table', { name: 'Search results' })).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Cheap trinket');
    expect(rows[rows.length - 1]).toHaveTextContent('Unpriced curio');
  });

  it('writes the hint’s wiki-stated per-item charge figure through the shared Money', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    const hint = screen.getByText(/wiki.s own figure is about/);
    expect(within(hint).getByText('162 gp')).toHaveClass('rs-money');
  });

  it('retires the gp-figure seam from the wiki constants: the counts are the page’s mono dd', async () => {
    renderPage();
    await searchAndPick();
    await screen.findAllByText('Profit per hour');

    const constants = screen.getByText('Fixed by the wiki').closest('[role="group"]');
    expect(constants.querySelector('.gp-figure')).toBeNull();
    // The counts themselves are still on the page.
    expect(within(constants).getByText(/^8$/)).toBeInTheDocument();
    expect(within(constants).getByText('65 an hour · 8.125 per item')).toBeInTheDocument();
    expect(within(constants).getByText('1 nature · 5 fire')).toBeInTheDocument();
  });

  it.each([
    ['cards', '.card'],
    ['ledger', '.section--ledger'],
    ['panels', '.panel']
  ])('renders the %s layout through shared components', async (layout, selector) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    const { container } = renderPage();
    expect(container.querySelector(selector)).not.toBeNull();
    expect(within(container).getByRole('group', { name: 'Item' })).toBeInTheDocument();
    expect(within(container).getByRole('group', { name: 'Assumptions' })).toBeInTheDocument();
    expect(within(container).getByText('Sources and limits')).toBeInTheDocument();

    await searchAndPick();
    await screen.findAllByText('Profit per hour');
    expect(within(container).getByText('How it is worked out')).toBeInTheDocument();
  });
});
