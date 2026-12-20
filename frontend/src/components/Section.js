import { useLayout } from '../context/LayoutContext';
import Card from './Card';
import Panel from './Panel';
import '../styles/Section.css';

// One region of a page, in its layout's own shared container: a Card in the
// Cards layout, a Panel in Panels, and a flat dense section in Ledger (the
// look of that one is Section.css). The content inside never changes between
// layouts; `title` and `action` fill the container's one-row head, and `busy`
// marks a region whose answer is being replaced while the old one stays.
function Section({ title, action, children, className = '', busy = false }) {
  const { layout } = useLayout();
  const content = (
    <div className="section-body" aria-busy={busy || undefined}>
      {children}
    </div>
  );

  if (layout === 'cards') {
    return (
      <Card title={title} action={action} className={className}>
        {content}
      </Card>
    );
  }
  if (layout === 'panels') {
    return (
      <Panel title={title} action={action} className={className}>
        {content}
      </Panel>
    );
  }
  return (
    <section className={`section--ledger ${className}`.trim()} aria-busy={busy || undefined}>
      {(title != null || action != null) && (
        <header className="section-ledger-head">
          {title != null && <h3 className="section-ledger-title">{title}</h3>}
          {action}
        </header>
      )}
      {content}
    </section>
  );
}

export default Section;
