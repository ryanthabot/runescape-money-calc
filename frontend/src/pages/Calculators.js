import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAlchemiserCalc, getSmithingCalc, getApiErrorMessage } from '../api';
import { formatNumber, MISSING } from '../money';
import { trendClass } from '../trendClass';
import PageHeader from '../components/PageHeader';
import Section from '../components/Section';
import DataTable from '../components/DataTable';
import WikiLink from '../components/WikiLink';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import SkeletonStats from '../components/SkeletonStats';
import Badge from '../components/Badge';
import UnknownFigure from '../components/UnknownFigure';
import Note from '../components/Note';
import { PageDataStatus } from '../components/DataStatus';
import { Field, Fieldset, Select } from '../components/FormControls';
import { CoinsIcon } from '../components/icons';
import Money from '../components/Money';
import { BASIS_ASSUMPTION, BASIS_LABEL, describePriceBasis, priceKind } from '../priceKind';
import {
  ageOf,
  isStaleFigure,
  priceMeta,
  stalestFigure,
  priced,
  MachineItemPicker,
  MachineAssumptionField,
  MachineResult,
  MachineLedger,
  useMachineCalc
} from '../components/MachineCalculator';
import '../styles/Calculators.css';

// A machine's economics, not a money-making method: the same numbers as the
// High Alch table, after Invention charges and the machine's runes. The
// Methods page keeps the methods, and this page says so.
//
// Every calculator's prices are the real-time basis's (issue #1514, the
// seam of backend/src/services/priceBasis.js): an input at its instant-buy
// price, an output at its instant-sell price, the guide price as the shown
// fallback, saying so; every figure carries its kind and age through the
// shared words. Each answer carries its own `price_basis`, and the page
// header shows the one whichever calculator answered last — the same
// Real-time / Guide badge and one-sentence note Methods carries.
//
// The machine is one shared Section: a form on the shared form controls at the
// left (the item, then the assumptions, each labelled with its kind), a result
// strip of Stats at the right, the per-item working as the shared DataTable
// under them, and the page's sources and limits last. The picker, the
// assumption field, the result strip and the working's columns are the shared
// machine scaffold (components/MachineCalculator.js); what stays here is the
// machine's own: its constants, its ledger lines and what its assumption
// means.

// The alchemiser's charge-cost semantics: the same rule as the backend's
// charge_cost, a non-negative number of gp, at most 1b. The field itself is
// the scaffold's MoneyInput field, so 500k and 2.5m read the way they do in
// every other money field; this page only applies the bounds the backend
// enforces.
const MAX_CHARGE_COST = 1000000000;
// The page's answer to a figure the backend would refuse. It takes the same
// message line as the control's own parse message, so it ends the same way:
// no full stop.
const CHARGE_COST_LIMITS = 'Enter a charge cost from 0 to 1b gp, like 20 or 19.5';

// What the alchemiser does not cover, until the first answer carries the
// route's own `not_covered` list — the same lines GET /api/calculators/
// alchemiser serves — which replaces this pre-answer copy once a result is in.
const ALCHEMISER_LIMITS = [
  'Alchemiser mk. II (108 Invention, no fire runes, a different charge cost).',
  'Boosts, perks or Invention level requirements.',
  'Junk chance or any other item-quality variation.',
  'Charge-drain variance: the wiki documents an hourly budget, not exact per-item drain.',
  'Rune or charge costs beyond the ones shown; the charge cost is your assumption.'
];

// What the player typed, read as an assumption from the MoneyInput's parse:
// nothing or an emptied field means the wiki's default; a valid parse within
// the bounds is the player's own; anything else — unparseable text, a
// negative number, one past the cap — is invalid and is never sent.
function readChargeCost(report) {
  if (report == null || report.status === 'empty') return { kind: 'default' };
  if (report.status !== 'valid') return { kind: 'invalid', reason: 'format' };
  const { gp } = report;
  if (gp < 0 || gp > MAX_CHARGE_COST) return { kind: 'invalid', reason: 'bounds' };
  return { kind: 'value', value: gp };
}

