import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  getMethods, getMethod, duplicateMethod, getMethodsHarvestStatus, harvestMethods, getApiErrorMessage
} from '../api';
import { buildShareLink } from '../shareCodeLimits';
import { formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import Badge from '../components/Badge';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import DataStatus, { PageDataStatus, guidePricesUpdatedAt, useMarketStatus } from '../components/DataStatus';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Select, TextInput } from '../components/FormControls';
import ItemName from '../components/ItemName';
import Money from '../components/Money';
import Note from '../components/Note';
import PageHeader from '../components/PageHeader';
import Panel from '../components/Panel';
import RequirementChips from '../components/Requirements';
import Section from '../components/Section';
import Stat from '../components/Stat';
import Tabs from '../components/Tabs';
import UnknownFigure from '../components/UnknownFigure';
import WikiLink from '../components/WikiLink';
import { ShareLinkDialog } from '../components/MethodShare';
import { BASIS_ASSUMPTION, BASIS_LABEL, basisPrice, describePriceBasis, methodBasisWords } from '../priceKind';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CoinsIcon,
  RefreshIcon,
  SearchIcon,
  SearchXIcon,
  XIcon
} from '../components/icons';
import { isWikiPageUrl } from '../isWikiPage';
import '../styles/Methods.css';

// Methods: what every method makes an hour. The page is composed from the
// shared parts (docs/design/direction.md, section 6.16): the page header with
// the harvest's stamp as a chip and the price basis as a badge and a note,
// the filters as the shared toolbar, the list as the shared DataTable (the
// after-tax figure beside the before-tax one and the figure the wiki states),
// and the compare panel — a Section whose open methods are Tabs — pinned over
// the foot of the page while any is open. The profit is computed live on the
// backend on the real-time basis (issue #1513): inputs at their instant-buy
// price, outputs at their instant-sell price, the guide price as the shown
// fallback and always shown beside as the daily reference; an unknown figure
// is an em dash, never 0.

const PAGE_SIZE = 20;

// Master–detail cap: opening a 9th tab evicts the least-recently-activated one.
const MAX_OPEN_TABS = 8;

// Skills that appear across the seeded methods. "Gathering" is a category,
// not a skill, so it is sent via the category param instead of skill.
const SKILL_OPTIONS = [
  'Fletching',
  'Herblore',
  'Crafting',
  'Summoning',
  'Smithing',
  'Runecrafting',
  'Cooking',
  'Firemaking',
  'Divination',
  'Mining',
  'Woodcutting'
];
const GATHERING_VALUE = 'category:gathering';
const SKILL_SELECT_OPTIONS = [
  { value: 'all', label: 'All skills' },
  ...SKILL_OPTIONS.map((name) => ({ value: name, label: name })),
  { value: GATHERING_VALUE, label: 'Gathering (category)' }
];

// Origin filter -> GET /api/methods?origin=… (wiki = wiki-recipe + wiki-mmg).
const ORIGIN_OPTIONS = [
  { value: 'all', label: 'All sources' },
  { value: 'seed', label: 'Built-in' },
  { value: 'wiki', label: 'From the wiki' },
  { value: 'custom', label: 'Mine' }
];

const MEMBERS_OPTIONS = [
  { value: 'all', label: 'All methods' },
  { value: 'f2p', label: 'Free-to-play' },
  { value: 'members', label: 'Members' }
];

// Harvest stages reported by /api/methods/harvest-status.
const STAGE_LABELS = {
  recipes: 'wiki recipes',
  mmg: 'money-making guides',
  complete: 'complete'
};

// Where a method comes from: its badge, a fact in the neutral ink.
const SOURCE_BADGES = {
  seed: 'Built-in',
  'wiki-recipe': 'Wiki recipe',
  'wiki-mmg': 'Wiki guide',
  custom: 'Yours'
};

// The kind of a method's own figures (its rate, its XP): the wiki's where it
// was harvested from a wiki page, the app's where it ships built in, the
// player's where it is theirs.
const SOURCE_KIND = {
  seed: 'built-in rate',
  'wiki-recipe': 'wiki-stated rate',
  'wiki-mmg': 'wiki-stated rate',
  custom: 'your rate'
};

// The list opens on the server's own ranking. The column keys are the
// server's sort names, so the table's header clicks are sent as they are;
// the route sorts by one key at a time, so the table sorts by one too.
const DEFAULT_SORT = [{ name: 'profit_hr', direction: 'desc' }];

// Poll harvest-status this often while a harvest runs; on completion the list
// is read again from its first page so the wiki methods appear.
const HARVEST_POLL_MS = 5000;

// One failed status check is not fatal, but a status route that keeps failing
// (the backend restarted, the network dropped) must not leave the page
// following a harvest forever: after this many consecutive failures the status
// is unknown, not absent, and the action is offered again.
const HARVEST_POLL_MAX_FAILURES = 3;

const HARVEST_FAILED_MESSAGE = 'Wiki method harvest failed — try again in a moment.';

// A list answer belongs to one query and one attempt: an answer to anything
// older is kept but never shown, so a new query, a retry, or the reload after
// a harvest reads as loading until its own answer lands. `priceBasis` is the
// response's `price_basis`: what its figures are priced on.
const NO_LIST = Object.freeze({
  key: null,
  attempt: null,
  status: 'idle',
  methods: [],
  total: 0,
  priceBasis: null,
  message: null
});

// The harvest: whether one runs, its progress, the error of the last attempt,
// when the last one finished (the age of the wiki methods on screen), and
// whether its status could not be read (unknown, not absent).
const NO_HARVEST = Object.freeze({
  running: false,
  progress: null,
  error: null,
  lastHarvest: null,
  statusUnavailable: false
});

