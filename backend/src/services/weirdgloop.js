
const wiki = require('./wiki');
const { politeGet: sharedPoliteGet } = require('./upstreamPolite');
const {
  parseMapping,
  parsePriceModule,
  parseVolumeModule,
  parseJsonDocument,
  describeBody,
  mergeItemData
} = require('./itemData');

// RS3 item catalogue and exchange data, all documented RuneScape Wiki
// sources (https://runescape.wiki/w/RuneScape:Grand_Exchange_Market_Watch/Usage_and_APIs):
// - the mapping API carries the catalogue fields;
// - the wiki GE bulk modules carry price and volume, which the mapping lacks;
// - the WeirdGloop exchange API carries per-item latest prices and history.
const MAPPING_URL = 'https://prices.runescape.wiki/api/v2/rs/mapping';
const RS3_EXCHANGE_BASE = 'https://api.weirdgloop.org/exchange/history/rs';
const PRICE_MODULE = 'Module:GEPricesByIDs/data.json';
const VOLUME_MODULE = 'Module:GEVolumes/data.json';

// User-Agent and politeGet come from upstreamPolite.js (shared core).

const CATALOG_TTL = 60 * 60 * 1000; // 1 hour
const CATALOG_FAILURE_TTL = 5 * 60 * 1000; // negative cache so an outage doesn't hang every request
const LATEST_TTL = 5 * 60 * 1000; // per-item /latest price
// After a failed /latest request, hold off asking again for this long: the
// same rule the catalogue (CATALOG_FAILURE_TTL) and livePrices
// (FAILURE_TTL_MS) keep. Every route that prices a list — Saved, Frequent,
// Watchlist, Collections, the item page, the calculators — reads through
// getLatestPrices, so without the hold an outage turned every page view into
// a fresh attempt (through politeGet's own retry loop) against a wiki that
// had just refused the last one.
const LATEST_FAILURE_TTL_MS = 5 * 60 * 1000;
const HISTORY_TTL = 30 * 60 * 1000; // per-item /last90d history
const LATEST_BATCH_SIZE = 100; // WeirdGloop /latest accepts up to 100 ids per call

// When the last /latest request failed (0 = none has).
let latestFailedAt = 0;

let catalogCache = null;
// Lookup structures derived from catalogCache, built when it is replaced and
// dropped with it: id -> item for the nickname matcher and every route that
// resolves an item id. Never rebuilt per call or per keystroke.
let catalogIndex = null;
let catalogFetchedAt = 0;
let catalogFailedAt = 0;
let catalogInFlight = null;

function buildItemIndex(items) {
  const byId = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (item && item.id != null) byId.set(Number(item.id), item);
  }
  return { byId };
}

// Warm-or-nothing accessor: returns the cached catalogue without ever
// starting an upstream fetch. Cold (no cached catalogue) yields null.
function getItemMappingCached() {
  return catalogCache || null;
}

// The shared index for the cached catalogue, or null before the first fetch.
// Built with the catalogue (see getItemMapping) and read here; never fetches.
function getItemIndexCached() {
  return catalogIndex;
}

// itemId (string) -> { price, volume, fetchedAt }
const latestCache = new Map();
// itemId (string) -> { points, fetchedAt }
const historyCache = new Map();
// itemId (string) -> { volume, fetchedAt }: the last volume seen in a
// fetched /last90d series, stamped so the catalogue merge can sweep aged
// entries (historyVolumesFromCache below).
const historyVolumeCache = new Map();

// Every outbound call in this client goes through the shared politeGet core.
const politeGet = sharedPoliteGet;

// The sweep behind the catalogue merge: only what is a number and still
// inside the /latest freshness window — the same bound getLatestPrices and
// getLatestTimestamps honour — so a merged quote is always one the client
// could still answer a feed timestamp for (#1243). Nothing evicts
// latestCache: without this bound, an id fetched once and never asked again
// would put its last quote into item.price at every hourly refresh,
// indefinitely, and the last successful fetch before an upstream outage
// would linger the same way.
function numbersFromCache(cache, field) {
  const now = Date.now();
  const values = {};
  for (const [id, entry] of cache) {
    if (Number.isFinite(entry[field]) && now - entry.fetchedAt < LATEST_TTL) {
      values[id] = entry[field];
    }
  }
  return values;
}

