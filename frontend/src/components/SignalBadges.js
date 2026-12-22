import Badge from './Badge';
import UnknownFigure from './UnknownFigure';
import { signalDetail, signalName } from '../marketSignals';

/**
 * A row's market signals, one shared Badge per label, in the service's
 * order (docs/design/direction.md, section 6.18).
 *
 * Neutral by default: the row's own figures carry the up and the down in
 * colour, so a second colour here would only repeat them. A label the
 * player has chosen in the Signal filter is the gold Badge — the app's
 * selected state — so each row says why it is in the list; `active` is the
 * chosen labels. A badge's tooltip (on its list item) is the signal in full:
 * its figure, the threshold it was flagged from, its source and its age.
 *
 * A row with no signal says "None" in the muted ink — nothing is flagged,
 * which is a known state. An answer that carries no signals at all is an
 * unknown figure, the em dash. `now` is for tests.
 */
function SignalBadges({ signals, active = [], now, className = '' }) {
  if (!Array.isArray(signals)) return <UnknownFigure />;
  if (signals.length === 0) {
    return <span className={`rs-signals-none ${className}`.trim()}>None</span>;
  }
  const chosen = Array.isArray(active) ? active : [];
  return (
    <ul className={`rs-signals ${className}`.trim()}>
      {signals.map((signal) => {
        const label = signal && signal.label ? signal.label : 'signal';
        return (
          <li key={label} title={signalDetail(signal, { now })}>
            <Badge variant={chosen.includes(label) ? 'gold' : 'neutral'}>{signalName(label)}</Badge>
          </li>
        );
      })}
    </ul>
  );
}

export default SignalBadges;
