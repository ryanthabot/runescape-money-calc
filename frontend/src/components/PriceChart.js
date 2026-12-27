import { useState, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { getItemHistory, getApiErrorMessage } from '../api';
import { formatGp, formatNumber } from '../money';
import { formatChartDay, formatChartMonth, formatDateLong } from '../dateTime';
import ErrorState from './ErrorState';
import '../styles/PriceChart.css';

// One source of truth for each overlay line's dash pattern; the legend swatches
// read the same constant so swatch and line can never drift apart.
export const OVERLAY_DASH = { ma30: null, ma90: '6 4', ma200: '2 4', median: '4 4' };

const OVERLAY_STROKE = 1.5;

// Every overlay in one table: the chip and the legend entry both read it.
// `series` is the key in the endpoint's overlays object; `needed` is the number
// of recorded days before the line exists.
const OVERLAYS = [
  { key: 'ma30', label: '30-day MA', needed: 30, series: 'ma30', color: 'var(--chart-ma30)' },
  { key: 'ma90', label: '90-day MA', needed: 90, series: 'ma90', color: 'var(--chart-ma90)' },
  { key: 'ma200', label: '200-day MA', needed: 200, series: 'ma200', color: 'var(--chart-ma200)' },
  { key: 'median', label: '90-day median', needed: 90, series: 'median90', color: 'var(--chart-median)' }
];

const SHOW_NONE = { ma30: false, ma90: false, ma200: false, median: false };

// The ranges the item page offers, shortest first. Each is its own read: the
// history route answers `?days=N` for 1..400 days — the app's hourly archive
// inside 90 days, one point per day beyond it — so every chip fetches and
// draws its own window instead of slicing one shared answer, and a chip
// reaches past the wiki's 90-day window onto the route's daily rows. The
// exact set is the design lead's; these five are the wiring's first cut,
// the longest short of the route's 400-day ceiling.
export const CHART_RANGES = Object.freeze([
  { key: '7d', label: '7D', days: 7 },
  { key: '1m', label: '1M', days: 30 },
  { key: '3m', label: '3M', days: 90 },
  { key: '6m', label: '6M', days: 180 },
  { key: '1y', label: '1Y', days: 365 }
]);

// What a chart draws without ranges: the last 90 days, the legacy view the
// history route answers without `days`. The client still cuts such an answer
// to this window as a guard, overlays cut by the same offset.
const DEFAULT_WINDOW = 90;

// The chart is drawn in CSS pixels: the viewBox follows the width of the
// chart's container, so a label keeps its true size in a 390px drawer and on a
// full-width page alike.
const FALLBACK_WIDTH = 760;
const PAD = { top: 10, right: 14, bottom: 26, left: 48 };
const MIN_HEIGHT = 200;
const MAX_HEIGHT = 320;
const HEIGHT_RATIO = 0.56;
const BAND_GAP = 14;
const MAX_Y_TICKS = 5;
// Above this many days a dot on every point is beads on the line, not a marker.
const MAX_DOTTED_POINTS = 40;
const DATE_PILL_HEIGHT = 18;
const DATE_PILL_PADDING = 6;
// Rough advance of the body face at the axis size, for sizing the date tag and
// clearing the labels around it.
const DATE_PILL_CHAR_WIDTH = 6.6;
const MONTH_LABEL_HALF_WIDTH = 12;

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

function chartHeight(width) {
  return Math.round(clamp(width * HEIGHT_RATIO, MIN_HEIGHT, MAX_HEIGHT));
}

/** Round a domain out to "nice" tick values 1, 2 or 5 × 10^n apart, so every
 *  axis label prints exactly in the compact form (1.5k, 20k, 2m). */
function niceScale(min, max, maxTicks = MAX_Y_TICKS) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, ticks: [0, 1] };
  if (max - min <= 0) {
    const pad = Math.abs(min) * 0.05 || 1;
    min -= pad;
    max += pad;
  }
  const rough = (max - min) / Math.max(1, maxTicks - 1);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const norm = rough / magnitude;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * magnitude;
  if (!(step > 0)) return { lo: min, hi: max, ticks: [min, max] };
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let value = lo; value <= hi + step * 1e-6; value += step) ticks.push(value);
  return { lo, hi, ticks };
}

/** The last non-null value of a series, or null. */
function latestOf(values) {
  if (!Array.isArray(values)) return null;
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] != null) return values[i];
  }
  return null;
}

function isMonthStart(day) {
  return typeof day === 'string' && day.slice(8, 10) === '01';
}

// The UTC day a point belongs to: the stored day of a daily row, else the date
// of the instant an archive row was captured at. Gap spans are whole UTC days,
// so every comparison against them goes through this.
function pointDay(point) {
  const value = point.day || point.at || point.capturedAt;
  return typeof value === 'string' ? value.slice(0, 10) : '';
}

const DAY_MS = 86400000;

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
}

function addDays(day, delta) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

