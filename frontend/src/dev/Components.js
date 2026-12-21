import { useId, useState } from 'react';
import { formatGp, formatNumber } from '../money';
import Badge from '../components/Badge';
import Card from '../components/Card';
import Change from '../components/Change';
import { DataStatus } from '../components/DataStatus';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import ItemIcon from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import Money from '../components/Money';
import Note from '../components/Note';
import Panel from '../components/Panel';
import SkeletonList from '../components/SkeletonList';
import Stat from '../components/Stat';
import Tabs from '../components/Tabs';
import MoneyInput from '../components/MoneyInput';
import Modal from '../components/Modal';
import ConfirmModal from '../components/ConfirmModal';
import { Field, TextInput, Select, Checkbox, Fieldset } from '../components/FormControls';
import ChoiceCard from '../components/ChoiceCard';
import { ClockIcon, SearchIcon, StarIcon } from '../components/icons';
import { SAMPLE_ITEMS } from '../mockups/sampleData';
import '../styles/components.css';
import './Components.css';
// Dev-only, so they travel with this page's chunk and never with a player's.
// Each is scoped to its own html[data-layout], so only the chosen one applies.
import './layouts/cards.css';
import './layouts/ledger.css';
import './layouts/panels.css';

// Dev-only showcase of the shared components (Goal 4): what each part looks
// like in both themes, and how the same parts compose. The "arrangement"
// sections are fixed samples of the three layouts; the form sections take
// part in the layout setting itself, through ./layouts/<layout>.css.

const noop = () => {};

const TREND = {
  up: { variant: 'success', label: 'Up' },
  down: { variant: 'error', label: 'Down' },
  neutral: { variant: 'neutral', label: 'Flat' },
};

const trendBadge = (trend) => <Badge variant={TREND[trend].variant}>{TREND[trend].label}</Badge>;

function Section({ title, intro, children }) {
  const id = useId();
  return (
    <section className="dev-section" aria-labelledby={id}>
      <div className="dev-section-head">
        <h2 id={id} className="dev-section-title">
          {title}
        </h2>
        {intro && <p className="dev-section-intro">{intro}</p>}
      </div>
      {children}
    </section>
  );
}

function Action({ children }) {
  return (
    <button type="button" className="ds-btn ds-btn--sm" onClick={noop}>
      {children}
    </button>
  );
}

/* ---- Samples: how the parts compose in each layout ------------------------ */