// The alchemiser's working, top to bottom: what High Alch brings in, less
// what the item, its runes and the machine's charges cost, then the two
// answers. The rows are the machine's; the columns that render them are the
// scaffold's.
function workingRows(result) {
  if (!result) return [];
  const { charges, costs, assumptions } = result;
  const perHour = formatNumber(charges.items_per_hour);
  return [
    {
      key: 'high-alch',
      op: 'plus',
      name: 'High Alch value',
      meta: result.high_alch.kind,
      amount: result.high_alch.value
    },
    {
      key: 'item',
      op: 'minus',
      name: 'Item at Grand Exchange price',
      meta: priceMeta(result.ge_price),
      amount: costs.item
    },
    {
      key: 'nature',
      op: 'minus',
      name: 'Nature rune',
      meta: priceMeta(result.nature_rune),
      amount: costs.nature
    },
    {
      key: 'fire',
      op: 'minus',
      name: `Fire runes (${formatNumber(assumptions.fire_runes_per_item)})`,
      meta: priceMeta(result.fire_rune),
      amount: costs.fire
    },
    {
      key: 'charges',
      op: 'minus',
      name: `Machine charges (${formatNumber(charges.per_item)})`,
      meta: `${charges.cost_kind} · ${formatNumber(assumptions.charge_cost_gp)} gp per charge`,
      amount: costs.charges
    },
    {
      key: 'per-item',
      op: 'equals',
      name: 'Profit per item',
      meta: result.profit_kind,
      profit: result.profit_per_item,
      total: true
    },
    {
      key: 'per-hour-rate',
      op: 'times',
      name: 'Items per hour',
      meta: 'wiki-stated',
      count: charges.items_per_hour
    },
    {
      key: 'per-hour',
      op: 'equals',
      name: 'Profit per hour',
      meta: `${result.profit_kind} · ${perHour} items an hour`,
      profit: result.profit_per_hour,
      total: true
    }
  ];
}

