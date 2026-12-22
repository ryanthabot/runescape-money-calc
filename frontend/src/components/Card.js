// Card with an optional hero variant. One shape: `action` is a node (build
// your own button); `caption` is one quiet line under the title that says
// what the card's figures are; children are the body.
function Card({ title, caption, action, children, hero = false, className = '' }) {
  return (
    <section className={`card ${hero ? 'card--hero' : ''} ${className}`.trim()}>
      {(title != null || caption != null || action != null) && (
        <header className="card-head">
          {(title != null || caption != null) && (
            <div className="card-heading">
              {title != null && <h3 className="card-title">{title}</h3>}
              {caption != null && <p className="card-caption">{caption}</p>}
            </div>
          )}
          {action != null && <div className="card-action">{action}</div>}
        </header>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

export default Card;
export { Card };
