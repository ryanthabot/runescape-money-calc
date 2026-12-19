import { MISSING, formatGp, formatNumber, formatPercent } from '../money';
import { trendClass } from '../trendClass';

const isKnown = (value) => typeof value === 'number' && Number.isFinite(value);

// The absolute part of a change, with its sign when it has one: `+12.27`,
// `-5`, `0`. A change in gp carries its unit through money.js. A value that
// rounds to zero is written without a sign — it has no direction to show.
function signedValue(value, { money, compact }) {
  const amount = money ? formatGp(Math.abs(value), { compact }) : formatNumber(Math.abs(value), { compact });
  if (!/[1-9]/.test(amount)) return amount;
  return `${value > 0 ? '+' : '-'}${amount}`;
}

/**
 * A change always shows a sign and a percent — the reference's signature figure
 * (docs/design/direction.md, section 2.3). In the mono face; green, red, or the
 * neutral grey when flat.
 *
 * - `percent` only:      `+12.3%` (a deviation, a margin)
 * - `value` and percent: `+12.27 (+1.2%)` (an index, a price move)
 * - `money`:             `+1,234 gp (+2.1%)`, compact `+1.23m gp (+2.1%)`
 * - flat:                `0.0%`, or `0 (0.0%)` with a value. Flat is what the
 *   figure says: a part that rounds to zero is written without a sign and
 *   never coloured, whichever side of zero the raw number fell on
 * - unknown:             `—` in the muted ink, never 0 — the whole figure when
 *   nothing is known, or the part that is (`-5 (—)`, `— (+1.2%)`)
 *
 * The sign is in the text, so the colour never carries the direction on its
 * own: the tone follows the sign that is written. `chip` sets the same text on
 * the soft tint of its colour. A prop left out means "not part of this
 * figure"; one passed as null means "unknown".
 */
function Change({
  value,
  percent,
  money = false,
  compact = false,
  chip = false,
  className = '',
  ...rest
}) {
  const hasValue = isKnown(value);
  const hasPercent = isKnown(percent);

  const valueText = hasValue ? signedValue(value, { money, compact }) : null;
  const percentText = hasPercent ? formatPercent(percent) : null;

  // The sign that is written: the value's when it has one, else the percent's.
  const signed = [valueText, percentText].find((text) => text != null && /^[+-]/.test(text));
  const tone = signed ? trendClass(signed.startsWith('+') ? 1 : -1) : trendClass(0);

  let text;
  if (!hasValue && !hasPercent) {
    text = MISSING;
  } else if (percent === undefined) {
    text = valueText;
  } else if (value === undefined) {
    text = percentText ?? MISSING;
  } else {
    text = `${valueText ?? MISSING} (${percentText ?? MISSING})`;
  }

  const classes = ['rs-change', tone];
  if (chip) classes.push('rs-change--chip');
  if (className) classes.push(className);

  return (
    <span className={classes.join(' ')} {...rest}>
      {text}
    </span>
  );
}

export default Change;
export { Change };
