import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAlchemiserCalc, searchItems, getApiErrorMessage } from '../api';
import { formatGp, formatGpSigned, formatNumber } from '../money';
import formatTimeAgo from '../timeAgo';
import { useLayout } from '../context/LayoutContext';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import MoneyInput from '../components/MoneyInput';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import SkeletonList from '../components/SkeletonList';
import Card from '../components/Card';
import Panel from '../components/Panel';
import Badge from '../components/Badge';
import { AlertIcon, CheckIcon, CoinsIcon, SearchIcon, SearchXIcon } from '../components/icons';
import '../styles/Calculators.css';

// A machine's economics, not a money-making method: the same numbers as the
// High Alch table, after Invention charges and the machine's runes. The
// Methods page keeps the methods, and this page says so.
//
// The pattern for a calculator page, in three beats: the Item and the
// Assumptions (what is calculated, and what the numbers take for granted),
// then the Result with its working, its sources and its limits. Every figure
// carries its kind and, when it is a price, its age.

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

function trendClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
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

// The working, top to bottom. Without a result it is drawn as a quiet outline
// of the same lines, so the page shows its shape before anything is picked.
const WORKING_SHAPE = [
  { key: 'high-alch', op: 'plus', name: 'High Alch value' },
  { key: 'item', op: 'minus', name: 'Item at Grand Exchange price' },
  { key: 'nature', op: 'minus', name: 'Nature rune' },
  { key: 'fire', op: 'minus', name: 'Fire runes' },
  { key: 'charges', op: 'minus', name: 'Machine charges' },
  { key: 'per-item', op: 'equals', name: 'Profit per item', total: true },
  { key: 'per-hour-rate', op: 'times', name: 'Items per hour' },
  { key: 'per-hour', op: 'equals', name: 'Profit per hour', total: true, grand: true },
];

function workingLines(result) {
  if (!result) {
    return WORKING_SHAPE.map((line) => ({ ...line, amount: '—', ghost: true }));
  }
  const { charges, costs, assumptions } = result;
  const perHour = formatNumber(charges.items_per_hour);
  return [
    {
      ...WORKING_SHAPE[0],
      meta: result.high_alch.kind,
      amount: formatGp(result.high_alch.value),
    },
    {
      ...WORKING_SHAPE[1],
      meta: priceMeta(result.ge_price),
      amount: formatGp(costs.item),
    },
    {
      ...WORKING_SHAPE[2],
      meta: priceMeta(result.nature_rune),
      amount: formatGp(costs.nature),
    },
    {
      ...WORKING_SHAPE[3],
      name: `Fire runes (${formatNumber(assumptions.fire_runes_per_item)})`,
      meta: priceMeta(result.fire_rune),
      amount: formatGp(costs.fire),
    },
    {
      ...WORKING_SHAPE[4],
      name: `Machine charges (${formatNumber(charges.per_item)})`,
      meta: `${charges.cost_kind} · ${formatNumber(assumptions.charge_cost_gp)} gp per charge`,
      amount: formatGp(costs.charges),
    },
    {
      ...WORKING_SHAPE[5],
      meta: result.profit_kind,
      amount: formatGpSigned(result.profit_per_item),
      trend: trendClass(result.profit_per_item),
    },
    {
      ...WORKING_SHAPE[6],
      meta: 'wiki-stated',
      amount: perHour,
    },
    {
      ...WORKING_SHAPE[7],
      meta: `${result.profit_kind} · ${perHour} items an hour`,
      amount: formatGpSigned(result.profit_per_hour),
      trend: trendClass(result.profit_per_hour),
    },
  ];
}

// What a picker row shows about an item: the two figures this calculator
// turns on, so an item with no High Alch value is visible before it is picked.
function pickerMeta(item) {
  const price = item.current?.price;
  const ge = Number.isFinite(price) ? `GE ${formatGp(price, { compact: true })}` : null;
  const alch = item.highAlch > 0 ? `Alch ${formatGp(item.highAlch, { compact: true })}` : 'No High Alch';
  return [alch, ge].filter(Boolean).join(' · ');
}

