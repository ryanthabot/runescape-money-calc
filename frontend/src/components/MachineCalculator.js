import { useEffect, useRef, useState } from 'react';
import { getApiErrorMessage } from '../api';
import { formatNumber, MISSING } from '../money';
import { trendClass } from '../trendClass';
import formatTimeAgo from '../timeAgo';
import DataTable from './DataTable';
import EmptyState from './EmptyState';
import ErrorState from './ErrorState';
import ItemPicker from './ItemPicker';
import ItemIcon from './ItemIcon';
import ItemName from './ItemName';
import MoneyInput from './MoneyInput';
import SkeletonStats from './SkeletonStats';
import Stat from './Stat';
import Badge from './Badge';
import { Field, Fieldset } from './FormControls';
import { AlertIcon } from './icons';
import Money from './Money';
import { priceKind } from '../priceKind';

// The machine-calculator scaffold: the picker, the assumption field, the
// result strip and the per-item working that every machine calculator of
// Goal 7 (alchemiser, plank maker, hide tanner, partial potion producer)
// composes, so the next machine writes only its specifics — the request, the
// assumption's semantics, the constants block and its own ledger lines.
//
// The same rule as the machines' backends: one item picked from the catalogue,
// one money assumption typed into the shared MoneyInput and applied after a
// short pause, one keyed answer that can fail and be retried while the last
// answer stays on screen. Every figure carries its kind and, when it is a
// price, its age; a figure the page does not have is an em dash, never 0.
//
// The prices are the real-time basis's (issue #1514): a figure's `kind` is
// the seam's own word — instant-buy, instant-sell, guide (the shown
// fallback), unknown — worded here through the shared priceKind, so a line
// reads "Instant buy · 3 min ago" or "Guide price (daily) · 1 hr ago".

// A price older than this is stale (the vision's 48 hours).
export const STALE_AFTER_SECONDS = 48 * 60 * 60;

// The age of a price in the app's shared wording ("5 min ago"); a snapshot
// under a minute old reads "just now".
export function ageOf(figure) {
  const seconds = figure?.age_seconds;
  if (!Number.isFinite(seconds)) {
    return figure?.fetched_at ? formatTimeAgo(figure.fetched_at) || 'age unknown' : 'age unknown';
  }
  if (seconds < 60) return 'just now';
  return formatTimeAgo(Date.now() - seconds * 1000) || 'age unknown';
}

// A priced figure's kind and age in one breath, its kind in the shared words
// (an instant-buy, an instant-sell or the guide price it was priced on); a
// figure with no kind has neither to state.
export function priceMeta(figure) {
  if (!figure || !figure.kind) return '';
  return `${priceKind(figure.kind)} · ${ageOf(figure)}`;
}

// The oldest of a result's priced figures — the one a stale notice names, the
// price-age doctrine's total rule as the page shows it — or null when none
// carries an age.
export function stalestFigure(figures) {
  let stalest = null;
  for (const figure of figures || []) {
    if (!figure || !Number.isFinite(figure.age_seconds)) continue;
    if (!stalest || figure.age_seconds > stalest.age_seconds) stalest = figure;
  }
  return stalest;
}

export function isStaleFigure(figure) {
  return Number.isFinite(figure?.age_seconds) && figure.age_seconds >= STALE_AFTER_SECONDS;
}

// The backend writes plain numbers ("500000 gp"); the app writes thousands
// separators everywhere, so a warning is shown the same way.
export function formatGpIn(text) {
  return String(text).replace(/\d+(?= gp\b)/g, (digits) => Number(digits).toLocaleString('en-US'));
}

// The backend writes an item with no price as 0. A Grand Exchange price is
// never really zero, so that zero is an unknown price and is shown as one.
export const priced = (value) => (typeof value === 'number' && value > 0 ? value : null);

