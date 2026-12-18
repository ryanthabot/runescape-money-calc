// Panel for the Panels layout. `wide` spans two columns. One shape: `action`
// is a node (build your own button); children are the body.
function Panel({ title, action, children, wide = false, className = '' }) {
  return (
    <section className={`panel ${wide ? 'panel--wide' : ''} ${className}`.trim()}>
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