// A gap's span in the chart's short day form: `Jan 5` for one day, else
// `Jan 5 – Jan 9`.
function gapSpan(gap) {
  return gap.from === gap.to
    ? formatChartDay(gap.from)
    : `${formatChartDay(gap.from)} – ${formatChartDay(gap.to)}`;
}

function LegendSwatchLine({ className, color, dash }) {
  return (
    <svg
      className={`legend-swatch-line ${className}`}
      width="20"
      height="8"
      viewBox="0 0 20 8"
      aria-hidden="true"
      focusable="false"
    >
      <line
        x1="1"
        y1="4"
        x2="19"
        y2="4"
        stroke={color}
        strokeWidth={OVERLAY_STROKE}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={dash || undefined}
      />
    </svg>
  );
}

/** The width of the chart's container, kept current as the layout changes. */
function useContainerWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const measure = () => {
      const next = Math.floor(element.getBoundingClientRect().width);
      if (next > 0) setWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}

// `series` holds every overlay cut to the drawn points, keyed by overlay key.
// `gaps` are the ranged answer's spans of UTC days with no stored point, cut to
// the drawn window: each is shaded as an unknown stretch, the line breaks
// across it, and the chart's description names it.
function HistoryChartSvg({ points, series, show, probe, onProbe, width, gradientId, gaps = [] }) {
  const count = points.length;
  const W = width;
  const H = chartHeight(W);
  const plotW = Math.max(1, W - PAD.left - PAD.right);
  const plotH = H - PAD.top - PAD.bottom;
  const plotLeft = PAD.left;
  const plotRight = plotLeft + plotW;
  const volH = clamp(Math.round(plotH * 0.22), 28, 52);
  const priceTop = PAD.top;
  const priceBottom = PAD.top + plotH - volH - BAND_GAP;
  const volBottom = PAD.top + plotH;
  const dateBaseline = volBottom + 17;
  const gapPatternId = useId();
  const gapDescId = useId();

  const medianLatest = latestOf(series.median);
  const medianShown = Boolean(show && show.median) && medianLatest != null;

  // The drawn averages and the median level belong to the scale too, so no
  // line is ever drawn outside the price band.
  const visible = OVERLAYS.filter((overlay) =>
    overlay.key === 'median'
      ? medianShown
      : Boolean(show && show[overlay.key]) && latestOf(series[overlay.key]) != null
  );
  const scaleValues = points.map((p) => p.price);
  for (const overlay of visible) {
    if (overlay.key !== 'median') {
      for (const value of series[overlay.key]) {
        if (value != null) scaleValues.push(value);
      }
    }
  }
  if (medianShown) scaleValues.push(medianLatest);
  // A little air above and below, so the line never lies on a gridline.
  const dataMin = Math.min(...scaleValues);
  const dataMax = Math.max(...scaleValues);
  const air = (dataMax - dataMin) * 0.06 || Math.abs(dataMin) * 0.05 || 1;
  const scale = niceScale(dataMin - air, dataMax + air);

  // The days a point sits on, and the days the window holds at either edge
  // with no stored point at all. An edge gap takes one slot per missing day,
  // exactly as a point does, so it is drawn at its honest width instead of
  // collapsing onto the plot edge (a range whose data stops early must not
  // read as if it reached the end). Without edge gaps the slots are the
  // points, as before.
  const pointDays = points.map(pointDay);
  const firstDay = pointDays[0] || '';
  const lastDay = pointDays[count - 1] || '';
  const edgeDays = (gap) => gap.days || daysBetween(gap.from, gap.to);
  const leadingDays = gaps.reduce((sum, gap) => (gap.to < firstDay ? sum + edgeDays(gap) : sum), 0);
  const trailingDays = gaps.reduce((sum, gap) => (gap.from > lastDay ? sum + edgeDays(gap) : sum), 0);
  const slotCount = count > 1 ? count - 1 + leadingDays + trailingDays : 0;
  const step = slotCount > 0 ? plotW / slotCount : 0;
  const innerLeft = plotLeft + leadingDays * step;
  const x = (i) => (count === 1 ? plotLeft + plotW / 2 : innerLeft + i * step);
  const y = (price) => priceTop + (1 - (price - scale.lo) / (scale.hi - scale.lo)) * (priceBottom - priceTop);
  const maxVolume = Math.max(1, ...points.map((p) => p.volume || 0));
  const barW = clamp((plotW / count) * 0.66, 1, 24);

  // Each gap shades the days between the points either side of it: from the
  // last point before it to the first point after it, or the plot's edge when
  // it reaches past the drawn series. The same boundary breaks the price line
  // and its wash, so an outage is never drawn as one continuous line.
  const gapBands = [];
  const breakBefore = new Set();
  gaps.forEach((gap, g) => {
    let before = -1;
    let after = -1;
    for (let i = 0; i < count; i += 1) {
      if (pointDays[i] < gap.from) before = i;
      else if (pointDays[i] > gap.to) {
        after = i;
        break;
      }
    }
    const left = before >= 0 ? x(before) : plotLeft;
    const right = after >= 0 ? x(after) : plotRight;
    if (right - left < 1) return;
    if (after > 0) breakBefore.add(after);
    const span = gapSpan(gap);
    // A band a few pixels wide (a dense chart) cannot hold its span, so it
    // steps down to the length alone; the span stays in the title, the
    // description and the note under the chart. Below that a band is narrower
    // than any glyph and carries no text, rather than spilling over the line.
    const fits = (text) => right - left >= text.length * DATE_PILL_CHAR_WIDTH + DATE_PILL_PADDING * 2;
    const short = `${edgeDays(gap)}d`;
    gapBands.push({
      key: `${gap.from}-${gap.to}-${g}`,
      from: gap.from,
      to: gap.to,
      days: edgeDays(gap),
      left,
      width: right - left,
      span,
      label: fits(span) ? span : fits(short) ? short : null
    });
  });

  // The price line's unbroken runs: one per stretch between gaps.
  const runs = [];
  let run = [];
  for (let i = 0; i < count; i += 1) {
    if (breakBefore.has(i) && run.length > 0) {
      runs.push(run);
      run = [];
    }
    run.push(i);
  }
  if (run.length > 0) runs.push(run);

  // The gaps in words, for the chart's accessible description (the visible
  // labels are flattened by role="img"; this is what a screen reader reads).
  const gapSummary = gapBands.length
    ? `No stored price data: ${gapBands
        .map((gap) => {
          const span =
            gap.from === gap.to
              ? formatDateLong(gap.from)
              : `${formatDateLong(gap.from)} to ${formatDateLong(gap.to)}`;
          return `${span} (${gap.days} ${gap.days === 1 ? 'day' : 'days'})`;
        })
        .join('; ')}.`
    : null;

  // Month starts between the end labels: a hairline and the month's name, only
  // where they clear their neighbours.
  const startLabel = formatChartDay(pointDay(points[0]));
  const endLabel = formatChartDay(pointDay(points[count - 1]));
  const startClearance = startLabel.length * DATE_PILL_CHAR_WIDTH + DATE_PILL_PADDING + MONTH_LABEL_HALF_WIDTH;
  const endClearance = endLabel.length * DATE_PILL_CHAR_WIDTH + DATE_PILL_PADDING + MONTH_LABEL_HALF_WIDTH;
  const monthTicks = [];
  for (let i = 1; i < count - 1; i += 1) {
    if (!isMonthStart(pointDay(points[i]))) continue;
    const tickX = x(i);
    const previous = monthTicks.length ? monthTicks[monthTicks.length - 1].x : x(0);
    if (tickX - x(0) < startClearance || x(count - 1) - tickX < endClearance || tickX - previous < 44) {
      continue;
    }
    monthTicks.push({ x: tickX, label: formatChartMonth(pointDay(points[i])) });
  }

  // The day the legend reads: the probed one, or the latest. Under the probe
  // its date rides on the time axis as a tag, and any label it would land on
  // steps aside instead of peeking out from under it.
  const readoutIndex = probe == null ? count - 1 : clamp(probe, 0, count - 1);
  const readoutLabel = formatChartDay(pointDay(points[readoutIndex]));
  const pillW = Math.ceil(readoutLabel.length * DATE_PILL_CHAR_WIDTH + DATE_PILL_PADDING * 2);
  const pillX = clamp(x(readoutIndex) - pillW / 2, plotLeft, plotRight - pillW);
  const pillRight = pillX + pillW;
  const underPill = (left, right) => probe != null && left < pillRight && right > pillX;
  const startLabelHidden = underPill(x(0), x(0) + startLabel.length * DATE_PILL_CHAR_WIDTH);
  const labelledMonths = monthTicks.filter(
    (tick) => !underPill(tick.x - MONTH_LABEL_HALF_WIDTH, tick.x + MONTH_LABEL_HALF_WIDTH)
  );

  // An average's unbroken runs: split where its value is null and where the
  // price line breaks at a gap, so an outage is never bridged by a smooth line
  // the way a plain value segment would.
  const overlaySegments = (values) => {
    const segments = [];
    let current = [];
    values.forEach((value, i) => {
      if (value == null || breakBefore.has(i)) {
        if (current.length > 0) segments.push(current);
        current = [];
      }
      if (value != null) current.push([i, value]);
    });
    if (current.length > 0) segments.push(current);
    return segments;
  };

  const overlayLine = (overlay) =>
    overlaySegments(series[overlay.key]).map((segment, s) => {
      const className = `chart-overlay chart-overlay-${overlay.key}`;
      const dash = OVERLAY_DASH[overlay.key] || undefined;
      if (segment.length === 1) {
        // A single known value is a dot, not an invisible one-point line.
        const [i, value] = segment[0];
        return (
          <circle
            key={`${overlay.key}-dot-${s}`}
            className={className}
            cx={x(i)}
            cy={y(value)}
            r={2}
            fill={overlay.color}
            strokeDasharray={dash}
          />
        );
      }
      return (
        <polyline
          key={`${overlay.key}-line-${s}`}
          className={className}
          points={segment.map(([i, value]) => `${x(i).toFixed(1)},${y(value).toFixed(1)}`).join(' ')}
          fill="none"
          stroke={overlay.color}
          strokeWidth={OVERLAY_STROKE}
          strokeLinejoin="round"
          strokeLinecap="round"
          strokeDasharray={dash}
        />
      );
    });

  const indexFromPointer = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = rect.width > 0 ? ((event.clientX - rect.left) / rect.width) * W : PAD.left + plotW / 2;
    if (count === 1 || step <= 0) return 0;
    // The points' own stretch, not the whole plot: the edge gaps hold slots.
    return clamp(Math.round((px - innerLeft) / step), 0, count - 1);
  };

  // Escape is left alone: on these pages it closes the drawer.
  const onKeyDown = (event) => {
    const last = count - 1;
    const current = probe == null ? last : probe;
    let next;
    switch (event.key) {
      case 'ArrowLeft':
        next = Math.max(0, current - 1);
        break;
      case 'ArrowRight':
        next = Math.min(last, current + 1);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    onProbe(next);
  };

  // The drawn window's true span in days, from its first and last label days:
  // a ranged answer served hourly holds more points than days, and the name
  // says the days it spans, not the points it draws.
  const spanDays = firstDay && lastDay ? daysBetween(firstDay, lastDay) : count;
  const shownLabels = visible.map((overlay) => overlay.label);
  const ariaLabel = `Price and volume history for the last ${spanDays} days${
    shownLabels.length ? `, showing ${shownLabels.join(', ')}` : ''
  }. Use the left and right arrow keys to read a day.`;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      className="history-chart-svg"
      role="img"
      aria-label={ariaLabel}
      aria-describedby={gapSummary ? gapDescId : undefined}
      tabIndex={0}
      onPointerMove={(event) => onProbe(indexFromPointer(event))}
      onPointerLeave={() => onProbe(null)}
      onFocus={() => onProbe(count - 1)}
      onBlur={() => onProbe(null)}
      onKeyDown={onKeyDown}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--chart-price)" stopOpacity="0.18" />
          <stop offset="100%" stopColor="var(--chart-price)" stopOpacity="0" />
        </linearGradient>
        {/* An unknown stretch reads as hatched, never as a flat surface: the
            band is a texture, not a price area. */}
        <pattern
          id={gapPatternId}
          width="7"
          height="7"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="7" height="7" fill="var(--bg-tertiary)" />
          <line x1="0" y1="0" x2="0" y2="7" stroke="var(--border-strong)" strokeWidth="1" />
        </pattern>
      </defs>
      {gapSummary && <desc id={gapDescId}>{gapSummary}</desc>}

      {monthTicks.map((tick) => (
        <line
          key={`month-${tick.x.toFixed(1)}`}
          className="chart-grid-line chart-grid-line-month"
          x1={tick.x}
          y1={priceTop}
          x2={tick.x}
          y2={volBottom}
        />
      ))}
      {scale.ticks.map((tick, t) => (
        <line
          key={`grid-${t}`}
          className={`chart-grid-line${t === 0 ? ' chart-grid-line-axis' : ''}`}
          x1={plotLeft}
          y1={y(tick)}
          x2={plotRight}
          y2={y(tick)}
        />
      ))}
      <line className="chart-grid-line chart-grid-line-base" x1={plotLeft} y1={volBottom} x2={plotRight} y2={volBottom} />

      {/* The unknown stretches: one hatched band per gap, labelled with its
          date span where the band is wide enough for the text. */}
      {gapBands.map((gap) => (
        <g key={gap.key} className="chart-gap">
          <title>{`No stored price data: ${gap.span}`}</title>
          <rect
            className="chart-gap-band"
            x={gap.left}
            y={priceTop}
            width={gap.width}
            height={priceBottom - priceTop}
            fill={`url(#${gapPatternId})`}
          />
          {gap.label && (
            <text
              className="chart-gap-label chart-text"
              x={gap.left + gap.width / 2}
              y={(priceTop + priceBottom) / 2 + 4}
              textAnchor="middle"
            >
              {gap.label}
            </text>
          )}
        </g>
      ))}

      {/* Volume is drawn per point. A day with no stored price is not a point:
          the ranged answer keeps it in `gaps` (hatched above), so any volume
          stored for it has no bar. A bar would need a point with no price,
          which the chart's geometry does not hold - the scale, line, area,
          dots and readout all read a point's price - and which reopens the
          ranged answer's "a gap day is never a point" rule (#943); the day is
          named in the gap band and the chart's description instead
          (DOCUMENTATION.md, the history route). */}
      {points.map((p, i) => (
        <rect
          key={`vol-${i}`}
          className={`history-vol-bar${probe === i ? ' history-vol-bar-active' : ''}`}
          x={x(i) - barW / 2}
          y={volBottom - ((p.volume || 0) / maxVolume) * volH}
          width={barW}
          height={((p.volume || 0) / maxVolume) * volH}
        />
      ))}

      {count > 1 &&
        runs
          .filter((indices) => indices.length > 1)
          .map((indices, r) => (
            <g key={`run-${r}`}>
              <polygon
                className="history-area"
                fill={`url(#${gradientId})`}
                points={indices
                  .map((i) => `${x(i).toFixed(1)},${y(points[i].price).toFixed(1)}`)
                  .concat(
                    `${x(indices[indices.length - 1]).toFixed(1)},${priceBottom}`,
                    `${x(indices[0]).toFixed(1)},${priceBottom}`
                  )
                  .join(' ')}
              />
              <polyline
                className="history-price-line"
                points={indices
                  .map((i) => `${x(i).toFixed(1)},${y(points[i].price).toFixed(1)}`)
                  .join(' ')}
              />
            </g>
          ))}

      {visible.filter((overlay) => overlay.key !== 'median').map(overlayLine)}

      {medianShown && (
        <>
          <line
            className="chart-overlay chart-overlay-median"
            x1={plotLeft}
            y1={y(medianLatest)}
            x2={plotRight}
            y2={y(medianLatest)}
            stroke="var(--chart-median)"
            strokeWidth={OVERLAY_STROKE}
            strokeDasharray={OVERLAY_DASH.median}
          />
          <text
            className="chart-text chart-overlay-median-label"
            x={plotRight}
            y={y(medianLatest) - 6}
            textAnchor="end"
          >
            {formatNumber(medianLatest, { compact: true })}
          </text>
        </>
      )}

      {probe != null && (
        <line
          className="chart-crosshair"
          x1={x(probe)}
          y1={priceTop}
          x2={x(probe)}
          y2={volBottom}
        />
      )}

      {count <= MAX_DOTTED_POINTS &&
        points.map((p, i) => <circle key={`dot-${i}`} className="history-price-dot" cx={x(i)} cy={y(p.price)} r={2} />)}

      {/* The marker on the price: the latest day at rest, the probed day under the crosshair. */}
      <circle
        className="history-price-dot-last"
        cx={x(readoutIndex)}
        cy={y(points[readoutIndex].price)}
        r={4}
      />
      {probe != null &&
        visible.map((overlay) => {
          if (overlay.key === 'median') {
            return (
              <circle
                key={`probe-${overlay.key}`}
                className="chart-probe-dot chart-probe-dot-median"
                cx={x(probe)}
                cy={y(medianLatest)}
                r={3}
                stroke={overlay.color}
              />
            );
          }
          const value = series[overlay.key][probe];
          if (value == null) return null;
          return (
            <circle
              key={`probe-${overlay.key}`}
              className="chart-probe-dot"
              cx={x(probe)}
              cy={y(value)}
              r={2.5}
              fill={overlay.color}
            />
          );
        })}

      {scale.ticks.map((tick, t) => (
        <text
          key={`ytick-${t}`}
          className={`chart-text${t === 0 || t === scale.ticks.length - 1 ? '' : ' chart-text-dim'}`}
          x={PAD.left - 8}
          y={y(tick) + 4}
          textAnchor="end"
        >
          {formatNumber(tick, { compact: true })}
        </text>
      ))}
      {!startLabelHidden && (
        <text className="chart-text" x={x(0)} y={dateBaseline}>
          {startLabel}
        </text>
      )}
      {labelledMonths.map((tick) => (
        <text
          key={`month-label-${tick.x.toFixed(1)}`}
          className="chart-text chart-text-dim"
          x={tick.x}
          y={dateBaseline}
          textAnchor="middle"
        >
          {tick.label}
        </text>
      ))}
      {/* The readout day: a plain end label at rest, an inverted tag on the crosshair. */}
      {probe == null ? (
        <text className="chart-text" x={x(count - 1)} y={dateBaseline} textAnchor="end">
          {readoutLabel}
        </text>
      ) : (
        <g className="chart-date" aria-hidden="true">
          <rect
            className="chart-date-pill"
            x={pillX}
            y={dateBaseline - 13}
            width={pillW}
            height={DATE_PILL_HEIGHT}
          />
          <text className="chart-date-text" x={pillX + pillW / 2} y={dateBaseline} textAnchor="middle">
            {readoutLabel}
          </text>
        </g>
      )}
    </svg>
  );
}