function Alchemiser({ onBasis }) {
  const [selected, setSelected] = useState(null);

  const machine = useMachineCalc({
    selected,
    request: getAlchemiserCalc,
    readAssumption: readChargeCost,
    assumptionParam: 'charge_cost',
    defaultCostOf: (data) => data.charges.cost_default,
    constantsOf: (data) => data,
    errorMessage: 'Unable to calculate alchemiser profit.',
    // The answer's price basis goes up to the page header.
    onResult: (data) => onBasis(data.price_basis || null)
  });
  const { assumption, result, failed, error, busy, loading, paused, kept, retry, constants, defaultCost } =
    machine;

  const pricedFigures = result ? [result.ge_price, result.nature_rune, result.fire_rune] : [];
  const stale = result && pricedFigures.some(isStaleFigure);
  const wikiUrl = result?.wiki.url || null;
  // The one sentence saying what the figures are priced on; the API's own,
  // or the shared one for an older route that carries none.
  const basisSentence = result?.price_basis?.assumptions || BASIS_ASSUMPTION;

  return (
    <Section
      title="Invention alchemiser"
      className="calc-machine"
      action={
        wikiUrl && (
          <WikiLink className="ds-btn ds-btn--sm" href={wikiUrl} label="The Alchemiser on the RuneScape Wiki" />
        )
      }
    >
      <div className="calc-machine-top">
        <div className="calc-machine-form">
          <MachineItemPicker onPick={setSelected} selectedId={selected ? selected.id : null} />

          <Fieldset label="Assumptions">
            {/* The one assumption the player can change: the scaffold's field
                over the shared money control, which reports its own error.
                The page adds only the wiki's own per-item figure to the
                field's hint. */}
            <MachineAssumptionField
              id="charge-cost"
              label="Machine charge cost (gp per charge)"
              unit="gp per charge"
              assumption={assumption}
              defaultCost={defaultCost}
              boundsMessage={CHARGE_COST_LIMITS}
              hint={
                result && (
                  <>
                    {' '}
                    The wiki&rsquo;s own figure is about{' '}
                    <Money value={result.charges.wiki_stated_cost_per_item} /> per item in
                    charges.
                  </>
                )
              }
            />

            {/* The machine's constants are the wiki's for every item. */}
            {constants && (
              <Fieldset
                className="calc-constants"
                label="Fixed by the wiki"
                action={<Badge>wiki-stated</Badge>}
              >
                <dl className="calc-constants-list">
                  <div>
                    <dt>Items per hour</dt>
                    <dd>{formatNumber(constants.charges.items_per_hour)}</dd>
                  </div>
                  <div>
                    <dt>Machine charges</dt>
                    <dd>
                      {formatNumber(constants.charges.per_hour)} an hour ·{' '}
                      {formatNumber(constants.charges.per_item)} per item
                    </dd>
                  </div>
                  <div>
                    <dt>Runes per item</dt>
                    <dd>
                      {formatNumber(constants.assumptions.nature_runes_per_item)} nature ·{' '}
                      {formatNumber(constants.assumptions.fire_runes_per_item)} fire
                    </dd>
                  </div>
                  <div>
                    <dt>Grand Exchange price cap</dt>
                    <dd>
                      <Money value={constants.assumptions.max_ge_price} />
                    </dd>
                  </div>
                </dl>
              </Fieldset>
            )}
          </Fieldset>
        </div>

        <MachineResult
          selected={selected}
          result={result}
          failed={failed}
          error={error}
          busy={busy}
          loading={loading}
          paused={paused}
          kept={kept}
          stale={stale}
          retry={retry}
          emptyIcon={CoinsIcon}
          emptyTitle="Pick an item to alchemise"
          emptyHint="Search for an item, then choose it. Its profit per hour and per item appear here, with every figure's kind and age."
          loadingLabel="Calculating alchemiser profit"
          pausedNotice={<>Enter a valid charge cost under Assumptions to see this item&rsquo;s result.</>}
          staleFigure={stalestFigure(pricedFigures)}
          keptFigures={result ? `${formatNumber(result.assumptions.charge_cost_gp)} gp per charge` : null}
        />
      </div>

      {/* The per-item working: the scaffold's columns over the alchemiser's
          lines. It appears with the item's first answer. */}
      {selected && (loading || result) && (
        <MachineLedger
          caption="Each line is per item, in gp: what High Alch brings in, less what the item, its runes and the machine&rsquo;s charges cost."
          tableCaption="How the alchemiser's profit is worked out"
          rows={workingRows(result)}
          rowKey={(row) => row.key}
          loading={loading}
          loadingLabel="Calculating alchemiser profit"
        />
      )}

      <div className="calc-notes">
        <h4 className="calc-subheading">Sources and limits</h4>
        <div className="calc-notes-group">
          {result && (
            <>
              <h5 className="calc-subheading">Sources</h5>
              <p className="calc-note">
                Items per hour, machine charges, runes and the price cap are the wiki&rsquo;s figures
                for the mk. I alchemiser, read on {result.wiki.accessed}.
              </p>
              <p className="calc-note">{basisSentence}</p>
            </>
          )}
          <h5 className="calc-subheading">What this does not cover</h5>
          <ul className="calc-exclusions">
            {(result?.not_covered ?? ALCHEMISER_LIMITS).map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        </div>
      </div>
    </Section>
  );
}

const SMITHING_METALS = [
  'bronze', 'iron', 'steel', 'mithril', 'adamant', 'rune',
  'orikalkum', 'necronium', 'bane'
];

// The last Smithing answer: `key` is the metal it answered, so a key that no
// longer matches the chosen metal means a new answer is on its way.
const SMITHING_IDLE_ANSWER = { key: null, status: 'idle', data: null, error: null };

// What a row's figures are priced on and how old they are — the row's own
// basis words and the age of its stalest priced input (the answer's
// price_kind and price_age, the price-age doctrine's total rule), in the
// shared words; an unpriced row, or an older answer, has neither to state.
const PRICED_ON_COLUMN = {
  key: 'price_kind',
  label: 'Kind\u00A0·\u00A0age',
  card: 'line',
  render: (row) =>
    row.price_kind && row.price_age ? `${priceKind(row.price_kind)} · ${ageOf(row.price_age)}` : <UnknownFigure />
};

function ucfirst(s) {
  if (!s) return s;
  return String(s).charAt(0).toUpperCase() + String(s).slice(1);
}

// The Smithing table's caption: the order its rows arrive in is the backend's
// to change (`ranked_by` on the answer), so the claim about it is read from
// the answer, never hardcoded. A token without a phrase of its own falls back
// to its own words; an answer without the field makes no claim about order.
const RANKED_BY_PHRASES = {
  profit_per_xp: 'profit per XP'
};

function smithingTableCaption(data) {
  const rankedBy = data?.ranked_by;
  if (!rankedBy) return 'Smithing profit';
  const phrase = RANKED_BY_PHRASES[rankedBy] ?? String(rankedBy).replace(/_/g, ' ');
  return `Smithing profit ranked by ${phrase}`;
}

// The from-scratch table's caption: the same ranked_by convention as the
// buy-bars table above, in the smelting view's own words.
function smeltingTableCaption(data) {
  const rankedBy = data?.ranked_by;
  if (!rankedBy) return 'Smelting from ore';
  const phrase = RANKED_BY_PHRASES[rankedBy] ?? String(rankedBy).replace(/_/g, ' ');
  return `Smelting from ore ranked by ${phrase}`;
}

const SMITHING_COLUMNS = [
  { key: 'name', label: 'Item', card: 'title' },
  { key: 'level', label: 'Level', numeric: true },
  { key: 'xp', label: 'XP', numeric: true, render: (row) => formatNumber(row.xp) },
  { key: 'bars', label: 'Bars', numeric: true },
  PRICED_ON_COLUMN,
  {
    key: 'profit_per_item',
    label: 'Profit/item (gp)',
    numeric: true,
    // The unit lives in the header, the cell carries the bare compact figure;
    // a profit carries its sign and its colour: a loss is never a gain's
    // twin (the alchemiser's figures do the same). A figure the answer does
    // not carry is Money's em dash in the muted ink, never 0.
    render: (row) => <Money signed compact showUnit={false} value={row.profit_per_item} />,
    className: (row) => trendClass(row.profit_per_item)
  },
  {
    key: 'profit_per_xp',
    label: 'Profit/XP (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.profit_per_xp} />,
    className: (row) => trendClass(row.profit_per_xp)
  },
  {
    key: 'high_alch_value',
    label: 'High Alch (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.high_alch_value} />
  },
  {
    key: 'high_alch_profit',
    label: 'HA profit (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.high_alch_profit} />,
    className: (row) => trendClass(row.high_alch_profit)
  },
  {
    key: 'high_alch_kind',
    label: 'HA kind',
    card: 'line',
    render: (row) => row.high_alch_kind || MISSING
  }
];

// The from-scratch view: the ore → bar smelting step the route prices beside
// buying bars. One row per recorded recipe, its profit the bar's price less
// the ore cost; the ores themselves name the quantities the recipe states.
const SMITHING_FROM_SCRATCH_COLUMNS = [
  { key: 'name', label: 'Bar', card: 'title' },
  {
    key: 'inputs',
    label: 'Ores',
    card: 'line',
    render: (row) =>
      (row.inputs || []).map((input) => `${input.quantity} × ${input.name}`).join(', ') || MISSING
  },
  { key: 'level', label: 'Level', numeric: true },
  { key: 'xp', label: 'XP', numeric: true, render: (row) => formatNumber(row.xp) },
  PRICED_ON_COLUMN,
  {
    key: 'ore_cost',
    label: 'Ore cost (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.ore_cost} />
  },
  {
    key: 'bar_price',
    label: 'Bar price (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.bar_price} />
  },
  {
    key: 'profit_per_bar',
    label: 'Profit/bar (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.profit_per_bar} />,
    className: (row) => trendClass(row.profit_per_bar)
  },
  {
    key: 'profit_per_xp',
    label: 'Profit/XP (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.profit_per_xp} />,
    className: (row) => trendClass(row.profit_per_xp)
  }
];

function Smithing({ onBasis }) {
  // The metal is one of the Select's nine, never empty: bronze on mount,
  // another metal on a switch, so a request is always in flight or answered.
  const [metal, setMetal] = useState('bronze');
  // Retry asks again for the same metal: a new attempt is a new request.
  const [attempt, setAttempt] = useState(0);
  // The last answer the page received, keyed by the request it answers: a key
  // that no longer matches the metal and attempt asked for now means a new
  // answer is on its way.
  const [answer, setAnswer] = useState(SMITHING_IDLE_ANSWER);
  const requestKey = `${metal}|${attempt}`;

  // Fetch ranked rows for the chosen metal. The answer is stored with the
  // request it answers; what is on screen is derived from that below. The
  // answer's price basis goes up to the page header as it lands.
  useEffect(() => {
    let cancelled = false;
    getSmithingCalc({ metal }).then(
      (response) => {
        if (cancelled) return;
        setAnswer({ key: requestKey, status: 'ready', data: response.data, error: null });
        onBasis(response.data.price_basis || null);
      },
      (err) => {
        if (cancelled) return;
        setAnswer({
          key: requestKey,
          status: 'error',
          data: null,
          error: getApiErrorMessage(err, 'Unable to load smithing profit.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [requestKey, metal, onBasis]);

  // What the Smithing screen shows, derived from the answer on hand and the
  // request made now: a switch or a retry shows the skeleton until its own
  // answer lands.
  const settled = answer.key === requestKey;
  const loading = !settled;
  const data = settled ? answer.data : null;
  const error = settled ? answer.error : null;
  // Every row is priced on the request's basis, so the rows share a profit
  // kind; it is read from them, never assumed.
  const profitKind = data?.rows?.find((row) => row.profit_kind)?.profit_kind;
  // What the figures are priced on, in one breath: the answer's own basis
  // (the same sentence Methods' header carries), or the one figure's kind and
  // age for an older route that carries none.
  const basisNote = data ? describePriceBasis(data.price_basis) : null;
  // (The basis sentence closes itself; the older route's caption is closed
  // here.)
  const caption = data ? basisNote || `Prices: ${priceMeta(data)}.` : null;
  // The snapshot the rows are priced from can be old: past the vision's 48
  // hours the section says so, as the alchemiser does, instead of naming an
  // age and letting the player work out that it is stale.
  const stale = data && isStaleFigure(data);
  // The wiki page travels in the answer; the head's action carries it once
  // the answer has named it, like the alchemiser's.
  const wikiUrl = data?.wiki?.url || null;

  const retry = () => setAttempt((value) => value + 1);

  return (
    <Section
      title="Smithing"
      className="calc-smithing"
      action={
        wikiUrl && (
          <WikiLink
            className="ds-btn ds-btn--sm"
            href={wikiUrl}
            label="The Smithing profit calculator on the RuneScape Wiki"
          />
        )
      }
    >
      <div className="calc-machine-form">
        <Field label="Metal">
          <Select
            value={metal}
            onChange={(event) => setMetal(event.target.value)}
            options={SMITHING_METALS.map((option) => ({
              value: option,
              label: ucfirst(option)
            }))}
          />
        </Field>
      </div>

      {loading && <SkeletonStats label="Loading smithing profit" />}

      {error && <ErrorState message={error} onRetry={retry} />}

      {data && (
        <>
          <h4 className="calc-result-title">
            {/* The bar price is priced like every other figure on the page:
                the catalogue's 0 for an item with no price is an unknown
                price, and so is a bar the catalogue does not carry — both
                are Money's em dash in the muted ink, never 0. */}
            {data.bar_name} &middot; <Money value={priced(data.bar_price)} />
          </h4>
          <p className="calc-caption">
            {/* What every figure is priced on, in one breath: the answer's
                basis, then how old its prices are (the older route's caption
                already names its one age) and what kind the profit figures
                are. */}
            {caption}
            {basisNote && data.age_seconds != null && ` Prices as of ${ageOf(data)}.`}
            {profitKind && ` Profit figures: ${profitKind}.`}
          </p>
          {stale && (
            <p className="calc-notice">
              Prices are stale: the item catalogue was last fetched {ageOf(data)}.
            </p>
          )}

          {/* The shared table mounts with its answer — the skeleton above
              is the section's loading state, so the table takes no loading
              props — and its caption names the order the answer says its
              rows are ranked by. */}
          <DataTable
            sortable={false}
            columns={SMITHING_COLUMNS}
            rows={data.rows}
            rowKey={(row) => row.name}
            caption={smithingTableCaption(data)}
            empty={<EmptyState title="No rows" hint="This metal has no smithing rows." />}
          />

          {/* The same answer's second view: the ore → bar smelting step, so
              the player sees buying bars and smelting them from ore side by
              side. A row's profit is the bar's price less its ore cost; the
              route states the furnace's failure-free assumption beside the
              table. */}
          {data.from_scratch && (
            <>
              <h4 className="calc-result-title">From scratch: smelt the bars yourself</h4>
              <DataTable
                sortable={false}
                columns={SMITHING_FROM_SCRATCH_COLUMNS}
                rows={data.from_scratch.rows}
                rowKey={(row) => row.method_id}
                caption={smeltingTableCaption(data.from_scratch)}
                empty={
                  <EmptyState
                    title="No smelting recipes yet"
                    hint="Harvest the wiki's recipes to price the ore → bar step."
                  />
                }
              />
              {(data.from_scratch.assumptions || []).length > 0 && (
                <p className="calc-caption">{data.from_scratch.assumptions.join(' ')}</p>
              )}
            </>
          )}

          <div className="calc-notes">
            <h4 className="calc-subheading">What the Smithing calculator does not cover</h4>
            <ul className="calc-exclusions">
              {(data.not_covered || []).map((note, index) => (
                <li key={index}>{note}</li>
              ))}
            </ul>
          </div>
        </>
      )}
    </Section>
  );
}

function Calculators() {
  // What the page's figures are priced on: whichever calculator answered
  // last says it — every calculator answer carries its own price_basis and
  // they share one live snapshot — for the header's badge and note, the same
  // Real-time / Guide basis note Methods carries.
  const [priceBasis, setPriceBasis] = useState(null);
  const basisNote = describePriceBasis(priceBasis);
  const basisLabel = priceBasis && BASIS_LABEL[priceBasis.basis] ? BASIS_LABEL[priceBasis.basis] : null;

  return (
    <div className="calculators-page">
      <PageHeader
        title="Calculators"
        subtitle={
          <>
            What an item nets through an Invention machine, at live Grand Exchange prices.
            Money-making methods live in <Link to="/methods">Methods</Link>.
          </>
        }
        attribution
        meta={
          basisLabel && (
            <>
              {/* What every figure on the page is priced on: a fact, in the
                  neutral badge, the rule as its tooltip; the figures
                  themselves age by the live snapshot on the real-time basis
                  (on the guide basis the guide prices' chip above ages
                  them). */}
              <Badge title={priceBasis.assumptions || BASIS_ASSUMPTION} data-basis={priceBasis.basis}>
                {basisLabel}
              </Badge>
              {priceBasis.basis === 'realtime' && (
                <PageDataStatus updatedAt={priceBasis.fetched_at} label={BASIS_LABEL.realtime} />
              )}
            </>
          )
        }
      />

      {/* The basis in one breath: inputs at instant-buy, outputs at
          instant-sell, the guide price where no fresh trade stood — or the
          guide price for everything when the feed could not price. */}
      {basisNote && <Note>{basisNote}</Note>}

      <Alchemiser onBasis={setPriceBasis} />

      <Smithing onBasis={setPriceBasis} />
    </div>
  );
}

export default Calculators;