// The /last90d half of the same sweep, on the volume overlay: only entries
// whose /last90d fetch is still inside the history freshness window — the
// same bound getLast90d honours — so a chart opened days ago, or the last
// successful /last90d fetch before an upstream outage, cannot put its last
// point into item.volume at every hourly refresh (#1275). Nothing evicts
// historyVolumeCache: an expired entry just falls out of the merge, and the
// Module:GEVolumes figure the refresh refetched stands instead — exactly as
// it does today for items nobody has charted.
function historyVolumesFromCache() {
  const now = Date.now();
  const values = {};
  for (const [id, entry] of historyVolumeCache) {
    if (Number.isFinite(entry.volume) && now - entry.fetchedAt < HISTORY_TTL) {
      values[id] = entry.volume;
    }
  }
  return values;
}

// One wiki bulk module as a numeric map. A module outage (network, timeout,
// the wiki API error envelope) degrades price or volume for the catalogue but
// must not take search down with it. An unreadable 200 body is different:
// the wiki client rejects it with the typed UnreadableGuideResponse, and
// parsing it to {} here would merge a price-stripped catalogue and cache it
// as a successful refresh for the full hour — so the typed error propagates
// and getItemMapping serves stale (or fails cold) instead. The name match,
// not instanceof, keeps the wholesale wiki-module mocks in the test suites
// working (they carry fetchRawPage only, not the class).
async function fetchNumericModule(title, parse) {
  try {
    const raw = await wiki.fetchRawPage(title);
    return parse(parseJsonDocument(raw));
  } catch (err) {
    if (err && err.name === 'UnreadableGuideResponse') throw err;
    console.error(`[weirdgloop] bulk module ${title} unavailable: ${err.message}`);
    return {};
  }
}

// Refresh the merged catalogue: mapping first, then the two bulk modules one
// after another (never two bulk downloads at once).
async function fetchCatalog() {
  const mappingResponse = await politeGet(MAPPING_URL);
  const items = parseMapping(mappingResponse.data);
  // A 200 whose body parses to zero usable items (an HTML error page, an
  // envelope object, entries without ids) is UNREADABLE, not an empty
  // catalogue: caching [] here would read as a successful refresh for the
  // full TTL, and wikiHarvest's replace sweep would then delete every stored
  // wiki-sourced method. Reject into getItemMapping's failure path instead —
  // serve stale, or rethrow when nothing is cached — the same treatment
  // wikiBucket gives a non-array Bucket body. Checked before the bulk-module
  // downloads, so an unreadable mapping triggers no further upstream traffic.
  if (items.length === 0) {
    throw Object.assign(
      new Error(
        `Unexpected item-mapping response shape from ${MAPPING_URL} ` +
          `(expected an array of items with numeric ids): ${describeBody(mappingResponse.data)}`
      ),
      { status: 502 }
    );
  }
  const pricesById = await fetchNumericModule(PRICE_MODULE, parsePriceModule);
  const volumesByName = await fetchNumericModule(VOLUME_MODULE, parseVolumeModule);

  return mergeItemData(items, {
    pricesById,
    volumesByName,
    latestPricesById: numbersFromCache(latestCache, 'price'),
    latestVolumesById: numbersFromCache(latestCache, 'volume'),
    historyVolumesById: historyVolumesFromCache()
  });
}

// Full RS3 item catalogue, cached 1 hour. On fetch failure, negative-cache
// for 5 minutes: serve the stale catalogue if we have one, otherwise throw a
// 502-class error so the shared classifier answers upstream-unavailable with
// this message — a plain Error would land as 500 'Internal server error'
// without every request waiting out the timeout. Concurrent callers share one
// refresh.
async function getItemMapping() {
  const now = Date.now();
  if (catalogCache && now - catalogFetchedAt < CATALOG_TTL) {
    return catalogCache;
  }
  if (now - catalogFailedAt < CATALOG_FAILURE_TTL) {
    if (catalogCache) return catalogCache;
    throw Object.assign(new Error('Item data unavailable (upstream failed recently)'), { status: 502 });
  }

  if (!catalogInFlight) {
    catalogInFlight = (async () => {
      try {
        catalogCache = await fetchCatalog();
        catalogIndex = buildItemIndex(catalogCache);
        catalogFetchedAt = Date.now();
        return catalogCache;
      } catch (err) {
        catalogFailedAt = Date.now();
        if (catalogCache) return catalogCache;
        throw err;
      } finally {
        catalogInFlight = null;
      }
    })();
  }
  return catalogInFlight;
}

