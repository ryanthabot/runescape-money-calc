const liveArchive = require('./liveArchive');
const { isPriced } = require('./chartStats');

// The ranged half of GET /api/market/history/:itemId (Vision Goal 9, part 2):
// the history path reads beyond the wiki's 90-day window from the app's own
// stores. The daily price_history rows are the daily half (and, inside the
// wiki's window, the upstream fallback: marketStore.backfillItem fills them
// from the wiki's per-item history). The live_price_archive rows part 1
// captures hourly are the intraday half, read through its own reader
// (liveArchive.getSeries) so this module never re-implements the archive's
// format logic. Wiki-derived figures keep the wiki attribution line.

// The wiki's per-item history reaches back this far; inside it the stored
// daily rows can be backfilled from upstream, beyond it only the local
// stores answer.
const UPSTREAM_WINDOW_DAYS = 90;

// The longest range served: the archive's own retention (400 days), so the
// window never reaches past what part 1 keeps.
const RANGE_MAX_DAYS = liveArchive.RETENTION_DAYS;

// Ranges this many days or shorter serve every hourly archive row the window
// holds (the default view's own window: unchanged answers up to here); longer
// ranges downsample to one point per day (liveArchive.getSeriesPerDay), the
// day's newest capture, so the served series stays bounded (issue #573).
const RANGE_HOURLY_DAYS = 90;

// The read guard on a full-resolution range path: the capture writes at most
// one row per item per hourly poller tick (services/liveArchive.js), so a
// RANGE_HOURLY_DAYS window holds at most this many rows and the limit never
// truncates in practice — it bounds the read the way the archive route's
// limits do, newest rows first.
const RANGE_HOURLY_LIMIT = RANGE_HOURLY_DAYS * 24;

// A span of UTC days with no stored point. It is a label in `gaps`, never a
// point in the series: nothing is interpolated and no price is invented.
const GAP_KIND = 'no stored data';

// The overlays' windows are counted in stored UTC days, never in served
// points (issue #1237): on an hourly range the served series holds up to 24
// captures a day, so a point-count window under the "30-day MA" label spans
// about 30 hours. The route computes the overlays over one point per stored
// day — the long ranges' own downsampling — warmed by this many days before
// the drawn window, so the 200-day average can fill at the window's first
// point when stored history reaches back that far (the legacy view reads the
// store's whole depth for the same reason).
const OVERLAY_WARMUP_DAYS = 200 - 1;

const DAY_MS = 86400000;

function utcDay(at) {
  return String(at).slice(0, 10);
}

function nextDay(day) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

function dayMs(day) {
  return Date.parse(`${day}T00:00:00Z`);
}

function ageSeconds(at, now) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((now - ms) / 1000));
}

function ageOf(at, now) {
  return { at, age_seconds: ageSeconds(at, now) };
}

// One archive row's chart coordinate: the midpoint of the stored priced sides
// (the priced side when only one is). A Grand Exchange price is never really
// 0, the rule #921/#943 gave the daily path: a stored 0 side is an unknown
// side, never a quote, so it can neither become a point at 0 nor drag a
// midpoint toward 0. The stored buy/sell figures stay verbatim on the point;
// a row with neither side priced has no price and is skipped.
function archivePrice(row) {
  const buy = isPriced(row.buy) ? row.buy : null;
  const sell = isPriced(row.sell) ? row.sell : null;
  if (buy !== null && sell !== null) return (buy + sell) / 2;
  if (buy !== null) return buy;
  if (sell !== null) return sell;
  return null;
}

function dailyPoint(row, now) {
  const at = `${row.day}T00:00:00.000Z`;
  return {
    at,
    kind: 'daily',
    price: row.price,
    day: row.day,
    volume: row.volume,
    age: ageOf(at, now)
  };
}

function archivePoint(row, price, now) {
  return {
    at: row.capturedAt,
    kind: row.kind,
    price,
    capturedAt: row.capturedAt,
    buy: row.buy,
    buyTime: row.buyTime,
    sell: row.sell,
    sellTime: row.sellTime,
    age: ageOf(row.capturedAt, now)
  };
}

