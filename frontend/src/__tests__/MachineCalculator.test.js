import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useMemo, useState } from 'react';
import * as api from '../api';
import {
  MachineItemPicker,
  MachineAssumptionField,
  MachineResult,
  MachineLedger,
  useMachineCalc,
  isStaleFigure,
  priceMeta
} from '../components/MachineCalculator';
import { CoinsIcon } from '../components/icons';
import Money from '../components/Money';
import ErrorState from '../components/ErrorState';
import { formatNumber } from '../money';
import { LayoutProvider } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

// The scaffold is what the next machine calculator (plank maker, hide tanner,
// partial potion producer) composes; these tests are that next machine, in
// miniature: a stub with its own request, its own assumption semantics and its
// own ledger lines. Everything they pin — the debounce, the invalid entry that
// is never sent, the retry that keeps the wiki's figures, the reset that takes
// focus back, the stale notice, the ledger grammar — is behaviour the machine
// inherits and never writes.

const SEARCH_RESULTS = {
  data: {
    items: [
      {
        id: 42,
        name: 'Stub plank',
        icon: null,
        wiki_url: null,
        current: { price: 18724 },
        highAlch: 12480
      },
      {
        id: 43,
        name: 'Unpriced curio',
        icon: null,
        wiki_url: null,
        current: { price: 0 },
        highAlch: 0
      }
    ]
  }
};

const STUB_RESULT = {
  item: { id: 42, name: 'Stub plank', icon: null, wiki_url: null },
  high_alch: { value: 12480, kind: 'wiki-stated' },
  ge_price: {
    value: 18724,
    kind: 'guide price (daily)',
    fetched_at: '2026-12-18T00:00:00.000Z',
    age_seconds: 300
  },
  charges: { items_per_hour: 10, cost_default: 5 },
  profit_per_item: -6640.5,
  profit_per_hour: -66405,
  profit_kind: 'live-computed',
  machine_usable: true,
  warnings: [],
  assumptions: { charge_cost_gp: 5 },
  wiki: { url: 'https://runescape.wiki/w/Plank_maker_(machine)' }
};

// The stub's own assumption semantics: the wiki's default under 1b, like the
// alchemiser's, so the bounds path is the machine's to define and the
// scaffold's to honour.
const STUB_MAX = 1000000000;

function readStubCost(report) {
  if (report == null || report.status === 'empty') return { kind: 'default' };
  if (report.status !== 'valid') return { kind: 'invalid', reason: 'format' };
  const { gp } = report;
  if (gp < 0 || gp > STUB_MAX) return { kind: 'invalid', reason: 'bounds' };
  return { kind: 'value', value: gp };
}

// The stub's own ledger lines: three rows in the shape the scaffold's columns
// render — an amount in, an amount out, a signed total.
function stubRows(result) {
  if (!result) return [];
  return [
    {
      key: 'in',
      op: 'plus',
      name: 'Stub sale',
      meta: result.high_alch.kind,
      amount: result.high_alch.value
    },
    {
      key: 'out',
      op: 'minus',
      name: 'Stub cost',
      meta: priceMeta(result.ge_price),
      amount: result.ge_price.value
    },
    {
      key: 'net',
      op: 'equals',
      name: 'Profit per item',
      meta: result.profit_kind,
      profit: result.profit_per_item,
      total: true
    }
  ];
}

const stubRequest = vi.fn();

// The next machine, in miniature: the whole scaffold, with only the stub's
// own texts, semantics and rows around it.
function StubMachine() {
  const [selected, setSelected] = useState(null);
  const machine = useMachineCalc({
    selected,
    request: stubRequest,
    readAssumption: readStubCost,
    assumptionParam: 'charge_cost',
    defaultCostOf: (data) => data.charges.cost_default,
    constantsOf: (data) => data,
    errorMessage: 'Unable to calculate the stub machine.'
  });
  const { assumption, result } = machine;
  const stale = result && [result.ge_price].some(isStaleFigure);

  return (
    <div>
      <MachineItemPicker onPick={setSelected} selectedId={selected ? selected.id : null} />

      <MachineAssumptionField
        id="stub-cost"
        label="Stub charge cost (gp per plank)"
        unit="gp per plank"
        assumption={assumption}
        defaultCost={machine.defaultCost}
        boundsMessage="Enter a stub cost from 0 to 1b gp, like 20 or 19.5"
        hint={
          result && (
            <> The wiki&rsquo;s own figure is about <Money value={result.charges.cost_default} /> per plank.</>
          )
        }
      />

      <MachineResult
        selected={selected}
        result={machine.result}
        failed={machine.failed}
        error={machine.error}
        busy={machine.busy}
        loading={machine.loading}
        paused={machine.paused}
        kept={machine.kept}
        stale={stale}
        retry={machine.retry}
        emptyIcon={CoinsIcon}
        emptyTitle="Pick a stub item"
        emptyHint="Search for a stub item, then choose it."
        loadingLabel="Calculating stub profit"
        pausedNotice={<>Enter a valid stub cost under Assumptions to see this item&rsquo;s result.</>}
        staleFigure={result ? result.ge_price : null}
        keptFigures={result ? `${formatNumber(result.assumptions.charge_cost_gp)} gp per plank` : null}
      />

      {selected && (machine.loading || result) && (
        <MachineLedger
          caption="Each line is per stub item, in gp."
          tableCaption="How the stub machine's profit is worked out"
          rows={stubRows(machine.result)}
          rowKey={(row) => row.key}
          loading={machine.loading}
          loadingLabel="Calculating stub profit"
        />
      )}
    </div>
  );
}