// One content block, rendered as the layout's own shared component: a Card in
// the Cards layout, a Panel in the Panels layout, and a dense section in the
// Ledger layout. The content inside never changes between layouts. `emphasis`
// marks the answer, which each layout makes its own hero.
function Section({ title, children, className = '', emphasis = false, busy = false }) {
  const { layout } = useLayout();
  const classes = `calc-block${emphasis ? ' calc-block--emphasis' : ''}${className ? ` ${className}` : ''}`;
  const content = (
    <div className="calc-block-content" aria-busy={busy || undefined}>
      {children}
    </div>
  );

  if (layout === 'cards') {
    return (
      <Card title={title} hero={emphasis} className={classes}>
        {content}
      </Card>
    );
  }
  if (layout === 'panels') {
    return (
      <Panel title={title} className={classes}>
        {content}
      </Panel>
    );
  }
  return (
    <section className={`calc-block--ledger ${classes}`.trim()}>
      {title != null && <h3 className="calc-block-title">{title}</h3>}
      {content}
    </section>
  );
}

// One line of the working: the operator, what the line is, its kind and age,
// and the amount. The operator is sighted-only; its word is what a screen
// reader says, so the line reads as the sum it is.
function LedgerLine({ op, name, meta, amount, trend, total = false, grand = false, ghost = false }) {
  const operator = OPERATORS[op];
  const className = [
    'calc-line',
    total ? 'calc-line--total' : '',
    grand ? 'calc-line--grand' : '',
    ghost ? 'calc-line--ghost' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={className}>
      <dt className="calc-line-term">
        <span className="calc-line-op" aria-hidden="true">
          {operator.symbol}
        </span>
        <span className="calc-line-name">
          <span className="calc-sr-only">{operator.spoken} </span>
          {name}
        </span>
      </dt>
      {meta ? (
        <dd className="calc-line-meta">{meta}</dd>
      ) : (
        <dd className="calc-line-meta" aria-hidden="true" />
      )}
      <dd className={`calc-line-amount${trend ? ` ${trend}` : ''}`}>{amount}</dd>
    </div>
  );
}

