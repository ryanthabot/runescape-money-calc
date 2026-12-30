import Badge from './Badge';
import UnknownFigure from './UnknownFigure';
import { LIQUIDITY_LABEL, LIQUIDITY_VARIANT, formatVolume, liquidityWords } from '../liquidity';

// A calculator row's traded volume and liquidity verdict (issue #1515),
// beside every output a calculator sells. The backend computes the rule
// (backend/src/services/liquidity.js); these are the shared parts every
// Calculators section composes, so the volume reads one way wherever it
// stands (docs/design/direction.md, section 6.12):
//
// - VolumeFigure: the last hour's traded quantity in the mono face with its
//   unit ("12.3k/h traded"); an unknown volume is the em dash in the muted
//   ink, never a 0. Its tooltip is the sentence in words.
// - LiquidityBadge: one shared Badge per verdict - Liquid (success tone),
//   Slow (warning), Thin (error); no verdict (no rate, no feed, no item the
//   catalogue names) is the em dash. The same sentence in words is its
//   tooltip: "Oak plank: ~3 days to sell 10k at this rate · 5 traded in the
//   last hour".
// - volumeColumn / liquidityColumn: the two as DataTable columns, lines of a
//   card in the cards arrangement, reading the route's fields off the row.
//
// No styling of its own: the figure wears Money's mono class, the badge is
// the shared Badge, the unknown is the shared UnknownFigure.

export function VolumeFigure({ volume, title = null, className = '' }) {
  const known = Boolean(volume) && Number.isFinite(volume.one_hour);
  if (!known) {
    return (
      <span className={className || undefined} title={title || undefined}>
        <UnknownFigure />
      </span>
    );
  }
  return (
    <span className={`rs-money${className ? ` ${className}` : ''}`} title={title || undefined}>
      {formatVolume(volume)}
    </span>
  );
}

export function LiquidityBadge({ liquidity, title = null }) {
  if (!Object.prototype.hasOwnProperty.call(LIQUIDITY_LABEL, liquidity)) {
    return (
      <span title={title || undefined}>
        <UnknownFigure />
      </span>
    );
  }
  return (
    <Badge variant={LIQUIDITY_VARIANT[liquidity]} title={title || undefined}>
      {LIQUIDITY_LABEL[liquidity]}
    </Badge>
  );
}

// The two columns, over a row that carries the route's liquidity fields.
export const volumeColumn = {
  key: 'volume',
  label: 'Traded volume',
  numeric: true,
  card: 'line',
  render: (row) => <VolumeFigure volume={row.volume} title={liquidityWords(row)} />
};

export const liquidityColumn = {
  key: 'liquidity',
  label: 'Liquidity',
  card: 'line',
  render: (row) => <LiquidityBadge liquidity={row.liquidity} title={liquidityWords(row)} />
};
