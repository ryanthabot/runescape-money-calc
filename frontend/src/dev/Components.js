import { formatGp, formatGpSigned, formatNumber } from '../money';
import Badge from '../components/Badge';
import Stat from '../components/Stat';
import Card from '../components/Card';
import Panel from '../components/Panel';
import Tabs from '../components/Tabs';
import ErrorState from '../components/ErrorState';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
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
        <Card title="Card one" body="First card body." />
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

export default function DevComponents() {
  return (
    <div className="dev-components">
      <h1>Shared components</h1>
      <LedgerArrangement />
      <CardsArrangement />
      <PanelsArrangement />
    </div>
  );
}

export { DevComponents };
export const SharedComponents = DevComponents;
export const Components = DevComponents;
export const ComponentShowcase = DevComponents;