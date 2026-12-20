// A quiet line that says what is happening: a first-run explanation, a
// progress line. Neither an error (ErrorState, which offers a retry) nor an
// empty state (EmptyState, which teaches the next action) — this is context
// the player should know while the page already works. `icon` is a node from
// the SVG set; pass the shared spinner for work in progress. Styling lives in
// components.css (`.rs-note`), tokens only.
function Note({ icon = null, children, className = '', ...rest }) {
  return (
    <p className={`rs-note ${className}`.trim()} {...rest}>
      {icon != null && <span className="rs-note-icon">{icon}</span>}
      <span>{children}</span>
    </p>
  );
}

export default Note;
export { Note };
