import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAlchemiserCalc, getSmithingCalc, getApiErrorMessage } from '../api';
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
import { Field, Fieldset, Select } from '../components/FormControls';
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
            What an item nets through an Invention machine, at live Grand Exchange prices.
            Money-making methods live in <Link to="/methods">Methods</Link>.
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
    </div>
  );
}

export default Calculators;
