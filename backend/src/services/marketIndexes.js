const weirdgloop = require('./weirdgloop');
const { pageUrl } = require('./wiki');

// The six Grand Exchange market indexes the RuneScape Wiki's Market Watch page
// shows, in its order. `id` is the exchange API's id for an index (the name of
// the generator template) and `page` its canonical wiki page. The API is
// documented at
// https://runescape.wiki/w/RuneScape:Grand_Exchange_Market_Watch/Usage_and_APIs
const INDEXES = [
  {
    id: 'GE Common Trade Index',
    name: 'Common Trade Index',
    page: 'RuneScape:Grand Exchange Market Watch/Common Trade Index'
  },
  {
    id: 'GE Food Index',
    name: 'Food Index',
    page: 'RuneScape:Grand Exchange Market Watch/Food Index'
  },
  {
    id: 'GE Herb Index',
    name: 'Herb Index',
    page: 'RuneScape:Grand Exchange Market Watch/Herb Index'
  },
  {
    id: 'GE Log Index',
    name: 'Log Index',
    page: 'RuneScape:Grand Exchange Market Watch/Log Index'
  },
  {
    id: 'GE Metal Index',
    name: 'Metal Index',
    page: 'RuneScape:Grand Exchange Market Watch/Metal Index'
  },
  {
    id: 'GE Rune Index',
    name: 'Rune Index',
    page: 'RuneScape:Grand Exchange Market Watch/Rune Index'
  }
];

// The day change needs the point before the latest one, so the 90-day series
// is kept for 30 minutes: an hourly poller refresh then re-reads it each hour.
const SERIES_TTL_MS = 30 * 60 * 1000;

// A series that failed is retried with exponential back-off (5, 10, 20, then
// every 30 minutes) instead of on every read: one unavailable series must not
// turn each page view into an upstream request.
const SERIES_RETRY_BASE_MS = 5 * 60 * 1000;
const SERIES_RETRY_MAX_MS = 30 * 60 * 1000;

// After the /latest request itself fails, wait this long before trying the
// whole refresh again, so an upstream outage is not probed on every read.
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

// id -> { price, volume, updatedAt, priceAttemptedAt, previous,
//         seriesFetchedAt, seriesAttemptedAt, seriesFailures }
const cache = new Map();
let fetchedAt = null;
let refreshInFlight = null;
let lastLatestFailureAt = null;

