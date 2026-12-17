// Card with an optional hero variant. `action` may be a node, or use
// actionLabel/onAction for a built-in button. `body` (or children) is the body.
function Card({
  title,
  action,
  actionLabel,
  onAction,
  body,
  hero = false,
  variant,
  children,
  className = '',
}) {
  const isHero = hero || variant === 'hero';
  const actionNode =
    action != null
      ? action
      : actionLabel || onAction
      ? (
        <button type="button" className="card-action-btn" onClick={onAction}>
          {actionLabel}
        </button>
      )
      : null;

  return (
    <section className={`card ${isHero ? 'card--hero card-hero hero' : ''} ${className}`.trim()}>
      {(title != null || actionNode != null) && (
        <header className="card-head">
          {title != null && <h3 className="card-title">{title}</h3>}
          {actionNode != null && <div className="card-action">{actionNode}</div>}
        </header>
      )}
      <div className="card-body">{body != null ? body : children}</div>
    </section>
  );
}

export default Card;
export { Card };