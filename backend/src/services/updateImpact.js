const { archivePrice } = require('./marketHistory');
const { getItemMappingCached } = require('./weirdgloop');

// Update impact (Vision Goal 9): how past Jagex announcements moved prices.
// For one stored announcement this scans the app's own price history in two
// named windows around its publication - the pre-window (the run-up and the
// speculation) and the post-window (the actual move) - and answers the items
// whose move was abnormal, each with its figure, kind and age, the window and
// the direction.
//
// The history is the app's own: the hourly change-only live-price archive
// (services/liveArchive.js, schema 013) and the daily price_history store
// (services/marketStore.js). Archive rows are priced by marketHistory's
// archivePrice, so this module never re-implements their format. The stores
// accumulate from the feed's recent window, so an announcement outside what
// they cover answers `insufficient_coverage` with the covered range named -
// never a figure folded from nothing. An unpriced or unarchived item is
// omitted, never reported as a 0 move.

const DAY_MS = 86400000;

// The measured windows, in days either side of the announcement's publication.
// The pre-window ends at publication (the run-up), the post-window starts
// there (the actual move).
const PRE_WINDOW_DAYS = 7;
const POST_WINDOW_DAYS = 7;

// A post-window move at or beyond this absolute percentage counts as
// abnormal. First-cut and named so it is easy to tune; the tests pin it.
const MOVE_THRESHOLD_PCT = 5;

// The ranked list is capped; `total` still reports every abnormal mover.
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// Answer states. A known announcement always answers 200 with one of these;
// the non-ok states carry a reason instead of an empty-looking item list.
const OK = 'ok';
const IMPACT_UNAVAILABLE = 'impact_unavailable';
const INSUFFICIENT_COVERAGE = 'insufficient_coverage';

const DIRECTION_UP = 'up';
const DIRECTION_DOWN = 'down';
const DIRECTION_FLAT = 'flat';

// Why a window could not be measured. Labels, never invented figures.
const REASON_NO_PUBLICATION_DATE = 'the announcement has no publication date';
const REASON_NOT_PUBLISHED = 'the announcement is not published yet';
const REASON_POST_WINDOW_OPEN = 'the post window has not elapsed yet';

const FIGURE_KINDS = {
  pre_window_move: `derived: last stored price at publication vs ${PRE_WINDOW_DAYS} days before`,
  post_window_move: `derived: last stored price ${POST_WINDOW_DAYS} days after publication vs at publication`
};

const RANKED_BY = 'absolute post-window move, descending, then item id ascending';

function round2(value) {
  return Math.round(value * 100) / 100;
}

