import { useEffect, useRef } from 'react';
import { ItemHistoryChart } from './PriceChart';
import ItemIcon from './ItemIcon';
import { XIcon } from './icons';
import '../styles/DetailDrawer.css';

// The shared item detail drawer: the right-hand panel one row click opens on
// the market pages (High Alch, Screener, Shop Deals). The page owns what the
// drawer says - the subtitle under the name, the stat rows, the wiki link(s)
// and any note - through slots, and the drawer owns the scaffolding once:
// backdrop, dialog frame, close button, Escape, focus, the history chart.
//
// Focus mirrors the pages' existing behaviour (Shop Deals shipped it first):
// opening moves focus to the close button, closing hands it back to the
// element that had it. Tab is not trapped - that is issue #188, separate work.
//
// It renders inline, not through a portal: the pages compose it exactly where
// the copy-pasted markup stood, so the DOM stays what the tests pin.
function DetailDrawer({
  item,
  label,
  onClose,
  subtitle,
  stats,
  note,
  links,
  historyTitle,
  historyItemId,
}) {
  const closeRef = useRef(null);

  // `onClose` changes identity on every parent render; the ref keeps the
  // Escape listener's effect mount-scoped, so a parent re-render (say, the
  // next scroll chunk landing) never re-runs it or moves focus.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <>
      <div className="drawer-backdrop" onClick={() => onCloseRef.current()}></div>
      {/* A div, like the shared Modal: `aside` has its own implicit role, which
          axe does not allow `dialog` to replace. */}
      <div className="detail-drawer" role="dialog" aria-label={label}>
        <button
          type="button"
          className="drawer-close"
          ref={closeRef}
          onClick={() => onCloseRef.current()}
          aria-label="Close details"
        >
          <XIcon size={16} />
        </button>
        <div className="drawer-header">
          <ItemIcon src={item.icon} name={item.name} className="drawer-icon" />
          <div>
            <h3 className="drawer-name">{item.name}</h3>
            {subtitle}
          </div>
        </div>
        <dl className="drawer-stats">
          {stats.map((stat) => (
            <div className="stat-row" key={stat.label}>
              <dt>{stat.label}</dt>
              <dd className={stat.className}>{stat.value}</dd>
            </div>
          ))}
        </dl>
        {note != null && <p className="drawer-note">{note}</p>}
        {links}
        {historyItemId != null && (
          <>
            <h4 className="drawer-section-title">{historyTitle}</h4>
            <ItemHistoryChart itemId={historyItemId} />
          </>
        )}
      </div>
    </>
  );
}

export default DetailDrawer;
export { DetailDrawer };