function LegendItem({ swatch, label, value }) {
  return (
    <div className="legend-item">
      <dt className="legend-term">
        {swatch}
        {label}
      </dt>
      <dd className="legend-value">{value}</dd>
    </div>
  );
}

// One settled answer per request: an answer is keyed by the request it belongs
// to — the item, the asked window (null when no ranges are offered) and the
// attempt — and drawn only while it answers the request on screen, so a slow
// or stale answer can never draw another request's window. While a new range
// is in flight, or its read failed, the item's last settled answer stays
// drawn: a chip click never blanks the chart. The state is keyed by the
// request instead of being reset from an effect.
const NO_ANSWER = Object.freeze({
  itemId: null,
  days: null,
  attempt: 0,
  points: null,
  overlays: null,
  gaps: null,
  range: null,
  daysStored: 0,
  sources: null
});

export function ItemHistoryChart({ itemId, ranges = null, defaultRange = null }) {
  const offered = ranges && ranges.length > 0 ? ranges : null;
  // The range asked: the caller's default, else the longest offered. A change
  // is the player's click on a range chip, so it is set in that handler and
  // never from an effect.
  const [rangeKey, setRangeKey] = useState(
    () => defaultRange ?? (offered ? offered[offered.length - 1].key : null)
  );
  const range = offered
    ? offered.find((entry) => entry.key === rangeKey) ?? offered[offered.length - 1]
    : null;
  // The asked window: the range's days; null asks the legacy last-90 view.
  const days = range ? range.days : null;
  // The attempt: bumped by a Retry, so asking again is the player's click on a
  // control, never an effect of its own.
  const [attempt, setAttempt] = useState(0);
  // The item's last settled answer, and its last failure, each keyed by the
  // request they belong to. Neither is reset from an effect: the render reads
  // only the parts whose key matches the request on screen.
  const [answer, setAnswer] = useState(NO_ANSWER);
  const [failure, setFailure] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;

    const load = async (isRetry) => {
      try {
        // A ranged chart asks for its range's window; a chart without ranges
        // (a drawer's) asks the legacy view, exactly as before.
        const response =
          days != null ? await getItemHistory(itemId, { days }) : await getItemHistory(itemId);
        if (cancelled) return;
        const pts = (response.data && response.data.points) || [];
        // A series under five days has usually only just started: ask once
        // more before drawing it. Until then the request has not settled.
        if (!isRetry && pts.length < 5) {
          retryTimer = setTimeout(() => load(true), 1500);
          return;
        }
        setFailure(null);
        setAnswer({
          itemId,
          days,
          attempt,
          points: pts,
          overlays: response.data && response.data.overlays ? response.data.overlays : null,
          // The answer's spans of UTC days with no stored point and the window
          // they were counted over (from/to), which the drawn gaps' edges are
          // narrowed to. The legacy last-90 answer has neither, so both stay
          // null there.
          gaps: response.data && Array.isArray(response.data.gaps) ? response.data.gaps : null,
          range:
            response.data && response.data.range && typeof response.data.range === 'object'
              ? response.data.range
              : null,
          daysStored:
            response.data && typeof response.data.days_stored === 'number'
              ? response.data.days_stored
              : pts.length,
          // The sources that answered, kept on the answer for the range's
          // presentation (the hourly-to-daily boundary) that the design pass
          // owes; nothing draws them yet. The gaps and the window are drawn
          // (hatched, labelled, edge slots), so they live above.
          sources: (response.data && response.data.sources) || null
        });
      } catch (err) {
        if (cancelled) return;
        setFailure({
          itemId,
          days,
          attempt,
          message: getApiErrorMessage(err, 'Unable to load price history.')
        });
      }
    };

    load(false);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [itemId, days, attempt]);

  // The request on screen: its own settled answer, its own failure, and the
  // item's last answer kept drawn while the ask has neither.
  const settled =
    answer.itemId === itemId && answer.days === days && answer.attempt === attempt ? answer : null;
  const failed =
    failure && failure.itemId === itemId && failure.days === days && failure.attempt === attempt
      ? failure
      : null;
  const drawn = answer.itemId === itemId && answer.points ? answer : null;

  if (drawn == null) {
    if (failed) {
      return <ErrorState message={failed.message} onRetry={() => setAttempt((n) => n + 1)} />;
    }
    return (
      <div className="history-chart history-chart-loading" role="status" aria-label="Loading price history">
        <span className="rs-visually-hidden">Loading price history…</span>
        {/* The shape of the chart: its chip rows, then the plot. */}
        <div className="chart-skeleton" aria-hidden="true">
          <span className="skeleton-line chart-skeleton-chip" />
          <span className="skeleton-line chart-skeleton-chip" />
          <span className="skeleton-line chart-skeleton-chip" />
          <span className="skeleton-line chart-skeleton-plot" />
          <span className="skeleton-line chart-skeleton-legend" />
        </div>
      </div>
    );
  }
  if (settled && settled.points.length === 0) {
    return (
      <div className="history-chart history-chart-empty">
        No price history recorded yet — snapshots are taken while the app runs.
      </div>
    );
  }

  // The drawn window: a ranged answer already is its range's window (an
  // hourly range holds more points than days, so it is never cut); only the
  // legacy view is cut to the default window here, every overlay cut by the
  // same offset so the series stay index-aligned with the drawn points.
  const offset = drawn.days == null ? Math.max(0, drawn.points.length - DEFAULT_WINDOW) : 0;
  const points = drawn.points.slice(offset);
  const series = {};
  for (const overlay of OVERLAYS) {
    const values =
      drawn.overlays && Array.isArray(drawn.overlays[overlay.series]) ? drawn.overlays[overlay.series] : [];
    series[overlay.key] = values.slice(offset);
  }
  // The answer's gaps, kept for the window that is drawn: their bounds are
  // the answer's own declared range (from/to). On master's shared answer the
  // pressed window's calendar start narrows them only for #1117's dense edge
  // and yields to the declared window for #1161's sparse one; here each
  // answer already is the pressed window — the route counts its gaps over
  // that window — so the declared window bounds both sides, dense and sparse
  // alike. A gap that ends before the first point or starts after the last is
  // part of that window and stays: the plot reserves its days at the edge
  // (HistoryChartSvg), so a range whose data stops early never reads as if it
  // reached the end. Only a gap that touches the drawn series has a place on
  // it. The legacy answer carries no range, so its gaps are kept only where
  // they touch the drawn points.
  const firstDrawnDay = points.length > 0 ? pointDay(points[0]) : '';
  const lastDrawnDay = points.length > 0 ? pointDay(points[points.length - 1]) : '';
  const answerFrom =
    drawn.range && typeof drawn.range.from === 'string' ? drawn.range.from.slice(0, 10) : '';
  const answerTo =
    drawn.range && typeof drawn.range.to === 'string' ? drawn.range.to.slice(0, 10) : '';
  // The clip's bounds: the answer's declared window, or — when the answer
  // carries none (the legacy view) — the drawn days themselves, so a legacy
  // answer's gaps are narrowed to what the chart actually shows too.
  const clipFrom = answerFrom || firstDrawnDay;
  const clipTo = answerTo || lastDrawnDay;
  const drawnGaps =
    Array.isArray(drawn.gaps) && firstDrawnDay && lastDrawnDay
      ? drawn.gaps
          .map((gap) => {
            const from = gap.from < clipFrom ? clipFrom : gap.from;
            const to = gap.to > clipTo ? clipTo : gap.to;
            if (from > to) return null;
            if (to < addDays(firstDrawnDay, -1) || from > addDays(lastDrawnDay, 1)) return null;
            return { ...gap, from, to, days: daysBetween(from, to) };
          })
          .filter(Boolean)
      : [];

  // While the ask has not settled, the drawn answer stays with a quiet note;
  // a failed ask keeps it drawn and offers the ask's own Retry.
  const status = failed
    ? { kind: 'error', message: failed.message, onRetry: () => setAttempt((n) => n + 1) }
    : settled
      ? null
      : { kind: 'loading', label: range ? range.label : null };

  // The drawn chart mounts with its data, so it measures its container's width
  // in the first frame it exists.
  return (
    <PriceHistoryChart
      points={points}
      series={series}
      gaps={drawnGaps}
      daysStored={drawn.daysStored}
      ranges={ranges}
      rangeKey={rangeKey}
      onRangeChange={setRangeKey}
      status={status}
    />
  );
}