function renderScaffold() {
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <StubMachine />
      </LayoutProvider>
    </MemoryRouter>
  );
}

async function searchAndPick(name = 'Stub plank') {
  await userEvent.type(screen.getByRole('textbox', { name: /search items/i }), name);
  await userEvent.click(screen.getByRole('button', { name: /^search$/i }));
  await userEvent.click(await screen.findByRole('row', { name: new RegExp(name) }));
}

describe('MachineCalculator (the machine scaffold, through a stub machine)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
    api.searchItems.mockResolvedValue(SEARCH_RESULTS);
    stubRequest.mockResolvedValue({ data: STUB_RESULT });
  });

  it('takes the machine’s request, semantics and rows: the stub answers without page plumbing', async () => {
    renderScaffold();
    await searchAndPick();

    // The machine's request carries the picked item's id and nothing else on
    // the default.
    expect(stubRequest).toHaveBeenCalledWith({ itemId: 42 });

    // The result strip renders the machine's answer through the shared shell.
    expect(await screen.findByText('Profit per hour')).toBeInTheDocument();
    expect(screen.queryByText('Pick a stub item')).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: /How the stub machine/ })).toBeInTheDocument();
  });

  it('applies a typed assumption after the debounce, through the shared MoneyInput', async () => {
    renderScaffold();
    await searchAndPick();
    await screen.findByText('Profit per hour');

    const input = screen.getByLabelText(/stub charge cost/i);
    // The wiki's default is the ghost text, named by the scaffold from the
    // machine's defaultCostOf.
    expect(input).toHaveAttribute('placeholder', '5 (wiki default)');

    // The shared control reads the short forms; the machine only bounds them.
    await userEvent.type(input, '2.5k');
    await waitFor(
      () => expect(stubRequest).toHaveBeenLastCalledWith({ itemId: 42, charge_cost: 2500 }),
      { timeout: 2000 }
    );
    expect(screen.getByText(/Using your assumption of 2,500 gp per plank/)).toBeInTheDocument();
    // The chip names the kind of the figure in use.
    expect(screen.getByText('user-entered')).toHaveClass('rs-badge--gold');
  });

  it('answers an invalid entry at the field, never sends it, and keeps the last answer', async () => {
    renderScaffold();
    await searchAndPick();
    await screen.findByText('Profit per hour');

    const input = screen.getByLabelText(/stub charge cost/i);
    await userEvent.type(input, '2b');

    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'), { timeout: 2000 });
    // The machine's bounds message, on the control's own line.
    expect(screen.getByRole('alert')).toHaveTextContent('from 0 to 1b gp');
    // Nothing was sent: the last request is still the default.
    expect(stubRequest).toHaveBeenLastCalledWith({ itemId: 42 });
    // The last answer stays on screen and says which assumption it used.
    expect(screen.getByText('Profit per hour')).toBeInTheDocument();
    expect(
      await screen.findByText(/These figures use 5 gp per plank, from the last answer the page received/)
    ).toBeInTheDocument();
  });

  it('never sends anything while the entry is invalid, even before a first answer', async () => {
    renderScaffold();
    await userEvent.type(screen.getByLabelText(/stub charge cost/i), 'free');

    await waitFor(() =>
      expect(screen.getByLabelText(/stub charge cost/i)).toHaveAttribute('aria-invalid', 'true')
    );
    // The invalid entry is the applied one only after the debounce; the hint
    // is withdrawn once it is. Waiting here keeps the pick below from racing
    // the debounce: the machine is genuinely paused before it has an item.
    await waitFor(() =>
      expect(
        screen.queryByText(/estimate is used until you enter your own/)
      ).not.toBeInTheDocument()
    );
    await searchAndPick();

    // The machine is paused, not loading: the notice teaches the way out and
    // no request has gone out at all.
    expect(screen.getByText(/Enter a valid stub cost under Assumptions/)).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Calculating stub profit' })).not.toBeInTheDocument();
    expect(stubRequest).not.toHaveBeenCalled();
  });

  it('keeps the wiki’s default through a failed answer and Retry asks the same request again', async () => {
    renderScaffold();
    await searchAndPick();
    await screen.findByText('Profit per hour');

    stubRequest.mockRejectedValueOnce(new Error('The item catalogue could not be reached.'));
    const input = screen.getByLabelText(/stub charge cost/i);
    await userEvent.type(input, '7');
    await waitFor(
      () => expect(stubRequest).toHaveBeenLastCalledWith({ itemId: 42, charge_cost: 7 }),
      { timeout: 2000 }
    );

    // The error carries the machine's fallback message; the last answer for
    // the same item stays under it.
    expect(await screen.findByText('The item catalogue could not be reached.')).toBeInTheDocument();
    expect(screen.getByText('Profit per hour')).toBeInTheDocument();
    // The wiki's default survived the failure: the ghost text still names it.
    expect(input).toHaveAttribute('placeholder', '5 (wiki default)');

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(
      () => expect(stubRequest).toHaveBeenLastCalledWith({ itemId: 42, charge_cost: 7 }),
      { timeout: 2000 }
    );
    expect(await screen.findByText('Profit per hour')).toBeInTheDocument();
    expect(screen.queryByText('The item catalogue could not be reached.')).not.toBeInTheDocument();
  });

  it('resets to the wiki default by remounting the field and putting focus back on it', async () => {
    renderScaffold();
    await searchAndPick();
    await screen.findByText('Profit per hour');

    const input = screen.getByLabelText(/stub charge cost/i);
    await userEvent.type(input, '7');
    await waitFor(
      () => expect(stubRequest).toHaveBeenLastCalledWith({ itemId: 42, charge_cost: 7 }),
      { timeout: 2000 }
    );

    await userEvent.click(screen.getByRole('button', { name: /reset to wiki default/i }));
    await waitFor(
      () => expect(stubRequest).toHaveBeenLastCalledWith({ itemId: 42 }),
      { timeout: 2000 }
    );
    const resetField = screen.getByLabelText(/stub charge cost/i);
    expect(resetField).toHaveValue('');
    expect(resetField).toHaveAttribute('placeholder', '5 (wiki default)');
    expect(resetField).toHaveFocus();
    expect(screen.getByText(/Using the wiki-stated estimate of 5 gp per plank/)).toBeInTheDocument();
  });

  it('says so when the machine’s prices are stale', async () => {
    stubRequest.mockResolvedValue({
      data: { ...STUB_RESULT, ge_price: { ...STUB_RESULT.ge_price, age_seconds: 3 * 24 * 60 * 60 } }
    });
    renderScaffold();
    await searchAndPick();
    expect(await screen.findByText(/Prices are stale/)).toHaveTextContent('3 days ago');
  });

  it('renders the machine’s ledger lines through the shared grammar', async () => {
    renderScaffold();
    await searchAndPick();
    const table = await screen.findByRole('table', { name: /How the stub machine/ });

    // No sort controls: the working is a sum in the machine's order.
    expect(within(table).queryByRole('button')).not.toBeInTheDocument();

    // The stub's rows, read as the sums they are: the operator is
    // sighted-only and spoken as its word.
    const sale = within(table).getByRole('row', { name: /Stub sale/ });
    expect(within(sale).getByText('+')).toHaveAttribute('aria-hidden', 'true');
    expect(within(sale).getByText(/Plus/)).toHaveClass('calc-sr-only');
    expect(within(sale).getByText('12,480 gp')).toHaveClass('rs-money');
    expect(within(sale).getByText('wiki-stated')).toBeInTheDocument();

    const net = within(table).getByRole('row', { name: /Profit per item/ });
    const figure = within(net).getByText('-6,641 gp');
    expect(figure).toHaveClass('rs-money', 'trend-negative');
    expect(figure.closest('td')).toHaveClass('calc-line-total');
  });

  it('warns through the family’s cannot-process fields', async () => {
    stubRequest.mockResolvedValue({
      data: {
        ...STUB_RESULT,
        machine_usable: false,
        warnings: ['The stub machine cannot process items worth more than 500000 gp on the Grand Exchange']
      }
    });
    renderScaffold();
    await searchAndPick();
    expect(await screen.findByText('Cannot process')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('500,000 gp');
    // The strip still shows what it would pay if the machine accepted the item.
    expect(screen.getByText('Profit per hour')).toBeInTheDocument();
  });

  it('picks through the shared picker with the machine family’s price columns', async () => {
    renderScaffold();
    await userEvent.type(screen.getByRole('textbox', { name: /search items/i }), 'stub');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));

    expect(
      await screen.findByRole('columnheader', { name: 'High Alch (gp)' })
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'GE price (gp)' })).toBeInTheDocument();

    const row = screen.getByRole('row', { name: /Stub plank/ });
    expect(within(row).getByText('12.5k')).toBeInTheDocument();
    expect(within(row).getByText('18.7k')).toBeInTheDocument();
  });

  it('teaches the next step before anything is picked', () => {
    renderScaffold();
    expect(screen.getByText('Pick a stub item')).toBeInTheDocument();
    expect(screen.getByText('Search for an item')).toBeInTheDocument();
    expect(stubRequest).not.toHaveBeenCalled();
    expect(screen.queryByRole('table', { name: /How the stub machine/ })).not.toBeInTheDocument();
  });
});

