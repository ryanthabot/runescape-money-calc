const axios = require('axios').default;
const upstreamLimiter = require('./upstreamLimiter');

// Real-time client for the RuneScape Wiki's reported-trade feed
// (https://prices.runescape.wiki/api/v2/rs, documented at
// https://runescape.wiki/w/RuneScape:Real-time_Prices — verified against the
// live API when this was written). One bulk request per endpoint covers the
// whole traded catalogue:
// - /latest: the instant-buy ("high") and instant-sell ("low") price per item
//   with the Unix-second time each side last traded. A side we have never
//   seen is null; an item never seen at all is absent.
// - /5m and /1h: the average high/low price and the volume traded on each
//   side for the last 5-minute / 1-hour block, plus the block's start time
//   (top-level "timestamp", Unix seconds). Averages may be floats; null
//   means no trades on that side in the block.
//
// This is the live market; the daily guide prices (weirdgloop.js / the GE
// bulk modules) stay the daily reference. Every figure a caller sees carries
// its kind (source) and its age (trade time or block time).

const BASE_URL = 'https://prices.runescape.wiki/api/v2/rs';
const PATHS = { latest: '/latest', '5m': '/5m', '1h': '/1h' };

// Same etiquette as the other clients: descriptive User-Agent with a contact.
// The API preemptively blocks generic agents (python-requests, curl, ...).
const USER_AGENT = `RS3-MoneyCalc/2.0 (${process.env.RS_CALC_CONTACT || 'local-desktop-app'})`;

const REQUEST_TIMEOUT = 15000;
const MAX_RETRIES = 4;
const BACKOFF_BASE_MS = 2000;
const BACKOFF_MAX_MS = 60000;

// One bulk request per endpoint per refresh; 15 minutes is the default
// interval (the chosen interval arrives with the scheduled-refresh work).
const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
// After a failed refresh, hold off retrying for a while so an upstream outage
// doesn't turn every request into a fresh attempt (the catalogue's
// negative-cache idea): the last known snapshot keeps being served.
const FAILURE_TTL_MS = 5 * 60 * 1000;

// Per endpoint: the last snapshot ({ fetchedAt, ... }), the refresh shared by
// concurrent callers, and when the last refresh failed.
const slots = {
  latest: { snapshot: null, inFlight: null, failedAt: 0 },
  '5m': { snapshot: null, inFlight: null, failedAt: 0 },
  '1h': { snapshot: null, inFlight: null, failedAt: 0 }
};

function axiosOptions() {
  return {
    headers: { 'User-Agent': USER_AGENT },
    timeout: REQUEST_TIMEOUT
  };
}

// Every outbound call in this client goes through here: each attempt is
// reserved from the process-wide budget (at most 5 requests per second per
// install), and 429s back off (Retry-After when given, else exponential) by
// slowing that budget — the retry's reserve() waits out the penalty, and
// every other client is deferred with it. Same as weirdgloop.js and wiki.js.
async function politeGet(url) {
  for (let attempt = 0; ; attempt++) {
    await upstreamLimiter.reserve();
    try {
      return await axios.get(url, axiosOptions());
    } catch (err) {
      const response = err.response;
      if (!response || response.status !== 429 || attempt >= MAX_RETRIES) throw err;
      const retryAfter = Number(response.headers && response.headers['retry-after']);
      const backoff = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : BACKOFF_BASE_MS * 2 ** attempt;
      upstreamLimiter.slowDown(Math.min(backoff, BACKOFF_MAX_MS));
    }
  }
}

// ---------------------------------------------------------------------------
// Parsing. Tolerant per entry — a malformed entry is dropped, never passed
// on — but strict about the documented wrapper, so an API that changed shape
// fails the refresh (and stale-on-error keeps serving the last snapshot)
// instead of quietly emptying the market.
// ---------------------------------------------------------------------------

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function toIso(unixSeconds) {
  return new Date(unixSeconds * 1000).toISOString();
}

// The feed wraps the id map in "data" (both games; the docs describe the
// map's contents). Anything else is not the documented shape.
function entriesFrom(payload) {
  if (!payload || typeof payload !== 'object' || !payload.data || typeof payload.data !== 'object') {
    const err = new Error('Live prices: unexpected response shape');
    err.status = 502;
    throw err;
  }
  return payload.data;
}

// One side of a /latest entry: a price is kept only together with its time.
// null/null is the documented "never seen this side"; anything present but
// invalid makes the entry malformed.
function parseSide(price, time) {
  const priceMissing = price === null || price === undefined;
  const timeMissing = time === null || time === undefined;
  if (priceMissing && timeMissing) return { price: null, time: null };
  if (!isFiniteNumber(price) || !isFiniteNumber(time)) return null;
  return { price, time: toIso(time) };
}

function parseLatest(payload) {
  const entries = entriesFrom(payload);
  const items = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (!/^\d+$/.test(id) || !entry || typeof entry !== 'object') continue;
    const buy = parseSide(entry.high, entry.highTime);
    const sell = parseSide(entry.low, entry.lowTime);
    if (!buy || !sell) continue; // malformed entry: dropped, not passed on
    items[id] = { buy: buy.price, buyTime: buy.time, sell: sell.price, sellTime: sell.time };
  }
  return { items };
}