// The deep-linked method (/methods?method=<id>), keyed by the id and an
// attempt; `message` is the API's own when it could not be read.
const NO_DEEP_LINK = Object.freeze({ key: null, attempt: null, status: 'idle', message: null });

const isKnown = (value) => typeof value === 'number' && Number.isFinite(value);

// A Grand Exchange price is never really zero: the catalogue's 0 is an
// unknown price and is shown as one.
const priced = (value) => (isKnown(value) && value > 0 ? value : null);

// What one line comes to: its total after the sale tax when the route worked
// one out (only Grand-Exchange-priced outputs pay any, and an unpriced line
// has none worked out), else — for a line the route says is untaxed — its
// total; unknown when the route does not compute the tax at all.
const lineTotal = (item, { afterTax = false, taxComputed = true } = {}) => {
  if (!afterTax) return isKnown(item.total) ? item.total : null;
  if (!taxComputed) return null;
  if (isKnown(item.totalAfterTax)) return item.totalAfterTax;
  // A line with no tax of its own (a wiki fixed cost) comes to its total.
  return isKnown(item.tax) && priced(item.price) !== null ? priced(item.total) : null;
};

// The tax one line pays: the route's per-item tax times the quantity — a real
// 0 for a line that owes none (sold under 50 gp, or a bond) — and unknown
// while the line's own price is (the route's 0 there means "none worked out",
// not "none owed").
const lineTax = (item, { taxComputed = true } = {}) =>
  taxComputed && isKnown(item.tax) && priced(item.price) !== null ? item.tax * item.quantity : null;

// Sum over the lines of a list; null when any of them is unpriced, so a total
// inherits the missing marker instead of a sum folded over a zero.
const listTotal = (items, { afterTax = false, taxComputed = true } = {}) => {
  const totals = (items || []).map((item) => lineTotal(item, { afterTax, taxComputed }));
  return totals.some((total) => total === null) ? null : totals.reduce((sum, total) => sum + total, 0);
};

// The tax a list's lines pay in all: their sum, null when any line's is
// unknown. The outputs table's total row carries it, so the row's three
// figures add up on their own; the method's own tax is the route's figure.
const listTax = (items, { taxComputed = true } = {}) => {
  const taxes = (items || []).map((item) => lineTax(item, { taxComputed }));
  return taxes.some((tax) => tax === null) ? null : taxes.reduce((sum, tax) => sum + tax, 0);
};

function toSharePayload(method) {
  return {
    name: method.name,
    description: method.description || '',
    skill: method.skill || '',
    members: !!method.members,
    intensity: method.intensity || '',
    requirements: (method.requirements || []).map((r) => ({ type: r.type, label: r.label })),
    inputs: (method.inputs || []).map((i) => ({ id: i.id, name: i.name, quantity: i.quantity })),
    outputs: (method.outputs || []).map((o) => ({ id: o.id, name: o.name, quantity: o.quantity })),
    base_xp: method.base_xp ?? 0,
    iterations_per_hour: method.iterations_per_hour ?? 0,
    wiki_url: method.wiki_url || ''
  };
}

// Table column -> the server's sort key. Each gp header carries its unit, so
// the cells carry the bare compact figure. A live profit carries its sign in
// the colour of that sign; the figure the wiki states is the wiki's claim,
// in the plain ink, labelled as theirs beside the live ones. The route sorts
// by the before-tax figures, so those are the sortable columns; the after-tax
// figure stands beside, unsorted. In a card the after-tax profit per hour
// leads and the rest follow as a receipt.
const COLUMNS = [
  {
    key: 'name',
    label: 'Method',
    sortable: true,
    card: 'title',
    // A method that cites a wiki page links there by its name, as an item row
    // does; the link is the target, not the row. The name and its skill badge
    // sit in one wrapping row, so a long name keeps its line in a card and
    // the badge drops under it.
    render: (method) => (
      <span className="methods-name">
        {isWikiPageUrl(method.wiki_url) ? (
          <WikiLink
            href={method.wiki_url}
            label={method.name}
            showIcon={false}
            onClick={(event) => event.stopPropagation()}
          />
        ) : (
          <span>{method.name}</span>
        )}
        {/* The space is for the row button's description ("Name Skill"): the
            flex row does not render a whitespace-only item, so nothing moves. */}
        {method.skill && (
          <>
            {' '}
            <Badge variant="gold">{method.skill}</Badge>
          </>
        )}
      </span>
    )
  },
  {
    key: 'source',
    label: 'Source',
    card: 'line',
    // Where a method comes from is a fact, in the neutral badge; the
    // player's own is the one that is theirs, in gold.
    render: (method) =>
      SOURCE_BADGES[method.source] ? (
        <Badge variant={method.source === 'custom' ? 'gold' : 'neutral'}>
          {SOURCE_BADGES[method.source]}
        </Badge>
      ) : (
        <UnknownFigure />
      )
  },
  {
    key: 'profitPerHourAfterTax',
    label: 'Profit / hour after tax (gp)',
    numeric: true,
    card: 'emphasis',
    render: (method) => (
      <Money value={method.profitPerHourAfterTax} signed compact showUnit={false} />
    )
  },
  {
    key: 'profit_hr',
    label: 'Profit / hour (gp)',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (method) => <Money value={method.profitPerHour} signed compact showUnit={false} />
  },
  {
    key: 'stated_profit',
    label: 'Wiki stated / hour (gp)',
    numeric: true,
    card: 'line',
    render: (method) => <Money value={method.stated_profit} compact showUnit={false} />
  },
  {
    key: 'profit_iter',
    label: 'Profit / iteration (gp)',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (method) => <Money value={method.profitPerIteration} signed compact showUnit={false} />
  },
  {
    key: 'xp_hr',
    label: 'XP / hour',
    numeric: true,
    sortable: true,
    card: 'line',
    render: (method) =>
      isKnown(method.xpPerHour) ? formatNumber(method.xpPerHour, { compact: true }) : <UnknownFigure />
  },
  {
    key: 'members',
    label: 'Access',
    card: 'line',
    render: (method) => (method.members ? 'Members' : 'F2P')
  }
];

