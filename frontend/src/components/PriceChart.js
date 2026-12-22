import { useState, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { getItemHistory, getApiErrorMessage } from '../api';
import { formatGp, formatNumber } from '../money';
import { formatChartDay, formatChartMonth } from '../dateTime';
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

// The ranges a chart may offer, shortest first: the days of recorded history
// each draws. The history route answers the last 90 stored days, so a range
// is a window onto those points (a longer one waits for the route to answer
// more); one that asks for more than is recorded draws what is there. A
// chart takes them as `ranges` and shows one pill per range.
export const CHART_RANGES = Object.freeze([
  { key: '7d', label: '7D', days: 7 },
  { key: '1m', label: '1M', days: 30 },
  { key: '3m', label: '3M', days: 90 }
]);

// What a chart draws without ranges: the last 90 days, as the drawers do.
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

/** Split a series at its gaps: one array of [index, value] runs per unbroken stretch. */
function valueSegments(values) {
  const segments = [];
  values.forEach((value, i) => {
    if (value == null) return;
    const last = segments[segments.length - 1];
    if (last && last[last.length - 1][0] === i - 1) last.push([i, value]);
    else segments.push([[i, value]]);
  });
  return segments;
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
function HistoryChartSvg({ points, series, show, probe, onProbe, width, gradientId }) {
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

  const x = (i) => plotLeft + (count === 1 ? plotW / 2 : (i / (count - 1)) * plotW);
  const y = (price) => priceTop + (1 - (price - scale.lo) / (scale.hi - scale.lo)) * (priceBottom - priceTop);
  const maxVolume = Math.max(1, ...points.map((p) => p.volume || 0));
  const barW = clamp((plotW / count) * 0.66, 1, 24);

  // Month starts between the end labels: a hairline and the month's name, only
  // where they clear their neighbours.
  const startLabel = formatChartDay(points[0].day);
  const endLabel = formatChartDay(points[count - 1].day);
  const startClearance = startLabel.length * DATE_PILL_CHAR_WIDTH + DATE_PILL_PADDING + MONTH_LABEL_HALF_WIDTH;
  const endClearance = endLabel.length * DATE_PILL_CHAR_WIDTH + DATE_PILL_PADDING + MONTH_LABEL_HALF_WIDTH;
  const monthTicks = [];
  for (let i = 1; i < count - 1; i += 1) {
    if (!isMonthStart(points[i].day)) continue;
    const tickX = x(i);
    const previous = monthTicks.length ? monthTicks[monthTicks.length - 1].x : plotLeft;
    if (tickX - plotLeft < startClearance || plotRight - tickX < endClearance || tickX - previous < 44) {
      continue;
    }
    monthTicks.push({ x: tickX, label: formatChartMonth(points[i].day) });
  }

  // The day the legend reads: the probed one, or the latest. Under the probe
  // its date rides on the time axis as a tag, and any label it would land on
  // steps aside instead of peeking out from under it.
  const readoutIndex = probe == null ? count - 1 : clamp(probe, 0, count - 1);
  const readoutLabel = formatChartDay(points[readoutIndex].day);
  const pillW = Math.ceil(readoutLabel.length * DATE_PILL_CHAR_WIDTH + DATE_PILL_PADDING * 2);
  const pillX = clamp(x(readoutIndex) - pillW / 2, plotLeft, plotRight - pillW);
  const pillRight = pillX + pillW;
  const underPill = (left, right) => probe != null && left < pillRight && right > pillX;
  const startLabelHidden = underPill(plotLeft, plotLeft + startLabel.length * DATE_PILL_CHAR_WIDTH);
  const labelledMonths = monthTicks.filter(
    (tick) => !underPill(tick.x - MONTH_LABEL_HALF_WIDTH, tick.x + MONTH_LABEL_HALF_WIDTH)
  );

  const overlayLine = (overlay) =>
    valueSegments(series[overlay.key]).map((segment, s) => {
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
    if (count === 1) return 0;
    return clamp(Math.round(((px - PAD.left) / plotW) * (count - 1)), 0, count - 1);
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

  const shownLabels = visible.map((overlay) => overlay.label);
  const ariaLabel = `Daily price and volume history for the last ${count} days${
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
      </defs>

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

      {count > 1 && (
        <>
          <polygon
            className="history-area"
            fill={`url(#${gradientId})`}
            points={
              points
                .map((p, i) => `${x(i).toFixed(1)},${y(p.price).toFixed(1)}`)
                .concat(
                  `${x(count - 1).toFixed(1)},${priceBottom}`,
                  `${x(0).toFixed(1)},${priceBottom}`
                )
                .join(' ')
            }
          />
          <polyline
            className="history-price-line"
            points={points.map((p, i) => `${x(i).toFixed(1)},${y(p.price).toFixed(1)}`).join(' ')}
          />
        </>
      )}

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
        <text className="chart-text" x={plotLeft} y={dateBaseline}>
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
        <text className="chart-text" x={plotRight} y={dateBaseline} textAnchor="end">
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

// One answer per item and attempt: an answer that belongs to another item or
// an earlier attempt is kept but never shown, so a new item — and a retry —
// read as loading until their own history lands and a slow request for the
// previous attempt cannot replace it. The state is keyed by the request
// instead of being reset from an effect.
const NO_HISTORY = Object.freeze({
  itemId: null,
  attempt: 0,
  status: 'loading',
  points: null,
  overlays: null,
  daysStored: 0,
  error: null
});

export function ItemHistoryChart({ itemId, ranges = null, defaultRange = null }) {
  const [history, setHistory] = useState(NO_HISTORY);
  // The attempt: bumped by the error state's Retry, so asking again is the
  // player's click on a control, never an effect of its own.
  const [attempt, setAttempt] = useState(0);
  // The range shown: the caller's default, else the longest offered. A
  // change is the player's click on a range chip, so it is set in that
  // handler and never from an effect.
  const [rangeKey, setRangeKey] = useState(
    () => defaultRange ?? (ranges && ranges.length > 0 ? ranges[ranges.length - 1].key : null)
  );

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;

    const load = async (isRetry) => {
      try {
        const response = await getItemHistory(itemId);
        if (cancelled) return;
        const pts = (response.data && response.data.points) || [];
        // A series under five days has usually only just started: ask once
        // more before drawing it. Until then the chart is still loading.
        if (!isRetry && pts.length < 5) {
          retryTimer = setTimeout(() => load(true), 1500);
          return;
        }
        setHistory({
          itemId,
          attempt,
          status: 'ready',
          points: pts,
          overlays: response.data && response.data.overlays ? response.data.overlays : null,
          daysStored:
            response.data && typeof response.data.days_stored === 'number'
              ? response.data.days_stored
              : pts.length,
          error: null
        });
      } catch (err) {
        if (cancelled) return;
        setHistory({
          itemId,
          attempt,
          status: 'error',
          points: null,
          overlays: null,
          daysStored: 0,
          error: getApiErrorMessage(err, 'Unable to load price history.')
        });
      }
    };

    load(false);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [itemId, attempt]);

  const current = history.itemId === itemId && history.attempt === attempt ? history : NO_HISTORY;

  if (current.status === 'loading') {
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
  if (current.status === 'error') {
    return <ErrorState message={current.error} onRetry={() => setAttempt((n) => n + 1)} />;
  }
  if (!current.points || current.points.length === 0) {
    return (
      <div className="history-chart history-chart-empty">
        No price history recorded yet — snapshots are taken while the app runs.
      </div>
    );
  }

  // The drawn chart mounts with its data, so it measures its container's width
  // in the first frame it exists.
  return (
    <PriceHistoryChart
      points={current.points}
      overlays={current.overlays}
      daysStored={current.daysStored}
      ranges={ranges}
      rangeKey={rangeKey}
      onRangeChange={setRangeKey}
    />
  );
}

function PriceHistoryChart({ points, overlays, daysStored, ranges = null, rangeKey = null, onRangeChange = null }) {
  const [show, setShow] = useState(SHOW_NONE);
  const [probe, setProbe] = useState(null);
  const gradientId = useId();
  const reasonId = useId();
  const liveId = useId();
  const [plotRef, width] = useContainerWidth();

  // The range's window is drawn (90 days when no ranges are offered); every
  // overlay is cut by the same offset so the arrays stay index-aligned with
  // the drawn points.
  const offered = ranges && ranges.length > 0 ? ranges : null;
  const range = offered?.find((entry) => entry.key === rangeKey) ?? offered?.[offered.length - 1];
  const window = range ? range.days : DEFAULT_WINDOW;
  const shown = points.slice(-window);
  const offset = points.length - shown.length;
  const series = {};
  for (const overlay of OVERLAYS) {
    const values = overlays && Array.isArray(overlays[overlay.series]) ? overlays[overlay.series] : [];
    series[overlay.key] = values.slice(offset);
  }
  const count = shown.length;
  const recorded = daysStored || points.length;
  const safeProbe = probe != null && probe < count ? probe : null;
  const readoutIndex = safeProbe == null ? count - 1 : safeProbe;
  const readout = shown[readoutIndex];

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
      : `${formatChartDay(readout.day)}: price ${formatGp(readout.price)}, volume ${formatNumber(readout.volume)}${visible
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
          Collecting history… — only {count} day{count === 1 ? '' : 's'} recorded so far.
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
          points={shown}
          series={series}
          show={show}
          probe={safeProbe}
          onProbe={setProbe}
          width={width}
          gradientId={gradientId}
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
      <div id={liveId} className="chart-visually-hidden" role="status">
        {announcement}
      </div>
      {visible.some((overlay) => overlay.key !== 'median') && (
        <p className="history-chart-note">
          Averages use the days recorded; the app records a day when it runs.
        </p>
      )}
    </div>
  );
}