// One numeric field of a /5m or /1h entry. null is the documented "no trades
// on this side"; volumes are kept independently of prices (a real entry can
// be avgHighPrice null with highPriceVolume 0).
function parseFeedNumber(value) {
  if (value === null || value === undefined) return null;
  return isFiniteNumber(value) ? value : NaN;
}

function parseAverages(payload) {
  const entries = entriesFrom(payload);
  const items = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (!/^\d+$/.test(id) || !entry || typeof entry !== 'object') continue;
    const buy = parseFeedNumber(entry.avgHighPrice);
    const buyVolume = parseFeedNumber(entry.highPriceVolume);
    const sell = parseFeedNumber(entry.avgLowPrice);
    const sellVolume = parseFeedNumber(entry.lowPriceVolume);
    if (Number.isNaN(buy) || Number.isNaN(buyVolume) || Number.isNaN(sell) || Number.isNaN(sellVolume)) {
      continue; // malformed entry: dropped, not passed on
    }
    items[id] = { buy, sell, buyVolume, sellVolume };
  }
  const blockTime = isFiniteNumber(payload.timestamp) ? toIso(payload.timestamp) : null;
  return { items, blockTime };
}

// ---------------------------------------------------------------------------
// Snapshots: one per endpoint, refreshed by one shared bulk request when the
// interval has passed. A failed refresh keeps serving the previous snapshot
// with its own fetchedAt — a page showing last known prices with their age
// never fails for this — and holds off further attempts for FAILURE_TTL_MS.
// ---------------------------------------------------------------------------

async function refresh(kind) {
  const slot = slots[kind];
  try {
    const response = await politeGet(`${BASE_URL}${PATHS[kind]}`);
    const parsed = kind === 'latest' ? parseLatest(response.data) : parseAverages(response.data);
    const snapshot = { ...parsed, fetchedAt: new Date(Date.now()).toISOString() };
    slot.snapshot = snapshot;
    slot.failedAt = 0;
    return snapshot;
  } catch (err) {
    slot.failedAt = Date.now();
    throw err;
  }
}

async function getSnapshot(kind) {
  const slot = slots[kind];
  const now = Date.now();
  if (slot.snapshot && now - Date.parse(slot.snapshot.fetchedAt) < REFRESH_INTERVAL_MS) {
    return slot.snapshot;
  }
  // A refresh failed recently: serve the last known prices with their age if
  // we have any, otherwise refuse without another attempt (no hammering).
  if (now - slot.failedAt < FAILURE_TTL_MS) {
    if (slot.snapshot) return slot.snapshot;
    throw Object.assign(new Error('Live prices unavailable (upstream failed recently)'), { status: 502 });
  }
  if (!slot.inFlight) {
    slot.inFlight = refresh(kind).finally(() => {
      slot.inFlight = null;
    });
  }
  try {
    return await slot.inFlight;
  } catch (err) {
    if (slot.snapshot) return slot.snapshot;
    throw err;
  }
}

// Latest instant-buy/instant-sell prices with their trade times:
// { fetchedAt, items: { "<id>": { buy, buyTime, sell, sellTime } } }.
async function getLatest() {
  return getSnapshot('latest');
}

// 5-minute or 1-hour averages with per-side volumes:
// { fetchedAt, blockTime, items: { "<id>": { buy, sell, buyVolume, sellVolume } } }.
async function getAverages(step) {
  if (!Object.prototype.hasOwnProperty.call(PATHS, step) || step === 'latest') {
    throw new Error(`Unknown averages step: ${step}`);
  }
  return getSnapshot(step);
}

// ---------------------------------------------------------------------------
// Scheduled refresh: one bulk request per endpoint per interval, on an unref'd
// timer so it never keeps the process alive (tests, CLI one-shots). It makes no
// request before its first tick; the tick walks through the same getSnapshot
// door as a page view, so it shares an in-flight refresh, skips snapshots
// younger than the interval and holds off inside FAILURE_TTL_MS. Failures are
// recorded on the slot and swallowed by Promise.allSettled — never throw out
// of the timer callback.
// ---------------------------------------------------------------------------
let liveTimer = null;

function refreshAll() {
  return Promise.allSettled([
    getSnapshot('latest'),
    getSnapshot('5m'),
    getSnapshot('1h')
  ]);
}

function startLiveRefresh() {
  if (liveTimer) return; // already running
  liveTimer = setInterval(() => {
    // Failures are recorded on the slot by getSnapshot/refresh; never throw
    // out of the timer callback.
    refreshAll();
  }, REFRESH_INTERVAL_MS);
  if (typeof liveTimer.unref === 'function') liveTimer.unref();
}

function stopLiveRefresh() {
  if (liveTimer) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
}

module.exports = {
  getLatest,
  getAverages,
  startLiveRefresh,
  stopLiveRefresh,
  REFRESH_INTERVAL_MS,
  FAILURE_TTL_MS
};
