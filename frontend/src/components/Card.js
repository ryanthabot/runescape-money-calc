// Card with an optional hero variant. One shape: `action` is a node (build
// your own button); children are the body.
function Card({ title, action, children, hero = false, className = '' }) {
  return (
    <section className={`card ${hero ? 'card--hero' : ''} ${className}`.trim()}>
      {(title != null || action != null) && (
        <header className="card-head">
          {title != null && <h3 className="card-title">{title}</h3>}
          {action != null && <div className="card-action">{action}</div>}
        </header>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

export default Card;
export { Card };