// The machines family's shape: one Select picks the machine subject (there is
// no item picker), the route prices every conversion it performs, and the
// answer belongs to the subject it names. The section passes paramsOf and
// matchesOf so the same plumbing — debounce, refused entry, kept answer,
// retry — serves it without an item.
const FAMILY_NAMES = { 'plank-maker': 'Plank maker', 'hide-tanner': 'Hide tanner' };
const familyRequest = vi.fn((machine, params) =>
  Promise.resolve({
    data: {
      machine,
      name: FAMILY_NAMES[machine],
      charges: { cost_default: 20 },
      assumptions: { charge_cost_gp: params.charge_cost ?? 20 },
      warnings: []
    }
  })
);

function StubMachineFamily() {
  const [machine, setMachine] = useState('plank-maker');
  const selected = useMemo(() => ({ id: machine }), [machine]);
  const calc = useMachineCalc({
    selected,
    request: (params) => familyRequest(machine, params),
    readAssumption: readStubCost,
    assumptionParam: 'charge_cost',
    paramsOf: (_subject, value, param) => (value === null ? {} : { [param]: value }),
    matchesOf: (result, subject) => result?.machine === subject.id,
    defaultCostOf: (data) => data.charges.cost_default,
    constantsOf: (data) => data,
    errorMessage: 'Unable to price this machine.'
  });
  const { assumption, result } = calc;

  return (
    <div>
      <button type="button" onClick={() => setMachine('hide-tanner')}>
        Switch machine
      </button>

      <MachineAssumptionField
        id="family-cost"
        label="Charge cost (gp per charge)"
        unit="gp per charge"
        assumption={assumption}
        defaultCost={calc.defaultCost}
        boundsMessage="Enter a charge cost from 0 to 1b gp, like 20 or 19.5"
      />

      <section aria-label="Family answer">
        {result && <h4>{result.name}</h4>}
        {calc.failed && <ErrorState message={calc.error.message} onRetry={calc.retry} />}
        {calc.paused && !result && <p>Enter a valid charge cost to price this machine.</p>}
        {calc.kept && <p>These figures use the last answer.</p>}
      </section>
    </div>
  );
}

