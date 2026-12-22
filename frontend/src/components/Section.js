import { useAppLayout } from '../context/LayoutContext';
import Card from './Card';
import Panel from './Panel';
import '../styles/Section.css';

// One region of a page, in its layout's own shared container: a Card in
// the Cards layout, a Panel in Panels, and a flat dense section in Ledger (the
// look of that one is Section.css). The content never changes between
// layouts; `title`, an optional `caption` (one quiet line under the title
// that says what the region's figures are) and `action` fill the container's
// one-row head, and `busy` marks a region whose answer is being replaced
// while the old one stays. `hero` is the tile that leads a page — the summary
// the player came for — on the secondary surface a level up (Ledger keeps it
// flat like every sheet).
//
// `fill` makes the region take the height its parent gives it (the page sets
// that height) and its body fill what is left, so something inside the body
// can keep a head of its own over a part that scrolls (a tabbed panel).
// `scroll`, with `fill`, makes the body itself the part that scrolls.
function Section({
  title,
  caption,
  action,
  children,
  className = '',
  busy = false,
  hero = false,
  fill = false,
  scroll = false,
}) {
  const layout = useAppLayout();
  const classes = [fill && 'section--fill', scroll && 'section--scroll', className]
    .filter(Boolean)
    .join(' ');
  const content = (
    <div className="section-body" aria-busy={busy || undefined}>
      {children}
    </div>
  );

  if (layout === 'cards') {
    return (
      <Card title={title} caption={caption} action={action} hero={hero} className={classes}>
        {content}
      </Card>
    );
  }
  if (layout === 'panels') {
    return (
      <Panel title={title} caption={caption} action={action} hero={hero} className={classes}>
        {content}
      </Panel>
    );
  }
  return (
    <section className={`section--ledger ${classes}`.trim()} aria-busy={busy || undefined}>
      {(title != null || caption != null || action != null) && (
        <header className="section-ledger-head">
          {(title != null || caption != null) && (
            <div className="section-ledger-heading">
              {title != null && <h3 className="section-ledger-title">{title}</h3>}
              {caption != null && <p className="section-ledger-caption">{caption}</p>}
            </div>
          )}
          {action}
        </header>
      )}
      {content}
    </section>
  );
}

export default Section;
