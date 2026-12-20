import { formatGp, formatGpSigned } from './money';
import './styles/gpFigure.css';

// The one place the pages of design slices 7 and 10 write a gp figure: the
// shared money module's format, in the design system's mono figure face.
// Inside a table's numeric cell or a card's figure the table already sets that
// face, so the span changes nothing there; inside a Stat it supplies it.
//
// This is a seam, not a component of the design system: the shared `Money`
// figure (docs/design/direction.md, slice 1) replaces it, and every page that
// imports this swaps the import in one line. Nothing here formats a number
// itself, and a figure that is not a number shows money.js's em dash, never 0.
export function GpFigure({ value, signed = false, compact = false, className = '' }) {
  const text = signed
    ? formatGpSigned(value, { compact })
    : formatGp(value, { compact });
  return <span className={`gp-figure ${className}`.trim()}>{text}</span>;
}

export default GpFigure;
