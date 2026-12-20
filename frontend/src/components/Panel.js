// Panel for the Panels layout. `wide` spans two columns. One shape: `action`
// is a node (build your own button); children are the body. `label` names the
// region for assistive technology when the panel has no visible title (a
// filter bar, for instance); a titled panel is named by its title.
function Panel({ title, action, children, wide = false, label, className = '' }) {
  const ariaLabel = title != null ? undefined : label;
  return (
    <section className={['panel', wide && 'panel--wide', className].filter(Boolean).join(' ')} aria-label={ariaLabel}>
      {(title != null || action != null) && (
        <header className="panel-head">
          {title != null && <h3 className="panel-title">{title}</h3>}
          {action != null && <div className="panel-action">{action}</div>}
        </header>
      )}
      <div className="panel-body">{children}</div>
    </section>
  );
}

export default Panel;
export { Panel };