// Merge the two stores over [fromDay, toDay] (inclusive UTC days) into one
// ascending series. Each day is answered by the archive's hourly rows when it
// has any, else by its daily row, else by nothing. Only stored priced figures
// become points; a day with no stored point — or a stored day whose price is
// unknown (missing or 0, see the dailyByDay guard below) — joins a labelled
// gap instead. The overlays later run over the returned series unchanged.
function buildRange({ dailyRows = [], archiveRows = [], fromDay, toDay, now = Date.now() }) {
  const archiveByDay = new Map();
  for (const row of archiveRows) {
    const price = archivePrice(row);
    if (price === null) continue;
    const day = utcDay(row.capturedAt);
    if (!archiveByDay.has(day)) archiveByDay.set(day, []);
    archiveByDay.get(day).push(archivePoint(row, price, now));
  }

  const dailyByDay = new Map();
  for (const row of dailyRows) {
    // A stored row without a priced quote is not a price point; the day stays
    // a labelled gap rather than becoming a fabricated quote. price 0 is the
    // known shape of an unknown price: a price_history row is stored when
    // price > 0 or volume > 0 (services/marketStore.js), so a snapshot day
    // the catalogue had volume for but no price for stores 0 — the rule
    // #921 gave the Screener's stats, applied to this chart (issue #943).
    if (!isPriced(row)) continue;
    if (!dailyByDay.has(row.day)) dailyByDay.set(row.day, row);
  }

  const points = [];
  const gaps = [];
  let gapFrom = null;

  const closeGap = (endDay) => {
    if (gapFrom === null) return;
    const last = new Date(dayMs(endDay) - DAY_MS).toISOString().slice(0, 10);
    gaps.push({
      from: gapFrom,
      to: last,
      days: Math.round((dayMs(last) - dayMs(gapFrom)) / DAY_MS) + 1,
      kind: GAP_KIND
    });
    gapFrom = null;
  };

  for (let day = fromDay; day <= toDay; day = nextDay(day)) {
    const archive = archiveByDay.get(day);
    if (archive && archive.length > 0) {
      closeGap(day);
      points.push(...archive);
    } else if (dailyByDay.has(day)) {
      closeGap(day);
      points.push(dailyPoint(dailyByDay.get(day), now));
    } else if (gapFrom === null) {
      gapFrom = day;
    }
  }
  // A trailing gap runs to the last day of the window.
  closeGap(nextDay(toDay));

  return { points, gaps };
}

// The first UTC day the overlay input spans: OVERLAY_WARMUP_DAYS before the
// drawn window's start, so a full 200-day window can sit behind the window's
// first drawn point when stored history reaches back that far.
function overlayWindowStart(fromDay) {
  return new Date(dayMs(fromDay) - OVERLAY_WARMUP_DAYS * DAY_MS).toISOString().slice(0, 10);
}

// Map per-day overlays onto the served points (issue #1237). The overlays
// were computed over one point per stored UTC day — a window counted in
// stored days, which is what the "30-day MA" label says — while the served
// series holds every hourly capture the range covers. Each drawn point
// carries its own day's overlay value, so the arrays stay index-aligned with
// the points and two captures of the same day share one value. A point whose
// day is absent from the per-day series answers null (defensively: a served
// point's day is stored, so the per-day series holds it).
function alignOverlaysToPoints(points, perDaySeries, perDayOverlays) {
  const dayIndex = new Map();
  (Array.isArray(perDaySeries) ? perDaySeries : []).forEach((point, i) => {
    if (point && typeof point.at === 'string') dayIndex.set(point.at.slice(0, 10), i);
  });
  const at = (key) => {
    const values = (perDayOverlays && Array.isArray(perDayOverlays[key])) ? perDayOverlays[key] : [];
    return (Array.isArray(points) ? points : []).map((point) => {
      const i = typeof point.at === 'string' ? dayIndex.get(point.at.slice(0, 10)) : undefined;
      return i === undefined ? null : values[i];
    });
  };
  return { ma30: at('ma30'), ma90: at('ma90'), ma200: at('ma200'), median90: at('median90') };
}

// What answered the range, so the response says which ranges came from which
// store instead of leaving the reader to guess.
function describeSources(points, { fromDay, toDay }) {
  const archivePoints = points.filter((point) => point.kind !== 'daily');
  const dailyPoints = points.filter((point) => point.kind === 'daily');
  const span = (list) => ({
    points: list.length,
    first: list.length > 0 ? list[0].at : null,
    last: list.length > 0 ? list[list.length - 1].at : null
  });
  return {
    archive: span(archivePoints),
    daily: span(dailyPoints),
    upstream: {
      window_days: UPSTREAM_WINDOW_DAYS,
      fallback: 'Inside the wiki window a day without archive rows answers from the daily rows, which the backfill fills from upstream.'
    },
    range: { from: fromDay, to: toDay }
  };
}

module.exports = {
  UPSTREAM_WINDOW_DAYS,
  RANGE_MAX_DAYS,
  RANGE_HOURLY_DAYS,
  RANGE_HOURLY_LIMIT,
  GAP_KIND,
  OVERLAY_WARMUP_DAYS,
  buildRange,
  overlayWindowStart,
  alignOverlaysToPoints,
  describeSources,
  archivePrice,
  ageOf
};