// The answer: the item as its heading, any warning first, then the two figures
// the page exists to give, each with its kind. A price snapshot past its
// stale mark says so, and so does an answer kept while the field holds
// something that is not a number.
function Answer({ result, staleEntry = false }) {
  const stale = [result.ge_price, result.nature_rune, result.fire_rune].some(
    (figure) => Number.isFinite(figure?.age_seconds) && figure.age_seconds >= STALE_AFTER_SECONDS
  );

  return (
    <>
      {!result.machine_usable && (
        <p className="calc-warning" role="alert">
          <Badge variant="warning">Cannot process</Badge>
          <span>
            {formatGpIn(result.warnings.join(' '))} The figures below show what it would pay if it
            accepted the item.
          </span>
        </p>
      )}

      <h3 className="calc-answer-title">
        <ItemIcon src={result.item.icon} name={result.item.name} className="item-icon" />
        <ItemName name={result.item.name} wikiUrl={result.item.wiki_url} />
      </h3>

      <dl className="calc-figures" aria-live="polite">
        <div className="calc-figure calc-figure--primary">
          <dt className="calc-figure-label">Profit per hour</dt>
          <dd className={`calc-figure-value ${trendClass(result.profit_per_hour)}`}>
            {formatGpSigned(result.profit_per_hour)}
          </dd>
          <dd className="calc-figure-meta">
            {result.profit_kind} · {formatNumber(result.charges.items_per_hour)} items an hour
          </dd>
        </div>
        <div className="calc-figure">
          <dt className="calc-figure-label">Profit per item</dt>
          <dd className={`calc-figure-value ${trendClass(result.profit_per_item)}`}>
            {formatGpSigned(result.profit_per_item)}
          </dd>
          <dd className="calc-figure-meta">{result.profit_kind}</dd>
        </div>
      </dl>

      {(stale || staleEntry) && (
        <div className="calc-answer-notes">
          {stale && (
            <p className="calc-notice">
              Prices are stale: the item catalogue was last fetched {ageOf(result.ge_price)}.
            </p>
          )}
          {staleEntry && (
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
    </>
  );
}

const IDLE_CALC = {
  itemId: null,
  result: null,
  defaultCost: null,
  constants: null,
  loading: false,
  invalid: false,
  error: null,
};

function Calculators() {
  const chargeInputRef = useRef(null);
  const requestRef = useRef(0);
  const hintId = useId();

  // Item picker (the Search page's pattern)
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [selected, setSelected] = useState(null);

  // The charge-cost assumption: `null` is the wiki's default; a MoneyInput
  // report is what the player typed (an emptied field falls back to the
  // default too).
  const [chargeDraft, setChargeDraft] = useState(null);
  const [appliedDraft, setAppliedDraft] = useState(null);
  // Reset remounts the field (its text is the control's own), so this epoch
  // is the remount's key — and the signal to put focus back on the fresh one.
  const [fieldEpoch, setFieldEpoch] = useState(0);

  // The calculation for the chosen item. The result is kept while an edited
  // assumption is recomputed, and dropped when the item changes.
  const [calc, setCalc] = useState(IDLE_CALC);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedDraft(chargeDraft), CHARGE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [chargeDraft]);

  useEffect(() => {
    if (fieldEpoch > 0) chargeInputRef.current?.focus();
  }, [fieldEpoch]);

  const applied = readChargeCost(appliedDraft);
  const chargeInvalid = applied.kind === 'invalid';

  const handleChargeChange = (gp, status) => setChargeDraft({ gp, status });

  const runSearch = async (event) => {
    event?.preventDefault();
    const term = query.trim();
    if (!term) return;
    setSearching(true);
    setSearchError(null);
    setSearched(true);
    try {
      const response = await searchItems(term);
      setResults(response.data.items || []);
    } catch (err) {
      setSearchError(getApiErrorMessage(err, 'Unable to search items.'));
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const loadCalculation = useCallback((itemId, chargeReport) => {
    const cost = readChargeCost(chargeReport);
    // Whatever was in flight no longer matches the field.
    const requestId = ++requestRef.current;
    const invalid = cost.kind === 'invalid';
    setCalc((prev) => ({
      itemId,
      result: prev.itemId === itemId ? prev.result : null,
      defaultCost: prev.defaultCost,
      constants: prev.constants,
      loading: !invalid,
      invalid,
      error: null,
    }));
    // An entry that is not a number is answered at the field, never sent.
    if (invalid) return;

    const params = { itemId };
    if (cost.kind === 'value') params.charge_cost = cost.value;
    getAlchemiserCalc(params)
      .then((response) => {
        if (requestId !== requestRef.current) return;
        setCalc({
          itemId,
          result: response.data,
          defaultCost: response.data.charges.cost_default,
          constants: response.data,
          loading: false,
          invalid: false,
          error: null,
        });
      })
      .catch((err) => {
        if (requestId !== requestRef.current) return;
        setCalc((prev) => ({
          itemId,
          // A failed recalculation leaves the last answer on screen, under the
          // error, so the player keeps their place.
          result: prev.itemId === itemId ? prev.result : null,
          defaultCost: prev.defaultCost,
          constants: prev.constants,
          loading: false,
          invalid: false,
          error: {
            message: getApiErrorMessage(err, 'Unable to calculate alchemiser profit.'),
            status: err?.response?.status,
          },
        }));
      });
  }, []);

  useEffect(() => {
    if (!selected) return;
    loadCalculation(selected.id, appliedDraft);
  }, [selected, appliedDraft, loadCalculation]);

  const chooseItem = (item) => {
    setSelected(item);
    // The effect above runs the calculation; this keeps the result block
    // from flashing its empty state for the frame in between.
    const invalid = readChargeCost(appliedDraft).kind === 'invalid';
    setCalc((prev) => ({
      itemId: item.id,
      result: null,
      defaultCost: prev.defaultCost,
      constants: prev.constants,
      loading: !invalid,
      invalid,
      error: null,
    }));
  };

  const resetAssumption = () => {
    setChargeDraft(null);
    setAppliedDraft(null);
    setFieldEpoch((epoch) => epoch + 1);
  };

  const result = selected && calc.itemId === selected.id ? calc.result : null;

  let resultState = 'empty';
  if (selected) {
    if (calc.error) resultState = 'error';
    else if (result) resultState = 'ready';
    else if (calc.invalid) resultState = 'paused';
    else resultState = 'loading';
  }

  const busy = calc.loading && Boolean(result);

  // The field's own marks follow what is in it now. A valid figure of the
  // player's wears the gold edge of a chosen row; a wrong one carries only
  // the control's error. The reset action is offered while the field holds
  // something of the player's, not once it is back on the wiki's figure.
  const chargeIsSet = readChargeCost(chargeDraft).kind === 'value';
  const chargeIsDirty = chargeDraft !== null && chargeDraft.status !== 'empty';
  // The wiki's figure is shown as ghost text, where a typed one goes, so the
  // assumed and the typed are told apart by the box itself. The first answer
  // names it; until then the field can only say whose figure it will be.
  const chargePlaceholder =
    calc.defaultCost == null ? 'wiki default' : `${formatNumber(calc.defaultCost)} (wiki default)`;

  let chargeHint;
  if (applied.kind === 'value') {
    chargeHint = <>Using your assumption of {formatNumber(applied.value)} gp per charge.</>;
  } else if (calc.defaultCost != null) {
    chargeHint = <>Using the wiki-stated estimate of {formatNumber(calc.defaultCost)} gp per charge.</>;
  } else {
    chargeHint = <>The wiki&rsquo;s estimate is used until you enter your own.</>;
  }

  const itemError = calc.error?.status >= 400 && calc.error?.status < 500;
  const lines = workingLines(result);
  // The machine's constants are the wiki's for every item, so the last answer
  // that carried them can stand in while another item is being calculated.
  const constants = calc.constants;

  return (
    <div className="calculators-page">
      <header className="calc-header">
        {/* h2, like every page title: the shared Card and Panel headings are h3. */}
        <h2 className="page-title">Calculators</h2>
        <p className="calc-lede">
          <strong>Invention alchemiser:</strong> what an item nets once its runes and machine charges
          are paid for, at live prices. Money-making methods live in <Link to="/methods">Methods</Link>.
        </p>
        <WikiAttribution />
      </header>

      <section className="calc-grid" aria-label="Invention alchemiser calculator">
        <Section title="Item" className="calc-item-block">
          <form className="calc-search-form" role="search" onSubmit={runSearch}>
            <div className="calc-search-field">
              <SearchIcon size={16} className="calc-search-icon" />
              <input
                type="text"
                className="calc-input calc-search-input"
                placeholder="Search for an item…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Search items"
              />
            </div>
            <button
              type="submit"
              className="btn-gold calc-search-button"
              disabled={searching || !query.trim()}
            >
              {searching ? 'Searching…' : 'Search'}
            </button>
          </form>

          {searchError && <ErrorState message={searchError} onRetry={runSearch} />}
          {searching && (
            <div className="calc-skeleton">
              <SkeletonList rows={3} label="Searching items" />
            </div>
          )}
          {!searching && searched && results.length === 0 && !searchError && (
            <EmptyState
              icon={SearchXIcon}
              title={`No items found for “${query.trim()}”`}
              hint="Check the spelling or try a broader term."
            />
          )}
          {!searching && results.length > 0 && (
            <ul className="calc-picker-results" aria-label="Search results">
              {results.map((item) => {
                const isSelected = Boolean(selected && selected.id === item.id);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`calc-picker-result${isSelected ? ' is-selected' : ''}`}
                      onClick={() => chooseItem(item)}
                      aria-pressed={isSelected}
                    >
                      <ItemIcon src={item.icon} name={item.name} className="item-icon" />
                      <span className="calc-picker-name">{item.name}</span>
                      <span className="calc-picker-meta">{pickerMeta(item)}</span>
                      {/* The slot is always there, so every row's figures line up. */}
                      <span className="calc-picker-check" aria-hidden="true">
                        {isSelected && <CheckIcon size={16} />}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="Assumptions" className="calc-assumptions-block">
          {/* The one assumption the player can change, in the shared field
              anatomy (components.css: the field, its label and its hint) with
              the shared money control, which reports its own error. The page
              adds only the row that holds the control and the action that
              returns to the wiki's figure, and the mark of a figure the
              player set. While an entry is wrong the control's message takes
              the hint's line and the hint, which would name a figure that is
              not in use, is not rendered. */}
          <div className="ds-field">
            <label className="ds-field-label-text" htmlFor="charge-cost">
              Machine charge cost (gp per charge)
            </label>
            <div className="calc-control-row">
              <MoneyInput
                key={fieldEpoch}
                ref={chargeInputRef}
                id="charge-cost"
                className={`ds-input calc-charge-input${chargeIsSet ? ' calc-charge-input--set' : ''}`}
                placeholder={chargePlaceholder}
                allowDecimals
                errorText={chargeInvalid && applied.reason === 'bounds' ? CHARGE_COST_LIMITS : null}
                aria-describedby={chargeInvalid ? undefined : hintId}
                onValueChange={handleChargeChange}
              />
              {chargeIsDirty && (
                <button type="button" className="ds-btn" onClick={resetAssumption}>
                  Reset to wiki default
                </button>
              )}
            </div>
            {!chargeInvalid && (
              <p className="ds-field-hint" id={hintId}>
                {chargeHint}
                {result && (
                  <>
                    {' '}
                    The wiki&rsquo;s own figure is about{' '}
                    {formatGp(result.charges.wiki_stated_cost_per_item)} per item in charges.
                  </>
                )}
              </p>
            )}
          </div>

          {constants && (
            <div className="calc-constants-block">
              <h4 className="calc-subheading">Fixed by the wiki</h4>
              <dl className="calc-constants">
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
                  <dd>{formatGp(constants.assumptions.max_ge_price)}</dd>
                </div>
              </dl>
            </div>
          )}
        </Section>

        {/* The block only becomes the hero once it has an answer to show. */}
        <Section className="calc-answer-block" emphasis={Boolean(result)} busy={busy}>
          {resultState === 'empty' && (
            <EmptyState
              icon={CoinsIcon}
              title="Pick an item to alchemise"
              hint="Search for an item, then choose it. Its profit per hour and per item appear here, with every figure's kind and age."
            />
          )}
          {resultState === 'loading' && (
            <div className="calc-skeleton">
              <SkeletonList rows={2} label="Calculating alchemiser profit" />
            </div>
          )}
          {resultState === 'paused' && (
            <p className="calc-notice">
              <AlertIcon size={18} className="calc-notice-icon" />
              <span>Enter a valid charge cost under Assumptions to see this item&rsquo;s result.</span>
            </p>
          )}
          {resultState === 'error' && (
            <ErrorState message={calc.error.message} onRetry={() => loadCalculation(selected.id, appliedDraft)}>
              {itemError && <p className="calc-hint">Or pick a different item.</p>}
            </ErrorState>
          )}
          {result && (
            <div className="calc-reveal calc-answer" key={result.item.id}>
              <Answer result={result} staleEntry={chargeInvalid || Boolean(calc.error)} />
            </div>
          )}
        </Section>

        <Section title="How it is worked out" className="calc-working-block" busy={busy}>
          <p className="calc-caption">
            Each line is per item, in gp: what High Alch brings in, less what the item, its runes and
            the machine&rsquo;s charges cost.
          </p>
          {resultState === 'loading' ? (
            <div className="calc-skeleton">
              <SkeletonList rows={5} label="Calculating alchemiser profit" />
            </div>
          ) : (
            <dl
              className="calc-ledger calc-reveal"
              key={result ? result.item.id : 'outline'}
              aria-hidden={result ? undefined : 'true'}
            >
              {lines.map(({ key, ...line }) => (
                <LedgerLine key={key} {...line} />
              ))}
            </dl>
          )}
        </Section>

        <Section title="Sources and limits" className="calc-notes-block">
          {result && (
            <div className="calc-notes-group calc-reveal" key={result.item.id}>
              <h4 className="calc-subheading">Sources</h4>
              <WikiLink href={result.wiki.url} label="The Alchemiser on the RuneScape Wiki" />
              <p className="calc-note">
                Items per hour, machine charges, runes and the price cap are the wiki&rsquo;s figures
                for the mk. I alchemiser, read on {result.wiki.accessed}.
              </p>
              <p className="calc-note">
                Prices are Grand Exchange guide prices (daily); the age on each line is the item
                catalogue&rsquo;s last fetch.
              </p>
            </div>
          )}
          <div className="calc-notes-group">
            <h4 className="calc-subheading">What this does not cover</h4>
            <ul className="calc-exclusions">
              <li>Alchemiser mk. II (108 Invention, no fire runes, a different charge cost).</li>
              <li>Boosts, perks or Invention level requirements.</li>
              <li>Junk chance or any other item-quality variation.</li>
              <li>Charge-drain variance: the wiki documents an hourly budget, not exact per-item drain.</li>
              <li>Rune or charge costs beyond the ones shown; the charge cost is your assumption.</li>
            </ul>
          </div>
        </Section>
      </section>
    </div>
  );
}

export default Calculators;
