const { politeGet: sharedPoliteGet } = require('./upstreamPolite');

// Real-time client for the RuneScape Wiki's reported-trade feed
// (https://prices.runescape.wiki/api/v2/rs, documented at
// https://runescape.wiki/w/RuneScape:Real-time_Prices — verified against the
// live API when this was written). One bulk request per endpoint covers the
// whole traded catalogue:
// - /latest: the instant-buy ("high") and instant-sell ("low") price per item
//   with the Unix-second time each side last traded. A side we have never
//   seen is null; an item never seen at all is absent. The feed answers 0
//   for a side it has no usable quote for (#1129), so a non-positive price
//   parses as null too — never as a live quote of 0 gp.
// - /5m and /1h: the average high/low price and the volume traded on each
//   side for the last 5-minute / 1-hour block, plus the block's start time
//   (top-level "timestamp", Unix seconds). Averages may be floats; null
//   means no trades on that side in the block, and a non-positive average
//   parses as null for the same reason.
//
// This is the live market; the daily guide prices (weirdgloop.js / the GE
// bulk modules) stay the daily reference. Every figure a caller sees carries
// its kind (source) and its age (trade time or block time).

const BASE_URL = 'https://prices.runescape.wiki/api/v2/rs';
const PATHS = { latest: '/latest', '5m': '/5m', '1h': '/1h' };

// User-Agent and politeGet come from upstreamPolite.js (shared core).

// Cadence, all in one place.
//
// In use: a read of a live-prices route is the signal that the app is in use.
// When that endpoint's snapshot is older than its in-use interval the read
// triggers the endpoint's one shared bulk refresh (concurrent reads join the
// in-flight request; sequential reads inside the interval make none), so
// several reads in the same minute cost at most one upstream request per
// endpoint. /latest carries the instant-buy/instant-sell quotes, so it is
// refreshed about once a minute; /5m and /1h are block averages that cannot
// change faster than their block, so about every five minutes.
//
// Idle: the unref'd scheduled timer (startLiveRefresh) ticks at
// REFRESH_INTERVAL_MS, so an idle or hidden app keeps the 15-minute cadence
// and never refreshes faster. The same 15 minutes is the age a single quote's
// trade time is judged stale by (routes/offerHint.js): that is the age of the
// trade itself, not of the snapshot.
const IN_USE_INTERVAL_MS = Object.freeze({
  latest: 60 * 1000,
  '5m': 5 * 60 * 1000,
  '1h': 5 * 60 * 1000
});
const REFRESH_INTERVAL_MS = 15 * 60 * 1000;

// The interval governing a snapshot of `kind`: its in-use cadence.
function intervalFor(kind) {
  return IN_USE_INTERVAL_MS[kind] || REFRESH_INTERVAL_MS;
}

// Whether a snapshot of `kind` fetched at `fetchedAt` is older than that
// endpoint's own interval: the flag the routes report beside fetchedAt, so a
// snapshot kept after a failed refresh cannot pose as fresh.
function isStale(kind, fetchedAt) {
  const fetched = Date.parse(fetchedAt);
  if (!Number.isFinite(fetched)) return true;
  return Date.now() - fetched >= intervalFor(kind);
}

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

// Every outbound call in this client goes through the shared politeGet core.
const politeGet = sharedPoliteGet;

// ---------------------------------------------------------------------------
// Parsing. Tolerant per entry — a malformed entry is dropped, never passed
// on — but strict about the documented wrapper, so an API that changed shape
// fails the refresh (and stale-on-error keeps serving the last snapshot)
// instead of quietly emptying the market.
// ---------------------------------------------------------------------------

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// The largest time value a JS Date can represent (±8.64e15 ms). Anything
// outside it makes toISOString() throw RangeError: Invalid time value, so an
// upstream timestamp in that range must never reach it.
const MAX_TIME_VALUE_MS = 8.64e15;