describe('MachineCalculator (useMachineCalc without an item picker)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    familyRequest.mockClear();
  });

  it('asks for the subject alone and shows the answer that names it', async () => {
    render(
      <MemoryRouter>
        <StubMachineFamily />
      </MemoryRouter>
    );

    // The machine subject's request carries the assumption only: no itemId.
    await waitFor(() => expect(familyRequest).toHaveBeenCalledWith('plank-maker', {}));
    expect(await screen.findByRole('heading', { name: 'Plank maker' })).toBeInTheDocument();

    // The typed assumption is a new request carrying it.
    const input = screen.getByLabelText(/charge cost/i);
    await userEvent.type(input, '40');
    await waitFor(
      () => expect(familyRequest).toHaveBeenLastCalledWith('plank-maker', { charge_cost: 40 }),
      { timeout: 2000 }
    );
  });

  it('hides another subject\u2019s answer while its own is on the way', async () => {
    render(
      <MemoryRouter>
        <StubMachineFamily />
      </MemoryRouter>
    );
    await screen.findByRole('heading', { name: 'Plank maker' });

    // The switch asks for the other machine; the plank maker's answer, whose
    // machine names another subject, never shows under it.
    await userEvent.click(screen.getByRole('button', { name: 'Switch machine' }));
    expect(await screen.findByRole('heading', { name: 'Hide tanner' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Plank maker' })).not.toBeInTheDocument();
  });

  it('keeps the last answer when the entry is refused, and says so', async () => {
    render(
      <MemoryRouter>
        <StubMachineFamily />
      </MemoryRouter>
    );
    await screen.findByRole('heading', { name: 'Plank maker' });

    const input = screen.getByLabelText(/charge cost/i);
    await userEvent.type(input, '2b');
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'), { timeout: 2000 });

    // The refused entry is never sent; the answer on hand stays.
    expect(familyRequest).toHaveBeenLastCalledWith('plank-maker', {});
    expect(screen.getByRole('heading', { name: 'Plank maker' })).toBeInTheDocument();
    expect(await screen.findByText('These figures use the last answer.')).toBeInTheDocument();
  });
});