// One side of a method (its inputs or its outputs) as the shared table, in
// the page's order: the item (its wiki link), the quantity, the price the
// calculation used with its kind and age, the guide price beside it as the
// daily reference, and the line's totals. The price is the real-time one — an
// input at its instant-buy price, an output at its instant-sell price — and
// the guide price where the item had no fresh trade, saying so. Only
// Grand-Exchange-priced outputs pay the sale tax, so the outputs carry the tax
// and the total after it. A total row closes each table; an unpriced line is
// the em dash and makes its total unknown. `taxComputed` says whether the
// route works the tax out at all: a route that answers without the after-tax
// fields leaves those cells unknown too, never the before-tax figure in their
// place. The figures are in full (a player checks a line's exact price), the
// unit once in each header.
const ioColumns = ({ afterTax = false, taxComputed = true }) => [
  {
    key: 'item',
    label: 'Item',
    card: 'title',
    render: (item) => <ItemName name={item.name} wikiUrl={item.wiki_url} />
  },
  {
    key: 'quantity',
    label: 'Qty',
    numeric: true,
    render: (item) => formatNumber(item.quantity)
  },
  {
    key: 'price',
    label: 'Price (gp)',
    numeric: true,
    render: (item) => <Money value={basisPrice(item).value} showUnit={false} />
  },
  {
    // The label keeps to one line in a card's receipt (the spaces do not
    // break), where the figure beside it is long.
    key: 'basis',
    label: 'Kind\u00A0·\u00A0age',
    card: 'line',
    render: (item) => {
      const { value, kindAndAge } = basisPrice(item);
      return value === null || !kindAndAge ? <UnknownFigure /> : kindAndAge;
    }
  },
  {
    key: 'guide',
    label: 'Guide (gp)',
    numeric: true,
    card: 'line',
    render: (item) => <Money value={basisPrice(item).guide} showUnit={false} />
  },
  {
    key: 'total',
    label: 'Total (gp)',
    numeric: true,
    render: (item) => <Money value={priced(lineTotal(item))} showUnit={false} />
  },
  ...(afterTax
    ? [
        {
          key: 'tax',
          label: 'Tax (gp)',
          numeric: true,
          render: (item) => (
            <Money value={lineTax(item, { taxComputed })} showUnit={false} />
          )
        },
        {
          key: 'totalAfterTax',
          label: 'After tax (gp)',
          numeric: true,
          render: (item) => (
            <Money value={priced(lineTotal(item, { afterTax: true, taxComputed }))} showUnit={false} />
          )
        }
      ]
    : [])
];

const INPUT_COLUMNS = ioColumns({});

function IoTable({ label, items, columns, footer }) {
  return (
    <DataTable
      columns={columns}
      rows={items}
      rowKey={(item) => item.id}
      caption={label}
      sortable={false}
      footer={footer}
      empty={<p className="methods-caption">None</p>}
    />
  );
}

