import { exactGp, formatGp, formatGpExact, formatGpSigned } from '../money';
import { trendClass } from '../trendClass';

const isKnownNumber = (value) => typeof value === 'number' && Number.isFinite(value);

// money.js always writes the unit; where the column header carries it, the
// figure is the same text without that ending.
function withoutUnit(text) {
  const unit = ' gp';
  return text.endsWith(unit) ? text.slice(0, -unit.length) : text;
}

// A price counted in something other than coins (a shop that sells for
// tokkul) keeps the figure and names its own unit.
function inUnit(text, unit) {
  return unit && unit !== 'gp' ? text.replace(/ gp$/, ` ${unit}`) : text;
}

/**
 * The mono figure for a gp amount, in `money.js`'s formats: `1,042,371 gp` in a
 * ledger column, `13.9m gp` where a column is narrow (`compact`), or the bare
 * figure when the column header carries the unit once (`showUnit={false}`).
 *
 * `signed` writes a gain or a loss with its sign, in the trend colour of that
 * sign. `emphasis` is the gold sheen, for a total the player owns (a
 * collection, a portfolio) — never for a price. An unknown amount is an em
 * dash in the muted ink, never 0, and never sheened.
 *
 * A decimal digit string is an exact whole-gp amount past what a number holds
 * exactly (the server's `quantity_times_price`): it is grouped as text, never
 * compacted (that form rounds), and any other string is unknown.
 *
 * `unit` names another currency the amount is counted in (`tokkul`): the same
 * figure, with that unit in the place of gp — kept even with `showUnit={false}`,
 * because a column header that says gp does not speak for it.
 *
 * `hero` is the figure of a hero card — the tile that leads a page (the two
 * sides of an item's market) — set at the top of the type scale. Still a
 * price: it never takes the sheen.
 */
function Money({
  value,
  compact = false,
  signed = false,
  showUnit = true,
  emphasis = false,
  hero = false,
  unit = 'gp',
  className = '',
  ...rest
}) {
  const exact = exactGp(value);
  const known = exact !== null || isKnownNumber(value);
  const classes = ['rs-money'];
  // The sheen is for a total the player owns: an unknown figure keeps the
  // muted ink of the em dash, which the later sheen rule would otherwise paint
  // over.
  if (emphasis && known) classes.push('rs-money--emphasis');
  if (hero) classes.push('rs-money--hero');
  if (signed) classes.push(trendClass(exact ?? value));
  if (!known) classes.push('rs-figure--unknown');
  if (className) classes.push(className);

  let text;
  if (exact !== null) text = formatGpExact(exact, { signed });
  else text = signed ? formatGpSigned(value, { compact }) : formatGp(value, { compact });
  if (known) text = inUnit(text, unit);

  // Another currency is always named: a column header that says gp does not
  // speak for a line sold in tokkul.
  const shown = showUnit || (known && unit !== 'gp') ? text : withoutUnit(text);

  return (
    <span className={classes.join(' ')} {...rest}>
      {shown}
    </span>
  );
}

export default Money;
export { Money };