// At most two decimals, never rounded to a whole number.
function round2(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

// The point before the latest one in a /last90d series. Index points are
// objects ({ id, price, volume, timestamp }, timestamp in epoch ms) unlike
// the arrays items use.
function previousFromSeries(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const point = points[points.length - 2];
  const price = point && typeof point === 'object' ? point.price : null;
  return Number.isFinite(price) ? price : null;
}

// How long a failed series waits before its next attempt.
function retryDelayMs(failures) {
  const exponent = Math.max(0, (failures || 1) - 1);
  return Math.min(SERIES_RETRY_BASE_MS * 2 ** exponent, SERIES_RETRY_MAX_MS);
}

// Whether one index's 90-day series is due: after a failure, only once its
// back-off has elapsed - even when an earlier attempt succeeded, whose old
// seriesFetchedAt would otherwise make it due on every read; otherwise never
// fetched or past its TTL. A missing entry has nothing to fetch it for - the
// /latest response fills prices first.
function seriesDue(entry, now) {
  if (!entry) return false;
  const failures = entry.seriesFailures || 0;
  if (failures > 0 && Number.isFinite(entry.seriesAttemptedAt)) {
    return now - entry.seriesAttemptedAt >= retryDelayMs(failures);
  }
  if (Number.isFinite(entry.seriesFetchedAt)) {
    return now - entry.seriesFetchedAt >= SERIES_TTL_MS;
  }
  if (!Number.isFinite(entry.seriesAttemptedAt)) return true;
  return now - entry.seriesAttemptedAt >= retryDelayMs(failures);
}

// Whether a refresh would do anything: a price is missing, or a series is
// due. A price the feed answered without — a null price, an id omitted from
// the response — holds for the refresh interval from the attempt that left
// it unanswered: the feed's answer is not missing work, so a 0-priced index
// costs one /latest probe per interval instead of one per read (#1238). A
// recent /latest failure holds the whole refresh back until the interval
// elapses, so an outage costs one request per interval, not one per read.
function needsRefresh(now = Date.now()) {
  if (cache.size === 0) return true;
  if (Number.isFinite(lastLatestFailureAt) && now - lastLatestFailureAt < REFRESH_INTERVAL_MS) {
    return false;
  }
  return INDEXES.some((index) => {
    const entry = cache.get(index.id);
    if (!entry || !Number.isFinite(entry.price)) {
      // Answered while a /latest run that left this index without a price is
      // inside the interval; due again once the attempt is older, or when no
      // attempt is stamped at all.
      const attemptedAt = entry ? entry.priceAttemptedAt : undefined;
      if (!Number.isFinite(attemptedAt)) return true;
      return now - attemptedAt >= REFRESH_INTERVAL_MS;
    }
    return seriesDue(entry, now);
  });
}

async function refresh() {
  try {
    const ids = INDEXES.map((index) => index.id);
    const entries = await weirdgloop.getLatestEntries(ids);
    if (!entries || Object.keys(entries).length === 0) {
      throw new Error('no index prices returned');
    }
    lastLatestFailureAt = null;

    for (const index of INDEXES) {
      const entry = entries[index.id];
      const current = cache.get(index.id) || {};
      const next = { ...current };
      if (entry) {
        next.price = entry.price;
        next.volume = entry.volume;
        next.updatedAt = entry.timestamp || current.updatedAt || null;
      }
      if (!entry || !Number.isFinite(entry.price)) {
        // The run answered this index without a price — the id absent from
        // the response, or the 0-priced shape the client hands over as null
        // (#1171). Stamp the attempt (#1238): needsRefresh holds the answer
        // for the refresh interval, so the index costs one /latest probe per
        // interval instead of one per read. The entry is created even for an
        // absent id, so the series loop below still fills its row's
        // day-change basis.
        next.priceAttemptedAt = Date.now();
      }
      cache.set(index.id, next);
    }

    // One series request per due index, all through the weirdgloop client so
    // the shared politeness budget applies. A failure marks that index only:
    // the others keep their cached day change and the failed one backs off.
    const now = Date.now();
    for (const index of INDEXES) {
      const current = cache.get(index.id);
      if (!seriesDue(current, now)) continue;
      try {
        const points = await weirdgloop.getLast90d(index.id);
        const updated = cache.get(index.id) || {};
        const landedAt = Date.now();
        cache.set(index.id, {
          ...updated,
          previous: previousFromSeries(points),
          seriesFetchedAt: landedAt,
          seriesAttemptedAt: landedAt,
          seriesFailures: 0
        });
      } catch (err) {
        const updated = cache.get(index.id) || {};
        cache.set(index.id, {
          ...updated,
          seriesAttemptedAt: Date.now(),
          seriesFailures: (updated.seriesFailures || 0) + 1
        });
        console.error(`[marketIndexes] ${index.id} history unavailable: ${err.message}`);
      }
    }

    // The run's own freshness stamp, read off the same clock the due and
    // back-off math use (Date.now), so a stamp always names the run that set
    // it — the same pattern livePrices.js stamps its snapshot with.
    fetchedAt = new Date(Date.now()).toISOString();
  } catch (err) {
    lastLatestFailureAt = Date.now();
    console.error(`[marketIndexes] refresh failed: ${err.message}`);
    // Anything cached keeps serving, with per-index staleness; only an empty
    // cache lets the route answer 502/504 through the shared error handler.
    if (cache.size === 0) throw err;
  }
}

// Bring the cache up to date. Concurrent callers share one run, and a run
// that would not refresh anything (everything cached and not yet due) makes
// no request at all.
function refreshIndexes() {
  if (!refreshInFlight) {
    if (!needsRefresh()) return Promise.resolve();
    refreshInFlight = refresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

// True when every index has its 90-day series cached, so the read can answer
// all six rows from cache (a price the feed answered without keeps serving
// as null — held, not missing, #1238). The series marks its entry only once
// it has landed (seriesFetchedAt), so an entry without one — a refresh still
// in flight, or a series that failed and never landed — keeps the cache
// incomplete.
function hasCompleteIndexes() {
  return INDEXES.every((index) => {
    const entry = cache.get(index.id);
    return Boolean(entry && Number.isFinite(entry.seriesFetchedAt));
  });
}

function buildIndex(index) {
  const entry = cache.get(index.id) || {};
  const price = round2(entry.price);
  const previous = round2(entry.previous);
  const change = price !== null && previous !== null ? round2(price - previous) : null;
  const changePct =
    change !== null && previous !== null && previous !== 0
      ? round2(((price - previous) / previous) * 100)
      : null;

  return {
    id: index.id,
    name: index.name,
    price,
    updated_at: entry.updatedAt || null,
    previous,
    change,
    change_pct: changePct,
    // When the series behind previous (and so the change) was last fetched,
    // as an ISO time; null when it never landed. A run whose series failed
    // and backed off still moves the response's fetched_at, so a stale day
    // change carries its own age instead of dressing in that freshness.
    series_fetched_at:
      Number.isFinite(entry.seriesFetchedAt) && entry.seriesFetchedAt > 0
        ? new Date(entry.seriesFetchedAt).toISOString()
        : null,
    wiki_url: pageUrl(index.page)
  };
}

// The cached indexes in their fixed order, or null while nothing is cached.
function getCachedIndexes() {
  if (cache.size === 0) return null;
  return {
    fetched_at: fetchedAt,
    indexes: INDEXES.map(buildIndex)
  };
}

module.exports = {
  INDEXES,
  refreshIndexes,
  hasCompleteIndexes,
  getCachedIndexes
};
