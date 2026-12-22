// Panel for the Panels layout. `wide` spans two columns; `hero` is the tile
// that leads a page (the secondary surface, a level up: the same tile as a
// hero card). One shape: `action` is a node (build your own button);
// `caption` is one quiet line under the title that says what the panel's
// figures are; children are the body. `label` names the region for assistive
// technology when the panel has no visible title (a filter bar, for
// instance); a titled panel is named by its title.
function Panel({ title, caption, action, children, wide = false, hero = false, label, className = '' }) {
  const ariaLabel = title != null ? undefined : label;
  return (
    <section
      className={['panel', wide && 'panel--wide', hero && 'panel--hero', className].filter(Boolean).join(' ')}
      aria-label={ariaLabel}
    >
      {(title != null || caption != null || action != null) && (
        <header className="panel-head">
          {(title != null || caption != null) && (
            <div className="panel-heading">
              {title != null && <h3 className="panel-title">{title}</h3>}
              {caption != null && <p className="panel-caption">{caption}</p>}
            </div>
          )}
          {action != null && <div className="panel-action">{action}</div>}
        </header>
      )}
      <div className="panel-body">{children}</div>
    </section>
  );
}

export default Panel;
export { Panel };
