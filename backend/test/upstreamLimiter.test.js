// Tests for the shared upstream politeness budget (upstreamLimiter.js).
// No live network: axios is mocked, and every wait runs on an injected
// clock or Jest fake timers — no test waits in real time.
jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get }));
  return { __esModule: true, default: { get, create }, get, create };
});

const {
  MIN_INTERVAL_MS,
  createUpstreamLimiter
} = require('../src/services/upstreamLimiter');

// ---------------------------------------------------------------------------
// Part A: the limiter itself, driven by a manual clock. `sleep` only records
// the wait and resolves at once, so assertions read the reserved start times
// without ever advancing real time.
// ---------------------------------------------------------------------------

function manualClock(start = 1000) {
  const clock = {
    time: start,
    sleeps: [],
    now: () => clock.time,
    sleep: (ms) => {
      clock.sleeps.push(ms);
      return Promise.resolve();
    },
    advance: (ms) => {
      clock.time += ms;
    }
  };
  return clock;
}

describe('createUpstreamLimiter', () => {
  test('reserves the first request immediately', async () => {
    const clock = manualClock();
    const limiter = createUpstreamLimiter({ now: clock.now, sleep: clock.sleep });

    const startAt = await limiter.reserve();

    expect(startAt).toBe(clock.time);
    expect(clock.sleeps).toEqual([]);
  });

  test('spaces sequential reservations MIN_INTERVAL_MS apart', async () => {
    const clock = manualClock();
    const limiter = createUpstreamLimiter({ now: clock.now, sleep: clock.sleep });

    const first = await limiter.reserve();
    const second = await limiter.reserve();
    clock.advance(second - first); // the second request runs at its start time
    const third = await limiter.reserve();

    expect(second - first).toBe(MIN_INTERVAL_MS);
    expect(third - second).toBe(MIN_INTERVAL_MS);
    // Each deferred reservation slept exactly one interval from its request.
    expect(clock.sleeps).toEqual([MIN_INTERVAL_MS, MIN_INTERVAL_MS]);
  });

  test('gives concurrent callers distinct slots without awaiting between calls', async () => {
    const clock = manualClock();
    const limiter = createUpstreamLimiter({ now: clock.now, sleep: clock.sleep });

    // Both reservations are requested before either resolves: the slot math
    // runs synchronously, so the two callers cannot share a slot.
    const [first, second] = await Promise.all([
      limiter.reserve(),
      limiter.reserve()
    ]);

    expect(second - first).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
  });

  test('penalizeUntil defers the next reservation to that time', async () => {
    const clock = manualClock();
    const limiter = createUpstreamLimiter({ now: clock.now, sleep: clock.sleep });

    limiter.penalizeUntil(clock.time + 5000);
    const startAt = await limiter.reserve();

    expect(startAt).toBe(6000);
    expect(clock.sleeps).toEqual([5000]);
    // Spacing continues from the end of the penalty.
    const next = await limiter.reserve();
    expect(next - startAt).toBe(MIN_INTERVAL_MS);
  });

  test('slowDown defers the next reservation by ms from now', async () => {
    const clock = manualClock();
    const limiter = createUpstreamLimiter({ now: clock.now, sleep: clock.sleep });

    limiter.slowDown(3000);
    const startAt = await limiter.reserve();

    expect(startAt).toBe(clock.time + 3000);
    expect(clock.sleeps).toEqual([3000]);
  });

  test('a penalty only extends the schedule, never shrinks it', async () => {
    const clock = manualClock();
    const limiter = createUpstreamLimiter({ now: clock.now, sleep: clock.sleep });

    limiter.slowDown(5000);
    limiter.slowDown(1000); // shorter: ignored
    limiter.penalizeUntil(clock.time + 1000); // earlier: ignored
    expect(await limiter.reserve()).toBe(clock.time + 5000);

    limiter.penalizeUntil(clock.time + 9000); // later: extends
    expect(await limiter.reserve()).toBe(clock.time + 9000);
  });

  test('a penalty in the past changes nothing', async () => {
    const clock = manualClock();
    const limiter = createUpstreamLimiter({ now: clock.now, sleep: clock.sleep });

    limiter.penalizeUntil(clock.time - 10000);
    expect(await limiter.reserve()).toBe(clock.time);
    expect(clock.sleeps).toEqual([]);
  });

  test('minIntervalMs is configurable', async () => {
    const clock = manualClock();
    const limiter = createUpstreamLimiter({
      now: clock.now,
      sleep: clock.sleep,
      minIntervalMs: 50
    });

    const first = await limiter.reserve();
    const second = await limiter.reserve();

    expect(second - first).toBe(50);
  });
});

// ---------------------------------------------------------------------------
// Part B: the real client modules share the one budget. Modules are loaded
// fresh per test (isolated registry), axios is mocked, and waits run on Jest
// fake timers advanced step by step.
// ---------------------------------------------------------------------------

const WIKI_API_URL = 'https://runescape.wiki/api.php';

function loadClients() {
  jest.clearAllMocks();
  let clients;
  jest.isolateModules(() => {
    const axiosMock = require('axios').default;
    clients = {
      axiosMock,
      weirdgloop: require('../src/services/weirdgloop'),
      wiki: require('../src/services/wiki'),
      wikiBucket: require('../src/services/wikiBucket')
    };
  });
  return clients;
}

