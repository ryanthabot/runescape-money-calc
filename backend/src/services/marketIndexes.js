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

// id -> { price, volume, updatedAt, previous, seriesFetchedAt }
const cache = new Map();
let fetchedAt = null;
let refreshInFlight = null;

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

async function refresh() {
  try {
    const ids = INDEXES.map((index) => index.id);
    const entries = await weirdgloop.getLatestEntries(ids);
    if (!entries || Object.keys(entries).length === 0) {
      throw new Error('no index prices returned');
    }

    for (const index of INDEXES) {
      const entry = entries[index.id];
      if (!entry) continue;
      const current = cache.get(index.id) || {};
      cache.set(index.id, {
        ...current,
        price: entry.price,
        volume: entry.volume,
        updatedAt: entry.timestamp || current.updatedAt || null
      });
    }

    // One series request per index, at most once per SERIES_TTL_MS, all
    // through the weirdgloop client so the shared politeness budget applies.
    const now = Date.now();
    for (const index of INDEXES) {
      const current = cache.get(index.id);
      if (!current) continue;
      if (current.seriesFetchedAt && now - current.seriesFetchedAt < SERIES_TTL_MS) continue;
      try {
        const points = await weirdgloop.getLast90d(index.id);
        const updated = cache.get(index.id) || {};
        cache.set(index.id, {
          ...updated,
          previous: previousFromSeries(points),
          seriesFetchedAt: Date.now()
        });
      } catch (err) {
        console.error(`[marketIndexes] ${index.id} history unavailable: ${err.message}`);
      }
    }

    fetchedAt = new Date().toISOString();
  } catch (err) {
    console.error(`[marketIndexes] refresh failed: ${err.message}`);
    // A complete cache keeps serving its last values; a partly warmed one
    // lets the route answer 502/504 through the shared error handler
    // instead of presenting an unfinished refresh as final.
    if (!hasCompleteIndexes()) throw err;
  }
}

// Refresh every index once. Concurrent callers share one run. Makes no
// request before it is first called.
function refreshIndexes() {
  if (!refreshInFlight) {
    refreshInFlight = refresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

// True when every index has its 90-day series cached, so the cache holds a
// value and a day change for all six and a read can answer it as final. The
// series marks its entry only once it has landed (seriesFetchedAt), so an
// entry without one — a refresh still in flight, or an index the /latest
// response never filled — keeps the cache incomplete.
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
