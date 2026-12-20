// A chip: a pill-shaped button for choosing one of a few named things (a
// curated price table), where Tabs' underline would be too heavy for a
// toolbar and a Badge says nothing to press. Pressed is the app's selected
// state — gold ink on the gold wash (components.css) — and is said with
// aria-pressed, so the colour never carries the choice alone. An optional
// `meta` figure rides at the end in the mono face (how many items a table
// holds). Styling lives in components.css (`.rs-chip`), tokens only.
function Chip({ pressed = false, meta = null, className = '', children, ...rest }) {
  return (
    <button
      type="button"
      className={`rs-chip${pressed ? ' is-pressed' : ''} ${className}`.trim()}
      aria-pressed={pressed}
      {...rest}
    >
      <span className="rs-chip-label">{children}</span>
      {/* The space is for the chip's name ("Rares 8"): the flex row does not
          render a whitespace-only item, so nothing moves. */}
      {meta != null && ' '}
      {meta != null && <span className="rs-chip-meta">{meta}</span>}
    </button>
  );
}

export default Chip;
export { Chip };
