// Small status chip: colour only for meaning. Variants: neutral, success,
// warning, error, gold. No colour, font or size props — styling lives in
// components.css and follows the token file.
function Badge({ variant = 'neutral', tone, color, children, label, text, className = '' }) {
  const resolved = (variant || tone || color || 'neutral').toLowerCase();
  const allowed = ['neutral', 'success', 'warning', 'error', 'gold'];
  const v = allowed.includes(resolved) ? resolved : 'neutral';
  return (
    <span className={`badge badge--${v} badge-${v} ${className}`.trim()} data-variant={v}>
      {children != null ? children : label != null ? label : text}
    </span>
  );
}

export default Badge;
export { Badge };