function countdown(n) {
  let remaining = n;
  return {
    tick: () => {
      remaining -= 1;
    },
    done: () => remaining <= 0
  };
}

// Advance the fake clock in small steps until every request has gone out,
// then let the jobs settle. Fake timers fake Date.now too, so the recorded
// start times all come from the same (fake) clock and no test waits in
// real time.
async function runRequests(jobs, track) {
  const promise = Promise.all(jobs);
  for (let i = 0; i < 600; i++) {
    await jest.advanceTimersByTimeAsync(MIN_INTERVAL_MS);
    if (track.done()) break;
  }
  return await promise;
}

function expectSpacedAtLeastInterval(starts) {
  for (let i = 1; i < starts.length; i++) {
    expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
  }
}

describe('shared budget across clients', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('interleaved requests from different clients never start closer than the shared interval', async () => {
    jest.useFakeTimers();
    const { axiosMock, weirdgloop, wiki, wikiBucket } = loadClients();

    const starts = [];
    const track = countdown(6);
    axiosMock.get.mockImplementation(async (url, config) => {
      starts.push(Date.now());
      track.tick();
      // A well-shaped body per request: the budget tests only care that the
      // request starts, and an unreadable wiki body now rejects (issue #491).
      const params = (config && config.params) || {};
      if (params.action === 'parse') return { data: { parse: { wikitext: '' } } };
      return { data: { bucket: [] } };
    });

    await runRequests(
      [
        weirdgloop.getLast90d(4151),
        wiki.fetchRawPage('Money making guide/Test'),
        wikiBucket.fetchAllRows('mmg', ['page_name']),
        weirdgloop.getLast90d(4152),
        wiki.fetchRawPage('Money making guide/Test 2'),
        wikiBucket.fetchAllRows('shops', ['shop_name'])
      ],
      track
    );

    expect(starts).toHaveLength(6);
    expectSpacedAtLeastInterval(starts);
  });

  test('a 429 with Retry-After in one client defers the next request from another client', async () => {
    jest.useFakeTimers();
    const { axiosMock, weirdgloop, wiki } = loadClients();

    const attempts = [];
    let weirdgloopAttempts = 0;
    let signal429;
    const got429 = new Promise((resolve) => { signal429 = resolve; });
    const track = countdown(3); // 429, weirdgloop retry, wiki request
    axiosMock.get.mockImplementation(async (url) => {
      const at = Date.now();
      attempts.push({ at, url });
      track.tick();
      if (url.startsWith('https://api.weirdgloop.org') && weirdgloopAttempts++ === 0) {
        signal429();
        const err = new Error('429');
        err.response = { status: 429, headers: { 'retry-after': '2' } };
        throw err;
      }
      // A well-shaped wiki parse body: an unreadable body now rejects
      // (issue #491), and this test awaits every job it starts.
      if (url === WIKI_API_URL) return { data: { parse: { wikitext: '' } } };
      return { data: {} };
    });

    const throttled = weirdgloop.getLast90d(4151);
    // Wait for the 429 itself, not for the throttled call to finish: the wiki
    // request is issued while the WeirdGloop client is still waiting out its
    // Retry-After. Flushing pending work without moving the clock lets the
    // client record the penalty before the other request reserves its slot.
    await got429;
    await jest.advanceTimersByTimeAsync(0);
    const other = wiki.fetchRawPage('Money making guide/Test');

    for (let i = 0; i < 600; i++) {
      await jest.advanceTimersByTimeAsync(MIN_INTERVAL_MS);
      if (track.done()) break;
    }
    await Promise.all([throttled, other]);

    const [firstAttempt, retry, wikiRequest] = attempts;
    expect(firstAttempt.url).toContain('weirdgloop.org');
    // The retrying client itself waits out the Retry-After...
    expect(retry.at - firstAttempt.at).toBeGreaterThanOrEqual(2000);
    // ...and so does the request from the OTHER client, issued while that
    // wait was still in progress: this is the shared penalty, not a
    // per-client one.
    expect(wikiRequest.at - firstAttempt.at).toBeGreaterThanOrEqual(2000);
    expectSpacedAtLeastInterval(attempts.map((attempt) => attempt.at));
  });

  test('wikiBucket pages are spaced through the shared limiter', async () => {
    jest.useFakeTimers();
    const { axiosMock, wikiBucket } = loadClients();

    const starts = [];
    let page = 0;
    const track = countdown(3);
    axiosMock.get.mockImplementation(async () => {
      starts.push(Date.now());
      track.tick();
      page += 1;
      // Two full pages (== limit) then a short one: three requests.
      return { data: { bucket: page <= 2 ? [{ a: 1 }, { a: 2 }] : [] } };
    });

    const [rows] = await runRequests(
      [wikiBucket.fetchAllRows('mmg', ['page_name'], { limit: 2 })],
      track
    );

    expect(rows).toHaveLength(4);
    expect(axiosMock.get.mock.calls.every(([url]) => url === WIKI_API_URL)).toBe(true);
    expect(starts).toHaveLength(3);
    // Without the limiter the pages would start back-to-back; through the
    // shared budget they keep the interval.
    expectSpacedAtLeastInterval(starts);
  });
});