// When the cached catalogue was last fetched (ms epoch), or null before the
// first successful fetch. Callers that show a price label its age with this;
// the shape of getItemMapping() stays unchanged.
function getCatalogueFetchedAt() {
  return catalogFetchedAt || null;
}

// When the catalogue last refreshed and whether its latest attempt failed, for
// the read-only status endpoint (GET /api/market/status). A plain read of the
// cache's own bookkeeping: it never fetches. `fetchedAt` is when the guide
// prices in the catalogue were last read from the wiki (ms epoch, or null
// before the first successful fetch of this process); `failed` is true when a
// refresh has failed since then — the stale catalogue keeps being served.
function getCatalogueState() {
  return {
    fetchedAt: catalogFetchedAt || null,
    failed: catalogFailedAt !== 0 && catalogFailedAt > catalogFetchedAt
  };
}

async function fetchLatestPrices(ids) {
  const now = Date.now();
  const response = await politeGet(`${RS3_EXCHANGE_BASE}/latest`, {
    params: { id: ids.join(',') }
  });
  const data = response.data;
  // Which ids this answer spoke for: getLatestPrices holds the rest for the
  // freshness window (#1238), so a body the feed answered with nothing useful
  // is still an answer — every asked id is held, none priced.
  const answered = new Set();
  if (!data || data.success === false || typeof data !== 'object') return answered;
  for (const [id, entry] of Object.entries(data)) {
    if (!entry || typeof entry !== 'object') continue;
    // The exchange answers a 0 price for an item it has no usable quote for
    // (#1129). A non-positive price is not a price: keep it as null, so every
    // consumer's typeof-number test falls back to the catalogue, and
    // numbersFromCache leaves it out of the merge that would otherwise let it
    // erase the bulk module's guide price.
    const price = Number.isFinite(entry.price) && entry.price > 0 ? entry.price : null;
    latestCache.set(id, {
      price,
      volume: Number.isFinite(entry.volume) ? entry.volume : null,
      // The feed's own instant for this price: each /latest entry carries an
      // ISO timestamp (the instant the price itself was recorded at — the
      // wiki updates items with the timestamp Jagex returns). Kept beside
      // the price so a latest-priced figure can label its own age instead
      // of the guide-price catalogue's.
      timestamp: typeof entry.timestamp === 'string' && entry.timestamp ? entry.timestamp : null,
      fetchedAt: now
    });
    answered.add(id);
  }
  return answered;
}

// Latest entries for arbitrary exchange ids (the market indexes use this):
// one /latest request, each entry's own fields returned as-is. Unlike
// getLatestPrices it never writes to latestCache - index ids are not items,
// and that cache feeds the item catalogue's prices.
async function getLatestEntries(ids) {
  const response = await politeGet(`${RS3_EXCHANGE_BASE}/latest`, {
    params: { id: ids.join(',') }
  });
  const data = response.data;
  const entries = {};
  if (!data || data.success === false || typeof data !== 'object') return entries;
  for (const [id, entry] of Object.entries(data)) {
    if (!entry || typeof entry !== 'object') continue;
    entries[id] = {
      // Same rule as fetchLatestPrices above (#1140): the exchange answers a
      // 0 price for an entry it has no usable quote for, and a non-positive
      // price is not a price (#1171). Null walks buildIndex's null path and
      // the front-end em dash instead of serving 0 as a live index quote.
      price: Number.isFinite(entry.price) && entry.price > 0 ? entry.price : null,
      volume: Number.isFinite(entry.volume) ? entry.volume : null,
      timestamp: entry.timestamp || null
    };
  }
  return entries;
}