// The detail of one open method: its header (the name, what it is, the wiki
// link), the answers as a strip of Stats, the inputs and outputs, the
// requirements, and what the player can do with it. Every figure is the
// route's own, never recomputed here: recomputing would fold an unknown
// price in as 0 and show an exact lie.
function MethodDetail({ method, duplicating, message, onDuplicate, onShare }) {
  const inputs = method.inputs || [];
  const outputs = method.outputs || [];
  // Whether this answer works the tax out (the route answers taxPerIteration
  // with every method; null means the prices, not the field, are missing).
  const taxComputed = method.taxPerIteration !== undefined;
  const inputsTotal = listTotal(inputs);
  const outputsTotal = listTotal(outputs);
  const outputsAfterTax = listTotal(outputs, { afterTax: true, taxComputed });
  const outputsTax = listTax(outputs, { taxComputed });
  const outputColumns = ioColumns({ afterTax: true, taxComputed });
  const rate = method.iterations_per_hour;
  const rateKind = SOURCE_KIND[method.source] || 'stated rate';
  // What this method's figures are priced on: the real-time prices, naming
  // any item that fell back to the guide price, or the guide prices when none
  // priced from a trade. Empty for an older route that says nothing.
  const basisWords = methodBasisWords(method.price_basis);
  const priceWords = basisWords || 'guide prices';

  return (
    <div className="method-detail">
      <header className="method-header">
        <div className="method-header-main">
          <h4 className="detail-title">{method.name}</h4>
          <div className="method-badges">
            {method.skill && <Badge variant="gold">{method.skill}</Badge>}
            {method.intensity && <Badge>Intensity: {method.intensity}</Badge>}
            {/* Access and source are facts, not meanings: the neutral badge. */}
            <Badge>{method.members ? 'Members' : 'F2P'}</Badge>
            {SOURCE_BADGES[method.source] && <Badge>{SOURCE_BADGES[method.source]}</Badge>}
          </div>
        </div>
        {/* The detail's header carries the wiki link: an outline button. */}
        {method.wiki_url && <WikiLink href={method.wiki_url} className="ds-btn" />}
      </header>

      {method.description && <p className="method-description">{method.description}</p>}

      {/* The answers, each with its kind: the live figures computed from the
          real-time prices (what this method's own basis says, and any item on
          the guide price), and the wiki's own stated figure beside them. */}
      <ul className="stat-strip" aria-label="What the method makes">
        <li>
          <Stat
            label="Profit / hour after tax"
            value={<Money value={method.profitPerHourAfterTax} signed />}
            hint={
              <>
                <Badge>live-computed</Badge>
                <span>{priceWords}, GE tax taken off</span>
              </>
            }
          />
        </li>
        <li>
          <Stat
            label="Wiki's profit / hour"
            value={<Money value={method.stated_profit} />}
            hint={
              <>
                <Badge>wiki-stated</Badge>
                <span>the wiki&apos;s own prices</span>
              </>
            }
          />
        </li>
        <li>
          <Stat
            label="Profit / hour before tax"
            value={<Money value={method.profitPerHour} signed />}
            hint={<span>live-computed · {priceWords} · no tax taken off</span>}
          />
        </li>
        <li>
          <Stat
            label="Tax per iteration"
            value={<Money value={method.taxPerIteration} />}
            hint={
              <span>
                {isKnown(method.taxPerIteration) && method.taxPerIteration === 0
                  ? 'none: every output is exempt'
                  : 'Grand Exchange tax · 2% per item sold'}
              </span>
            }
          />
        </li>
        <li>
          <Stat
            label="Profit per iteration"
            value={<Money value={method.profitPerIterationAfterTax} signed />}
            hint={
              <span>
                after tax · <Money value={method.profitPerIteration} signed /> before tax
              </span>
            }
          />
        </li>
        <li>
          <Stat
            label="XP / hour"
            value={
              isKnown(method.xpPerHour) ? `${formatNumber(method.xpPerHour)} xp` : <UnknownFigure />
            }
            hint={
              <span>
                {rateKind}
                {isKnown(rate) ? ` · ${formatNumber(rate)} per hour` : ''}
              </span>
            }
          />
        </li>
      </ul>

      <div className="method-io">
        <div className="method-io-block">
          <h5 className="methods-label">Inputs ({inputs.length})</h5>
          <IoTable
            label="Inputs"
            items={inputs}
            columns={INPUT_COLUMNS}
            footer={
              <tr>
                <th scope="row" colSpan={5}>
                  Inputs total
                </th>
                <td className="data-table-num">
                  <Money value={inputsTotal} />
                </td>
              </tr>
            }
          />
        </div>
        <div className="method-io-block">
          <h5 className="methods-label">Outputs ({outputs.length})</h5>
          <IoTable
            label="Outputs"
            items={outputs}
            columns={outputColumns}
            footer={
              <tr>
                <th scope="row" colSpan={5}>
                  Outputs total
                </th>
                <td className="data-table-num">
                  <Money value={outputsTotal} />
                </td>
                <td className="data-table-num">
                  <Money value={outputsTax} />
                </td>
                <td className="data-table-num">
                  <Money value={outputsAfterTax} />
                </td>
              </tr>
            }
          />
        </div>
      </div>

      {(method.requirements || []).length > 0 && (
        <div className="method-block">
          <h5 className="methods-label">Requirements</h5>
          <RequirementChips requirements={method.requirements} />
        </div>
      )}

      <div className="method-actions">
        <button
          type="button"
          className="ds-btn ds-btn--primary"
          onClick={() => onDuplicate(method)}
          disabled={duplicating}
        >
          {duplicating && <span className="ds-btn-spinner" aria-hidden="true" />}
          {duplicating ? 'Duplicating…' : 'Duplicate to My Methods'}
        </button>
        <button type="button" className="ds-btn" onClick={() => onShare(method)}>
          Share
        </button>
        {method.source === 'custom' && (
          <Link to="/my-methods" className="ds-btn">
            Edit in My Methods
          </Link>
        )}
      </div>

      {message && (
        <div
          className={message.type === 'success' ? 'success-message' : 'error-message'}
          role={message.type === 'success' ? 'status' : 'alert'}
          aria-live={message.type === 'success' ? 'polite' : 'assertive'}
        >
          {message.text}
        </div>
      )}
    </div>
  );
}

// The compare panel: the open methods as tabs, the active one's detail under
// them, and the one close control — for the active tab, in the head, never
// inside a tab (a button inside a tab button is a control in a control).
// While a tab is open the region pins to the foot of the window and the list
// goes on scrolling above it (Methods.css); with nothing open it is an
// ordinary region under the list that teaches what it is for.
function CompareRegion({
  regionRef,
  onPointerEnter,
  onPointerLeave,
  tabs,
  activeTab,
  activeIndex,
  duplicating,
  message,
  onActivate,
  onClose,
  onDuplicate,
  onShare
}) {
  return (
    <div
      ref={regionRef}
      className={`methods-compare${activeTab ? ' is-open' : ''}`}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      <Section
        title="Compare"
        fill
        action={
          activeTab ? (
            <>
              <Badge>{tabs.length} open</Badge>
              <button type="button" className="ds-btn ds-btn--sm" onClick={() => onClose(activeTab.id)}>
                <XIcon size={14} />
                Close tab
              </button>
            </>
          ) : null
        }
      >
        {activeTab ? (
          <Tabs
            fill
            tabs={tabs.map((tab) => ({
              label: tab.method.name,
              content:
                tab.id === activeTab.id ? (
                  <MethodDetail
                    method={activeTab.method}
                    duplicating={duplicating}
                    message={message}
                    onDuplicate={onDuplicate}
                    onShare={onShare}
                  />
                ) : null
            }))}
            selectedIndex={activeIndex}
            onChange={(index) => onActivate(tabs[index].id)}
          />
        ) : (
          <EmptyState
            icon={CoinsIcon}
            title="Nothing open yet"
            hint="Open a method to read it here — open several to compare them."
          />
        )}
      </Section>
    </div>
  );
}

