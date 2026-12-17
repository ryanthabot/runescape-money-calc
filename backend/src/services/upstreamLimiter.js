// Process-wide politeness budget shared by every outbound client
// (weirdgloop.js, wiki.js, wikiBucket.js). The vision's hard rule caps
// outbound traffic at 5 requests per second per install, so request starts
// are reserved from ONE queue at least MIN_INTERVAL_MS apart, no matter
// which client they come from; and a 429 with Retry-After in any client
// delays every client, because the penalty moves the same shared schedule.
//
// Injectable clock/sleep (createUpstreamLimiter) keeps tests off the real
// clock; production uses the shared instance created with Date.now and
// setTimeout.

// 1000 / 200 = 5 requests per second per install.
const MIN_INTERVAL_MS = 200;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Create an isolated limiter. All times come from `now`, all waiting goes
 * through `sleep`, so tests drive it with a manual clock and never wait in
 * real time.
 */
function createUpstreamLimiter({
  now = () => Date.now(),
  sleep = defaultSleep,
  minIntervalMs = MIN_INTERVAL_MS
} = {}) {
  // Earliest time the next reserved request may start (0 = no constraint).
  let nextStartAt = 0;

  // Reserve the next start slot. The slot math runs synchronously before
  // the first await, so concurrent callers can never be granted the same
  // slot; the caller's request starts no earlier than the returned time.
  async function reserve() {
    const requestedAt = now();
    const startAt = Math.max(requestedAt, nextStartAt);
    nextStartAt = startAt + minIntervalMs;
    if (startAt > requestedAt) await sleep(startAt - requestedAt);
    return startAt;
  }

  // Push the shared schedule forward to an absolute time: every client's
  // next reservation waits until then. Later penalties only extend it.
  function penalizeUntil(until) {
    nextStartAt = Math.max(nextStartAt, until);
  }

  // Defer every client's next request by at least `ms` from now. This is
  // how a 429 with Retry-After in one client slows all of them.
  function slowDown(ms) {
    penalizeUntil(now() + ms);
  }

  return { reserve, penalizeUntil, slowDown };
}

// The one budget every outbound client shares.
const shared = createUpstreamLimiter();

module.exports = {
  MIN_INTERVAL_MS,
  createUpstreamLimiter,
  reserve: shared.reserve,
  penalizeUntil: shared.penalizeUntil,
  slowDown: shared.slowDown
};
