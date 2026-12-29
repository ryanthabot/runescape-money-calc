import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getAlchemiserCalc,
  getSmithingCalc,
  getDropsCalc,
  getXpCalc,
  getMachineCalc,
  getDisassemblyCalc,
  getFarmingCalc,
  getArchaeologyCalc,
  getApiErrorMessage
} from '../api';
import { formatNumber, MISSING } from '../money';
import { trendClass } from '../trendClass';
import formatTimeAgo from '../timeAgo';
import PageHeader from '../components/PageHeader';
import Section from '../components/Section';
import DataTable from '../components/DataTable';
import ItemPicker from '../components/ItemPicker';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import MoneyInput from '../components/MoneyInput';
import WikiLink from '../components/WikiLink';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import SkeletonStats from '../components/SkeletonStats';
import Stat from '../components/Stat';
import Badge from '../components/Badge';
import { Field, Fieldset, Select, TextInput, Checkbox } from '../components/FormControls';
import { AlertIcon, CoinsIcon } from '../components/icons';
import Money from '../components/Money';
import '../styles/Calculators.css';

// A machine's economics, not a money-making method: the same numbers as the
// High Alch table, after Invention charges and the machine's runes. The
// Methods page keeps the methods, and this page says so.
//
// The machine is one shared Section: a form on the shared form controls at the
// left (the item, then the assumptions, each labelled with its kind), a result
// strip of Stats at the right, the per-item working as the shared DataTable
// under them, and the page's sources and limits last. Every figure carries its
// kind and, when it is a price, its age; a figure the page does not have is an
// em dash, never 0.

// The same rule as the backend's charge_cost: a non-negative number of gp, at
// most 1b. The field itself is the shared MoneyInput, so 500k and 2.5m read
// the way they do in every other money field; this page only applies the
// bounds the backend enforces.
const MAX_CHARGE_COST = 1000000000;
// The page's answer to a figure the backend would refuse. It takes the same
// message line as the control's own parse message, so it ends the same way:
// no full stop.
const CHARGE_COST_LIMITS = 'Enter a charge cost from 0 to 1b gp, like 20 or 19.5';
// Typing an assumption applies after a short pause, like the search box.
const CHARGE_DEBOUNCE_MS = 300;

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

// A price older than this is stale (the vision's 48 hours).
const STALE_AFTER_SECONDS = 48 * 60 * 60;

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

// The age of a price in the app's shared wording ("5 min ago"); a snapshot
// under a minute old reads "just now".
function ageOf(figure) {
  const seconds = figure?.age_seconds;
  if (!Number.isFinite(seconds)) {
    return figure?.fetched_at ? formatTimeAgo(figure.fetched_at) || 'age unknown' : 'age unknown';
  }
  if (seconds < 60) return 'just now';
  return formatTimeAgo(Date.now() - seconds * 1000) || 'age unknown';
}

function priceMeta(figure) {
  return `${figure.kind} · ${ageOf(figure)}`;
}

// The backend writes plain numbers ("500000 gp"); the app writes thousands
// separators everywhere, so a warning is shown the same way.
function formatGpIn(text) {
  return String(text).replace(/\d+(?= gp\b)/g, (digits) => Number(digits).toLocaleString('en-US'));
}

const OPERATORS = {
  plus: { symbol: '+', spoken: 'Plus' },
  minus: { symbol: '-', spoken: 'Minus' },
  equals: { symbol: '=', spoken: 'Equals' },
  times: { symbol: '×', spoken: 'Times' },
};

// The working, top to bottom: what High Alch brings in, less what the item,
// its runes and the machine's charges cost, then the two answers. Each line
// carries its figures raw (`amount` in gp, `profit` signed, `count` a plain
// number); the table's render writes them through the shared Money figure. The
// operator is sighted-only; its word is what a screen reader says, so each
// line reads as the sum it is. `meta` is the line's kind and age.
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

const WORKING_COLUMNS = [
  {
    key: 'name',
    label: 'Line',
    card: 'title',
    render: (row) => (
      <>
        <span className="calc-line-op" aria-hidden="true">
          {OPERATORS[row.op].symbol}
        </span>
        <span className="calc-line-name">
          <span className="calc-sr-only">{OPERATORS[row.op].spoken} </span>
          {row.name}
        </span>
      </>
    )
  },
  {
    key: 'meta',
    label: 'Kind · age',
    card: 'line',
    render: (row) => row.meta || MISSING
  },
  {
    key: 'amount',
    label: 'Amount',
    numeric: true,
    card: 'emphasis',
    // The two answers are set in the semibold of a total; a profit carries
    // its sign and its colour.
    className: (row) =>
      [row.total ? 'calc-line-total' : '', row.profit != null ? trendClass(row.profit) : '']
        .filter(Boolean)
        .join(' ') || undefined,
    render: (row) => {
      if (row.profit != null) return <Money signed value={row.profit} />;
      if (row.count != null) return formatNumber(row.count);
      return <Money value={row.amount} />;
    }
  }
];

// The backend writes an item with no price as 0. A Grand Exchange price is
// never really zero, so that zero is an unknown price and is shown as one.
const priced = (value) => (typeof value === 'number' && value > 0 ? value : null);

const PICKER_COLUMNS = [
  {
    key: 'highAlch',
    label: 'High Alch (gp)',
    numeric: true,
    sortable: true,
    value: (item) => (item.highAlch > 0 ? item.highAlch : null),
    render: (item) =>
      item.highAlch > 0 ? <Money compact showUnit={false} value={item.highAlch} /> : 'No High Alch'
  },
  {
    key: 'ge',
    label: 'GE price (gp)',
    numeric: true,
    sortable: true,
    value: (item) => priced(item.current?.price),
    render: (item) => <Money compact showUnit={false} value={priced(item.current?.price)} />
  }
];

// The last answer the page received: `key` is the request it answered, so a
// key that no longer matches the form means a new answer is on its way while
// this one stays on screen. `constants` are the machine's own figures, the
// same for every item, so they survive a failed answer.
const IDLE_ANSWER = { key: null, status: 'idle', result: null, error: null, defaultCost: null, constants: null };

const SMITHING_METALS = [
  'bronze', 'iron', 'steel', 'mithril', 'adamant', 'rune',
  'orikalkum', 'necronium', 'bane'
];

// The last Smithing answer: `key` is the metal it answered, so a key that no
// longer matches the chosen metal means a new answer is on its way.
const SMITHING_IDLE_ANSWER = { key: null, status: 'idle', data: null, error: null };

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

// --- The route-only sections ------------------------------------------------
//
// The page's other calculators follow the Smithing screen's shape: a small
// form on the shared controls, the answer as a strip of Stats and the shared
// DataTable, the route's assumptions and its not_covered list last. One
// component per route, composed from the same shared parts as the machines
// above, so a later scaffold extraction can take each in whole.

// The last answer a keyed section received: `key` is the request it answered,
// so a key that no longer matches the form means a new answer is on its way
// while this one stays on screen.
const KEYED_IDLE = { key: null, status: 'idle', data: null, error: null };

// Typing applies after a short pause, like the charge cost above.
function useDebounced(value) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), CHARGE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return debounced;
}

