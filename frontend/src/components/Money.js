import { formatGp, formatGpSigned } from '../money';
import { trendClass } from '../trendClass';

const isKnown = (value) => typeof value === 'number' && Number.isFinite(value);

// money.js always writes the unit; where the column header carries it, the
// figure is the same text without that ending.
function withoutUnit(text) {
  const unit = ' gp';
  return text.endsWith(unit) ? text.slice(0, -unit.length) : text;
}

/**
 * The mono figure for a gp amount, in `money.js`'s formats: `1,042,371 gp` in a
 * ledger column, `13.9m gp` where a column is narrow (`compact`), or the bare
 * figure when the column header carries the unit once (`showUnit={false}`).
 *
 * `signed` writes a gain or a loss with its sign, in the trend colour of that
 * sign. `emphasis` is the gold sheen, for a total the player owns (a
 * collection, a portfolio) — never for a price. An unknown amount is an em
 * dash in the muted ink, never 0.
 */
function Money({
  value,
  compact = false,
  signed = false,
  showUnit = true,
  emphasis = false,
  className = '',
  ...rest
}) {
  const classes = ['rs-money'];
  if (emphasis) classes.push('rs-money--emphasis');
  if (signed) classes.push(trendClass(value));
  if (!isKnown(value)) classes.push('rs-figure--unknown');
  if (className) classes.push(className);

  const text = signed ? formatGpSigned(value, { compact }) : formatGp(value, { compact });

  return (
    <span className={classes.join(' ')} {...rest}>
      {showUnit ? text : withoutUnit(text)}
    </span>
  );
}

export default Money;
export { Money };