function Methods() {
  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this visit.
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The shell's data status: the page's own chip ages its figures against it,
  // and the page tells the shell when a fresh query has just re-read them.
  const { status, refresh: refreshStatus } = useMarketStatus();

  const [searchParams] = useSearchParams();

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [skill, setSkill] = useState('all');
  const [members, setMembers] = useState('all');
  const [origin, setOrigin] = useState('all');
  // Sort is owned by DataTable; the one key is mirrored here so the fetch (a
  // server-side sort) can follow it.
  const [sortKeys, setSortKeys] = useState(DEFAULT_SORT);
  const [offset, setOffset] = useState(0);
  // Bumped by Retry, and once when a harvest ends: the same query asked again.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  const fetchRef = useRef(0);

  const [harvest, setHarvest] = useState(NO_HARVEST);
  // Consecutive failed harvest-status polls: reset by a success (or a new
  // harvest), and the bound after which the page gives up following.
  const harvestPollFailures = useRef(0);

  // Detail tabs: one per OPEN method, in open order. lastActivated drives the
  // eviction cap without shuffling tabs around when the player re-activates one.
  const [openTabs, setOpenTabs] = useState([]);
  const [activeTabId, setActiveTabId] = useState(null);

  // Share: null = closed, otherwise the method's name and its link.
  const [sharing, setSharing] = useState(null);
  const [duplicatingId, setDuplicatingId] = useState(null);
  const [actionMessage, setActionMessage] = useState(null);

  // The deep link: the method the address names, asked for once per id.
  const methodParam = searchParams.get('method');
  const deepLinkKey =
    methodParam == null
      ? null
      : /^\d+$/.test(methodParam) && Number(methodParam) > 0
        ? Number(methodParam)
        : 'invalid';
  const [deepLink, setDeepLink] = useState(NO_DEEP_LINK);
  const [deepLinkAttempt, setDeepLinkAttempt] = useState(0);

  const compareRef = useRef(null);
  const mouseInsideCompareRef = useRef(false);
  // The Escape listener's effect is mount-scoped to the active tab: the ref
  // keeps the closeTab of the latest render.
  const closeTabRef = useRef(() => {});
  const focusTabAfterCloseRef = useRef(false);

  const openMethod = useCallback((method) => {
    setOpenTabs((previous) => {
      const now = Date.now();
      if (previous.some((tab) => tab.id === method.id)) {
        // Already open: refresh its copy from the row and bump its recency.
        return previous.map((tab) =>
          tab.id === method.id ? { ...tab, method, lastActivated: now } : tab
        );
      }
      const next = [...previous, { id: method.id, method, lastActivated: now }];
      // Cap: drop the least-recently-activated tab when exceeding the cap.
      while (next.length > MAX_OPEN_TABS) {
        let oldest = 0;
        for (let i = 1; i < next.length; i += 1) {
          if (next[i].lastActivated < next[oldest].lastActivated) oldest = i;
        }
        next.splice(oldest, 1);
      }
      return next;
    });
    setActiveTabId(method.id);
  }, []);

  const activateTab = useCallback((id) => {
    const now = Date.now();
    setActiveTabId(id);
    setOpenTabs((previous) =>
      previous.map((tab) => (tab.id === id ? { ...tab, lastActivated: now } : tab))
    );
  }, []);

  // Debounce the search box by 300ms into the fetch-effective `search` value.
  // Only text that changes the query starts a timer: the one that fires on
  // mount must never reset a list that has already moved on.
  const searchTerm = searchInput.trim();
  useEffect(() => {
    if (searchTerm === search) return undefined;
    const timer = setTimeout(() => {
      setSearch(searchTerm);
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchTerm, search]);

  // The filters as the request sends them. Computed in render, so the effect
  // below and the key its answer carries read the same values.
  const primarySort = sortKeys[0] || DEFAULT_SORT[0];
  const searchFilter = search || null;
  const membersFilter = members !== 'all' ? members : null;
  const originFilter = origin !== 'all' ? origin : null;
  const listKey = JSON.stringify([primarySort.name, primarySort.direction, searchFilter, skill, membersFilter, originFilter, offset]);
  const hasActiveFilters = Boolean(searchFilter) || skill !== 'all' || membersFilter !== null || originFilter !== null;

  useEffect(() => {
    const requestId = fetchRef.current + 1;
    fetchRef.current = requestId;

    const params = { sort: primarySort.name, direction: primarySort.direction, limit: PAGE_SIZE, offset };
    if (searchFilter) params.search = searchFilter;
    if (skill === GATHERING_VALUE) params.category = 'gathering';
    else if (skill !== 'all') params.skill = skill;
    if (membersFilter) params.members = membersFilter;
    if (originFilter) params.origin = originFilter;

    getMethods(params).then(
      (response) => {
        if (requestId !== fetchRef.current) return; // a newer request owns the list
        const data = response.data || {};
        setList({
          key: listKey,
          attempt,
          status: 'ready',
          methods: data.methods || [],
          total: data.total || 0,
          priceBasis: data.price_basis || null,
          message: null
        });
        // The open tabs take the fresh copy of their method (its prices); a
        // method no longer on this page keeps what was last known.
        const freshById = new Map((data.methods || []).map((entry) => [entry.id, entry]));
        setOpenTabs((previous) =>
          previous.map((tab) => {
            const fresh = freshById.get(tab.id);
            return fresh ? { ...tab, method: fresh } : tab;
          })
        );
        // This query has just re-read the catalogue: the shell's status can
        // age the page's figures from now.
        if (offset === 0) refreshStatus();
      },
      (err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Methods error:', err);
        setList({
          ...NO_LIST,
          key: listKey,
          attempt,
          status: 'error',
          message: getApiErrorMessage(err, 'Failed to load methods')
        });
      }
    );
    return () => {
      // A request still out when its effect is left belongs to no one.
      fetchRef.current += 1;
    };
  }, [listKey, offset, attempt, refreshStatus, primarySort.name, primarySort.direction, searchFilter, skill, membersFilter, originFilter]);

  // The answer shown is the one to the latest request: no answer yet is
  // loading, and anything else follows from that.
  const current = list.key === listKey && list.attempt === attempt ? list : NO_LIST;
  const loading = current.status === 'idle';
  const methods = current.status === 'ready' ? current.methods : [];
  const total = current.total;
  // What the list's figures are priced on: the response's basis, and the one
  // sentence that says it (the header's badge and note).
  const priceBasis = current.status === 'ready' ? current.priceBasis : null;
  const basisNote = describePriceBasis(priceBasis);
  const basisLabel = priceBasis && BASIS_LABEL[priceBasis.basis] ? BASIS_LABEL[priceBasis.basis] : null;

  // On mount, read the last run's outcome: a harvest already running is
  // followed, its failure is shown, and its stamp ages the wiki methods on
  // screen. The list itself is read above; a read never starts a harvest.
  useEffect(() => {
    let cancelled = false;
    getMethodsHarvestStatus()
      .then((response) => {
        if (cancelled) return;
        const status = response.data || {};
        setHarvest((previous) => ({
          ...previous,
          running: status.status === 'running',
          progress: status,
          error: status.status === 'error' ? HARVEST_FAILED_MESSAGE : null,
          lastHarvest: status.last_success?.harvested_at || previous.lastHarvest,
          statusUnavailable: false
        }));
      })
      .catch(() => {
        /* progress is cosmetic; ignore transient failures */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll harvest-status while a harvest runs. When it ends, the list is asked
  // again from its first page — once, not on a loop — whether it ended well
  // or badly. A poll that fails is not fatal on its own, but the bound of
  // consecutive failures stops the loop with the status unknown: the note
  // goes, the action is offered again, and nothing runs forever on a status
  // route that cannot answer.
  useEffect(() => {
    if (!harvest.running) return undefined;
    harvestPollFailures.current = 0;
    const interval = setInterval(() => {
      getMethodsHarvestStatus()
        .then((response) => {
          harvestPollFailures.current = 0;
          const status = response.data || {};
          if (status.status === 'running') {
            setHarvest((previous) => ({
              ...previous,
              progress: status,
              lastHarvest: status.last_success?.harvested_at || previous.lastHarvest,
              statusUnavailable: false
            }));
            return;
          }
          setHarvest((previous) => ({
            running: false,
            progress: status,
            error: status.status === 'error' ? HARVEST_FAILED_MESSAGE : null,
            lastHarvest: status.last_success?.harvested_at || previous.lastHarvest,
            statusUnavailable: false
          }));
          setOffset(0);
          setAttempt((n) => n + 1);
        })
        .catch(() => {
          // Keep polling through a single failure; at the bound, stop with the
          // status marked unavailable, as the mount read does.
          harvestPollFailures.current += 1;
          if (harvestPollFailures.current >= HARVEST_POLL_MAX_FAILURES) {
            setHarvest((previous) => ({ ...previous, running: false, statusUnavailable: true }));
          }
        });
    }, HARVEST_POLL_MS);
    return () => clearInterval(interval);
  }, [harvest.running]);

  // The deep link: /methods?method=<id> opens that method as the active tab
  // even when it is not on the current list page. Asked once per id and
  // attempt, so closing the tab does not reopen it; an id that is not a whole
  // positive number is not found, without a request.
  useEffect(() => {
    if (typeof deepLinkKey !== 'number') return undefined;
    let cancelled = false;
    getMethod(deepLinkKey).then(
      (response) => {
        if (cancelled) return;
        setDeepLink({ key: deepLinkKey, attempt: deepLinkAttempt, status: 'ready', message: null });
        openMethod(response.data.method);
      },
      (err) => {
        if (cancelled) return;
        console.error('Method deep link error:', err);
        setDeepLink({
          key: deepLinkKey,
          attempt: deepLinkAttempt,
          status: 'error',
          message: getApiErrorMessage(err, 'Method not found.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [deepLinkKey, deepLinkAttempt, openMethod]);

  const deepLinkError =
    deepLinkKey === 'invalid'
      ? 'Method not found.'
      : deepLink.key === deepLinkKey && deepLink.attempt === deepLinkAttempt && deepLink.status === 'error'
        ? deepLink.message
        : null;

  // The open tabs hold the last copy of each method shown: the list's answer
  // refreshes them in place (above), and a method no longer on the current
  // page keeps what was last known.
  const tabs = openTabs;
  const activeIndex = tabs.findIndex((tab) => tab.id === activeTabId);
  const activeTab = activeIndex === -1 ? null : tabs[activeIndex];
  // The compare region waits for the list to have something to open: an
  // empty or failed list teaches once, in its own state.
  const compareShown = activeTab !== null || methods.length > 0;

  // Closing hands the active seat to the neighbour that slides into the
  // closed tab's slot (the next tab, else the previous one, else none).
  const closeTab = (id) => {
    const index = openTabs.findIndex((tab) => tab.id === id);
    if (index === -1) return;
    const remaining = openTabs.filter((tab) => tab.id !== id);
    setOpenTabs(remaining);
    if (activeTabId === id) {
      setActiveTabId(remaining.length ? remaining[Math.min(index, remaining.length - 1)].id : null);
    }
    if (sharing && sharing.id === id) setSharing(null);
  };
  useEffect(() => {
    closeTabRef.current = closeTab;
  });

  // Escape closes the active tab, but only when the compare panel is involved
  // (the focus or the pointer is inside it) and no text field owns the
  // keystroke. The share dialog takes Escape first. When the focus was inside
  // the closed tab's content, it moves to the tab that took its place.
  useEffect(() => {
    if (activeTabId === null || sharing !== null) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      const pane = compareRef.current;
      if (!pane) return;
      const inside = pane.contains(document.activeElement) || mouseInsideCompareRef.current;
      if (!inside) return;
      const el = event.target;
      const tag = el && el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el && el.isContentEditable)) {
        return;
      }
      if (pane.querySelector('.tabs-panel')?.contains(document.activeElement)) {
        focusTabAfterCloseRef.current = true;
      }
      closeTabRef.current(activeTabId);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, sharing]);

  useEffect(() => {
    if (!focusTabAfterCloseRef.current) return;
    focusTabAfterCloseRef.current = false;
    compareRef.current?.querySelector('[role="tab"][aria-selected="true"]')?.focus();
  }, [openTabs]);

  const retryList = () => {
    setAttempt((n) => n + 1);
    setOffset(0);
  };

  // Every filter change lands back on the first page.
  const changeSkill = (event) => {
    setSkill(event.target.value);
    setOffset(0);
  };
  const changeMembers = (event) => {
    setMembers(event.target.value);
    setOffset(0);
  };
  const changeOrigin = (event) => {
    setOrigin(event.target.value);
    setOffset(0);
  };
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setSkill('all');
    setMembers('all');
    setOrigin('all');
    setOffset(0);
  };

  // On-demand wiki import. Reads never start a harvest (the backend serves
  // what is on disk), so the header's button is the page's only trigger
  // besides the startup refresh. A 409 means a harvest is already running
  // elsewhere — watch it instead of erroring.
  const handleHarvest = () => {
    setHarvest((previous) => ({ ...previous, error: null }));
    harvestMethods()
      .then(
        () => {
          setHarvest((previous) => ({ ...previous, running: true }));
        },
        (err) => {
          if (err?.response?.status === 409) {
            setHarvest((previous) => ({ ...previous, running: true }));
          } else {
            setHarvest((previous) => ({
              ...previous,
              error: getApiErrorMessage(err, 'Failed to start wiki method harvest.')
            }));
          }
        }
      )
      .then(() => getMethodsHarvestStatus())
      .then((response) => {
        const status = response.data || {};
        setHarvest((previous) => ({
          ...previous,
          progress: status,
          lastHarvest: status.last_success?.harvested_at || previous.lastHarvest,
          statusUnavailable: false
        }));
      })
      .catch(() => {
        // progress is cosmetic; ignore transient failures
      });
  };

  const handleDuplicate = async (method) => {
    if (duplicatingId) return;
    try {
      setDuplicatingId(method.id);
      setActionMessage(null);
      const response = await duplicateMethod(method.id);
      setActionMessage({
        type: 'success',
        text: `Duplicated "${method.name}" as "${response.data.method.name}". Open My Methods to edit it.`
      });
    } catch (err) {
      console.error('Duplicate error:', err);
      setActionMessage({
        type: 'error',
        text: getApiErrorMessage(err, 'Failed to duplicate method')
      });
    } finally {
      setDuplicatingId(null);
    }
  };

  const handleShare = (method) => {
    try {
      const url = buildShareLink(toSharePayload(method), window.location.origin);
      setSharing({ id: method.id, name: method.name, url });
    } catch (err) {
      console.error('Share encode error:', err);
      setActionMessage({
        type: 'error',
        text: err.message || 'Failed to build the share link'
      });
    }
  };

  // The harvest action is offered once on a screen: here while there are
  // methods to read, in the empty state when there is nothing yet, and as
  // the Retry when the last attempt failed.
  const showHarvestAction = harvest.error === null && methods.length > 0;
  const offerHarvest = harvest.error === null;

  let emptyNode;
  if (origin === 'wiki' && !(Boolean(searchFilter) || skill !== 'all' || membersFilter !== null)) {
    // Nothing harvested yet is the one empty that the harvest answers.
    emptyNode = (
      <EmptyState
        icon={CoinsIcon}
        title="No wiki methods yet"
        hint="Wiki recipes and money-making guides are harvested when the app starts and from Harvest from wiki."
        actionLabel={offerHarvest ? 'Harvest from wiki' : undefined}
        onAction={offerHarvest ? handleHarvest : undefined}
        actionDisabled={harvest.running}
      />
    );
  } else if (hasActiveFilters) {
    emptyNode = (
      <EmptyState
        icon={SearchXIcon}
        title="No methods match these filters"
        hint="Try clearing the search or picking a different skill."
        actionLabel="Clear filters"
        onAction={clearFilters}
      />
    );
  } else {
    emptyNode = (
      <EmptyState
        icon={CoinsIcon}
        title="No methods yet"
        hint="The built-in methods come with the app and the wiki's are harvested when it starts. If this stays empty, harvest from the wiki again."
        actionLabel={offerHarvest ? 'Harvest from wiki' : undefined}
        onAction={offerHarvest ? handleHarvest : undefined}
        actionDisabled={harvest.running}
      />
    );
  }

  // The counters belong to the last success, never to the latest run: live
  // progress carries the recipes it has imported so far (#885).
  const importedRecipes = harvest.progress?.progress?.imported_recipes || 0;

  const countText = hasActiveFilters
    ? `${formatNumber(total)} ${total === 1 ? 'method matches' : 'methods match'} the current filters`
    : `${formatNumber(total)} ${total === 1 ? 'method' : 'methods'}`;
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);

  return (
    <div className="methods-page">
      <PageHeader
        title="Methods"
        subtitle="Every method's profit an hour after tax, beside the wiki's own figure."
        attribution
        meta={
          <>
            {/* The age of the wiki methods on screen, and the harvest's own
                failure when its last attempt failed; the live figures are the
                real-time prices, aged by the chip beside the guide prices'. */}
            <DataStatus
              updatedAt={harvest.lastHarvest}
              failed={harvest.error !== null}
              unavailable={harvest.statusUnavailable && harvest.error === null}
              label="Wiki methods"
            />
            <PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />
            {/* The figures themselves age by the live snapshot when the
                real-time basis priced them; on the guide basis they are the
                guide prices, which the chip above already ages. */}
            {priceBasis?.basis === 'realtime' && (
              <PageDataStatus updatedAt={priceBasis.fetched_at} label={BASIS_LABEL.realtime} />
            )}
            {/* What every figure on the page is priced on: a fact, in the
                neutral badge, the rule as its tooltip. */}
            {basisLabel && methods.length > 0 && (
              <Badge title={priceBasis.assumptions || BASIS_ASSUMPTION} data-basis={priceBasis.basis}>
                {basisLabel}
              </Badge>
            )}
            {/* How wide the screen is. */}
            <span className="methods-count" aria-live="polite">
              {loading ? 'Loading methods…' : countText}
            </span>
          </>
        }
        actions={
          showHarvestAction ? (
            <button type="button" className="ds-btn" onClick={handleHarvest} disabled={harvest.running}>
              <RefreshIcon size={16} />
              Harvest from wiki
            </button>
          ) : null
        }
      />

      {/* The basis in one breath: inputs at instant-buy, outputs at
          instant-sell, the guide price where no fresh trade stood — or the
          guide price for everything when the feed could not price. */}
      {basisNote && methods.length > 0 && !loading && <Note>{basisNote}</Note>}

      {harvest.running && (
        <Note
          className="methods-harvest"
          role="status"
          icon={<span className="loading-spinner" aria-hidden="true" />}
        >
          Harvesting wiki methods… {STAGE_LABELS[harvest.progress?.stage] || 'starting'} (
          {formatNumber(importedRecipes)} imported)
          <button type="button" className="ds-btn ds-btn--sm methods-harvest-refresh" onClick={retryList}>
            Refresh list
          </button>
        </Note>
      )}

      {harvest.error !== null && <ErrorState message={harvest.error} onRetry={handleHarvest} />}

      {deepLinkError !== null && (
        <ErrorState message={deepLinkError} onRetry={() => setDeepLinkAttempt((n) => n + 1)} />
      )}

      <Panel label="Filters" className="methods-filters">        <div className="ds-toolbar">
          <Field label="Search methods" className="ds-toolbar-grow">
            <TextInput
              size="sm"
              icon={<SearchIcon size={14} />}
              placeholder="e.g. Iron arrows"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
          </Field>
          <Field label="Source">
            <Select size="sm" value={origin} onChange={changeOrigin} options={ORIGIN_OPTIONS} />
          </Field>
          <Field label="Skill">
            <Select size="sm" value={skill} onChange={changeSkill} options={SKILL_SELECT_OPTIONS} />
          </Field>
          <Field label="Members">
            <Select size="sm" value={members} onChange={changeMembers} options={MEMBERS_OPTIONS} />
          </Field>
          {/* With nothing to show, the empty state carries this action itself
              (after an error there is only the Retry, so it stays here). */}
          {hasActiveFilters && (methods.length > 0 || current.status === 'error') && (
            <button type="button" className="ds-btn ds-btn--sm" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
      </Panel>

      <div className="methods-list">
        <DataTable
          className="methods-table"
          columns={COLUMNS}
          rows={methods}
          caption="Methods"
          defaultSort={DEFAULT_SORT}
          maxSortKeys={1}
          onSortChange={(keys) => {
            setSortKeys(keys);
            setOffset(0);
          }}
          onRowClick={openMethod}
          selectedKey={activeTabId}
          rowActionLabel="Open this method"
          rowActionHeader="Open"
          arrangement={arrangement}
          onArrangementChange={setView}
          loading={loading}
          loadingLabel="Loading methods"
          error={
            current.status === 'error' ? <ErrorState message={current.message} onRetry={retryList} /> : null
          }
          empty={emptyNode}
        />

        {!loading && methods.length > 0 && (
          <nav className="methods-pagination" aria-label="Methods pages">
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              disabled={offset === 0}
            >
              <ArrowLeftIcon size={14} />
              Previous
            </button>
            <span className="methods-caption">
              Showing {pageStart}–{pageEnd} of {formatNumber(total)} {total === 1 ? 'method' : 'methods'}
            </span>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              onClick={() => setOffset(offset + PAGE_SIZE)}
              disabled={offset + PAGE_SIZE >= total}
            >
              Next
              <ArrowRightIcon size={14} />
            </button>
          </nav>
        )}
      </div>

      {compareShown && (
        <CompareRegion
          regionRef={compareRef}
          onPointerEnter={() => {
            mouseInsideCompareRef.current = true;
          }}
          onPointerLeave={() => {
            mouseInsideCompareRef.current = false;
          }}
          tabs={tabs}
          activeTab={activeTab}
          activeIndex={activeIndex}
          duplicating={duplicatingId === activeTab?.id}
          message={actionMessage}
          onActivate={activateTab}
          onClose={closeTab}
          onDuplicate={handleDuplicate}
          onShare={handleShare}
        />
      )}

      {sharing && <ShareLinkDialog name={sharing.name} url={sharing.url} onClose={() => setSharing(null)} />}
    </div>
  );
}

export default Methods;
