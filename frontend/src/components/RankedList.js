import { Link } from 'react-router-dom';
import ItemIcon from './ItemIcon';
import Money from './Money';

// The item page a ranked row opens (the address names the item).
const itemPage = (id) => `/search?item=${id}`;

/**
 * "From one figure to another": `1.20m → 1.52m gp`, the older figure first.
 * Both are Money figures, so an unknown side is the em dash in the muted
 * ink; the unit is written once, at the end. The arrow is for the eye only
 * (hidden from assistive technology) and the row's name says "to" in its
 * place, as the Calculators' operators are spoken (section 6.12). The
 * spaces are real text, so the name reads as words; a flex row does not
 * render them, so nothing moves.
 */
export function FromTo({ from, to }) {
  return (
    <>
      <Money value={from} compact showUnit={false} />{' '}
      <span className="rs-ranked-arrow" aria-hidden="true">
        →
      </span>{' '}
      <span className="rs-visually-hidden">to</span> <Money value={to} compact />
    </>
  );
}

// Loading in the shape of the list it replaces: a row per entry, each a
// sprite, a name and the two figures at the end.
function RankedSkeleton({ rows = 5, label }) {
  return (
    <div className="rs-ranked rs-ranked--skeleton" role="status" aria-label={label}>
      <span className="rs-visually-hidden">{label}…</span>
      {[...Array(rows)].map((_, index) => (
        <div className="rs-ranked-item" key={index} aria-hidden="true">
          <span className="rs-ranked-row">
            <span className="skeleton-avatar rs-ranked-icon" />
            <span className="skeleton-line rs-ranked-name rs-skeleton-name" />
            <span className="skeleton-line rs-ranked-leading rs-skeleton-figure" />
            <span className="skeleton-line rs-ranked-support rs-skeleton-support" />
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * A ranked list of items: one row each, and the row is a link to the item's
 * page. The item sits at the left; the figure the list ranks by, then the
 * figure that explains it, sit at the right in the mono face, so a column of
 * rows reads like a ledger. What the movers and the volume anomalies of a
 * market overview are made of (docs/design/direction.md, section 6.18): a
 * pill names one item and one figure, a ranked row carries two.
 *
 * A row's accessible name is its visible text — the parts separated by real
 * spaces so they never run together — which keeps the visible label inside
 * the name (WCAG 2.5.3); it carries no label of its own.
 *
 * entries: [{ id, name, icon, leading, support, detail }] — `leading` and
 * `support` are nodes (a Change, a FromTo, a plain figure); `support` may be
 * left out. `detail` is the row's tooltip: its figures in full, with their
 * kind and their age. `loading` shows the shape of the list in its place.
 * `itemPath` says where a row goes (the item page).
 *
 * Styling lives in components.css (`.rs-ranked-*`), tokens only.
 */
function RankedList({
  entries = [],
  loading = false,
  loadingLabel = 'Loading list',
  rows = 5,
  itemPath = itemPage,
  className = ''
}) {
  if (loading) return <RankedSkeleton rows={rows} label={loadingLabel} />;

  return (
    <ul className={`rs-ranked ${className}`.trim()}>
      {entries.map((entry) => (
        <li className="rs-ranked-item" key={entry.id}>
          <Link className="rs-ranked-row" to={itemPath(entry.id)} title={entry.detail || undefined}>
            <ItemIcon src={entry.icon} name={entry.name} className="rs-ranked-icon" />{' '}
            <span className="rs-ranked-name">{entry.name}</span>{' '}
            <span className="rs-ranked-leading">{entry.leading}</span>
            {entry.support != null && (
              <>
                {' '}
                <span className="rs-ranked-support">{entry.support}</span>
              </>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default RankedList;
