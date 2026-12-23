/**
 * A figure's place while its answer is out (docs/design/direction.md, section
 * 6.18): the shared skeleton line at a figure's height, so a cell keeps its
 * shape until the figure lands, saying "Loading" to assistive technology — a
 * skeleton alone is silent. A cell reads one of three ways: a value, the em
 * dash of an unknown figure (`UnknownFigure`), or this while the answer is
 * still out — never a 0 standing in for any of them.
 *
 * `short` is the width of a small figure (a count, a kind's word).
 * Styling lives in components.css (`.rs-figure-pending`), tokens only.
 */
function PendingFigure({ label = 'Loading', short = false, className = '' }) {
  return (
    <span
      className={`skeleton-line rs-figure-pending${short ? ' rs-figure-pending--short' : ''} ${className}`.trim()}
      role="img"
      aria-label={label}
    />
  );
}

export default PendingFigure;
export { PendingFigure };
