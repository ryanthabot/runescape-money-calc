import { useState } from 'react';
import { formatGp, formatGpSigned, formatNumber } from '../money';
import Badge from '../components/Badge';
import Stat from '../components/Stat';
import Card from '../components/Card';
import Panel from '../components/Panel';
import Tabs from '../components/Tabs';
import ErrorState from '../components/ErrorState';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import MoneyInput from '../components/MoneyInput';
import Modal from '../components/Modal';
import { Field, TextInput, Select, Checkbox } from '../components/FormControls';
import { SearchIcon } from '../components/icons';
import '../styles/components.css';

function LedgerArrangement() {
  return (
    <section aria-labelledby="ledger-heading">
      <h2 id="ledger-heading">Ledger arrangement</h2>
      <div className="dev-metrics">
        <Stat label="Tracked items" value={formatNumber(42)} hint="sample" />
        <Stat label="Gainers" value="12" />
        <Stat label="Losers" value="8" />
      </div>
      <div className="dev-card">
        <table className="dev-table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Trend</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                Abyssal whip <Badge variant="success">{formatGpSigned(1200, { compact: true })}</Badge>
              </td>
              <td>
                <Badge variant="gold">gold</Badge>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <Tabs
        tabs={[
          { label: 'Overview', content: 'Ledger overview panel content.' },
          { label: 'Details', content: 'Ledger details panel content.' },
        ]}
      />
    </section>
  );
}

function CardsArrangement() {
  return (
    <section aria-labelledby="cards-heading">
      <h2 id="cards-heading">Cards arrangement</h2>
      <Card hero title="Hero card" action={<button type="button">Action</button>}>
        Hero body content.
      </Card>
      <div className="dev-card-grid">
        <Card title="Card one">First card body.</Card>
        <Card title={<>Card two <Badge variant="warning">warning</Badge></>}>
          Card body.
        </Card>
      </div>
      <Tabs
        tabs={[
          { label: 'Tab A', content: 'Cards tab A.' },
          { label: 'Tab B', content: 'Cards tab B.' },
        ]}
      />
    </section>
  );
}

function PanelsArrangement() {
  return (
    <section aria-labelledby="panels-heading">
      <h2 id="panels-heading">Panels arrangement</h2>
      <div className="dev-panel-grid">
        <Panel title="Panel one" wide>
          <Stat label="Value" value={formatGp(1000)} hint="hint text" />
        </Panel>
        <Panel title="Panel two" action={<button type="button">Action</button>}>
          Panel body.
        </Panel>
      </div>
      <ErrorState message="Something went wrong." onRetry={() => {}} />
      <EmptyState title="Nothing here" hint="Try again." />
      <SkeletonList rows={3} />
    </section>
  );
}

function FormControlsArrangement() {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [category, setCategory] = useState('');
  const [members, setMembers] = useState(false);
  return (
    <section aria-labelledby="forms-heading">
      <h2 id="forms-heading">Form controls</h2>
      <Field label="Item name" hint="Type at least three letters.">
        <TextInput
          icon={<SearchIcon size={14} />}
          placeholder="Abyssal whip"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Min price" error="Enter a price like 500k or 2.5m.">
        <TextInput placeholder="any" value={price} onChange={(e) => setPrice(e.target.value)} />
      </Field>
      <Field label="Min price from MoneyInput">
        <MoneyInput onValueChange={() => {}} />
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
    </section>
  );
}

function ModalArrangement() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [collection, setCollection] = useState('Flips');
  return (
    <section aria-labelledby="modal-heading">
      <h2 id="modal-heading">Modal</h2>
      <button type="button" className="modal-primary-btn" onClick={() => setOpen(true)}>
        Open modal
      </button>
      {open && (
        <Modal
          title="Add a saved item"
          className="modal-dialog--form"
          onClose={() => setOpen(false)}
          footer={
            <>
              <button type="button" className="modal-cancel-btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="modal-primary-btn" onClick={() => setOpen(false)}>
                Save
              </button>
            </>
          }
        >
          <Field label="Item name">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Collection" hint="Where the item is stored.">
            <Select
              value={collection}
              onChange={(e) => setCollection(e.target.value)}
              options={['Flips', 'Drops']}
            />
          </Field>
        </Modal>
      )}
    </section>
  );
}

export default function DevComponents() {
  return (
    <div className="dev-components">
      <h1>Shared components</h1>
      <LedgerArrangement />
      <CardsArrangement />
      <PanelsArrangement />
      <FormControlsArrangement />
      <ModalArrangement />
    </div>
  );
}

export { DevComponents };
export const SharedComponents = DevComponents;
export const Components = DevComponents;
export const ComponentShowcase = DevComponents;