// One keyed answer. `requestKey` names the request (null asks for nothing —
// a form that is not ready yet waits, and the last answer stays on screen);
// `load` is a useCallback over the same inputs the key carries, so the pair
// changes together and the effect re-runs exactly when the request does. A
// retry is a new attempt in the key.
function useKeyedAnswer(requestKey, load) {
  const [answer, setAnswer] = useState(KEYED_IDLE);
  useEffect(() => {
    if (requestKey === null) return undefined;
    let cancelled = false;
    load().then(
      (data) => {
        if (!cancelled) setAnswer({ key: requestKey, status: 'ready', data, error: null });
      },
      (err) => {
        if (!cancelled) setAnswer({ key: requestKey, status: 'error', data: null, error: err });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [requestKey, load]);
  return answer;
}

// What a keyed answer puts on screen: the ready answer only while it still
// belongs to this form (`owns` — a monster's answer never shows under another
// monster's), then the flags the machines above derive: busy recomputes keep
// the old answer, a paused form keeps it, a settled failure shows alone.
function viewOf(answer, requestKey, owns) {
  const settled = answer.key === requestKey;
  const paused = requestKey === null;
  const ready = answer.status === 'ready' && answer.data != null && owns(answer.data);
  return {
    data: ready ? answer.data : null,
    failed: settled && answer.status === 'error',
    errorMessage:
      settled && answer.status === 'error'
        ? getApiErrorMessage(answer.error, 'Unable to load this calculator.')
        : null,
    busy: !paused && !settled && ready,
    loading: !paused && !settled && !ready,
    paused
  };
}

// A count the player types (a kill rate, a level): nothing means the route's
// default; a valid positive number is the player's own; anything else is
// invalid and is never sent. A count is not money: these go through the
// routes' own positive-number parses, never through a money field, so the
// money guard's home-grown gp-parse shape stays out of this page.
const WHOLE_COUNT = /^\d+$/;
const DECIMAL_COUNT = /^\d+(?:[.]\d+)?$/;

function readCount(text, { decimals = false } = {}) {
  const str = String(text ?? '').trim();
  if (str === '') return { kind: 'default' };
  if (!(decimals ? DECIMAL_COUNT : WHOLE_COUNT).test(str)) {
    return { kind: 'invalid', reason: 'format' };
  }
  const value = Number(str);
  if (value <= 0) return { kind: 'invalid', reason: 'bounds' };
  return { kind: 'value', value };
}

// A figure past the vision's 48 hours is stale, as the machines above say.
const isStaleAge = (age) => Number.isFinite(age) && age >= STALE_AFTER_SECONDS;

// The tables' caption for an answer that names its own ranking, as the
// Smithing table's does.
function rankedCaption(prefix, rankedBy, fallback) {
  if (!rankedBy) return fallback;
  const phrase = RANKED_BY_PHRASES[rankedBy] ?? String(rankedBy).replace(/_/g, ' ');
  return `${prefix} ranked by ${phrase}`;
}

// A chance fraction in the wiki calculator's own percent shape.
function formatChance(fraction) {
  if (!Number.isFinite(fraction)) return MISSING;
  return `${Math.round(fraction * 1000) / 10}%`;
}

// A figure older than the snapshot's 48 hours says so, once, above the table.
function StaleNotice({ figure }) {
  if (!isStaleAge(figure?.age_seconds)) return null;
  return (
    <p className="calc-notice">
      Prices are stale: the item catalogue was last fetched {ageOf(figure)}.
    </p>
  );
}

// The routes' shared last block: the assumptions an answer carries, then what
// the calculator does not cover. Both are the route's own words.
function CalcNotes({ assumptions, notCovered, notCoveredTitle = 'What this does not cover' }) {
  return (
    <div className="calc-notes">
      {assumptions?.length > 0 && (
        <div className="calc-notes-group">
          <h4 className="calc-subheading">Assumptions</h4>
          <ul className="calc-exclusions">
            {assumptions.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        </div>
      )}
      {notCovered?.length > 0 && (
        <div className="calc-notes-group">
          <h4 className="calc-subheading">{notCoveredTitle}</h4>
          <ul className="calc-exclusions">
            {notCovered.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// A quiet second line inside a table cell (a price's kind, a row's note).
function CellNote({ children }) {
  if (children == null || children === '') return null;
  return <span className="calc-cell-note">{children}</span>;
}

// --- Invention machines -----------------------------------------------------
//
// Plank maker, hide tanner and partial potion producer, beside the alchemiser.
// The machine is a Select (as the Smithing screen's metal is), the charge-cost
// field is the alchemiser's assumption reused (the route takes the same
// parameter), and the conversions are the shared table, best profit per hour
// first. The route serves the section's limits (`not_covered`, Goal 7); the
// list below is the pre-answer fallback, as the alchemiser's is.

const MACHINES = [
  { value: 'plank-maker', label: 'Plank maker' },
  { value: 'hide-tanner', label: 'Hide tanner' },
  { value: 'partial-potion-producer', label: 'Partial potion producer' }
];

const MACHINES_NOT_COVERED = [
  'The machines\u2019 upgraded versions — the high capacity plank maker, the optimised hide tanner and the partial potion producer DX (their Invention levels and charge costs differ).',
  'Invention level requirements: the level is stated beside the machine, not checked here.',
  'Charge-drain variance: the wiki documents an hourly budget, not exact per-item drain.',
  'Machine build cost and upkeep are not priced.'
];

const MACHINE_COLUMNS = [
  {
    key: 'input',
    label: 'Input',
    card: 'title',
    render: (row) => (
      <span className="calc-line-name">
        {row.input?.name ?? MISSING}
        <CellNote>{row.input?.price != null && <Money compact value={row.input.price} />}</CellNote>
      </span>
    )
  },
  {
    key: 'output',
    label: 'Output',
    render: (row) => (
      <span className="calc-line-name">
        {row.output?.name ?? MISSING}
        <CellNote>{row.output?.price != null && <Money compact value={row.output.price} />}</CellNote>
      </span>
    )
  },
  {
    key: 'charges',
    label: 'Charges (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.costs?.charges} />
  },
  {
    key: 'tax',
    label: 'Tax (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.costs?.tax} />
  },
  {
    key: 'profit_per_item',
    label: 'Profit/item (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.profit_per_item} />,
    className: (row) => trendClass(row.profit_per_item)
  },
  {
    key: 'profit_per_hour',
    label: 'Profit/hour (gp)',
    numeric: true,
    card: 'emphasis',
    render: (row) => <Money signed compact showUnit={false} value={row.profit_per_hour} />,
    className: (row) => trendClass(row.profit_per_hour)
  }
];

function MachinesSection() {
  const chargeInputRef = useRef(null);
  const [machine, setMachine] = useState(MACHINES[0].value);
  const [attempt, setAttempt] = useState(0);
  const [chargeDraft, setChargeDraft] = useState(null);
  const [fieldEpoch, setFieldEpoch] = useState(0);

  useEffect(() => {
    if (fieldEpoch > 0) chargeInputRef.current?.focus();
  }, [fieldEpoch]);

  const applied = readChargeCost(useDebounced(chargeDraft));
  const chargeInvalid = applied.kind === 'invalid';
  const chargeValue = applied.kind === 'value' ? applied.value : null;
  // A refused entry pauses the requests: the key freezes at null, so the last
  // answer stays on screen while the field's own message says why.
  const requestKey = chargeInvalid ? null : `${machine}|${chargeValue ?? ''}|${attempt}`;
  const load = useCallback(
    () =>
      getMachineCalc(machine, chargeValue === null ? {} : { charge_cost: chargeValue }).then(
        (response) => response.data
      ),
    [machine, chargeValue]
  );
  const answer = useKeyedAnswer(requestKey, load);
  const { data, failed, errorMessage, busy, loading, paused } = viewOf(answer, requestKey, (ready) => ready.machine === machine);

  const retry = () => setAttempt((value) => value + 1);
  const resetAssumption = () => {
    setChargeDraft(null);
    setFieldEpoch((epoch) => epoch + 1);
  };

  const chargeIsSet = readChargeCost(chargeDraft).kind === 'value';
  const chargeIsDirty = chargeDraft !== null && chargeDraft.status !== 'empty';
  const defaultCost = data?.default_charge_cost_gp ?? null;
  const chargePlaceholder =
    defaultCost == null ? 'wiki default' : `${formatNumber(defaultCost)} (wiki default)`;
  const chargeKind = chargeValue !== null ? 'user-entered' : 'wiki-stated';

  const conversions = data?.conversions ?? [];
  const best = conversions.find((row) => row.profit_per_hour != null) || conversions[0] || null;
  const priceMetaFigure = conversions.find((row) => row.input?.kind != null)?.input || null;

  return (
    <Section
      title="Invention machines"
      caption="Plank maker, hide tanner and partial potion producer — every conversion a machine performs, priced live."
      className="calc-machine"
      action={
        data?.wiki?.url && (
          <WikiLink className="ds-btn ds-btn--sm" href={data.wiki.url} label="The machine on the RuneScape Wiki" />
        )
      }
    >
      <div className="calc-machine-form">
        <Field label="Machine">
          <Select value={machine} onChange={(event) => setMachine(event.target.value)} options={MACHINES} />
        </Field>

        {/* The one assumption the player can change, named for itself: the
            alchemiser's group above owns the generic "Assumptions" name. */}
        <Field
          id="machine-charge-cost"
          label="Charge cost (gp per charge)"
          meta={<Badge variant={chargeKind === 'user-entered' ? 'gold' : 'neutral'}>{chargeKind}</Badge>}
          action={
            chargeIsDirty && (
              <button type="button" className="ds-btn" onClick={resetAssumption}>
                Reset to wiki default
              </button>
            )
          }
        >
            <MoneyInput
              key={fieldEpoch}
              ref={chargeInputRef}
              id="machine-charge-cost"
              className={`ds-input calc-charge-input${chargeIsSet ? ' calc-charge-input--set' : ''}`}
              placeholder={chargePlaceholder}
              allowDecimals
              errorText={chargeInvalid && applied.reason === 'bounds' ? CHARGE_COST_LIMITS : null}
              onValueChange={(gp, status) => setChargeDraft({ gp, status })}
            />
        </Field>
      </div>

      <section className="calc-result" aria-label="Machine answer" aria-busy={busy || undefined}>
        {loading && <SkeletonStats label="Loading machine conversions" />}
        {failed && <ErrorState message={errorMessage} onRetry={retry} />}

        {data && (
          <>
            <div className="calc-stats" aria-live="polite">
              <Stat
                className="calc-stat-lead"
                label="Best profit per hour"
                value={<Money signed value={best?.profit_per_hour} />}
                hint={
                  best
                    ? `${best.input?.name ?? MISSING} → ${best.output?.name ?? MISSING} · live-computed`
                    : 'No priced conversion'
                }
              />
              <Stat label="Invention level" value={formatNumber(data.invention_level)} hint="wiki-stated" />
              <Stat label="Items per hour" value={formatNumber(data.items_per_hour)} hint="wiki-stated" />
            </div>
            {priceMetaFigure && <StaleNotice figure={priceMetaFigure} />}
            {paused && (
              <p className="calc-notice">
                <AlertIcon size={18} className="calc-notice-icon" />
                <span>
                  These figures use {formatNumber(data.charge_cost)} gp per charge, from the last answer the
                  page received.
                </span>
              </p>
            )}
          </>
        )}
      </section>

      {data && (
        <div className="calc-working">
          <h4 className="calc-subheading">Conversions</h4>
          <p className="calc-caption">
            Prices: {priceMetaFigure ? priceMeta(priceMetaFigure) : MISSING}
            {data.prices_known === false &&
              ' — a conversion with an unknown price shows no profit figures, never 0'}
          </p>
          <DataTable
            sortable={false}
            columns={MACHINE_COLUMNS}
            rows={conversions}
            rowKey={(row) => `${row.input?.name ?? MISSING}->${row.output?.name ?? MISSING}`}
            caption={`Every conversion the ${data.name} performs, best profit per hour first`}
            empty={<EmptyState title="No conversions" hint="This machine prices no conversions yet." />}
          />

          <div className="calc-notes">
            <div className="calc-notes-group">
              <h4 className="calc-subheading">Sources</h4>
              <p className="calc-note">
                Items per hour, machine charges and the charge-cost default are the wiki&rsquo;s figures for
                the {data.name}, read on {data.wiki?.accessed}.
              </p>
              {data.assumptions?.tax && <p className="calc-note">{data.assumptions.tax}</p>}
            </div>
          </div>
          {/* The route serves the limits; the static list is the fallback. */}
          <CalcNotes notCovered={data.not_covered ?? MACHINES_NOT_COVERED} />
        </div>
      )}
    </Section>
  );
}

// --- PvM drops --------------------------------------------------------------
//
// Value per kill from the harvested drop tables; per hour at the player's own
// kill rate. A line the route cannot price exactly is listed with its reason
// and never folded into the sum as 0; the wiki's own Drop Value rides along as
// the wiki-stated cross-check.

const DROPS_COLUMNS = [
  {
    key: 'item',
    label: 'Item',
    card: 'title',
    render: (row) => (
      <span className="calc-line-name calc-drop-item">
        <ItemIcon src={row.icon} name={row.item_name} className="item-icon" />
        <ItemName name={row.item_name} wikiUrl={row.wiki_url} />
      </span>
    )
  },
  { key: 'rarity', label: 'Rarity', render: (row) => row.rarity?.raw || MISSING },
  {
    key: 'quantity',
    label: 'Quantity',
    numeric: true,
    render: (row) => formatNumber(row.quantity?.expected)
  },
  {
    key: 'price',
    label: 'Price (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.price?.value} />
  },
  {
    key: 'price_kind',
    label: 'Price kind · age',
    card: 'line',
    render: (row) => (row.price?.kind ? `${row.price.kind} · ${ageOf(row.price)}` : MISSING)
  },
  {
    key: 'value',
    label: 'Value/kill (gp)',
    numeric: true,
    card: 'emphasis',
    render: (row) => <Money compact showUnit={false} value={row.expected_value} />
  },
  {
    key: 'wiki_value',
    label: 'Wiki-stated (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.wiki_stated_value} />
  },
  {
    key: 'status',
    label: 'Status',
    render: (row) => (row.included ? 'Priced' : `Excluded: ${row.excluded_reason}`)
  }
];

function DropsSection() {
  const [monsterText, setMonsterText] = useState('');
  const [killsText, setKillsText] = useState('');
  const [attempt, setAttempt] = useState(0);
  const monster = useDebounced(monsterText).trim();
  const kills = readCount(killsText, { decimals: true });
  const killsValue = kills.kind === 'value' ? kills.value : null;
  // No monster yet, or a kill rate the page would not send: nothing is asked,
  // and the last answer stays on screen.
  const requestKey =
    monster === '' || kills.kind === 'invalid'
      ? null
      : `drops|${monster}|${killsValue ?? ''}|${attempt}`;
  const load = useCallback(
    () =>
      getDropsCalc({
        monster,
        ...(killsValue === null ? {} : { kills_per_hour: killsValue })
      }).then((response) => response.data),
    [monster, killsValue]
  );
  const answer = useKeyedAnswer(requestKey, load);
  const { data, failed, errorMessage, busy, loading } = viewOf(
    answer,
    requestKey,
    (ready) => String(ready.monster?.page_name ?? '').toLowerCase() === monster.toLowerCase()
  );

  const retry = () => setAttempt((value) => value + 1);
  const perKill = data?.value_per_kill;
  const coverage = perKill?.coverage;
  const versions = data?.monster?.versions ?? [];
  const wikiStated = data?.wiki_stated_value_per_kill;
  const membersOnly = versions.some((version) => version.members_only);

  return (
    <Section
      title="PvM drop values"
      caption="A monster's harvested drop table priced at live prices — value per kill, and per hour at your own kill rate."
      action={
        data?.monster?.wiki_url && (
          <WikiLink className="ds-btn ds-btn--sm" href={data.monster.wiki_url} label="The monster on the RuneScape Wiki" />
        )
      }
    >
      <div className="calc-machine-form">
        <Field label="Monster name" hint="A monster page's name, like Chicken or Abyssal demon.">
          <TextInput
            value={monsterText}
            onChange={(event) => setMonsterText(event.target.value)}
            placeholder="Chicken"
          />
        </Field>
        <Field
          label="Kills per hour"
          meta={killsValue !== null ? <Badge variant="gold">user-entered</Badge> : undefined}
          error={
            kills.kind === 'invalid'
              ? 'Enter a number of kills per hour, like 120'
              : null
          }
        >
          <TextInput
            value={killsText}
            onChange={(event) => setKillsText(event.target.value)}
            inputMode="decimal"
            placeholder="Optional — your own rate"
          />
        </Field>
      </div>

      <section className="calc-result" aria-label="Drop answer" aria-busy={busy || undefined}>
        {!data && !failed && (
          <EmptyState
            icon={CoinsIcon}
            title="Name a monster to price its drops"
            hint="The drop table is the wiki's, priced live; a kill rate turns the per-kill value into a per-hour one."
          />
        )}
        {loading && <SkeletonStats label="Pricing the drop table" />}
        {failed && <ErrorState message={errorMessage} onRetry={retry} />}

        {data && (
          <>
            <h4 className="calc-result-title">
              {data.monster?.name ?? data.monster?.page_name}
              {membersOnly && <Badge variant="neutral">Members</Badge>}
            </h4>
            <div className="calc-stats" aria-live="polite">
              <Stat
                className="calc-stat-lead"
                label="Value per kill"
                value={<Money value={perKill?.value} />}
                hint={perKill ? `${perKill.kind} · ${ageOf(perKill)}` : undefined}
              />
              <Stat
                label="Value per hour"
                value={<Money value={data.value_per_hour?.value} />}
                hint={
                  data.value_per_hour?.value != null
                    ? `${formatNumber(data.value_per_hour.kills_per_hour)} kills an hour · ${data.value_per_hour.kind}`
                    : kills.kind === 'value'
                      ? undefined
                      : 'Enter your kills per hour'
                }
              />
              {wikiStated && (
                <Stat
                  label="Wiki-stated value per kill"
                  value={<Money value={wikiStated.value} />}
                  hint={`${wikiStated.kind} · ${formatNumber(wikiStated.coverage?.included)} of ${formatNumber(
                    wikiStated.coverage?.lines
                  )} lines`}
                />
              )}
            </div>
            {versions.length > 0 && (
              <p className="calc-caption">
                {versions
                  .map((version) =>
                    [
                      version.name || data.monster.page_name,
                      version.combat_level != null ? `combat level ${version.combat_level}` : null,
                      version.life_points != null ? `${formatNumber(version.life_points)} life points` : null,
                      version.slayer_level != null ? `Slayer ${version.slayer_level}` : null,
                      version.members_only ? 'members' : null
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  )
                  .join(' | ')}
              </p>
            )}
            {perKill && <StaleNotice figure={perKill} />}
          </>
        )}
      </section>

      {data && (
        <div className="calc-working">
          <h4 className="calc-subheading">Drop lines</h4>
          <DataTable
            sortable={false}
            columns={DROPS_COLUMNS}
            rows={data.drops ?? []}
            rowKey={(row) =>
              `${row.item_name}|${row.dropped_from ?? ''}|${row.rarity?.raw ?? ''}|${row.quantity?.low ?? ''}-${row.quantity?.high ?? ''}`
            }
            caption="Every drop line on the monster's page, priced where it can be"
            summary={
              coverage && (
                <span>
                  {formatNumber(coverage.included)} of {formatNumber(coverage.lines)} lines priced exactly
                  {coverage.excluded > 0
                    ? ` · ${formatNumber(coverage.excluded)} excluded with their reason`
                    : ''}
                </span>
              )
            }
            empty={<EmptyState title="No drop lines" hint="The store has no drop lines for this monster." />}
          />
          <CalcNotes assumptions={data.assumptions} notCovered={data.not_covered} />
        </div>
      )}
    </Section>
  );
}

// --- Skill XP ----------------------------------------------------------------
//
// What a level range costs, ranked by cost per XP: a profitable method's cost
// per XP is negative — it pays you to train. The wiki's own stated profit is
// the cross-check column.

const XP_SKILLS = [
  'Smithing',
  'Fletching',
  'Herblore',
  'Crafting',
  'Summoning',
  'Runecrafting',
  'Cooking',
  'Firemaking',
  'Divination',
  'Mining',
  'Woodcutting'
];

const XP_COLUMNS = [
  {
    key: 'name',
    label: 'Method',
    card: 'title',
    render: (row) => <ItemName name={row.name} wikiUrl={row.wiki_url} />
  },
  {
    key: 'xp_per_hour',
    label: 'XP/hour',
    numeric: true,
    render: (row) => formatNumber(row.xp_per_hour)
  },
  { key: 'xp_rate_kind', label: 'XP rate', card: 'line', render: (row) => row.xp_rate_kind || MISSING },
  {
    key: 'profit_per_hour',
    label: 'Profit/hour (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.profit_per_hour} />,
    className: (row) => trendClass(row.profit_per_hour)
  },
  {
    key: 'cost_per_xp',
    label: 'Cost per XP (gp)',
    numeric: true,
    card: 'emphasis',
    render: (row) => <Money signed compact showUnit={false} value={row.cost_per_xp} />,
    className: (row) => trendClass(row.cost_per_xp)
  },
  {
    key: 'hours_to_target',
    label: 'Hours to target',
    numeric: true,
    render: (row) => formatNumber(row.hours_to_target)
  },
  {
    key: 'total_cost',
    label: 'Total cost (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.estimated_total_cost} />
  },
  {
    key: 'wiki_stated',
    label: 'Wiki-stated profit (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.wiki_stated?.profit_per_hour} />
  }
];

function XpSection() {
  const [skill, setSkill] = useState('Smithing');
  const [fromText, setFromText] = useState('1');
  const [toText, setToText] = useState('99');
  const [attempt, setAttempt] = useState(0);
  const from = readCount(fromText);
  const to = readCount(toText);
  const levelsInvalid =
    from.kind === 'invalid' || to.kind === 'invalid' || (from.kind === 'value' && to.kind === 'value' && to.value < from.value);
  const fromValue = from.kind === 'value' ? from.value : null;
  const toValue = to.kind === 'value' ? to.value : null;
  const requestKey = levelsInvalid ? null : `xp|${skill}|${fromValue ?? ''}-${toValue ?? ''}|${attempt}`;
  const load = useCallback(
    () =>
      getXpCalc({
        skill,
        ...(fromValue === null ? {} : { from: fromValue }),
        ...(toValue === null ? {} : { to: toValue })
      }).then((response) => response.data),
    [skill, fromValue, toValue]
  );
  const answer = useKeyedAnswer(requestKey, load);
  const { data, failed, errorMessage, busy, loading } = viewOf(answer, requestKey, (ready) => ready.skill === skill);

  const retry = () => setAttempt((value) => value + 1);
  const methods = data?.methods ?? [];
  const best = methods.find((row) => row.cost_per_xp != null) || methods[0] || null;
  const priceFigure = data?.price_age_seconds !== undefined ? { age_seconds: data.price_age_seconds } : null;

  return (
    <Section
      title="Skill XP"
      caption="What a level range costs, ranked by cost per XP — a negative cost per XP pays you to train."
    >
      <div className="calc-machine-form">
        <Field label="Skill">
          <Select
            value={skill}
            onChange={(event) => setSkill(event.target.value)}
            options={XP_SKILLS.map((name) => ({ value: name, label: name }))}
          />
        </Field>
        <Fieldset label="Level range">
          <Field
            label="From level"
            error={from.kind === 'invalid' ? 'Enter a level as a number, like 1' : null}
          >
            <TextInput
              value={fromText}
              onChange={(event) => setFromText(event.target.value)}
              inputMode="numeric"
            />
          </Field>
          <Field
            label="To level"
            error={
              to.kind === 'invalid'
                ? 'Enter a level as a number, like 99'
                : from.kind === 'value' && to.kind === 'value' && to.value < from.value
                  ? 'The target level must be at least the start level'
                  : null
            }
          >
            <TextInput value={toText} onChange={(event) => setToText(event.target.value)} inputMode="numeric" />
          </Field>
        </Fieldset>
      </div>

      <section className="calc-result" aria-label="XP answer" aria-busy={busy || undefined}>
        {loading && <SkeletonStats label="Ranking the skill's methods" />}
        {failed && <ErrorState message={errorMessage} onRetry={retry} />}
        {data && (
          <div className="calc-stats" aria-live="polite">
            <Stat
              className="calc-stat-lead"
              label="XP needed"
              value={formatNumber(data.xp_needed)}
              hint={`Levels ${formatNumber(data.from)} → ${formatNumber(data.to)} · ${data.xp_curve?.kind ?? ''}`}
            />
            <Stat
              label="Cheapest cost per XP"
              value={<Money signed value={best?.cost_per_xp} />}
              hint={best ? `${best.name} · live-computed` : 'No rankable method'}
            />
          </div>
        )}
      </section>

      {data && (
        <div className="calc-working">
          <h4 className="calc-subheading">Methods</h4>
          <p className="calc-caption">
            Prices: {data.price_kind ?? MISSING}
            {data.price_age_seconds != null && ` · ${ageOf(priceFigure)}`}
          </p>
          {priceFigure && <StaleNotice figure={priceFigure} />}
          <DataTable
            sortable={false}
            columns={XP_COLUMNS}
            rows={methods}
            rowKey={(row) => row.id ?? row.name}
            caption={rankedCaption('The skill\u2019s methods', data.ranked_by, 'The skill\u2019s methods, cheapest cost per XP first')}
            empty={
              <EmptyState
                title="No rankable method"
                hint="The methods store has no method with prices and an XP rate for this skill yet."
              />
            }
          />
          {data.excluded?.length > 0 && (
            <div className="calc-notes">
              <div className="calc-notes-group">
                <h4 className="calc-subheading">Not rankable</h4>
                <ul className="calc-exclusions">
                  {data.excluded.map((entry) => (
                    <li key={entry.id ?? entry.name}>
                      {entry.name} — {entry.message}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          <CalcNotes notCovered={data.not_covered} />
        </div>
      )}
    </Section>
  );
}

// --- Disassembly -------------------------------------------------------------
//
// The cheapest item per Invention component, from the wiki's chances table and
// the harvested disassembly store. The level field is the one assumption: the
// route's base numbers are level 1, and a higher level applies the
// junk-reduction research tiers.

const DISASSEMBLY_COLUMNS = [
  {
    key: 'item',
    label: 'Item',
    card: 'title',
    render: (row) => (
      <span className="calc-line-name">
        {row.item?.name ?? MISSING}
        <CellNote>
          {[
            row.profile?.level != null ? `level ${row.profile.level}` : null,
            row.profile?.augmented ? 'augmented' : null,
            row.kind === 'special' ? 'special material' : null
          ]
            .filter(Boolean)
            .join(' · ')}
        </CellNote>
      </span>
    )
  },
  {
    key: 'chance',
    label: 'Chance',
    render: (row) =>
      row.special_chance
        ? `${row.special_chance.numerator ?? MISSING}/${row.special_chance.denominator ?? MISSING}`
        : row.raw_chance != null
          ? formatChance(row.raw_chance)
          : MISSING
  },
  { key: 'junk', label: 'Junk', numeric: true, render: (row) => formatNumber(row.junk) },
  { key: 'quantity', label: 'Qty', numeric: true, render: (row) => formatNumber(row.quantity) },
  {
    key: 'price',
    label: 'Price (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.price?.value} />
  },
  {
    key: 'expected',
    label: 'Materials/disassembly',
    numeric: true,
    render: (row) => formatNumber(row.expected_materials_per_disassembly)
  },
  {
    key: 'cost_per_material',
    label: 'Cost/material (gp)',
    numeric: true,
    card: 'emphasis',
    render: (row) => <Money compact showUnit={false} value={row.cost_per_material} />
  },
  {
    key: 'materials_per_hour',
    label: 'Materials/hour',
    numeric: true,
    render: (row) => formatNumber(row.materials_per_hour)
  }
];

function DisassemblySection() {
  const [componentText, setComponentText] = useState('');
  const [levelText, setLevelText] = useState('');
  const [attempt, setAttempt] = useState(0);
  const component = useDebounced(componentText).trim();
  const level = readCount(levelText);
  const requestKey =
    component === '' || level.kind === 'invalid'
      ? null
      : `disassembly|${component}|${level.kind === 'value' ? level.value : ''}|${attempt}`;
  const levelValue = level.kind === 'value' ? level.value : null;
  const load = useCallback(
    () =>
      getDisassemblyCalc({
        component,
        ...(levelValue === null ? {} : { invention_level: levelValue })
      }).then((response) => response.data),
    [component, levelValue]
  );
  const answer = useKeyedAnswer(requestKey, load);
  const { data, failed, errorMessage, busy, loading } = viewOf(
    answer,
    requestKey,
    (ready) => String(ready.component ?? '').toLowerCase() === component.toLowerCase()
  );

  const retry = () => setAttempt((value) => value + 1);
  const results = data?.results ?? [];
  const priceFigure = results.find((row) => row.price?.kind != null)?.price || null;

  return (
    <Section
      title="Disassembly"
      caption="The cheapest item per Invention component, from the wiki's chances table at live prices."
    >
      <div className="calc-machine-form">
        <Field label="Component" hint="A component's name, like Simple components or Elegant parts.">
          <TextInput
            value={componentText}
            onChange={(event) => setComponentText(event.target.value)}
            placeholder="Simple components"
          />
        </Field>
        <Field
          label="Invention level"
          meta={levelValue !== null ? <Badge variant="gold">user-entered</Badge> : undefined}
          error={level.kind === 'invalid' ? 'Enter your Invention level as a number, like 90' : null}
        >
          <TextInput
            value={levelText}
            onChange={(event) => setLevelText(event.target.value)}
            inputMode="numeric"
            placeholder="1 (no research)"
          />
        </Field>
      </div>

      <section className="calc-result" aria-label="Disassembly answer" aria-busy={busy || undefined}>
        {!data && !failed && (
          <EmptyState
            icon={CoinsIcon}
            title="Name a component to price it"
            hint="Every item that disassembles into the component is ranked by its cost per material."
          />
        )}
        {loading && <SkeletonStats label="Ranking items by cost per material" />}
        {failed && <ErrorState message={errorMessage} onRetry={retry} />}
        {data && (
          <div className="calc-stats" aria-live="polite">
            <Stat
              className="calc-stat-lead"
              label="Cheapest cost per material"
              value={
                <Money compact value={results.find((row) => row.cost_per_material != null)?.cost_per_material} />
              }
              hint={results.find((row) => row.cost_per_material != null)?.item?.name ?? 'No priced item'}
            />
            <Stat
              label="Invention level in use"
              value={formatNumber(data.invention_level)}
              hint={levelValue !== null ? 'user-entered' : 'the wiki calculator\u2019s base'}
            />
          </div>
        )}
      </section>

      {data && (
        <div className="calc-working">
          <h4 className="calc-subheading">Items</h4>
          <p className="calc-caption">
            Prices: {priceFigure ? priceMeta(priceFigure) : MISSING}
            {data.prices_known === false && ' — an unpriced item shows no cost figures, never 0'}
          </p>
          {priceFigure && <StaleNotice figure={priceFigure} />}
          <DataTable
            sortable={false}
            columns={DISASSEMBLY_COLUMNS}
            rows={results}
            rowKey={(row) => `${row.item?.id ?? row.item?.name}|${row.kind}|${row.profile?.name ?? ''}`}
            caption={rankedCaption(
              'Items giving the component',
              data.ranked_by,
              'Items giving the component, cheapest cost per material first'
            )}
            empty={
              <EmptyState title="No items" hint="No stored item disassembles into this component." />
            }
          />
          <CalcNotes notCovered={data.not_covered} />
        </div>
      )}
    </Section>
  );
}

// --- Farming -----------------------------------------------------------------
//
// One seed through the wiki's harvest-lives yield formulation, priced live.
// The route's boost toggles are the shared checkboxes; an unknown price names
// itself and the figures that need it read as unknown.

const FARMING_COMPOSTS = ['none', 'compost', 'supercompost', 'ultracompost'];
const FARMING_SEED_COUNTS = [1, 2, 4, 7, 10];
const FARMING_OUTFITS = [
  { value: 'none', label: 'None' },
  { value: 'crop', label: 'Crop farmer' },
  { value: 'master', label: 'Master farmer' }
];

function FarmingSection() {
  const [seedText, setSeedText] = useState('');
  const [levelText, setLevelText] = useState('');
  const [compost, setCompost] = useState('none');
  const [seedsPlanted, setSeedsPlanted] = useState('1');
  const [outfit, setOutfit] = useState('none');
  const [secateurs, setSecateurs] = useState(false);
  const [amulet, setAmulet] = useState(false);
  const [ring, setRing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seed = useDebounced(seedText).trim();
  const level = readCount(levelText);
  const levelValue = level.kind === 'value' ? level.value : null;
  const requestKey =
    seed === '' || level.kind === 'invalid'
      ? null
      : `farming|${seed}|${levelValue ?? ''}|${compost}|${seedsPlanted}|${outfit}|${secateurs}|${amulet}|${ring}|${attempt}`;
  const load = useCallback(
    () =>
      getFarmingCalc({
        seed,
        ...(levelValue === null ? {} : { level: levelValue }),
        compost,
        seeds_planted: Number(seedsPlanted),
        outfit,
        secateurs,
        amulet,
        ring_of_whispers: ring
      }).then((response) => response.data),
    [seed, levelValue, compost, seedsPlanted, outfit, secateurs, amulet, ring]
  );
  const answer = useKeyedAnswer(requestKey, load);
  const { data, failed, errorMessage, busy, loading } = viewOf(
    answer,
    requestKey,
    (ready) => String(ready.seed?.page_name ?? '').toLowerCase() === seed.toLowerCase()
  );

  const retry = () => setAttempt((value) => value + 1);
  const prices = data?.prices;

  return (
    <Section
      title="Farming"
      caption="One seed through the wiki's own yield formula at live prices — per patch-run and per hour."
      action={
        data?.wiki?.url && (
          <WikiLink className="ds-btn ds-btn--sm" href={data.wiki.url} label="Farming on the RuneScape Wiki" />
        )
      }
    >
      <div className="calc-machine-form">
        <Fieldset label="Seed">
          <Field label="Seed name" hint="A seed page's name, like Potato seed.">
            <TextInput
              value={seedText}
              onChange={(event) => setSeedText(event.target.value)}
              placeholder="Potato seed"
            />
          </Field>
        </Fieldset>

        <Fieldset label="Yield inputs">
          <Field
            label="Your Farming level"
            meta={levelValue !== null ? <Badge variant="gold">user-entered</Badge> : undefined}
            error={level.kind === 'invalid' ? 'Enter your level as a number, like 50' : null}
          >
            <TextInput
              value={levelText}
              onChange={(event) => setLevelText(event.target.value)}
              inputMode="numeric"
              placeholder="The seed's requirement"
            />
          </Field>
          <Field label="Compost">
            <Select
              value={compost}
              onChange={(event) => setCompost(event.target.value)}
              options={FARMING_COMPOSTS.map((name) => ({ value: name, label: ucfirst(name) }))}
            />
          </Field>
          <Field label="Seeds planted">
            <Select
              value={seedsPlanted}
              onChange={(event) => setSeedsPlanted(event.target.value)}
              options={FARMING_SEED_COUNTS.map((count) => ({ value: String(count), label: String(count) }))}
            />
          </Field>
          <Field label="Outfit">
            <Select value={outfit} onChange={(event) => setOutfit(event.target.value)} options={FARMING_OUTFITS} />
          </Field>
        </Fieldset>

        <Fieldset label="Boosts">
          <div className="calc-boost-row">
            <Checkbox label="Magic secateurs" checked={secateurs} onChange={(event) => setSecateurs(event.target.checked)} />
            <Checkbox label="Amulet of nature" checked={amulet} onChange={(event) => setAmulet(event.target.checked)} />
            <Checkbox label="Ring of whispers" checked={ring} onChange={(event) => setRing(event.target.checked)} />
          </div>
        </Fieldset>
      </div>

      <section className="calc-result" aria-label="Farming answer" aria-busy={busy || undefined}>
        {!data && !failed && (
          <EmptyState
            icon={CoinsIcon}
            title="Name a seed to price a patch"
            hint="The wiki's yield formula at live prices, for one patch — profit per run, and per hour at the crop's cycle length."
          />
        )}
        {loading && <SkeletonStats label="Working the patch's yield" />}
        {failed && <ErrorState message={errorMessage} onRetry={retry} />}
        {data && (
          <>
            <h4 className="calc-result-title">{data.seed?.seed_name}</h4>
            <p className="calc-caption">
              Level {formatNumber(data.inputs?.level)} ({data.inputs?.level_kind}) ·{' '}
              {formatNumber(data.seed?.seed_amount)} seeds planted ·{' '}
              {formatNumber(data.seed?.growth_cycles)} growth cycles
            </p>
            <div className="calc-stats" aria-live="polite">
              <Stat
                className="calc-stat-lead"
                label="Profit per run"
                value={<Money signed value={data.profit_per_run?.value} />}
                hint={
                  data.profit_per_run?.value != null
                    ? `${data.profit_per_run.kind} · ${ageOf(data.profit_per_run)}`
                    : 'An input has no price'
                }
              />
              <Stat
                label="Profit per hour"
                value={<Money signed value={data.profit_per_hour?.value} />}
                hint={
                  data.profit_per_hour?.value != null
                    ? `${data.profit_per_hour.kind} · ${formatNumber(data.profit_per_hour.runs_per_hour)} runs an hour`
                    : undefined
                }
              />
              <Stat
                label="Expected yield"
                value={formatNumber(data.yield?.expected)}
                hint={data.yield?.kind}
              />
            </div>
            {data.prices_known === false && prices?.unknown?.length > 0 && (
              <p className="calc-notice">
                <AlertIcon size={18} className="calc-notice-icon" />
                <span>No price for {prices.unknown.join(', ')} — the figures that need it read as unknown.</span>
              </p>
            )}
            {data.wiki_stated_yield && (
              <p className="calc-caption">
                Wiki-stated yield per harvest: {String(data.wiki_stated_yield.raw)} (wiki-stated)
              </p>
            )}
            {data.profit_per_run?.value != null && <StaleNotice figure={data.profit_per_run} />}
          </>
        )}
      </section>

      {data && prices && (
        <div className="calc-working">
          <h4 className="calc-subheading">Priced inputs</h4>
          <dl className="calc-constants-list">
            {[
              { name: 'Seed price', figure: prices.seed },
              { name: 'Crop price', figure: prices.crop },
              ...(prices.protections ?? []).map((protection) => ({
                name: `${protection.name} × ${formatNumber(protection.amount)}`,
                figure: protection
              }))
            ].map((entry) => (
              <div key={entry.name}>
                <dt>{entry.name}</dt>
                <dd>
                  <Money value={entry.figure?.price} />
                  <CellNote>
                    {entry.figure?.kind ? `${entry.figure.kind} · ${ageOf(entry.figure)}` : null}
                  </CellNote>
                </dd>
              </div>
            ))}
            <div>
              <dt>Seed cost</dt>
              <dd>
                <Money value={data.costs?.seed} />
              </dd>
            </div>
            <div>
              <dt>Protection cost</dt>
              <dd>
                <Money value={data.costs?.protection} />
              </dd>
            </div>
          </dl>
          <CalcNotes assumptions={data.assumptions} notCovered={data.not_covered} />
        </div>
      )}
    </Section>
  );
}

// --- Archaeology -------------------------------------------------------------
//
// The wiki's own collection-cost table over the harvested store, ranked by
// profit per XP. The collection filter is optional: without it every stored
// collection is ranked.

const ARCHAEOLOGY_COLUMNS = [
  {
    key: 'collection',
    label: 'Collection',
    card: 'title',
    render: (row) => (
      <span className="calc-line-name">
        <ItemName name={row.collection?.name} wikiUrl={row.collection?.wiki_url} />
        <CellNote>{row.collection?.collector && `Collector: ${row.collection.collector}`}</CellNote>
        <CellNote>{row.xp_note}</CellNote>
      </span>
    )
  },
  { key: 'level', label: 'Level', numeric: true, render: (row) => formatNumber(row.collection?.level) },
  {
    key: 'materials_cost',
    label: 'Materials (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.materials_cost?.value} />
  },
  {
    key: 'total_chronotes',
    label: 'Chronotes (wiki-stated)',
    numeric: true,
    card: 'line',
    render: (row) => formatNumber(row.total_chronotes?.value)
  },
  {
    key: 'chronotes_value',
    label: 'Chronotes value (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.chronotes_value?.value} />
  },
  {
    key: 'profit',
    label: 'Profit (gp)',
    numeric: true,
    card: 'emphasis',
    render: (row) => <Money signed compact showUnit={false} value={row.profit?.value} />,
    className: (row) => trendClass(row.profit?.value)
  },
  { key: 'xp', label: 'XP w/ outfit', numeric: true, render: (row) => formatNumber(row.xp_with_outfit?.value) },
  {
    key: 'cost_per_xp',
    label: 'Cost/XP (gp)',
    numeric: true,
    render: (row) => <Money compact showUnit={false} value={row.cost_per_xp?.value} />
  },
  {
    key: 'profit_per_xp',
    label: 'Profit/XP (gp)',
    numeric: true,
    render: (row) => <Money signed compact showUnit={false} value={row.profit_per_xp?.value} />,
    className: (row) => trendClass(row.profit_per_xp?.value)
  }
];

function ArchaeologySection() {
  const [collectionText, setCollectionText] = useState('');
  const [attempt, setAttempt] = useState(0);
  const collection = useDebounced(collectionText).trim();
  const requestKey = `archaeology|${collection}|${attempt}`;
  const load = useCallback(
    () =>
      getArchaeologyCalc(collection === '' ? {} : { collection }).then((response) => response.data),
    [collection]
  );
  const answer = useKeyedAnswer(requestKey, load);
  const { data, failed, errorMessage, busy, loading } = viewOf(answer, requestKey, () => true);

  const retry = () => setAttempt((value) => value + 1);
  const collections = data?.collections ?? [];
  const best = collections.find((row) => row.profit_per_xp?.value != null) || collections[0] || null;
  const emptyStore = data != null && collections.length === 0;

  return (
    <Section
      title="Archaeology"
      caption="The wiki's collection-cost table at live prices — what a complete hand-in costs and returns."
      action={
        data?.wiki?.url && (
          <WikiLink className="ds-btn ds-btn--sm" href={data.wiki.url} label="Chronotes on the RuneScape Wiki" />
        )
      }
    >
      <div className="calc-machine-form">
        <Field label="Collection" hint="Optional — one collection's name, like Zarosian IV.">
          <TextInput
            value={collectionText}
            onChange={(event) => setCollectionText(event.target.value)}
            placeholder="Every collection"
          />
        </Field>
      </div>

      <section className="calc-result" aria-label="Archaeology answer" aria-busy={busy || undefined}>
        {loading && <SkeletonStats label="Pricing the collections" />}
        {failed && <ErrorState message={errorMessage} onRetry={retry} />}
        {data && !emptyStore && (
          <div className="calc-stats" aria-live="polite">
            <Stat
              className="calc-stat-lead"
              label="Best profit per XP"
              value={<Money signed compact value={best?.profit_per_xp?.value} />}
              hint={
                best
                  ? `${best.collection?.name} · ${best.profit_per_xp?.kind ?? ''}${
                      best.profit_per_xp?.age_seconds != null ? ` · ${ageOf(best.profit_per_xp)}` : ''
                    }`
                  : undefined
              }
            />
            <Stat
              label="Collections ranked"
              value={formatNumber(data.count)}
              hint={data.prices_known === false ? 'Some prices unknown' : 'Every price known'}
            />
          </div>
        )}
        {emptyStore && (
          <EmptyState title="No collections stored" hint={data.note ?? 'Run the archaeology harvest first.'} />
        )}
        {data && data.prices_known === false && !emptyStore && (
          <p className="calc-notice">
            <AlertIcon size={18} className="calc-notice-icon" />
            <span>Some materials have no price — the figures that need them read as unknown.</span>
          </p>
        )}
      </section>

      {data && !emptyStore && (
        <div className="calc-working">
          <h4 className="calc-subheading">Collections</h4>
          <DataTable
            sortable={false}
            columns={ARCHAEOLOGY_COLUMNS}
            rows={collections}
            rowKey={(row) => row.collection?.page_name ?? row.collection?.name}
            caption={rankedCaption('Collections', data.ranked_by, 'Archaeology collections')}
            empty={
              <EmptyState
                title="No collections match"
                hint="No stored collection carries this name — clear the filter to see every collection."
              />
            }
          />
          <CalcNotes assumptions={data.assumptions} notCovered={data.not_covered} />
        </div>
      )}
    </Section>
  );
}

function Calculators() {
  const chargeInputRef = useRef(null);

  const [selected, setSelected] = useState(null);

  // --- Smithing money-maker ------------------------------------------------
  // The metal is one of the Select's nine, never empty: bronze on mount,
  // another metal on a switch, so a request is always in flight or answered.
  const [smithingMetal, setSmithingMetal] = useState('bronze');
  // Retry asks again for the same metal: a new attempt is a new request.
  const [smithingAttempt, setSmithingAttempt] = useState(0);
  // The last answer the page received, keyed by the request it answers: a key
  // that no longer matches the metal and attempt asked for now means a new
  // answer is on its way.
  const [smithingAnswer, setSmithingAnswer] = useState(SMITHING_IDLE_ANSWER);
  const smithingRequestKey = `${smithingMetal}|${smithingAttempt}`;

  // The charge-cost assumption: `null` is the wiki's default; a MoneyInput
  // report is what the player typed (an emptied field falls back to the
  // default too).
  const [chargeDraft, setChargeDraft] = useState(null);
  const [appliedDraft, setAppliedDraft] = useState(null);
  // Reset remounts the field (its text is the control's own), so this epoch
  // is the remount's key — and the signal to put focus back on the fresh one.
  const [fieldEpoch, setFieldEpoch] = useState(0);
  // Retry asks again for the same item and assumption: a new attempt is a new
  // request.
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState(IDLE_ANSWER);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedDraft(chargeDraft), CHARGE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [chargeDraft]);

  useEffect(() => {
    if (fieldEpoch > 0) chargeInputRef.current?.focus();
  }, [fieldEpoch]);

  // The calculation for the chosen item, keyed by what it depends on. An
  // entry that is not a number is answered at the field, never sent.
  const applied = readChargeCost(appliedDraft);
  const chargeInvalid = applied.kind === 'invalid';
  const chargeValue = applied.kind === 'value' ? applied.value : null;
  const requestKey =
    selected && !chargeInvalid ? `${selected.id}|${chargeValue ?? ''}|${attempt}` : null;

  useEffect(() => {
    if (!selected || chargeInvalid) return undefined;
    let cancelled = false;
    const params = { itemId: selected.id };
    if (chargeValue !== null) params.charge_cost = chargeValue;
    getAlchemiserCalc(params).then(
      (response) => {
        if (cancelled) return;
        const data = response.data;
        setAnswer({
          key: requestKey,
          status: 'ready',
          result: data,
          error: null,
          defaultCost: data.charges.cost_default,
          constants: data
        });
      },
      (err) => {
        if (cancelled) return;
        setAnswer((prev) => ({
          key: requestKey,
          status: 'error',
          // A failed recalculation leaves the last answer on screen, under the
          // error, so the player keeps their place; another item's failure
          // has no answer to keep.
          result: prev.result && prev.result.item.id === selected.id ? prev.result : null,
          error: {
            message: getApiErrorMessage(err, 'Unable to calculate alchemiser profit.'),
            status: err?.response?.status
          },
          defaultCost: prev.defaultCost,
          constants: prev.constants
        }));
      }
    );
    return () => {
      cancelled = true;
    };
  }, [requestKey, selected, chargeInvalid, chargeValue]);

  // Smithing: fetch ranked rows for the chosen metal. The answer is stored with
  // the request it answers; what is on screen is derived from that below.
  useEffect(() => {
    let cancelled = false;
    getSmithingCalc({ metal: smithingMetal }).then(
      (response) => {
        if (cancelled) return;
        setSmithingAnswer({ key: smithingRequestKey, status: 'ready', data: response.data, error: null });
      },
      (err) => {
        if (cancelled) return;
        setSmithingAnswer({
          key: smithingRequestKey,
          status: 'error',
          data: null,
          error: getApiErrorMessage(err, 'Unable to load smithing profit.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [smithingRequestKey, smithingMetal]);

  // What the Smithing screen shows, derived from the answer on hand and the
  // request made now: a switch or a retry shows the skeleton until its own
  // answer lands.
  const smithingSettled = smithingAnswer.key === smithingRequestKey;
  const smithingLoading = !smithingSettled;
  const smithingData = smithingSettled ? smithingAnswer.data : null;
  const smithingError = smithingSettled ? smithingAnswer.error : null;
  // Every row is priced from the one catalogue snapshot, so the rows share a
  // profit kind; it is read from them, never assumed.
  const smithingProfitKind = smithingData?.rows?.find((row) => row.profit_kind)?.profit_kind;
  // The snapshot the rows are priced from can be old: past the vision's 48
  // hours the section says so, as the alchemiser does, instead of naming an
  // age and letting the player work out that it is stale.
  const smithingStale =
    smithingData &&
    Number.isFinite(smithingData.age_seconds) &&
    smithingData.age_seconds >= STALE_AFTER_SECONDS;
  // The wiki page travels in the answer; the head's action carries it once
  // the answer has named it, like the alchemiser's.
  const smithingWikiUrl = smithingData?.wiki?.url || null;

  const retrySmithing = () => setSmithingAttempt((value) => value + 1);

  // What is on screen, derived from the answer on hand and the request the
  // form asks for now.
  const result = selected && answer.result && answer.result.item.id === selected.id ? answer.result : null;
  const settled = answer.key === requestKey;
  const failed = settled && answer.status === 'error';
  // A request is out (the effect above sends it) and its answer has not landed.
  const inFlight = Boolean(selected) && !chargeInvalid && !settled;
  const busy = inFlight && Boolean(result);
  const loading = Boolean(selected) && inFlight && !result;
  const paused = Boolean(selected) && chargeInvalid;
  // An answer kept under a refused entry or a failure names the charge cost it
  // was computed with, since that is no longer what the field holds.
  const kept = (paused || failed) && Boolean(result);

  const retry = () => setAttempt((value) => value + 1);

  const chooseItem = (item) => setSelected(item);

  const resetAssumption = () => {
    setChargeDraft(null);
    setAppliedDraft(null);
    setFieldEpoch((epoch) => epoch + 1);
  };

  // The field's own marks follow what is in it now. A valid figure of the
  // player's wears the gold edge of a chosen row; a wrong one carries only the
  // control's error. The reset action is offered while the field holds
  // something of the player's, not once it is back on the wiki's figure.
  const chargeIsSet = readChargeCost(chargeDraft).kind === 'value';
  const chargeIsDirty = chargeDraft !== null && chargeDraft.status !== 'empty';
  // The wiki's figure is shown as ghost text, where a typed one goes, so the
  // assumed and the typed are told apart by the box itself. The first answer
  // names it; until then the field can only say whose figure it will be.
  const defaultCost = answer.defaultCost;
  const chargePlaceholder =
    defaultCost == null ? 'wiki default' : `${formatNumber(defaultCost)} (wiki default)`;
  const chargeKind = chargeValue !== null ? 'user-entered' : 'wiki-stated';

  let chargeHint;
  if (chargeValue !== null) {
    chargeHint = <>Using your assumption of {formatNumber(chargeValue)} gp per charge.</>;
  } else if (defaultCost != null) {
    chargeHint = <>Using the wiki-stated estimate of {formatNumber(defaultCost)} gp per charge.</>;
  } else {
    chargeHint = <>The wiki&rsquo;s estimate is used until you enter your own.</>;
  }

  const constants = answer.constants;
  const itemError = failed && answer.error.status >= 400 && answer.error.status < 500;
  // The backend's warning ends without a full stop; the sentence after it
  // needs one.
  const machineWarning = result ? formatGpIn(result.warnings.join(' ')).replace(/([^.])$/, '$1.') : '';
  const stale =
    result &&
    [result.ge_price, result.nature_rune, result.fire_rune].some(
      (figure) => Number.isFinite(figure?.age_seconds) && figure.age_seconds >= STALE_AFTER_SECONDS
    );
  const wikiUrl = result?.wiki.url || null;

  return (
    <div className="calculators-page">
      <PageHeader
        title="Calculators"
        subtitle={
          <>
            What an item nets through an Invention machine, what a kill, a seed or a collection is
            worth, and what a level costs — at live Grand Exchange prices. Money-making methods live
            in <Link to="/methods">Methods</Link>.
          </>
        }
        attribution
      />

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
            <Fieldset label="Item">
              <ItemPicker
                onPick={chooseItem}
                selectedId={selected ? selected.id : null}
                label="Search items"
                columns={PICKER_COLUMNS}
              />
            </Fieldset>

            <Fieldset label="Assumptions">
              {/* The one assumption the player can change: the shared field
                  with the shared money control, which reports its own error.
                  While an entry is wrong the control's message takes the
                  hint's line and the hint, which would name a figure that is
                  not in use, is not rendered. The chip at the end of the
                  label names the kind of the figure in use. */}
              <Field
                id="charge-cost"
                label="Machine charge cost (gp per charge)"
                meta={
                  <Badge variant={chargeKind === 'user-entered' ? 'gold' : 'neutral'}>{chargeKind}</Badge>
                }
                hint={
                  chargeInvalid ? null : (
                    <>
                      {chargeHint}
                      {result && (
                        <>
                          {' '}
                          The wiki&rsquo;s own figure is about{' '}
                          <Money value={result.charges.wiki_stated_cost_per_item} /> per item in
                          charges.
                        </>
                      )}
                    </>
                  )
                }
                action={
                  chargeIsDirty && (
                    <button type="button" className="ds-btn" onClick={resetAssumption}>
                      Reset to wiki default
                    </button>
                  )
                }
              >
                <MoneyInput
                  key={fieldEpoch}
                  ref={chargeInputRef}
                  id="charge-cost"
                  className={`ds-input calc-charge-input${chargeIsSet ? ' calc-charge-input--set' : ''}`}
                  placeholder={chargePlaceholder}
                  allowDecimals
                  errorText={chargeInvalid && applied.reason === 'bounds' ? CHARGE_COST_LIMITS : null}
                  onValueChange={(gp, status) => setChargeDraft({ gp, status })}
                />
              </Field>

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

          {/* The result strip. Empty, it teaches the next action; while the
              first answer is calculated a strip of stat-shaped skeletons holds
              its place; an answer stays on screen while it is recomputed. */}
          <section className="calc-result" aria-label="Result" aria-busy={busy || undefined}>
            {!selected && (
              <EmptyState
                icon={CoinsIcon}
                title="Pick an item to alchemise"
                hint="Search for an item, then choose it. Its profit per hour and per item appear here, with every figure's kind and age."
              />
            )}

            {result && (
              <h4 className="calc-result-title">
                <ItemIcon src={result.item.icon} name={result.item.name} className="item-icon" />
                <ItemName name={result.item.name} wikiUrl={result.item.wiki_url} />
              </h4>
            )}

            {failed && (
              <ErrorState message={answer.error.message} onRetry={retry}>
                {itemError && <p className="calc-hint">Or pick a different item.</p>}
              </ErrorState>
            )}

            {result && !result.machine_usable && (
              <p className="calc-warning" role="alert">
                <Badge variant="warning">Cannot process</Badge>
                <span>
                  {machineWarning} The figures below show what it would pay if it accepted the item.
                </span>
              </p>
            )}

            {result ? (
              <div className="calc-stats" aria-live="polite">
                <Stat
                  className="calc-stat-lead"
                  label="Profit per hour"
                  value={<Money signed value={result.profit_per_hour} />}
                  hint={`${result.profit_kind} · ${formatNumber(result.charges.items_per_hour)} items an hour`}
                />
                <Stat
                  label="Profit per item"
                  value={<Money signed value={result.profit_per_item} />}
                  hint={result.profit_kind}
                />
              </div>
            ) : (
              loading && <SkeletonStats label="Calculating alchemiser profit" />
            )}

            {paused && !result && (
              <p className="calc-notice">
                <AlertIcon size={18} className="calc-notice-icon" />
                <span>Enter a valid charge cost under Assumptions to see this item&rsquo;s result.</span>
              </p>
            )}

            {result && (stale || kept) && (
              <div className="calc-answer-notes">
                {stale && (
                  <p className="calc-notice">
                    Prices are stale: the item catalogue was last fetched {ageOf(result.ge_price)}.
                  </p>
                )}
                {kept && (
                  <p className="calc-notice">
                    <AlertIcon size={18} className="calc-notice-icon" />
                    <span>
                      These figures use {formatNumber(result.assumptions.charge_cost_gp)} gp per charge,
                      from the last answer the page received.
                    </span>
                  </p>
                )}
              </div>
            )}
          </section>
        </div>

        {/* The per-item working: the shared table, each line with its kind
            and age. It appears with the item's first answer. */}
        {selected && (loading || result) && (
          <div className="calc-working">
            <h4 className="calc-subheading">How it is worked out</h4>
            <p className="calc-caption">
              Each line is per item, in gp: what High Alch brings in, less what the item, its runes and
              the machine&rsquo;s charges cost.
            </p>
            <DataTable
              sortable={false}
              columns={WORKING_COLUMNS}
              rows={workingRows(result)}
              rowKey={(row) => row.key}
              caption="How the alchemiser's profit is worked out"
              loading={loading}
              loadingLabel="Calculating alchemiser profit"
            />
          </div>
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
                <p className="calc-note">
                  Prices are Grand Exchange guide prices (daily); the age on each line is the item
                  catalogue&rsquo;s last fetch.
                </p>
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

      {/* The other machines, beside the alchemiser. */}
      <MachinesSection />

      <Section
        title="Smithing"
        className="calc-smithing"
        action={
          smithingWikiUrl && (
            <WikiLink
              className="ds-btn ds-btn--sm"
              href={smithingWikiUrl}
              label="The Smithing profit calculator on the RuneScape Wiki"
            />
          )
        }
      >
        <div className="calc-machine-form">
          <Field label="Metal">
            <Select
              value={smithingMetal}
              onChange={(event) => setSmithingMetal(event.target.value)}
              options={SMITHING_METALS.map((metal) => ({
                value: metal,
                label: ucfirst(metal)
              }))}
            />
          </Field>
        </div>

        {smithingLoading && <SkeletonStats label="Loading smithing profit" />}

        {smithingError && <ErrorState message={smithingError} onRetry={retrySmithing} />}

        {smithingData && (
          <>
            <h4 className="calc-result-title">
              {/* The bar price is priced like every other figure on the page:
                  the catalogue's 0 for an item with no price is an unknown
                  price, and so is a bar the catalogue does not carry — both
                  are Money's em dash in the muted ink, never 0. */}
              {smithingData.bar_name} &middot; <Money value={priced(smithingData.bar_price)} />
            </h4>
            <p className="calc-caption">
              Prices: {priceMeta(smithingData)}
              {smithingProfitKind && ` · profit figures: ${smithingProfitKind}`}
            </p>
            {smithingStale && (
              <p className="calc-notice">
                Prices are stale: the item catalogue was last fetched {ageOf(smithingData)}.
              </p>
            )}

            {/* The shared table mounts with its answer — the skeleton above
                is the section's loading state, so the table takes no loading
                props — and its caption names the order the answer says its
                rows are ranked by. */}
            <DataTable
              sortable={false}
              columns={SMITHING_COLUMNS}
              rows={smithingData.rows}
              rowKey={(row) => row.name}
              caption={smithingTableCaption(smithingData)}
              empty={<EmptyState title="No rows" hint="This metal has no smithing rows." />}
            />

            {/* The same answer's second view: the ore → bar smelting step, so
                the player sees buying bars and smelting them from ore side by
                side. A row's profit is the bar's price less its ore cost; the
                route states the furnace's failure-free assumption beside the
                table. */}
            {smithingData.from_scratch && (
              <>
                <h4 className="calc-result-title">From scratch: smelt the bars yourself</h4>
                <DataTable
                  sortable={false}
                  columns={SMITHING_FROM_SCRATCH_COLUMNS}
                  rows={smithingData.from_scratch.rows}
                  rowKey={(row) => row.method_id}
                  caption={smeltingTableCaption(smithingData.from_scratch)}
                  empty={
                    <EmptyState
                      title="No smelting recipes yet"
                      hint="Harvest the wiki's recipes to price the ore → bar step."
                    />
                  }
                />
                {(smithingData.from_scratch.assumptions || []).length > 0 && (
                  <p className="calc-caption">{smithingData.from_scratch.assumptions.join(' ')}</p>
                )}
              </>
            )}

            <div className="calc-notes">
              <h4 className="calc-subheading">What the Smithing calculator does not cover</h4>
              <ul className="calc-exclusions">
                {(smithingData.not_covered || []).map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            </div>
          </>
        )}
      </Section>

      {/* The route-only calculators, each over its own route: drops, the XP
          plans, disassembly, farming and the archaeology tables. */}
      <DropsSection />
      <XpSection />
      <DisassemblySection />
      <FarmingSection />
      <ArchaeologySection />
    </div>
  );
}

export default Calculators;
