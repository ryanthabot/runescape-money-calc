// Small status chip: colour only for meaning. Variants: neutral, success,
// warning, error, gold. No colour, font or size props — styling lives in
// components.css and follows the token file.
function Badge({ variant = 'neutral', children, className = '' }) {
  const allowed = ['neutral', 'success', 'warning', 'error', 'gold'];
  const v = allowed.includes(variant) ? variant : 'neutral';
  return (
    <span className={`rs-badge rs-badge--${v} ds-badge ds-badge--${v} ${className}`.trim()} data-variant={v}>
      {children}
    </span>
  );
}

export default Badge;
export { Badge };