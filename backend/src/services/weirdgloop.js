const axios = require('axios').default;

// WeirdGloop community APIs (RS3)
const RS3_DUMP_URL = 'https://chisel.weirdgloop.org/gazproj/gazbot/rs_dump.json';
const RS3_EXCHANGE_BASE = 'https://api.weirdgloop.org/exchange/history/rs';

// WeirdGloop etiquette: descriptive User-Agent with a real contact.
const USER_AGENT = `RS3-MoneyCalc/2.0 (${process.env.RS_CALC_CONTACT || 'local-desktop-app'})`;

const REQUEST_TIMEOUT = 15000;

const DUMP_TTL = 60 * 60 * 1000; // 1 hour
const DUMP_FAILURE_TTL = 5 * 60 * 1000; // negative cache so an outage doesn't hang every request
const LATEST_TTL = 5 * 60 * 1000; // per-item /latest price
const HISTORY_TTL = 30 * 60 * 1000; // per-item /last90d history
const LATEST_BATCH_SIZE = 100; // WeirdGloop /latest accepts up to 100 ids per call

let dumpCache = null;
let dumpFetchedAt = 0;
let dumpFailedAt = 0;

// itemId (string) -> { price, fetchedAt }
const latestCache = new Map();
// itemId (string) -> { points, fetchedAt }
const historyCache = new Map();

function axiosOptions(extra = {}) {
  return {
    headers: { 'User-Agent': USER_AGENT },
    timeout: REQUEST_TIMEOUT,
    ...extra
  };
}

// Full RS3 item dump, cached 1 hour. On fetch failure, negative-cache for
// 5 minutes: serve the stale dump if we have one, otherwise rethrow so the
// caller can map it to a 5xx without every request waiting out the timeout.
async function getItemMapping() {
  const now = Date.now();
  if (dumpCache && now - dumpFetchedAt < DUMP_TTL) {
    return dumpCache;
  }
  if (now - dumpFailedAt < DUMP_FAILURE_TTL) {
    if (dumpCache) return dumpCache;
    throw new Error('Item data unavailable (upstream failed recently)');
  }

  const response = await axios.get(RS3_DUMP_URL, axiosOptions());
  dumpCache = Object.values(response.data).map((item) => ({
    id: item.id,
    name: item.name,
    examine: item.examine,
    members: item.members,
    icon: item.icon,
    highalch: item.highalch,
    lowalch: item.lowalch,
    limit: item.limit,
    value: item.value,
    price: item.price,
    volume: item.volume
  }));
  dumpFetchedAt = now;
  return dumpCache;
}

async function fetchLatestPrices(ids) {
  const now = Date.now();
  const response = await axios.get(`${RS3_EXCHANGE_BASE}/latest`, axiosOptions({
    params: { id: ids.join(',') }
  }));
  for (const [id, entry] of Object.entries(response.data || {})) {
    latestCache.set(id, { price: entry && entry.price, fetchedAt: now });
  }
}

// Resolve latest prices for an array of item ids (numbers or strings).
// Returns { [id]: price }. Ids missing from the response are simply absent;
// callers fall back to dump prices. Network failures never throw — an empty
// result means "use dump prices".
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

  for (let i = 0; i < missing.length; i += LATEST_BATCH_SIZE) {
    const batch = missing.slice(i, i + LATEST_BATCH_SIZE);
    try {
      await fetchLatestPrices(batch);
      for (const id of batch) {
        const cached = latestCache.get(id);
        if (cached) result[id] = cached.price;
      }
    } catch (err) {
      // Latest price is an optimization over dump prices; skip on failure.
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

  const response = await axios.get(`${RS3_EXCHANGE_BASE}/last90d`, axiosOptions({
    params: { id: key }
  }));
  const points = (response.data && response.data[key]) || null;
  historyCache.set(key, { points, fetchedAt: now });
  return points;
}

module.exports = {
  getItemMapping,
  getLatestPrices,
  getLast90d
};