function PriceHistoryChart({
  points,
  series,
  gaps = [],
  daysStored,
  ranges = null,
  rangeKey = null,
  onRangeChange = null,
  status = null
}) {
  const [show, setShow] = useState(SHOW_NONE);
  const [probe, setProbe] = useState(null);
  const gradientId = useId();
  const reasonId = useId();
  const liveId = useId();
  const [plotRef, width] = useContainerWidth();

  // The points arrive already the drawn window: a ranged answer is its range's
  // own window from the route, and the legacy view is cut by the caller. The
  // series arrive index-aligned with them, and the gaps arrive narrowed to
  // the drawn window, edge gaps included.
  const offered = ranges && ranges.length > 0 ? ranges : null;
  const range = offered?.find((entry) => entry.key === rangeKey) ?? offered?.[offered.length - 1];
  const count = points.length;
  // The overlays gate on stored days, so the fallback count — used when the
  // answer carries no stored-day count — counts the drawn answer's distinct
  // UTC days: an hourly range's captures must never read as days.
  const recorded = daysStored || new Set(points.map(pointDay)).size;
  const safeProbe = probe != null && probe < count ? probe : null;
  const readoutIndex = safeProbe == null ? count - 1 : safeProbe;
  const readout = points[readoutIndex];

  const ready = {};
  for (const overlay of OVERLAYS) ready[overlay.key] = latestOf(series[overlay.key]) != null;
  const visible = OVERLAYS.filter((overlay) => show[overlay.key] && ready[overlay.key]);

  // Why the dimmed chips are dimmed, in one sentence however many are missing.
  const needs = OVERLAYS.filter((overlay) => !ready[overlay.key]).map(
    (overlay) => `${overlay.label} needs ${overlay.needed}`
  );
  const reason =
    needs.length === 0
      ? null
      : `${needs.length > 1 ? `${needs.slice(0, -1).join(', ')} and ` : ''}${
          needs[needs.length - 1]
        } days of history; ${formatNumber(recorded)} recorded.`;

  const medianLatest = latestOf(series.median);
  const valueAt = (overlay) =>
    formatNumber(overlay.key === 'median' ? medianLatest : series[overlay.key][readoutIndex], {
      compact: true
    });

  const announcement =
    safeProbe == null
      ? ''
      : `${formatChartDay(pointDay(readout))}: price ${formatGp(readout.price)}, volume ${formatNumber(readout.volume)}${visible
          .filter((overlay) => overlay.key !== 'median' && series[overlay.key][safeProbe] != null)
          .map((overlay) => `, ${overlay.label} ${formatGp(series[overlay.key][safeProbe])}`)
          .join('')}${show.median && medianLatest != null ? `, 90-day median ${formatGp(medianLatest)}` : ''}`;

  const toggle = (key) => {
    setShow((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="history-chart">
      {count < 5 && (
        <p className="history-chart-note history-chart-note-status">
          Collecting history… — only {recorded} day{recorded === 1 ? '' : 's'} recorded so far.
        </p>
      )}
      {/* While a range ask is in flight the drawn answer stays, with a quiet
          note; it is never replaced by the loading skeleton. */}
      {status?.kind === 'loading' && (
        <p className="history-chart-note history-chart-note-status" role="status">
          {status.label ? `Loading the ${status.label} history…` : 'Loading history…'}
        </p>
      )}
      <div className="chart-controls">
        {/* The range chips: one pill per range offered, the drawn one pressed
            (the app's selected state). A chart without `ranges` (a drawer's)
            shows none and draws the default window. */}
        {offered && (
          <div className="chart-ranges" role="group" aria-label="Chart range">
            {offered.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className={`chart-toggle${range && range.key === entry.key ? ' is-pressed' : ''}`}
                aria-pressed={range && range.key === entry.key}
                title={`Last ${entry.days} days`}
                onClick={() => onRangeChange?.(entry.key)}
              >
                {entry.label}
              </button>
            ))}
          </div>
        )}
        <div className="chart-overlays" role="group" aria-label="Chart overlays">
          {OVERLAYS.map((overlay) => (
            <button
              key={overlay.key}
              type="button"
              className={`chart-toggle${show[overlay.key] ? ' is-pressed' : ''}`}
              aria-pressed={show[overlay.key]}
              aria-describedby={!ready[overlay.key] ? reasonId : undefined}
              disabled={!ready[overlay.key]}
              onClick={() => toggle(overlay.key)}
            >
              <span className="chart-toggle-swatch" style={{ '--chart-series': overlay.color }} aria-hidden="true" />
              {overlay.label}
            </button>
          ))}
        </div>
        {reason && (
          <p id={reasonId} className="chart-toggle-reason">
            {reason}
          </p>
        )}
      </div>
      <div className="history-chart-plot" ref={plotRef}>
        <HistoryChartSvg
          points={points}
          series={series}
          show={show}
          probe={safeProbe}
          onProbe={setProbe}
          width={width}
          gradientId={gradientId}
          gaps={gaps}
        />
      </div>
      <dl className="history-chart-legend">
        <LegendItem
          swatch={<span className="legend-swatch legend-swatch-price" aria-hidden="true"></span>}
          label="Price"
          value={formatGp(readout.price, { compact: true })}
        />
        <LegendItem
          swatch={<span className="legend-swatch legend-swatch-volume" aria-hidden="true"></span>}
          label="Volume"
          value={formatNumber(readout.volume, { compact: true })}
        />
        {visible.map((overlay) => (
          <LegendItem
            key={overlay.key}
            swatch={
              <LegendSwatchLine
                className={`legend-swatch-${overlay.key}`}
                color={overlay.color}
                dash={OVERLAY_DASH[overlay.key]}
              />
            }
            label={overlay.label}
            value={valueAt(overlay)}
          />
        ))}
      </dl>
      {/* A failed range ask keeps the drawn chart and offers its own Retry
          here — the shared error state in a slot, as the tables' failed
          later chunk is. */}
      {status?.kind === 'error' && (
        <ErrorState
          className="history-chart-error"
          message={status.message}
          onRetry={status.onRetry}
        />
      )}
      <div id={liveId} className="chart-visually-hidden" role="status">
        {announcement}
      </div>
      {/* The gaps in words, visible: a dense chart's band is a few pixels wide
          and can hold no text, and hatching alone does not say which days are
          missing. The chart's description carries the same spans for a
          screen reader. */}
      {gaps.length > 0 && (
        <p className="history-chart-note history-chart-gaps">
          No stored data:{' '}
          {gaps
            .map((gap) => `${gapSpan(gap)} (${gap.days} ${gap.days === 1 ? 'day' : 'days'})`)
            .join('; ')}
          .
        </p>
      )}
      {visible.some((overlay) => overlay.key !== 'median') && (
        <p className="history-chart-note">
          Averages use the days recorded; the app records a day when it runs.
        </p>
      )}
    </div>
  );
}