// Resolve latest prices for an array of item ids (numbers or strings).
// Returns { [id]: price }. An id the feed answered without answers null —
// unknown, never a fabricated 0, and never absent one read and present the
// next — and callers fall back to catalogue prices for it. Network failures
// never throw - an empty or partial result means "use catalogue prices".
//
// Two holds, so a read never turns into a request the upstream has already
// answered or refused (the #1238 rule, which the market indexes keep):
// - an id the feed left out of its answer is kept as a null entry for the
//   freshness window, so it costs one /latest probe per interval, not one
//   per read (getLast90d keeps a fetched-null series the same way);
// - a failed request holds every caller off for LATEST_FAILURE_TTL_MS, so
//   an outage costs one attempt per interval, not one per page view.
async function getLatestPrices(ids) {
  const now = Date.now();
  const result = {};
  const missing = [];

  for (const id of ids) {
    const key = String(id);
    const cached = latestCache.get(key);
    if (cached && now - cached.fetchedAt < LATEST_TTL) {
      result[key] = cached.price;
    } else {
      missing.push(key);
    }
  }

  // A request failed recently: serve what is cached and let the callers'
  // catalogue fallback price the rest, until the hold-off has passed.
  if (now - latestFailedAt < LATEST_FAILURE_TTL_MS) return result;

  for (let i = 0; i < missing.length; i += LATEST_BATCH_SIZE) {
    const batch = missing.slice(i, i + LATEST_BATCH_SIZE);
    let answered;
    try {
      answered = await fetchLatestPrices(batch);
      latestFailedAt = 0;
    } catch {
      // Latest price is an optimization over catalogue prices; skip on
      // failure - and hold off, since the batches still queued behind this
      // one would meet the same upstream.
      latestFailedAt = Date.now();
      break;
    }
    // An id the feed left out of its answer is not missing work: keep it as
    // a null entry for the freshness window, exactly like a 0-priced one
    // (#1129), so the next read inside the window makes no request for it.
    // Always re-stamped, so an id asked again past the window is held again
    // from this answer rather than from the one that expired.
    const answeredAt = Date.now();
    for (const id of batch) {
      if (!answered.has(id)) {
        latestCache.set(id, { price: null, volume: null, timestamp: null, unanswered: true, fetchedAt: answeredAt });
      }
    }
    for (const id of batch) {
      const cached = latestCache.get(id);
      if (cached) result[id] = cached.price;
    }
  }

  return result;
}

// The feed's own instants for the ids that would serve a price, beside
// getLatestPrices: id -> the ISO timestamp the /latest response carried for
// that item (the instant of the price itself), or null when the entry had
// none. The same freshness window as getLatestPrices, so a timestamp is
// only ever answered for an id whose price it describes — never for an id
// the feed did not answer (its held null entry describes no price). A warm
// read like getItemMappingCached - never any upstream work.
function getLatestTimestamps(ids) {
  const now = Date.now();
  const result = {};
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = String(id);
    const cached = latestCache.get(key);
    if (cached && !cached.unanswered && now - cached.fetchedAt < LATEST_TTL) {
      result[key] = cached.timestamp || null;
    }
  }
  return result;
}

// 90-day price history for one item, trimmed by the caller. Cached 30 min.
async function getLast90d(id) {
  const key = String(id);
  const now = Date.now();
  const cached = historyCache.get(key);
  if (cached && now - cached.fetchedAt < HISTORY_TTL) {
    return cached.points;
  }

  const response = await politeGet(`${RS3_EXCHANGE_BASE}/last90d`, {
    params: { id: key }
  });
  const points = (response.data && response.data[key]) || null;
  if (Array.isArray(points) && points.length > 0) {
    const last = points[points.length - 1];
    const volume = Array.isArray(last) ? last[2] : last && last.volume;
    if (Number.isFinite(volume)) historyVolumeCache.set(key, { volume, fetchedAt: now });
  }
  historyCache.set(key, { points, fetchedAt: now });
  return points;
}

module.exports = {
  getItemMapping,
  getItemMappingCached,
  getItemIndexCached,
  buildItemIndex,
  getCatalogueFetchedAt,
  getCatalogueState,
  getLatestPrices,
  getLatestTimestamps,
  getLatestEntries,
  getLast90d,
  LATEST_FAILURE_TTL_MS
};
