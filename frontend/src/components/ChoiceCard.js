// A choice card: a radio whose whole card is the label, for choosing one of
// a few named things that are told apart by more than their names (a layout,
// a theme). An optional `figure` — a preview or an illustration the caller
// draws from the tokens — sits on top; under it the drawn radio beside the
// `title` (with an optional `badge`) and a `description` line. Pressed is the
// app's selected state (a gold line, the gold wash, the name in gold ink),
// and the radio itself says the same, so the colour never carries the choice
// alone (docs/design/direction.md, section 6.20).
//
// The radio's accessible name is the card's text, so the figure is hidden
// from assistive technology: it shows what the name says. A page arranges the
// cards (a row of tiles, a dense list) in its own stylesheets.
//
// Styling lives in components.css (`.rs-choice-card`), tokens only.
function ChoiceCard({
  name,
  value,
  checked = false,
  onChange,
  disabled = false,
  figure = null,
  title,
  description,
  badge = null,
  className = ''
}) {
  const classes = ['rs-choice-card', checked && 'is-selected', className].filter(Boolean).join(' ');
  return (
    <label className={classes}>
      <input
        className="rs-choice-card-input"
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
      />
      {figure != null && (
        <span className="rs-choice-card-figure" aria-hidden="true">
          {figure}
        </span>
      )}
      <span className="rs-choice-card-text">
        <span className="rs-choice-card-head">
          <span className="rs-choice-card-title">{title}</span>
          {badge}
        </span>
        {description != null && <span className="rs-choice-card-description">{description}</span>}
      </span>
    </label>
  );
}

export default ChoiceCard;
export { ChoiceCard };
