import { useState, useEffect } from 'react';
import { getItemHistory, getApiErrorMessage } from '../api';
import { formatGp, formatNumber } from '../money';
import '../styles/PriceChart.css';

const CHART_W = 760;
const CHART_H = 260;
const CHART_PAD = { top: 14, right: 26, bottom: 30, left: 64 };

// One source of truth for each overlay line's dash pattern; the legend swatches
// read the same constant so swatch and line can never drift apart.
export const OVERLAY_DASH = { ma30: null, ma90: '6 4', ma200: '2 4', median: '4 4' };

function LegendSwatchLine({ className, color, dash }) {
  return (
    <svg
      className={`legend-swatch-line ${className}`}
      width="18"
      height="4"
      viewBox="0 0 18 4"
      aria-hidden="true"
      focusable="false"
    >
      <line
        x1="1"
        y1="2"
        x2="17"
        y2="2"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={dash || undefined}
      />
    </svg>
  );
}

function HistoryChartSvg({ points, overlays, show }) {
  const plotW = CHART_W - CHART_PAD.left - CHART_PAD.right;
  const plotH = CHART_H - CHART_PAD.top - CHART_PAD.bottom;
  const priceH = plotH * 0.6;
  const volH = plotH * 0.26;

  const prices = points.map((p) => p.price);
  let minPrice = Math.min(...prices);
  let maxPrice = Math.max(...prices);
  if (minPrice === maxPrice) {
    const pad = minPrice * 0.05 || 1;
    minPrice -= pad;
    maxPrice += pad;
  }
  const maxVolume = Math.max(1, ...points.map((p) => p.volume || 0));

  const x = (i) =>
    CHART_PAD.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const priceY = (price) =>
    CHART_PAD.top + (1 - (price - minPrice) / (maxPrice - minPrice)) * priceH;
  const volumeBase = CHART_H - CHART_PAD.bottom;
  const barW = Math.min(24, (plotW / points.length) * 0.66);

  const tooltip = (p) =>
    `${formatDay(p.day)}: ${formatGp(p.price)} · volume ${formatNumber(p.volume)}`;

  const priceBandBottom = CHART_PAD.top + priceH;
  const gridYs = [CHART_PAD.top, CHART_PAD.top + priceH / 2, priceBandBottom];
  const linePoints = points.map((p, i) => `${x(i).toFixed(1)},${priceY(p.price).toFixed(1)}`).join(' ');
  const areaPoints = `${linePoints} ${x(points.length - 1).toFixed(1)},${priceBandBottom} ${x(0).toFixed(1)},${priceBandBottom}`;

  const ma30Arr = (overlays && Array.isArray(overlays.ma30)) ? overlays.ma30 : [];
  const ma90Arr = (overlays && Array.isArray(overlays.ma90)) ? overlays.ma90 : [];
  const ma200Arr = (overlays && Array.isArray(overlays.ma200)) ? overlays.ma200 : [];
  const medianArr = (overlays && Array.isArray(overlays.median90)) ? overlays.median90 : [];

  const avgPolylinePoints = (arr) =>
    arr
      .map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${priceY(v).toFixed(1)}`))
      .filter(Boolean)
      .join(' ');

  const medianLatest = (() => {
    for (let i = medianArr.length - 1; i >= 0; i -= 1) {
      if (medianArr[i] != null) return medianArr[i];
    }
    return null;
  })();

  const shown = [];
  if (show && show.ma30 && ma30Arr.some((v) => v != null)) shown.push('30-day MA');
  if (show && show.ma90 && ma90Arr.some((v) => v != null)) shown.push('90-day MA');
  if (show && show.ma200 && ma200Arr.some((v) => v != null)) shown.push('200-day MA');
  if (show && show.median && medianLatest != null) shown.push('90-day median');

  const ariaLabel = `Daily price and volume history for the last ${points.length} days${
    shown.length ? `, showing ${shown.join(', ')}` : ''
  }`;

  return (
    <svg
      viewBox={`0 0 ${CHART_W} ${CHART_H}`}
      className="history-chart-svg"
      role="img"
      aria-label={ariaLabel}
    >
      <defs>
        <linearGradient id="history-area-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--gold)" stopOpacity="0.3" />
          <stop offset="100%" stopColor="var(--gold)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {gridYs.map((gy, i) => (
        <line
          key={`grid-${i}`}
          className="chart-grid-line"
          x1={CHART_PAD.left}
          y1={gy}
          x2={CHART_W - CHART_PAD.right}
          y2={gy}
        />
      ))}
      {points.map((p, i) => {
        const h = ((p.volume || 0) / maxVolume) * volH;
        return (
          <rect
            key={`vol-${i}`}
            className="history-vol-bar"
            x={x(i) - barW / 2}
            y={volumeBase - h}
            width={barW}
            height={h}
          >
            <title>{tooltip(p)}</title>
          </rect>
        );
      })}
      {points.length > 1 && (
        <>
          <polygon className="history-area" points={areaPoints} fill="url(#history-area-grad)" />
          <polyline className="history-price-line" points={linePoints} />
        </>
      )}
      {show && show.ma30 && ma30Arr.some((v) => v != null) && (
        <polyline
          className="chart-overlay chart-overlay-ma30"
          points={avgPolylinePoints(ma30Arr)}
          fill="none"
          stroke="var(--chart-ma30)"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {show && show.ma90 && ma90Arr.some((v) => v != null) && (
        <polyline
          className="chart-overlay chart-overlay-ma90"
          points={avgPolylinePoints(ma90Arr)}
          fill="none"
          stroke="var(--chart-ma90)"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          strokeDasharray={OVERLAY_DASH.ma90}
        />
      )}
      {show && show.ma200 && ma200Arr.some((v) => v != null) && (
        <polyline
          className="chart-overlay chart-overlay-ma200"
          points={avgPolylinePoints(ma200Arr)}
          fill="none"
          stroke="var(--chart-ma200)"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          strokeDasharray={OVERLAY_DASH.ma200}
        />
      )}
      {show && show.median && medianLatest != null && (
        <>
          <line
            className="chart-overlay chart-overlay-median"
            x1={CHART_PAD.left}
            y1={priceY(medianLatest)}
            x2={CHART_W - CHART_PAD.right}
            y2={priceY(medianLatest)}
            stroke="var(--chart-median)"
            strokeWidth="1.5"
            strokeDasharray={OVERLAY_DASH.median}
          />
          <text
            x={CHART_W - CHART_PAD.right}
            y={priceY(medianLatest) - 4}
            textAnchor="end"
            className="chart-text chart-overlay-median-label"
          >
            {formatNumber(medianLatest, { compact: true })}
          </text>
        </>
      )}
      {points.map((p, i) => (
        <circle
          key={`dot-${i}`}
          className={`history-price-dot${i === points.length - 1 ? ' history-price-dot-last' : ''}`}
          cx={x(i)}
          cy={priceY(p.price)}
          r={points.length > 40 ? 1.5 : i === points.length - 1 ? 4 : 3}
        >
          <title>{tooltip(p)}</title>
        </circle>
      ))}
      <text x={CHART_PAD.left - 8} y={CHART_PAD.top + 4} textAnchor="end" className="chart-text">
        {formatNumber(maxPrice, { compact: true })}
      </text>
      <text
        x={CHART_PAD.left - 8}
        y={CHART_PAD.top + priceH / 2 + 4}
        textAnchor="end"
        className="chart-text chart-text-dim"
      >
        {formatNumber((maxPrice + minPrice) / 2, { compact: true })}
      </text>
      <text x={CHART_PAD.left - 8} y={CHART_PAD.top + priceH} textAnchor="end" className="chart-text">
        {formatNumber(minPrice, { compact: true })}
      </text>
      <text x={CHART_PAD.left} y={CHART_H - 8} className="chart-text">
        {formatDay(points[0].day)}
      </text>
      <text x={CHART_W - CHART_PAD.right} y={CHART_H - 8} textAnchor="end" className="chart-text">
        {formatDay(points[points.length - 1].day)}
      </text>
    </svg>
  );
}

function formatDay(day) {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(day);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function ItemHistoryChart({ itemId }) {
  const [points, setPoints] = useState(null);
  const [overlays, setOverlays] = useState(null);
  const [daysStored, setDaysStored] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [show, setShow] = useState({ ma30: false, ma90: false, ma200: false, median: false });

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;
    setPoints(null);
    setOverlays(null);
    setError(null);
    setLoading(true);

    const load = async (isRetry) => {
      try {
        const response = await getItemHistory(itemId);
        if (cancelled) return;
        const pts = (response.data && response.data.points) || [];
        setOverlays(response.data && response.data.overlays ? response.data.overlays : null);
        setDaysStored(
          response.data && typeof response.data.days_stored === 'number'
            ? response.data.days_stored
            : pts.length
        );
        if (!isRetry && pts.length < 5) {
          retryTimer = setTimeout(() => load(true), 1500);
          return;
        }
        setPoints(pts);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setError(getApiErrorMessage(err, 'Unable to load price history.'));
        setLoading(false);
      }
    };

    load(false);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [itemId]);

  if (loading) {
    return (
      <div className="history-chart history-chart-loading">
        <div className="loading-spinner"></div>
        <span>Loading price history…</span>
      </div>
    );
  }
  if (error) {
    return <div className="error-message history-chart-error">{error}</div>;
  }
  if (!points || points.length === 0) {
    return (
      <div className="history-chart history-chart-empty">
        No price history recorded yet — snapshots are taken while the app runs.
      </div>
    );
  }

  const recorded = daysStored || points.length;
  const latestOverlay = (key) => {
    const arr = overlays && Array.isArray(overlays[key]) ? overlays[key] : null;
    if (!arr || arr.length === 0) return null;
    for (let i = arr.length - 1; i >= 0; i -= 1) {
      if (arr[i] != null) return arr[i];
    }
    return null;
  };

  const disabledReason = (needed) => `Needs ${needed} days of history; ${recorded} recorded`;

  const toggles = [
    { key: 'ma30', label: '30-day MA', needed: 30, overlayKey: 'ma30', disabled: latestOverlay('ma30') == null },
    { key: 'ma90', label: '90-day MA', needed: 90, overlayKey: 'ma90', disabled: latestOverlay('ma90') == null },
    { key: 'ma200', label: '200-day MA', needed: 200, overlayKey: 'ma200', disabled: latestOverlay('ma200') == null },
    { key: 'median', label: '90-day median', needed: 90, overlayKey: 'median90', disabled: latestOverlay('median90') == null }
  ];

  const anyAverageOn = show.ma30 || show.ma90 || show.ma200;

  const toggle = (key) => {
    setShow((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="history-chart">
      {points.length < 5 && (
        <p className="history-chart-note">
          Collecting history… — only {points.length} day{points.length === 1 ? '' : 's'} recorded so far.
        </p>
      )}
      <div className="chart-overlays" role="group" aria-label="Chart overlays">
        {toggles.map((t) => (
          <span className="chart-toggle-wrap" key={t.key}>
            <button
              type="button"
              className={`chart-toggle${show[t.key] ? ' is-pressed' : ''}`}
              aria-pressed={show[t.key]}
              disabled={t.disabled}
              onClick={() => toggle(t.key)}
            >
              {t.label}
            </button>
            {t.disabled && (
              <span className="chart-toggle-reason">{disabledReason(t.needed)}</span>
            )}
          </span>
        ))}
      </div>
      <HistoryChartSvg points={points.slice(-90)} overlays={overlays} show={show} />
      <div className="history-chart-legend">
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-price"></span>Price (gp)
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-swatch-volume"></span>Volume
        </span>
        {show.ma30 && latestOverlay('ma30') != null && (
          <span className="legend-item">
            <LegendSwatchLine className="legend-swatch-ma30" color="var(--chart-ma30)" dash={OVERLAY_DASH.ma30} />
            30-day MA
          </span>
        )}
        {show.ma90 && latestOverlay('ma90') != null && (
          <span className="legend-item">
            <LegendSwatchLine className="legend-swatch-ma90" color="var(--chart-ma90)" dash={OVERLAY_DASH.ma90} />
            90-day MA
          </span>
        )}
        {show.ma200 && latestOverlay('ma200') != null && (
          <span className="legend-item">
            <LegendSwatchLine className="legend-swatch-ma200" color="var(--chart-ma200)" dash={OVERLAY_DASH.ma200} />
            200-day MA
          </span>
        )}
        {show.median && latestOverlay('median90') != null && (
          <span className="legend-item">
            <LegendSwatchLine className="legend-swatch-median" color="var(--chart-median)" dash={OVERLAY_DASH.median} />
            90-day median
          </span>
        )}
      </div>
      {anyAverageOn && (
        <p className="history-chart-note">
          Averages use the days recorded; the app records a day when it runs.
        </p>
      )}
    </div>
  );
}

