import { MISSING } from '../money';

/**
 * An unknown plain figure — a count, a limit, a name — written the one way
 * every unknown figure is (docs/design/direction.md, section 2.3): the em dash
 * in the muted ink, never a 0. `Money` and `Change` write theirs themselves;
 * a page uses this for a figure that is neither.
 */
function UnknownFigure() {
  return <span className="rs-figure--unknown">{MISSING}</span>;
}

export default UnknownFigure;
export { UnknownFigure };
