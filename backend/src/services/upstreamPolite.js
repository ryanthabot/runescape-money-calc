// Shared politeness core for every outbound client (weirdgloop.js, wiki.js,
// wikiBucket.js, livePrices.js and any future client such as the icon client).
//
// Owns two things so they cannot drift between clients:
//   1. The identifying User-Agent literal (version + contact).
//   2. The politeGet loop: reserve a slot from the shared upstream budget,
//      GET, and on 429 honour Retry-After (else exponential back-off) by
//      slowing the shared budget so every client backs off together.
//
// Clients keep their own shape on top (wiki.js wraps this in its slot limiter;
// wikiBucket.js keeps its extra network-retry behaviour), but every HTTP GET
// that goes out through a client goes through politeGet below.
const axios = require('axios').default;
const upstreamLimiter = require('./upstreamLimiter');

const USER_AGENT = `RS3-MoneyCalc/2.0 (${process.env.RS_CALC_CONTACT || 'local-desktop-app'})`;

const REQUEST_TIMEOUT = 15000;
const MAX_RETRIES = 4;
const BACKOFF_BASE_MS = 2000;
const BACKOFF_MAX_MS = 60000;

async function politeGet(url, config = {}) {
  for (let attempt = 0; ; attempt++) {
    await upstreamLimiter.reserve();
    try {
      return await axios.get(url, {
        ...config,
        headers: { 'User-Agent': USER_AGENT, ...(config.headers || {}) },
        timeout: config.timeout != null ? config.timeout : REQUEST_TIMEOUT
      });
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

module.exports = {
  USER_AGENT,
  politeGet,
  REQUEST_TIMEOUT,
  MAX_RETRIES,
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS
};