function toIso(unixSeconds) {
  const ms = unixSeconds * 1000;
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_TIME_VALUE_MS) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return date.toISOString();
  } catch {
    return null;
  }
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
// invalid makes the entry malformed. A non-positive price is not a price
// (#1129): the feed answers 0 for a side it has no usable quote for, so —
// like the catalogue path in weirdgloop.js since #1140 — it is treated
// exactly like null/null, the bogus trade time with it. The entry itself
// survives: its other side may be a real quote.
function parseSide(price, time) {
  if (isFiniteNumber(price) && price <= 0) return { price: null, time: null };
  const priceMissing = price === null || price === undefined;
  const timeMissing = time === null || time === undefined;
  if (priceMissing && timeMissing) return { price: null, time: null };
  if (!isFiniteNumber(price) || !isFiniteNumber(time)) return null;
  const timeIso = toIso(time);
  if (timeIso === null) return null; // out-of-range trade time: drop the entry
  return { price, time: timeIso };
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

// One average price of a /5m or /1h entry: a non-positive average is not a
// price (#1129) — the same rule as /latest and the catalogue path (#1140) —
// so it parses as the documented null, no trades on that side in the block.
// A present but non-numeric value stays NaN, so the entry is dropped as
// malformed exactly as before. Volumes keep parseFeedNumber: a 0 volume is
// the honest "no trades" fact and travels independently of the price.
function parseFeedPrice(value) {
  const parsed = parseFeedNumber(value);
  if (parsed === null || Number.isNaN(parsed)) return parsed;
  return parsed > 0 ? parsed : null;
}

function parseAverages(payload) {
  const entries = entriesFrom(payload);
  const items = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (!/^\d+$/.test(id) || !entry || typeof entry !== 'object') continue;
    const buy = parseFeedPrice(entry.avgHighPrice);
    const buyVolume = parseFeedNumber(entry.highPriceVolume);
    const sell = parseFeedPrice(entry.avgLowPrice);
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
  if (slot.snapshot && now - Date.parse(slot.snapshot.fetchedAt) < intervalFor(kind)) {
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
// Scheduled refresh: the idle cadence. One bulk request per endpoint per
// REFRESH_INTERVAL_MS tick, on an unref'd timer so it never keeps the process
// alive (tests, CLI one-shots). It makes no request before its first tick; the
// tick walks through the same getSnapshot door as a page view, so it shares an
// in-flight refresh, skips snapshots younger than their endpoint's in-use
// interval and holds off inside FAILURE_TTL_MS. Failures are recorded on the
// slot and swallowed by Promise.allSettled — never throw out of the timer
// callback.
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

// ---------------------------------------------------------------------------
// Status: a plain read of the slots above for GET /api/market/status. It
// never goes through getSnapshot, so reading the status never refreshes,
// never waits on a refresh and makes no upstream call: when the feed was last
// fetched successfully (the newest of the three endpoints), and which
// endpoints' latest attempt failed (a failure is cleared by that endpoint's
// next success).
// ---------------------------------------------------------------------------

function getStatus() {
  let lastFetchAt = null;
  const failed = [];
  for (const kind of Object.keys(slots)) {
    const slot = slots[kind];
    if (slot.snapshot) {
      const at = Date.parse(slot.snapshot.fetchedAt);
      if (lastFetchAt === null || at > lastFetchAt) lastFetchAt = at;
    }
    if (slot.failedAt !== 0) failed.push(kind);
  }
  return {
    lastFetchAt: lastFetchAt === null ? null : new Date(lastFetchAt).toISOString(),
    failed
  };
}

module.exports = {
  getLatest,
  getAverages,
  startLiveRefresh,
  stopLiveRefresh,
  getStatus,
  isStale,
  toIso,
  parseSide,
  parseAverages,
  IN_USE_INTERVAL_MS,
  REFRESH_INTERVAL_MS,
  FAILURE_TTL_MS
};