// The two figures every machine turns on, beside the item's name: bare
// compact Money under unit-carrying headers; the catalogue's 0 is an unknown
// price and sorts last.
export const MACHINE_PICKER_COLUMNS = [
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

// The item picker every machine opens with: the shared picker over the
// catalogue, carrying the machine family's two price columns.
export function MachineItemPicker({ onPick, selectedId, searchLabel = 'Search items' }) {
  return (
    <Fieldset label="Item">
      <ItemPicker
        onPick={onPick}
        selectedId={selectedId}
        label={searchLabel}
        columns={MACHINE_PICKER_COLUMNS}
      />
    </Fieldset>
  );
}

// Typing an assumption applies after a short pause, like the search box.
const ASSUMPTION_DEBOUNCE_MS = 300;

// The last answer the scaffold received: `key` is the request it answered, so
// a key that no longer matches the form means a new answer is on its way while
// this one stays on screen. `defaultCost` and `constants` are the machine's
// own wiki figures, the same for every item, so they survive a failed answer.
const IDLE_ANSWER = { key: null, status: 'idle', result: null, error: null, defaultCost: null, constants: null };

// The machine's state plumbing, shared so no machine copies it: what the
// player typed is held as a draft, applied after the debounce, read through
// the machine's own assumption semantics (`readAssumption`: a MoneyInput
// report is the wiki's default, the player's own, or invalid and never sent),
// and sent with the picked item's id as one request keyed by all of it. A
// failed answer keeps the last answer for the same item on screen under the
// error and keeps the wiki's default and constants; Retry asks again for the
// same request. The machine supplies the request itself, which answer fields
// hold the wiki's default and its constants, and the fallback error message.
// `onResult` hears each answer that lands (the page header takes the answer's
// price basis from it).
export function useMachineCalc({
  selected,
  request,
  readAssumption,
  assumptionParam = 'charge_cost',
  defaultCostOf = () => null,
  constantsOf = (data) => data,
  errorMessage,
  onResult = null,
}) {
  const inputRef = useRef(null);

  // `null` is the wiki's default; a MoneyInput report is what the player
  // typed (an emptied field falls back to the default too).
  const [report, setReport] = useState(null);
  const [appliedReport, setAppliedReport] = useState(null);
  // Reset remounts the field (its text is the control's own), so this epoch
  // is the remount's key — and the signal to put focus back on the fresh one.
  const [epoch, setEpoch] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState(IDLE_ANSWER);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedReport(report), ASSUMPTION_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [report]);

  useEffect(() => {
    if (epoch > 0) inputRef.current?.focus();
  }, [epoch]);

  // The machine's callables arrive from a render body (often as inline
  // arrows), so they reach the request effect through a ref, kept current by
  // an effect that runs before it on every commit: the request effect's
  // dependencies stay the request's own primitives and never re-run because a
  // closure was rebuilt.
  const machineFns = useRef(null);
  useEffect(() => {
    machineFns.current = { request, assumptionParam, defaultCostOf, constantsOf, errorMessage, onResult };
  });

  const applied = readAssumption(appliedReport);
  const invalid = applied.kind === 'invalid';
  const value = applied.kind === 'value' ? applied.value : null;

  // The calculation for the chosen item, keyed by what it depends on. An
  // entry that is not a number is answered at the field, never sent.
  const requestKey = selected && !invalid ? `${selected.id}|${value ?? ''}|${attempt}` : null;

  useEffect(() => {
    if (!selected || invalid) return undefined;
    let cancelled = false;
    const params = { itemId: selected.id };
    if (value !== null) params[machineFns.current.assumptionParam] = value;
    machineFns.current.request(params).then(
      (response) => {
        if (cancelled) return;
        const data = response.data;
        setAnswer({
          key: requestKey,
          status: 'ready',
          result: data,
          error: null,
          defaultCost: machineFns.current.defaultCostOf(data),
          constants: machineFns.current.constantsOf(data)
        });
        if (machineFns.current.onResult) machineFns.current.onResult(data);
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
            message: getApiErrorMessage(err, machineFns.current.errorMessage),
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
  }, [requestKey, selected, invalid, value]);

  // What is on screen, derived from the answer on hand and the request the
  // form asks for now.
  const result = selected && answer.result && answer.result.item.id === selected.id ? answer.result : null;
  const settled = answer.key === requestKey;
  const failed = settled && answer.status === 'error';
  // A request is out (the effect above sends it) and its answer has not landed.
  const inFlight = Boolean(selected) && !invalid && !settled;
  const busy = inFlight && Boolean(result);
  const loading = Boolean(selected) && inFlight && !result;
  const paused = Boolean(selected) && invalid;
  // An answer kept under a refused entry or a failure names the assumption it
  // was computed with, since that is no longer what the field holds.
  const kept = (paused || failed) && Boolean(result);

  const retry = () => setAttempt((current) => current + 1);

  const reset = () => {
    setReport(null);
    setAppliedReport(null);
    setEpoch((current) => current + 1);
  };

  // The field's own marks follow what is in it now (before the debounce).
  const live = readAssumption(report);

  // The MoneyInput reports (gp, status); the report the machine's semantics
  // read carries both.
  const onReport = (gp, status) => setReport({ gp, status });

  return {
    assumption: { inputRef, report, onReport, live, applied, reset, epoch },
    retry,
    error: answer.error,
    constants: answer.constants,
    defaultCost: answer.defaultCost,
    result,
    failed,
    busy,
    loading,
    paused,
    kept
  };
}

// The assumption field every machine opens with: the shared MoneyInput in the
// shared Field, a chip naming the kind of the figure in use, the wiki's
// default as ghost text where a typed one goes, a reset while the field holds
// something of the player's, and the machine's own extra sentence beside the
// line that says which figure is in use. While an entry is wrong the control's
// message takes the hint's line and the hint, which would name a figure that
// is not in use, is not rendered.
export function MachineAssumptionField({
  id,
  label,
  unit = 'gp',
  assumption,
  defaultCost,
  boundsMessage,
  hint = null
}) {
  const { inputRef, report, onReport, live, applied, reset, epoch } = assumption;
  const invalid = applied.kind === 'invalid';
  const inUse = applied.kind === 'value' ? applied.value : null;
  const kind = inUse !== null ? 'user-entered' : 'wiki-stated';
  const isSet = live.kind === 'value';
  const isDirty = report !== null && report.status !== 'empty';
  const placeholder =
    defaultCost == null ? 'wiki default' : `${formatNumber(defaultCost)} (wiki default)`;

  let usingHint;
  if (inUse !== null) {
    usingHint = <>Using your assumption of {formatNumber(inUse)} {unit}.</>;
  } else if (defaultCost != null) {
    usingHint = <>Using the wiki-stated estimate of {formatNumber(defaultCost)} {unit}.</>;
  } else {
    usingHint = <>The wiki&rsquo;s estimate is used until you enter your own.</>;
  }

  return (
    <Field
      id={id}
      label={label}
      meta={<Badge variant={kind === 'user-entered' ? 'gold' : 'neutral'}>{kind}</Badge>}
      hint={
        invalid ? null : (
          <>
            {usingHint}
            {hint}
          </>
        )
      }
      action={
        isDirty && (
          <button type="button" className="ds-btn" onClick={reset}>
            Reset to wiki default
          </button>
        )
      }
    >
      <MoneyInput
        key={epoch}
        ref={inputRef}
        id={id}
        className={`ds-input calc-charge-input${isSet ? ' calc-charge-input--set' : ''}`}
        placeholder={placeholder}
        allowDecimals
        errorText={invalid && applied.reason === 'bounds' ? boundsMessage : null}
        onValueChange={onReport}
      />
    </Field>
  );
}

const OPERATORS = {
  plus: { symbol: '+', spoken: 'Plus' },
  minus: { symbol: '-', spoken: 'Minus' },
  equals: { symbol: '=', spoken: 'Equals' },
  times: { symbol: '×', spoken: 'Times' }
};

// The working's column grammar, shared by every machine: each line carries
// its figures raw (`amount` in gp, `profit` signed, `count` a plain number)
// and the render writes them through the shared Money figure. The operator is
// sighted-only; its word is what a screen reader says, so each line reads as
// the sum it is. `meta` is the line's kind and age. The lines themselves are
// the machine's.
export const MACHINE_LEDGER_COLUMNS = [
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
    // The answers are set in the semibold of a total; a profit carries its
    // sign and its colour.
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

// The per-item working: the shared table under the heading and the machine's
// own caption. It appears with the item's first answer; the page decides when.
export function MachineLedger({
  heading = 'How it is worked out',
  caption,
  tableCaption,
  rows,
  rowKey,
  loading,
  loadingLabel
}) {
  return (
    <div className="calc-working">
      <h4 className="calc-subheading">{heading}</h4>
      <p className="calc-caption">{caption}</p>
      <DataTable
        sortable={false}
        columns={MACHINE_LEDGER_COLUMNS}
        rows={rows}
        rowKey={rowKey}
        caption={tableCaption}
        loading={loading}
        loadingLabel={loadingLabel}
      />
    </div>
  );
}

// The result shell every machine fills: an empty state that teaches the next
// action before anything is picked, the item's title, an error with a retry
// (the item's own fault adds the way out), the family's cannot-process
// warning, the two-Stat answer strip whose shape the stat skeleton holds
// while the first answer is out, the paused notice under a refused entry, and
// the stale and kept notices. An answer stays on screen while it is
// recomputed.
export function MachineResult({
  selected,
  result,
  error,
  failed,
  busy,
  loading,
  paused,
  kept,
  stale,
  retry,
  emptyIcon,
  emptyTitle,
  emptyHint,
  loadingLabel,
  pausedNotice,
  staleFigure,
  keptFigures
}) {
  const itemError = failed && error.status >= 400 && error.status < 500;
  // The backend's warning ends without a full stop; the sentence after it
  // needs one.
  const machineWarning = result
    ? formatGpIn(result.warnings.join(' ')).replace(/([^.])$/, '$1.')
    : '';

  return (
    <section className="calc-result" aria-label="Result" aria-busy={busy || undefined}>
      {!selected && <EmptyState icon={emptyIcon} title={emptyTitle} hint={emptyHint} />}

      {result && (
        <h4 className="calc-result-title">
          <ItemIcon src={result.item.icon} name={result.item.name} className="item-icon" />
          <ItemName name={result.item.name} wikiUrl={result.item.wiki_url} />
        </h4>
      )}

      {failed && (
        <ErrorState message={error.message} onRetry={retry}>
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
        loading && <SkeletonStats label={loadingLabel} />
      )}

      {paused && !result && (
        <p className="calc-notice">
          <AlertIcon size={18} className="calc-notice-icon" />
          <span>{pausedNotice}</span>
        </p>
      )}

      {result && (stale || kept) && (
        <div className="calc-answer-notes">
          {stale && (
            <p className="calc-notice">
              Prices are stale: the item catalogue was last fetched {ageOf(staleFigure)}.
            </p>
          )}
          {kept && (
            <p className="calc-notice">
              <AlertIcon size={18} className="calc-notice-icon" />
              <span>These figures use {keptFigures}, from the last answer the page received.</span>
            </p>
          )}
        </div>
      )}
    </section>
  );
}