function LedgerArrangement() {
  return (
    <Section title="Ledger arrangement" intro="A stat strip, a dense table with status chips, tabs under it: every row on one line.">
      <div className="dev-stat-strip">
        <Stat label="Tracked items" value={formatNumber(42)} hint="sample data" />
        <Stat label="Gainers" value="12" />
        <Stat label="Losers" value="8" />
        <Stat label="Total value" value={formatGp(212745, { compact: true })} />
      </div>
      <div className="dev-table-wrap">
        <table className="dev-table">
          <caption>Top movers</caption>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col" className="dev-num">
                Price
              </th>
              <th scope="col" className="dev-num">
                Volume
              </th>
              <th scope="col">Trend</th>
            </tr>
          </thead>
          <tbody>
            {SAMPLE_ITEMS.slice(0, 4).map((item) => (
              <tr key={item.id}>
                <td>{item.name}</td>
                <td className="dev-num">{formatGp(item.price)}</td>
                <td className="dev-num">{formatNumber(item.volume, { compact: true })}</td>
                <td>{trendBadge(item.trend)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Tabs
        tabs={[
          { label: 'Overview', content: 'Prices are live; the wiki states its own figures beside them.' },
          { label: 'Details', content: 'Volume, high alch and the buy limit for every item above.' },
        ]}
      />
    </Section>
  );
}

function CardsArrangement() {
  const total = SAMPLE_ITEMS.slice(0, 4).reduce((sum, item) => sum + item.price, 0);
  return (
    <Section title="Cards arrangement" intro="A hero card carries the headline; the grid under it carries one thing per card.">
      <Card
        hero
        title="Saved items"
        action={
          <button type="button" className="ds-btn ds-btn--sm ds-btn--primary" onClick={noop}>
            Add item
          </button>
        }
      >
        <p className="dev-hero-value">{formatGp(total)}</p>
        <p className="dev-muted">4 items at live prices, before tax.</p>
      </Card>
      <div className="dev-card-grid">
        {SAMPLE_ITEMS.slice(0, 3).map((item) => (
          <Card key={item.id} title={item.name} action={trendBadge(item.trend)}>
            <p className="dev-value">{formatGp(item.price)}</p>
            <p className="dev-muted">
              High alch {formatGp(item.highAlch)} · limit {formatNumber(item.buyLimit, { compact: true })}
            </p>
          </Card>
        ))}
      </div>
      <Tabs
        tabs={[
          { label: 'All', content: 'Every saved item, by last price.' },
          { label: 'Gainers', content: 'The two items whose price went up today.' },
          { label: 'Losers', content: 'The one item whose price went down today.' },
        ]}
      />
    </Section>
  );
}

function PanelsArrangement() {
  return (
    <Section title="Panels arrangement" intro="A dashboard of panels: a wide one leads, the rest fill the row.">
      <div className="dev-panel-grid">
        <Panel title="Top movers" wide>
          <div className="dev-stat-strip">
            <Stat label="Abyssal whip" value={formatGp(142350, { compact: true })} hint={formatGp(1200, { compact: true }) + ' today'} />
            <Stat label="Dragon bones" value={formatGp(3420, { compact: true })} hint="up today" />
            <Stat label="Rune platebody" value={formatGp(38720, { compact: true })} hint="down today" />
          </div>
        </Panel>
        <Panel title="Watchlist" action={<Action>Refresh</Action>}>
          <p className="dev-muted">4 items · last checked a minute ago</p>
        </Panel>
        <Panel title="Collections" action={<Action>New</Action>}>
          <p className="dev-muted">Flips, Drops and Bossing.</p>
        </Panel>
      </div>
    </Section>
  );
}

/* ---- The figures (slice 1) --------------------------------------------------
   Sample times are fixed, so every chip reads the same on each visit. */
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SAMPLE_NOW = new Date(2026, 11, 19, 14, 5).getTime();
const ago = (ms) => new Date(SAMPLE_NOW - ms).toISOString();
const WHIP_WIKI = 'https://runescape.wiki/w/Abyssal_whip';

function pill(name, meta, { icon = null, wikiUrl = WHIP_WIKI } = {}) {
  return (
    <span className="rs-pill" key={name}>
      {icon && <ItemIcon src={icon} name={name} className="rs-pill-icon" />}
      <ItemName className="rs-pill-name" name={name} wikiUrl={wikiUrl} />
      {meta}
    </span>
  );
}

function FiguresArrangement() {
  const index = (name, price, change, changePct) => ({ name, price, change, changePct });
  const indexes = [
    index('Common Trade Index', '1,234.56', 12.27, 1.2),
    index('Food Index', '98.3', -0.4, -0.4),
    index('Herb Index', '80.12', 0, 0),
    index('Log Index', '120', 5, 4.35),
    index('Metal Index', '298', 5, 1.71),
    index('Rune Index', '42.5', null, null)
  ];
  return (
    <Section
      title="Figures"
      intro="Change, Money and the data status: every figure in the mono face, colour only for meaning, an unknown as a dash — never 0."
    >
      <div className="dev-figure-grid">
        <div className="dev-figure-group">
          <h3 className="dev-figure-title">Change: always a sign and a percent</h3>
          <div className="dev-badge-row">
            <Change value={12.27} percent={1.2} />
            <Change value={-5} percent={-5.88} />
            <Change percent={12.34} />
            <Change percent={-5} />
            <Change value={0} percent={0} />
            <Change percent={-0.04} />
            <Change value={null} percent={null} />
            <Change value={1234} percent={2.1} money />
            <Change value={-1230000} percent={-3.4} money compact />
          </div>
          <div className="dev-badge-row">
            <Change value={5} percent={1.71} chip />
            <Change value={-5} percent={-1.71} chip />
            <Change value={120} percent={0} chip />
            <Change percent={null} chip />
          </div>
        </div>
        <div className="dev-figure-group">
          <h3 className="dev-figure-title">Money: money.js&rsquo;s formats</h3>
          <div className="dev-badge-row">
            <Money value={1042371} />
            <Money value={13900000} compact />
            <Money value={1042371} showUnit={false} />
            <span className="dev-muted">with the unit in the column header</span>
            <Money value={1234} signed />
            <Money value={-1234} signed compact />
            <Money value={0} />
            <Money value={null} />
          </div>
          <p className="dev-hero-value">
            <Money value={212745000} emphasis />
          </p>
          <p className="dev-muted">The gold sheen is for a total the player owns. A price never wears it.</p>
        </div>
        <div className="dev-figure-group">
          <h3 className="dev-figure-title">Data status: a dot that turns amber</h3>
          <div className="dev-badge-row">
            <DataStatus updatedAt={ago(2 * MINUTE)} now={SAMPLE_NOW} />
            <DataStatus updatedAt={ago(3 * DAY)} now={SAMPLE_NOW} />
            <DataStatus updatedAt={ago(HOUR)} failed now={SAMPLE_NOW} />
            <DataStatus updatedAt={null} now={SAMPLE_NOW} />
            <DataStatus unavailable />
            <DataStatus updatedAt={ago(70 * MINUTE)} now={SAMPLE_NOW} label="Guide prices" />
          </div>
        </div>
        <div className="dev-figure-group">
          <h3 className="dev-figure-title">A stat strip: a Stat&rsquo;s value is a figure</h3>
          <ul className="stat-strip">
            {indexes.map((entry) => (
              <li key={entry.name}>
                <Stat
                  label={entry.name}
                  value={entry.price}
                  hint={
                    <>
                      <Change value={entry.change} percent={entry.changePct} />
                      <span>updated 3 hr ago</span>
                    </>
                  }
                />
              </li>
            ))}
          </ul>
        </div>
        <div className="dev-figure-group">
          <h3 className="dev-figure-title">Pills and notes</h3>
          <div className="dev-badge-row">
            {pill('Abyssal whip', <span className="rs-pill-meta">1.23m vol</span>)}
            {pill('Clean ranarr', <Change className="rs-pill-meta" percent={-12.34} />)}
            {pill('Dragon bones', <span className="rs-pill-meta">890k vol</span>, { wikiUrl: null })}
          </div>
          <Note icon={<ClockIcon size={16} />}>
            Price history builds up while the app runs (hourly snapshots) — deviations unlock after a
            couple of days.
          </Note>
          <Note role="status" icon={<span className="loading-spinner" aria-hidden="true" />}>
            Building price history: 12/100 top items backfilled — deviation rankings unlock as history
            fills in.
          </Note>
        </div>
      </div>
    </Section>
  );
}

/* ---- Small parts ----------------------------------------------------------- */

function BadgesArrangement() {
  return (
    <Section title="Badges and stats" intro="Colour only for meaning: a chip is neutral, gold, or one of the three statuses.">
      <div className="dev-badge-row">
        <Badge>Curated</Badge>
        <Badge variant="gold">Verified</Badge>
        <Badge variant="success">+1.2k</Badge>
        <Badge variant="warning">Stale</Badge>
        <Badge variant="error">Outdated</Badge>
      </div>
      <div className="dev-stat-strip">
        <Stat label="Profit per hour" value={formatGp(2850000, { compact: true })} hint="live-computed" />
        <Stat label="Wiki states" value={formatGp(2700000, { compact: true })} hint="wiki-stated" />
        <Stat label="Difference" value="+5.6%" />
      </div>
    </Section>
  );
}

function TabsArrangement() {
  return (
    <Section title="Tabs" intro="Underline tabs: the arrow keys move, Home and End jump, one tab stop.">
      <Tabs
        tabs={[
          { label: 'All sources', content: 'Every method, ranked by live profit per hour.' },
          { label: 'Wiki', content: 'Methods the wiki states, with its own figure beside ours.' },
          { label: 'Mine', content: 'Your own methods, with the assumptions you set.' },
        ]}
      />
    </Section>
  );
}

function StatesArrangement() {
  return (
    <Section title="States" intro="An error offers a retry; an empty state teaches the next action; a skeleton stands in for a list.">
      <div className="dev-states-grid">
        <ErrorState message="The RuneScape Wiki did not answer." onRetry={noop} />
        <EmptyState
          icon={StarIcon}
          title="No saved items yet"
          hint="Open an item and choose Save to track its price here."
          actionLabel="Search items"
          onAction={noop}
        />
        <SkeletonList rows={3} />
      </div>
    </Section>
  );
}

/* ---- Form controls --------------------------------------------------------- */

function FormControlsArrangement() {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [members, setMembers] = useState(false);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('All items');
  const [showcaseLayout, setShowcaseLayout] = useState('cards');
  return (
    <Section title="Form controls" intro="A label over the control, a hint under it; an error takes the hint's line. The same fields arrange themselves by the layout setting.">
      <div className="dev-form">
        <div className="dev-form-group">
          <h3 className="dev-form-group-title">Item</h3>
          <Field label="Item name" hint="Type at least three letters.">
            <TextInput
              icon={<SearchIcon size={14} />}
              placeholder="Abyssal whip"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Category">
            <Select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              options={['Weapons', 'Armour', 'Materials']}
            />
          </Field>
          <Checkbox
            label="Members only"
            description="Hide free-to-play items."
            checked={members}
            onChange={(e) => setMembers(e.target.checked)}
          />
        </div>
        <div className="dev-form-group">
          <h3 className="dev-form-group-title">Price</h3>
          <Field label="Min price" hint="Like 500k or 2.5m. Try a price that does not parse.">
            <MoneyInput className="ds-input" onValueChange={noop} />
          </Field>
          <Field label="Max price" error="Enter a price like 500k or 2.5m.">
            <TextInput value="1o million" onChange={noop} />
          </Field>
        </div>
        {/* A choice card: a radio whose whole card is the label, with an
            optional figure on top; the page arranges the cards. */}
        <div className="dev-form-group">
          <h3 className="dev-form-group-title">Choice</h3>
          <Fieldset label="Layout" hint="The whole card is the radio: its name, its description and its picture.">
            <div className="dev-choice-cards">
              <ChoiceCard
                name="dev-layout"
                value="cards"
                checked={showcaseLayout === 'cards'}
                onChange={() => setShowcaseLayout('cards')}
                figure={<span className="dev-choice-figure" />}
                title="Cards"
                description="A hero card and a card grid."
                badge={<Badge variant="gold">Default</Badge>}
              />
              <ChoiceCard
                name="dev-layout"
                value="ledger"
                checked={showcaseLayout === 'ledger'}
                onChange={() => setShowcaseLayout('ledger')}
                figure={<span className="dev-choice-figure" />}
                title="Ledger"
                description="Dense tables with every row on one line."
              />
              <ChoiceCard
                name="dev-layout"
                value="panels"
                checked={showcaseLayout === 'panels'}
                onChange={() => setShowcaseLayout('panels')}
                figure={<span className="dev-choice-figure" />}
                title="Panels"
                description="A multi-column dashboard of panels."
                disabled
              />
            </div>
          </Fieldset>
        </div>
      </div>
      {/* The shared toolbar: small fields on one row, the search taking the free width. */}
      <div className="ds-toolbar" role="group" aria-label="Dense toolbar">
        <Field label="Search" className="ds-toolbar-grow">
          <TextInput
            size="sm"
            icon={<SearchIcon size={14} />}
            placeholder="Abyssal whip"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </Field>
        <Field label="Max price">
          <MoneyInput className="ds-input ds-sm" placeholder="any" onValueChange={noop} />
        </Field>
        <Field label="Scope">
          <Select
            size="sm"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            options={['All items', 'Members', 'Free to play']}
          />
        </Field>
        <button type="button" className="ds-btn ds-btn--sm" onClick={noop}>
          Clear filters
        </button>
        <button type="button" className="ds-btn ds-btn--sm ds-btn--primary" onClick={noop}>
          Apply
        </button>
      </div>
    </Section>
  );
}

/* Every control in its four states. The captions are for the eye; each
   control is named after its row and state for assistive technology. */

const STATES = ['Default', 'Focus', 'Error', 'Disabled'];
const stateLabel = (row, state) => `${row}, ${state.toLowerCase()}`;

const STATE_ROWS = [
  {
    name: 'Text input',
    render: (state) => (
      <Field
        className="dev-state-field"
        label={stateLabel('Text input', state)}
        error={state === 'Error' ? 'Enter an item name.' : undefined}
      >
        <TextInput
          value=""
          placeholder="Abyssal whip"
          onChange={noop}
          disabled={state === 'Disabled'}
        />
      </Field>
    ),
  },
  {
    name: 'Text input with icon',
    render: (state) => (
      <Field
        className="dev-state-field"
        label={stateLabel('Text input with icon', state)}
        error={state === 'Error' ? 'Enter at least three letters.' : undefined}
      >
        <TextInput
          icon={<SearchIcon size={14} />}
          value=""
          placeholder="Search items"
          onChange={noop}
          disabled={state === 'Disabled'}
        />
      </Field>
    ),
  },
  {
    name: 'Select',
    render: (state) => (
      <Field
        className="dev-state-field"
        label={stateLabel('Select', state)}
        error={state === 'Error' ? 'Choose a category.' : undefined}
      >
        <Select
          value=""
          onChange={noop}
          disabled={state === 'Disabled'}
          options={[{ value: '', label: 'Choose…' }, 'Weapons', 'Armour', 'Materials']}
        />
      </Field>
    ),
  },
  {
    name: 'Money input',
    render: (state) => (
      <Field
        className="dev-state-field"
        label={stateLabel('Money input', state)}
        error={state === 'Error' ? 'Enter a price like 500k or 2.5m.' : undefined}
      >
        <MoneyInput className="ds-input" onValueChange={noop} disabled={state === 'Disabled'} />
      </Field>
    ),
  },
];

function CheckboxStateRow() {
  const captionId = useId();
  return (
    <div className="dev-state-row">
      <h3 className="dev-state-name">Checkbox</h3>
      {STATES.map((state, index) => (
        <div className="dev-state-cell" key={state}>
          <span className="dev-state-caption" id={`${captionId}-${index}`}>
            {state}
          </span>
          <Checkbox
            label="Members only"
            checked={state === 'Focus'}
            onChange={noop}
            aria-describedby={`${captionId}-${index}`}
            aria-invalid={state === 'Error' ? 'true' : undefined}
            disabled={state === 'Disabled'}
          />
        </div>
      ))}
    </div>
  );
}

function ControlStatesArrangement() {
  return (
    <Section title="Control states" intro="Default, focused, invalid and disabled. Tab into the second column to see the focus ring.">
      <div className="dev-states">
        {STATE_ROWS.map((row) => (
          <div className="dev-state-row" key={row.name}>
            <h3 className="dev-state-name">{row.name}</h3>
            {STATES.map((state) => (
              <div className="dev-state-cell" key={state}>
                <span className="dev-state-caption" aria-hidden="true">
                  {state}
                </span>
                {row.render(state)}
              </div>
            ))}
          </div>
        ))}
        <CheckboxStateRow />
      </div>
    </Section>
  );
}

/* ---- Dialogs --------------------------------------------------------------- */

function ModalArrangement() {
  const [formOpen, setFormOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [name, setName] = useState('');
  const [collection, setCollection] = useState('Flips');
  const [pin, setPin] = useState(false);
  const [tried, setTried] = useState(false);
  const nameError = tried && name.trim().length < 3 ? 'Enter at least three letters.' : undefined;
  const closeForm = () => setFormOpen(false);
  const save = () => {
    if (name.trim().length < 3) setTried(true);
    else closeForm();
  };
  // Delete "works" for a moment, so the busy state has something to stand for.
  const deleteCollection = () => {
    setConfirmBusy(true);
    window.setTimeout(() => {
      setConfirmBusy(false);
      setConfirmOpen(false);
    }, 1500);
  };
  return (
    <Section title="Modal" intro="A dialog frames the whole window: a form reads from the left, a destructive question stands in the middle.">
      <div className="dev-actions">
        <button type="button" className="ds-btn ds-btn--primary" onClick={() => setFormOpen(true)}>
          Open modal
        </button>
        <button type="button" className="ds-btn" onClick={() => setConfirmOpen(true)}>
          Open confirm
        </button>
      </div>
      {formOpen && (
        <Modal
          title="Add a saved item"
          icon={<StarIcon size={18} />}
          onClose={closeForm}
          footer={
            <>
              <button type="button" className="ds-btn" onClick={closeForm}>
                Cancel
              </button>
              <button type="button" className="ds-btn ds-btn--primary" onClick={save}>
                Save
              </button>
            </>
          }
        >
          <Field label="Item name" hint="Type at least three letters." error={nameError}>
            <TextInput
              icon={<SearchIcon size={14} />}
              placeholder="Abyssal whip"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Collection" hint="Where the item is stored.">
            <Select
              value={collection}
              onChange={(e) => setCollection(e.target.value)}
              options={['Flips', 'Drops', 'Bossing']}
            />
          </Field>
          <Checkbox
            label="Pin to top"
            description="Pinned items stay at the top of the list."
            checked={pin}
            onChange={(e) => setPin(e.target.checked)}
          />
        </Modal>
      )}
      {confirmOpen && (
        <ConfirmModal
          title="Delete collection?"
          message="Flips holds 12 saved items and their alerts. This cannot be undone."
          confirmLabel="Delete"
          busy={confirmBusy}
          onConfirm={deleteCollection}
          onCancel={() => setConfirmOpen(false)}
        />
      )}
    </Section>
  );
}

export default function DevComponents() {
  return (
    <div className="dev-showcase">
      <header className="dev-showcase-head">
        <h1 className="page-title">Shared components</h1>
        <p className="dev-intro">
          The design system&apos;s parts on one page, with sample data. Nothing here calls the backend.
        </p>
      </header>
      <FormControlsArrangement />
      <FiguresArrangement />
      <ControlStatesArrangement />
      <ModalArrangement />
      <TabsArrangement />
      <BadgesArrangement />
      <StatesArrangement />
      <CardsArrangement />
      <LedgerArrangement />
      <PanelsArrangement />
    </div>
  );
}

export { DevComponents };
export const SharedComponents = DevComponents;
export const Components = DevComponents;
export const ComponentShowcase = DevComponents;
