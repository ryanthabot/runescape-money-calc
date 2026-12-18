import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAlchemiserCalc, searchItems, getApiErrorMessage } from '../api';
import { formatGp, formatGpSigned, formatNumber } from '../money';
import { useLayout } from '../context/LayoutContext';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import Stat from '../components/Stat';
import Card from '../components/Card';
import Panel from '../components/Panel';
import Badge from '../components/Badge';
import { SearchIcon, SearchXIcon, SparkleIcon } from '../components/icons';
import '../styles/Calculators.css';

// A machine's economics, not a money-making method: the same numbers as the
// High Alch table, after Invention charges and the machine's runes. The
// Methods page keeps the methods, and this page says so.

// The age of a price snapshot, from the backend's age_seconds.
function formatAge(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return 'age unknown';
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

function priceHint(figure) {
  if (!figure) return '';
  return `${figure.kind} · ${formatAge(figure.age_seconds)}`;
}

function profitClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'trend-neutral';
  return value > 0 ? 'trend-positive' : 'trend-negative';
}

// One content block, rendered as the layout's own shared component: a Card in
// the Cards layout, a Panel in the Panels layout, and a dense section in the
// Ledger layout. The content inside never changes between layouts.
function Section({ title, children, className = '' }) {
  const { layout } = useLayout();
  if (layout === 'cards') {
    return (
      <Card title={title} className={`calc-block ${className}`.trim()}>
        {children}
      </Card>
    );
  }
  if (layout === 'panels') {
    return (
      <Panel title={title} className={`calc-block ${className}`.trim()}>
        {children}
      </Panel>
    );
  }
  return (
    <section className={`calc-block calc-block--ledger ${className}`.trim()} aria-label={title}>
      <h3 className="calc-block-title">{title}</h3>
      {children}
    </section>
  );
}