function directionOf(pct) {
  if (pct > 0) return DIRECTION_UP;
  if (pct < 0) return DIRECTION_DOWN;
  return DIRECTION_FLAT;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function ageOf(at, now) {
  const ms = Date.parse(at);
  return {
    at,
    age_seconds: Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null
  };
}

function utcDay(at) {
  return String(at).slice(0, 10);
}

// The two measured windows for a publication instant, as UTC ISO instants.
function windowsFor(pubMs) {
  const preStart = pubMs - PRE_WINDOW_DAYS * DAY_MS;
  const postEnd = pubMs + POST_WINDOW_DAYS * DAY_MS;
  return {
    pre_days: PRE_WINDOW_DAYS,
    post_days: POST_WINDOW_DAYS,
    pre: { from: iso(preStart), to: iso(pubMs) },
    post: { from: iso(pubMs), to: iso(postEnd) },
    from: iso(preStart),
    to: iso(postEnd)
  };
}

// The stored history's covered range: the union of the live-price archive's
// captured instants and the daily store's days (a day covers its whole span,
// since its row can answer any boundary inside it). Null ends when a store is
// empty; both null when nothing is stored.
function getCoverage(db) {
  const archive = db
    .prepare(
      'SELECT MIN(captured_at) AS first_at, MAX(captured_at) AS last_at FROM live_price_archive WHERE buy IS NOT NULL OR sell IS NOT NULL'
    )
    .get();
  const daily = db
    .prepare('SELECT MIN(day) AS first_at, MAX(day) AS last_at FROM price_history WHERE price > 0')
    .get();

  let from = null;
  let to = null;
  const consider = (value, isDay, isEnd) => {
    if (!value) return;
    const at = isDay ? `${value}T${isEnd ? '23:59:59.999' : '00:00:00.000'}Z` : value;
    if (from === null || at < from) from = at;
    if (to === null || at > to) to = at;
  };
  consider(archive.first_at, false, false);
  consider(archive.last_at, false, true);
  consider(daily.first_at, true, false);
  consider(daily.last_at, true, true);
  return { from, to };
}

// One priced point of an item's series. Archive and daily rows share the
// shape; `source` orders a same-instant tie so the archive wins (the merged
// range read's precedence in services/marketHistory.js).
function archivePoint(row) {
  return {
    ms: Date.parse(row.captured_at),
    at: row.captured_at,
    price: archivePrice(row),
    kind: 'latest',
    source: 1
  };
}

function dailyPoint(row) {
  const at = `${row.day}T00:00:00.000Z`;
  return { ms: Date.parse(at), at, price: row.price, kind: 'daily', source: 0 };
}

function addPoint(byItem, point) {
  if (!Number.isFinite(point.ms) || !Number.isFinite(point.price) || !(point.price > 0)) return;
  if (!byItem.has(point.item_id)) byItem.set(point.item_id, []);
  byItem.get(point.item_id).push(point);
}

// Every item's merged series over the measured window, in four bulk reads
// (never a query per item): the window's archive and daily rows, plus each
// item's last stored point before the window so a boundary is still priced
// when the item did not change inside it.
function readSeries(db, windows) {
  const fromDay = utcDay(windows.from);
  const toDay = utcDay(windows.to);
  const byItem = new Map();

  const archiveWindow = db
    .prepare(
      'SELECT item_id, captured_at, buy, sell FROM live_price_archive WHERE captured_at >= ? AND captured_at <= ? ORDER BY item_id, captured_at'
    )
    .all(windows.from, windows.to);
  for (const row of archiveWindow) addPoint(byItem, { ...archivePoint(row), item_id: row.item_id });

  const archiveBaseline = db
    .prepare(
      `SELECT a.item_id, a.captured_at, a.buy, a.sell
       FROM live_price_archive a
       JOIN (SELECT item_id, MAX(captured_at) AS captured_at FROM live_price_archive
             WHERE captured_at < ? GROUP BY item_id) b
         ON a.item_id = b.item_id AND a.captured_at = b.captured_at`
    )
    .all(windows.from);
  for (const row of archiveBaseline) addPoint(byItem, { ...archivePoint(row), item_id: row.item_id });

  const dailyWindow = db
    .prepare(
      'SELECT item_id, day, price FROM price_history WHERE day >= ? AND day <= ? ORDER BY item_id, day'
    )
    .all(fromDay, toDay);
  for (const row of dailyWindow) addPoint(byItem, { ...dailyPoint(row), item_id: row.item_id });

  const dailyBaseline = db
    .prepare(
      `SELECT p.item_id, p.day, p.price
       FROM price_history p
       JOIN (SELECT item_id, MAX(day) AS day FROM price_history WHERE day < ? GROUP BY item_id) b
         ON p.item_id = b.item_id AND p.day = b.day`
    )
    .all(fromDay);
  for (const row of dailyBaseline) addPoint(byItem, { ...dailyPoint(row), item_id: row.item_id });

  for (const points of byItem.values()) {
    points.sort((a, b) => a.ms - b.ms || a.source - b.source);
    // A same-instant duplicate keeps the higher-priority row (the archive).
    let write = 0;
    for (const point of points) {
      if (write > 0 && points[write - 1].ms === point.ms) {
        points[write - 1] = point;
      } else {
        points[write] = point;
        write += 1;
      }
    }
    points.length = write;
  }

  return byItem;
}

// The last stored point at or before an instant (the series is ascending).
function pointAtOrBefore(points, ms) {
  for (let i = points.length - 1; i >= 0; i -= 1) {
    if (points[i].ms <= ms) return points[i];
  }
  return null;
}

function figure(points, fromMs, toMs, kind, now) {
  const from = pointAtOrBefore(points, fromMs);
  const to = pointAtOrBefore(points, toMs);
  if (!from || !to) return null;
  const pct = round2(((to.price - from.price) / from.price) * 100);
  return {
    pct,
    kind,
    direction: directionOf(pct),
    from: { at: from.at, price: from.price, kind: from.kind },
    to: { at: to.at, price: to.price, kind: to.kind },
    age: ageOf(to.at, now)
  };
}

function announcementView(row) {
  return {
    id: row.id,
    guid: row.guid,
    title: row.title,
    category: row.category,
    link: row.link,
    pub_date: row.pub_date,
    enclosure_url: row.enclosure_url,
    created_at: row.created_at
  };
}

// The impact of one stored announcement, from the app's own history.
// `announcement` is a news_items row. Returns the answer object described in
// the route; it reads only stored rows and starts no upstream work.
function computeImpact(db, announcement, { now = Date.now(), limit = DEFAULT_LIMIT } = {}) {
  const base = { announcement: announcementView(announcement), as_of: iso(now) };

  const pubMs = announcement.pub_date ? Date.parse(announcement.pub_date) : NaN;
  if (!Number.isFinite(pubMs)) {
    return {
      ...base,
      status: IMPACT_UNAVAILABLE,
      reason: REASON_NO_PUBLICATION_DATE,
      items: null
    };
  }

  const windows = windowsFor(pubMs);
  const postEndMs = pubMs + POST_WINDOW_DAYS * DAY_MS;
  if (pubMs > now) {
    return {
      ...base,
      status: IMPACT_UNAVAILABLE,
      reason: REASON_NOT_PUBLISHED,
      windows,
      post_window_ends_at: windows.post.to,
      items: null
    };
  }
  if (postEndMs > now) {
    return {
      ...base,
      status: IMPACT_UNAVAILABLE,
      reason: REASON_POST_WINDOW_OPEN,
      windows,
      post_window_ends_at: windows.post.to,
      items: null
    };
  }

  const coverage = getCoverage(db);
  const covered =
    coverage.from !== null &&
    coverage.to !== null &&
    pubMs - PRE_WINDOW_DAYS * DAY_MS >= Date.parse(coverage.from) &&
    postEndMs <= Date.parse(coverage.to);
  if (!covered) {
    const coveredText =
      coverage.from === null
        ? null
        : `${coverage.from} to ${coverage.to}`;
    return {
      ...base,
      status: INSUFFICIENT_COVERAGE,
      reason:
        coveredText === null
          ? `the stored price history covers nothing yet, so the announcement's ${windows.from} to ${windows.to} window cannot be measured`
          : `the stored price history covers ${coveredText}, which does not span the announcement's ${windows.from} to ${windows.to} window`,
      windows,
      coverage,
      items: null
    };
  }

  const preStartMs = pubMs - PRE_WINDOW_DAYS * DAY_MS;
  const byItem = readSeries(db, windows);

  // Rank on lightweight records (id and the rounded move) and materialise the
  // item views only for the returned page.
  const records = [];
  for (const [itemId, points] of byItem) {
    const post = figure(points, pubMs, postEndMs, FIGURE_KINDS.post_window_move, now);
    if (!post || Math.abs(post.pct) < MOVE_THRESHOLD_PCT) continue;
    const pre = figure(points, preStartMs, pubMs, FIGURE_KINDS.pre_window_move, now);
    records.push({ id: itemId, post, pre });
  }
  records.sort((a, b) => Math.abs(b.post.pct) - Math.abs(a.post.pct) || a.id - b.id);

  const catalogue = getItemMappingCached();
  const nameById = new Map();
  if (Array.isArray(catalogue)) {
    for (const entry of catalogue) nameById.set(entry.id, entry.name);
  }

  const page = records.slice(0, limit);
  return {
    ...base,
    status: OK,
    windows,
    coverage,
    threshold_pct: MOVE_THRESHOLD_PCT,
    ranked_by: RANKED_BY,
    total: records.length,
    limit,
    items: page.map((record, index) => ({
      rank: index + 1,
      item_id: record.id,
      name: nameById.has(record.id) ? nameById.get(record.id) : null,
      direction: record.post.direction,
      pre_window_move: record.pre,
      post_window_move: record.post,
      window: { from: windows.from, to: windows.to }
    }))
  };
}

module.exports = {
  PRE_WINDOW_DAYS,
  POST_WINDOW_DAYS,
  MOVE_THRESHOLD_PCT,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  OK,
  IMPACT_UNAVAILABLE,
  INSUFFICIENT_COVERAGE,
  DIRECTION_UP,
  DIRECTION_DOWN,
  DIRECTION_FLAT,
  FIGURE_KINDS,
  RANKED_BY,
  windowsFor,
  getCoverage,
  computeImpact
};
