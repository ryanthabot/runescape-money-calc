// Panel for the Panels layout. `wide` spans two columns.
function Panel({
  title,
  action,
  actionLabel,
  onAction,
  body,
  wide = false,
  children,
  className = '',
}) {
  const actionNode =
    action != null
      ? action
      : actionLabel || onAction
      ? (
        <button type="button" className="panel-action-btn" onClick={onAction}>
          {actionLabel}
        </button>
      )
      : null;

  return (
    <section className={`panel ${wide ? 'panel--wide panel-wide wide' : ''} ${className}`.trim()}>
      {(title != null || actionNode != null) && (
        <header className="panel-head">
          {title != null && <h3 className="panel-title">{title}</h3>}
          {actionNode != null && <div className="panel-action">{actionNode}</div>}
        </header>
      )}
      <div className="panel-body">{body != null ? body : children}</div>
    </section>
  );
}

export default Panel;
export { Panel };