function Calculators() {
  // Item picker (the MyMethods search-form pattern)
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [selected, setSelected] = useState(null);

  // Charge-cost assumption: '' means the wiki-stated default.
  const [chargeCostInput, setChargeCostInput] = useState('');
  const [chargeCost, setChargeCost] = useState('');

  const [result, setResult] = useState(null);
  const [calcLoading, setCalcLoading] = useState(false);
  const [calcError, setCalcError] = useState(null);
  const requestRef = useRef(0);

  // Typing an assumption applies after a short pause, like the search box.
  useEffect(() => {
    const timer = setTimeout(() => setChargeCost(chargeCostInput), 300);
    return () => clearTimeout(timer);
  }, [chargeCostInput]);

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

  const chooseItem = (item) => {
    setSelected(item);
    setResult(null);
    setCalcError(null);
  };

  const loadCalculation = useCallback((itemId, cost) => {
    const requestId = ++requestRef.current;
    setCalcLoading(true);
    setCalcError(null);
    const params = { itemId };
    if (cost !== '') params.charge_cost = cost;
    getAlchemiserCalc(params)
      .then((response) => {
        if (requestId !== requestRef.current) return;
        setResult(response.data);
      })
      .catch((err) => {
        if (requestId !== requestRef.current) return;
        setResult(null);
        setCalcError(getApiErrorMessage(err, 'Unable to calculate alchemiser profit.'));
      })
      .finally(() => {
        if (requestId === requestRef.current) setCalcLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!selected) return;
    loadCalculation(selected.id, chargeCost);
  }, [selected, chargeCost, loadCalculation]);

  const resetAssumption = () => {
    setChargeCostInput('');
    setChargeCost('');
  };

  const stats = result
    ? [
        { label: 'High Alch', value: formatGp(result.high_alch.value), hint: result.high_alch.kind },
        { label: 'GE price', value: formatGp(result.ge_price.value), hint: priceHint(result.ge_price) },
        { label: 'Nature rune', value: formatGp(result.nature_rune.price), hint: priceHint(result.nature_rune) },
        { label: 'Fire runes (5)', value: formatGp(result.fire_rune.price * 5), hint: priceHint(result.fire_rune) },
        {
          label: 'Charges per item',
          value: formatNumber(result.charges.per_item),
          hint: `wiki-documented · ${formatNumber(result.charges.items_per_hour)} items/hr`
        },
        {
          label: 'Charge cost per item',
          value: formatGp(result.charges.cost),
          hint: result.charges.cost_kind === 'wiki-stated' ? 'wiki-stated assumption' : 'your assumption'
        },
        {
          label: 'Profit per item',
          value: formatGpSigned(result.profit_per_item),
          hint: result.profit_kind,
          className: profitClass(result.profit_per_item)
        },
        {
          label: 'Profit per hour',
          value: formatGpSigned(result.profit_per_hour),
          hint: `${result.profit_kind} · ${formatNumber(result.charges.items_per_hour)} items/hr`,
          className: profitClass(result.profit_per_hour)
        }
      ]
    : [];

  return (
    <div className="calculators-page">
      <header className="calc-header">
        <h1 className="page-title">Calculators</h1>
        <WikiAttribution />
      </header>
      <p className="calc-intro">
        The machine&rsquo;s economics: what an item nets through the <strong>Invention alchemiser</strong>{' '}
        after charges and runes. Money-making methods live in <Link to="/methods">Methods</Link>.
      </p>

      <div className="calc-grid">
        <Section title="Choose an item" className="calc-picker-block">
          <form className="calc-search-form" onSubmit={runSearch} role="search">
            <input
              type="text"
              className="calc-search-input"
              placeholder="Search an item…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search items"
            />
            <button type="submit" className="btn-gold" disabled={searching || !query.trim()}>
              {searching ? 'Searching…' : 'Search'}
            </button>
          </form>

          {searchError && <div className="error-message">{searchError}</div>}
          {searching && <SkeletonList rows={3} label="Searching items" />}
          {!searching && searched && results.length === 0 && !searchError && (
            <EmptyState
              icon={SearchXIcon}
              title={`No items found for "${query.trim()}"`}
              hint="Check the spelling or try a broader term."
            />
          )}
          {!searching && results.length > 0 && (
            <ul className="calc-picker-results">
              {results.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`calc-picker-result${selected && selected.id === item.id ? ' is-selected' : ''}`}
                    onClick={() => chooseItem(item)}
                    aria-pressed={Boolean(selected && selected.id === item.id)}
                  >
                    <ItemIcon src={item.icon} name={item.name} className="item-icon" />
                    <span className="calc-picker-name">{item.name}</span>
                    <span className="calc-picker-price">{formatGp(item.current?.price, { compact: true })}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {!searched && !selected && (
            <EmptyState
              icon={SearchIcon}
              title="Pick an item to alchemise"
              hint="Search the Grand Exchange, then choose an item with a High Alch value."
            />
          )}

          {selected && (
            <div className="calc-selected">
              <ItemIcon src={selected.icon} name={selected.name} className="item-icon" />
              <span className="calc-selected-name">
                <ItemName name={selected.name} wikiUrl={selected.wiki_url} />
              </span>
            </div>
          )}
        </Section>

        {selected && (
          <Section title="Assumption" className="calc-assumption-block">
            <label className="calc-assumption-label" htmlFor="charge-cost">
              Machine charge cost (gp per charge)
            </label>
            <div className="calc-assumption-row">
              <input
                id="charge-cost"
                type="number"
                min="0"
                step="0.01"
                value={chargeCostInput}
                placeholder={result ? String(result.charges.cost_default) : ''}
                onChange={(event) => setChargeCostInput(event.target.value)}
              />
              <button
                type="button"
                className="calc-reset-button"
                onClick={resetAssumption}
                disabled={chargeCostInput === ''}
              >
                Reset to wiki default
              </button>
            </div>
            <p className="calc-assumption-hint">
              {result && result.charges.cost_kind === 'wiki-stated'
                ? 'Using the wiki-stated estimate.'
                : 'Using your assumption.'}{' '}
              {result && (
                <>
                  The wiki&rsquo;s own figure is about{' '}
                  {formatGp(result.charges.wiki_stated_cost_per_item)} per item in charges.
                </>
              )}
            </p>
          </Section>
        )}

        {selected && (
          <Section title="Result" className="calc-result-block">
            {calcError && <div className="error-message">{calcError}</div>}
            {calcLoading && <SkeletonList rows={4} label="Calculating alchemiser profit" />}
            {!calcLoading && result && (
              <>
                {!result.machine_usable && (
                  <p className="calc-warning" role="alert">
                    <Badge variant="warning">Cannot process</Badge> {result.warnings[0]}. The figures
                    below still show what the machine would pay if it accepted the item.
                  </p>
                )}

                <div className="calc-stats">
                  {stats.map((stat) => (
                    <Stat
                      key={stat.label}
                      label={stat.label}
                      value={stat.value}
                      hint={stat.hint}
                      className={stat.className}
                    />
                  ))}
                </div>

                <div className="calc-costs">
                  <h4 className="calc-costs-title">Cost per item</h4>
                  <dl className="calc-cost-list">
                    <div>
                      <dt>Item (GE guide)</dt>
                      <dd>{formatGp(result.costs.item)}</dd>
                    </div>
                    <div>
                      <dt>Nature rune</dt>
                      <dd>{formatGp(result.costs.nature)}</dd>
                    </div>
                    <div>
                      <dt>Fire runes ({result.assumptions.fire_runes_per_item})</dt>
                      <dd>{formatGp(result.costs.fire)}</dd>
                    </div>
                    <div>
                      <dt>Machine charges ({formatNumber(result.charges.per_item)})</dt>
                      <dd>{formatGp(result.costs.charges)}</dd>
                    </div>
                    <div className="calc-cost-total">
                      <dt>Total</dt>
                      <dd>{formatGp(result.costs.total)}</dd>
                    </div>
                  </dl>
                </div>

                <div className="calc-result-footer">
                  <WikiLink href={result.wiki.url} label="The Alchemiser on the RuneScape Wiki" />
                  <p className="calc-source">Constants read from the wiki on {result.wiki.accessed}.</p>
                </div>

                <div className="calc-exclusions">
                  <h4 className="calc-exclusions-title">What this does not cover</h4>
                  <ul>
                    <li>Alchemiser mk. II (108 Invention, no fire runes, a different charge cost).</li>
                    <li>Boosts, perks or Invention level requirements.</li>
                    <li>Junk chance or any other item-quality variation.</li>
                    <li>Charge-drain variance: the wiki documents an hourly budget, not exact per-item drain.</li>
                    <li>Rune or charge costs beyond the ones shown; the charge cost is your assumption.</li>
                  </ul>
                </div>
              </>
            )}
            {!calcLoading && !result && !calcError && (
              <EmptyState icon={SparkleIcon} title="No result yet" hint="Choose an item to calculate its alchemiser profit." />
            )}
          </Section>
        )}
      </div>
    </div>
  );
}

export default Calculators;
