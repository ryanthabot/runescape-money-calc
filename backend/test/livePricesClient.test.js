// Client-level tests for the real-time reported-trade feed client
// (services/livePrices.js): one bulk request per endpoint to the documented
// URL, identifying User-Agent, snapshots with fetchedAt shared by concurrent
// callers, stale-on-error, 429 back-off through the shared politeness budget.
// No live network: axios is mocked, fixtures are trimmed live responses, and
// every wait runs on Jest fake timers or a manual clock — no test waits in
// real time.
jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});

const LATEST = require('./fixtures/rs-live-latest.json');
const FIVE_MIN = require('./fixtures/rs-live-5m.json');
const ONE_HOUR = require('./fixtures/rs-live-1h.json');

// Fixture provenance: trimmed from the live API on 2026-12-17 —
// rs-live-latest.json from 7220 entries (4151 Abyssal whip, 1513 Magic logs,
// 2227 a real never-instant-bought entry, 1875 a real never-instant-sold one),
// rs-live-5m.json from 826 entries, rs-live-1h.json from 2970 entries.

const BASE_URL = 'https://prices.runescape.wiki/api/v2/rs';
const LATEST_URL = `${BASE_URL}/latest`;
const FIVE_MIN_URL = `${BASE_URL}/5m`;
const ONE_HOUR_URL = `${BASE_URL}/1h`;

const iso = (unixSeconds) => new Date(unixSeconds * 1000).toISOString();

// Fresh module registry per test so the service's in-memory snapshots and the
// mock call history start empty.
function setup() {
  jest.clearAllMocks();
  let service;
  let axiosMock;
  jest.isolateModules(() => {
    axiosMock = require('axios').default;
    service = require('../src/services/livePrices');
  });

  axiosMock.get.mockImplementation(async (url) => {
    if (url === LATEST_URL) return { data: LATEST };
    if (url === FIVE_MIN_URL) return { data: FIVE_MIN };
    if (url === ONE_HOUR_URL) return { data: ONE_HOUR };
    throw new Error(`unexpected URL ${url}`);
  });

  return { service, axiosMock };
}

describe('getLatest', () => {
  test('makes one request to the documented URL with the identifying User-Agent', async () => {
    const { service, axiosMock } = setup();

    const snapshot = await service.getLatest();

    expect(axiosMock.get).toHaveBeenCalledTimes(1);
    expect(axiosMock.get).toHaveBeenCalledWith(LATEST_URL, expect.anything());
    const options = axiosMock.get.mock.calls[0][1];
    expect(options.headers['User-Agent']).toMatch(/^RS3-MoneyCalc\/2\.0 /);
    expect(options.timeout).toBe(15000);

    expect(snapshot.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(snapshot.items['4151']).toEqual({
      buy: 69841,
      buyTime: iso(1797545709),
      sell: 75000,
      sellTime: iso(1797546159)
    });
    // A never-instant-bought side stays null (documented shape, real entry).
    expect(snapshot.items['2227']).toEqual({
      buy: null,
      buyTime: null,
      sell: 152,
      sellTime: iso(1797496589)
    });
    expect(snapshot.items['1875'].sell).toBeNull();
  });

  test('serves the snapshot inside the interval: a second call makes no request', async () => {
    const { service, axiosMock } = setup();
    await service.getLatest();
    await service.getLatest();
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
  });

  test('concurrent callers share one refresh', async () => {
    const { service, axiosMock } = setup();
    const [first, second] = await Promise.all([
      service.getLatest(),
      service.getLatest()
    ]);
    expect(first).toBe(second);
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
  });

  test('after the interval one refresh is made and shared by concurrent callers', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      await service.getLatest();

      clock += service.IN_USE_INTERVAL_MS.latest + 1; // expire the snapshot
      axiosMock.get.mockClear();
      const [first, second] = await Promise.all([
        service.getLatest(),
        service.getLatest()
      ]);
      expect(first).toBe(second);
      expect(axiosMock.get).toHaveBeenCalledTimes(1); // one refresh, not one per caller

      await service.getLatest(); // fresh again: no request
      expect(axiosMock.get).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('a failed refresh keeps the previous snapshot, then negative-caches', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      const first = await service.getLatest();

      clock += service.IN_USE_INTERVAL_MS.latest + 1;
      axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
      const stale = await service.getLatest();
      expect(stale).toBe(first); // the previous snapshot object, unchanged
      expect(stale.fetchedAt).toBe(first.fetchedAt); // served with its own age
      expect(stale.items).toEqual(first.items);

      const callsAfterFailure = axiosMock.get.mock.calls.length;
      const again = await service.getLatest(); // inside the failure TTL
      expect(again.fetchedAt).toBe(first.fetchedAt);
      expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure);

      clock += service.FAILURE_TTL_MS; // past the failure TTL: it tries again
      const refreshed = await service.getLatest();
      expect(refreshed.fetchedAt).not.toBe(first.fetchedAt);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('rejects when the first fetch fails and nothing is cached, without hammering', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
    await expect(service.getLatest()).rejects.toThrow('upstream down');

    const callsAfterFailure = axiosMock.get.mock.calls.length;
    await expect(service.getLatest()).rejects.toThrow('Live prices unavailable');
    expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure);
  });

  test('retries a 429 after Retry-After', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockRejectedValueOnce(
      Object.assign(new Error('429'), {
        response: { status: 429, headers: { 'retry-after': '0.01' } }
      })
    );

    const snapshot = await service.getLatest();
    expect(snapshot.items['4151'].buy).toBe(69841);
    expect(axiosMock.get).toHaveBeenCalledTimes(2);
  });

  test('drops malformed entries and keeps documented nulls', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementationOnce(async () => ({
      data: {
        data: {
          '4151': LATEST.data['4151'], // valid
          '2227': LATEST.data['2227'], // valid: never-instant-bought side
          '1': 'not an object', // dropped
          abc: { high: 1, highTime: 2, low: 3, lowTime: 4 }, // non-numeric id: dropped
          '2': { high: '677', highTime: 1797545709, low: 100, lowTime: 1797546000 }, // non-numeric price: dropped
          '3': { high: 677 }, // price without its time: dropped
          '4': { high: 677, highTime: 'soon', low: 100, lowTime: 1797546000 }, // non-numeric time: dropped
          '5': { high: null, highTime: null, low: null, lowTime: null } // both sides never seen: kept, all null
        }
      }
    }));

    const snapshot = await service.getLatest();
    expect(Object.keys(snapshot.items).sort()).toEqual(['2227', '4151', '5']);
    expect(snapshot.items['5']).toEqual({ buy: null, buyTime: null, sell: null, sellTime: null });
  });

  test('rejects on an unexpected response shape instead of serving an empty market', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementationOnce(async () => ({ data: { unexpected: true } }));
    await expect(service.getLatest()).rejects.toMatchObject({ message: expect.stringMatching(/unexpected response shape/i), status: 502 });

    const callsAfterFailure = axiosMock.get.mock.calls.length;
    await expect(service.getLatest()).rejects.toThrow('Live prices unavailable');
    expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure);
  });
});

describe('getAverages', () => {
  test('makes one request per step to its documented URL with the identifying User-Agent', async () => {
    const { service, axiosMock } = setup();

    const fiveMin = await service.getAverages('5m');
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
    expect(axiosMock.get).toHaveBeenCalledWith(FIVE_MIN_URL, expect.anything());
    expect(axiosMock.get.mock.calls[0][1].headers['User-Agent']).toMatch(/^RS3-MoneyCalc\/2\.0 /);
    expect(fiveMin.blockTime).toBe(iso(1797546000));
    // A real null average with its zero volume (Cannonball traded one side only).
    expect(fiveMin.items['2']).toEqual({ buy: 677, sell: null, buyVolume: 10000, sellVolume: 0 });

    const oneHour = await service.getAverages('1h');
    expect(axiosMock.get).toHaveBeenCalledTimes(2);
    expect(axiosMock.get).toHaveBeenLastCalledWith(ONE_HOUR_URL, expect.anything());
    expect(oneHour.blockTime).toBe(iso(1797537600));
    // v2 averages may be floats: they pass through untouched.
    expect(oneHour.items['2']).toEqual({
      buy: 670.77,
      sell: 666.3,
      buyVolume: 189000,
      sellVolume: 36364
    });
  });

  test('serves the snapshot inside the interval and shares one refresh', async () => {
    const { service, axiosMock } = setup();
    const [first, second] = await Promise.all([
      service.getAverages('5m'),
      service.getAverages('5m')
    ]);
    expect(first).toBe(second);
    expect(axiosMock.get).toHaveBeenCalledTimes(1);

    await service.getAverages('5m');
    expect(axiosMock.get).toHaveBeenCalledTimes(1);

    const [third, fourth] = await Promise.all([
      service.getAverages('1h'),
      service.getAverages('1h')
    ]);
    expect(third).toBe(fourth);
    expect(axiosMock.get).toHaveBeenCalledTimes(2);
  });

  test('the two steps have separate snapshots', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      await service.getAverages('5m');
      clock += service.IN_USE_INTERVAL_MS['5m'] + 1;
      await service.getAverages('5m'); // 5m expires and refreshes
      expect(axiosMock.get).toHaveBeenCalledTimes(2);
      await service.getAverages('1h'); // 1h fetched once: still inside its own interval
      expect(axiosMock.get).toHaveBeenCalledTimes(3);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('rejects an unknown step before any request', async () => {
    const { service, axiosMock } = setup();
    await expect(service.getAverages('15m')).rejects.toThrow('Unknown averages step');
    await expect(service.getAverages('latest')).rejects.toThrow('Unknown averages step');
    expect(axiosMock.get).not.toHaveBeenCalled();
  });

  test('drops malformed entries (non-numeric averages and volumes)', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementationOnce(async () => ({
      data: {
        data: {
          '1513': FIVE_MIN.data['1513'], // valid
          '2': { avgHighPrice: 677, highPriceVolume: 10000, avgLowPrice: null, lowPriceVolume: 0 }, // valid nulls
          '3': { avgHighPrice: '677', highPriceVolume: 10, avgLowPrice: 722, lowPriceVolume: 173 }, // non-numeric price
          '4': { avgHighPrice: 736, highPriceVolume: 'many', avgLowPrice: 722, lowPriceVolume: 173 } // non-numeric volume
        },
        timestamp: 1797546000
      }
    }));

    const snapshot = await service.getAverages('5m');
    expect(Object.keys(snapshot.items).sort()).toEqual(['1513', '2']);
  });

  test('a failed refresh keeps the previous snapshot', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      const first = await service.getAverages('5m');

      clock += service.IN_USE_INTERVAL_MS['5m'] + 1;
      axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
      const stale = await service.getAverages('5m');
      expect(stale.fetchedAt).toBe(first.fetchedAt);
      expect(stale.blockTime).toBe(first.blockTime);
      expect(stale.items).toEqual(first.items);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// Status: the read-only view GET /api/market/status answers from. It reports
// what the slots hold and never goes near the network, however stale.
// ---------------------------------------------------------------------------

describe('getStatus', () => {
  test('is empty before any fetch, and reading it makes no request', () => {
    const { service, axiosMock } = setup();
    expect(service.getStatus()).toEqual({ lastFetchAt: null, failed: [] });
    expect(axiosMock.get).not.toHaveBeenCalled();
  });

  test('is the newest successful fetch across the three endpoints', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      await service.getLatest();
      clock += 60 * 1000;
      await service.getAverages('5m');

      const status = service.getStatus();
      expect(status.lastFetchAt).toBe(new Date(clock).toISOString());
      expect(status.failed).toEqual([]);
      expect(axiosMock.get).toHaveBeenCalledTimes(2); // the status read added none
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('names the endpoints whose latest attempt failed, until each succeeds again', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      const first = await service.getLatest();
      await service.getAverages('5m');
      await service.getAverages('1h');

      clock += service.IN_USE_INTERVAL_MS.latest + 1;
      axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
      await service.getLatest(); // fails; the previous snapshot keeps being served

      // A failure is not a fetch: the time stays where the last success left it.
      expect(service.getStatus()).toEqual({ lastFetchAt: first.fetchedAt, failed: ['latest'] });

      clock += service.FAILURE_TTL_MS; // past the hold-off
      await service.getLatest(); // succeeds, and clears the record
      expect(service.getStatus().failed).toEqual([]);
      expect(service.getStatus().lastFetchAt).not.toBe(first.fetchedAt);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('never refreshes: an expired snapshot is not fetched by a status read', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      await service.getLatest();
      clock += service.REFRESH_INTERVAL_MS * 10; // long past the interval
      axiosMock.get.mockClear();

      const status = service.getStatus();
      expect(status.failed).toEqual([]);
      expect(axiosMock.get).not.toHaveBeenCalled(); // a read never starts a refresh
      expect(service.getStatus()).toEqual(status);
      expect(axiosMock.get).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// Part B: the live client draws every request start from the one shared
// politeness budget, proven cross-client with fake timers — the pattern of
// upstreamLimiter.test.js.
// ---------------------------------------------------------------------------

const { MIN_INTERVAL_MS } = require('../src/services/upstreamLimiter');

function loadClients() {
  jest.clearAllMocks();
  let clients;
  jest.isolateModules(() => {
    const axiosMock = require('axios').default;
    clients = {
      axiosMock,
      livePrices: require('../src/services/livePrices'),
      wiki: require('../src/services/wiki')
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

  test('interleaved requests from the live client and other clients never start closer than the shared interval', async () => {
    jest.useFakeTimers();
    const { axiosMock, livePrices, wiki } = loadClients();

    const starts = [];
    const track = countdown(4);
    axiosMock.get.mockImplementation(async (url) => {
      starts.push(Date.now());
      track.tick();
      if (url === LATEST_URL) return { data: LATEST };
      if (url === FIVE_MIN_URL) return { data: FIVE_MIN };
      // A well-shaped wiki parse body: the budget tests only care that the
      // request starts, and an unreadable body now rejects (issue #491).
      return { data: { parse: { wikitext: '' } } };
    });

    await runRequests(
      [
        livePrices.getLatest(),
        wiki.fetchRawPage('Money making guide/Test'),
        livePrices.getAverages('5m'),
        wiki.fetchRawPage('Money making guide/Test 2')
      ],
      track
    );

    expect(starts).toHaveLength(4);
    expectSpacedAtLeastInterval(starts);
  });

  test('a 429 with Retry-After in the live client slows the shared budget and is retried', async () => {
    jest.useFakeTimers();
    const { axiosMock, livePrices, wiki } = loadClients();

    const attempts = [];
    let liveAttempts = 0;
    let signal429;
    const got429 = new Promise((resolve) => { signal429 = resolve; });
    const track = countdown(3); // 429, live retry, wiki request
    axiosMock.get.mockImplementation(async (url) => {
      const at = Date.now();
      attempts.push({ at, url });
      track.tick();
      if (url === LATEST_URL && liveAttempts++ === 0) {
        signal429();
        throw Object.assign(new Error('429'), {
          response: { status: 429, headers: { 'retry-after': '2' } }
        });
      }
      if (url === LATEST_URL) return { data: LATEST };
      // A well-shaped wiki parse body: an unreadable body now rejects
      // (issue #491), and this test awaits the wiki request.
      return { data: { parse: { wikitext: '' } } };
    });

    const throttled = livePrices.getLatest();
    // Wait for the 429 itself, not for the live call to finish: the wiki
    // request is issued while the live client is still waiting out its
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
    expect(firstAttempt.url).toBe(LATEST_URL);
    expect(retry.url).toBe(LATEST_URL);
    // The retrying client itself waits out the Retry-After...
    expect(retry.at - firstAttempt.at).toBeGreaterThanOrEqual(2000);
    // ...and so does the request from the OTHER client, issued while that
    // wait was still in progress: this is the shared penalty, not a
    // per-client one.
    expect(wikiRequest.at - firstAttempt.at).toBeGreaterThanOrEqual(2000);
    expectSpacedAtLeastInterval(attempts.map((attempt) => attempt.at));
  });
});

// ---------------------------------------------------------------------------
// In-use cadence: a read of a live-prices route after the endpoint's short
// interval is the "in use" signal, so it triggers that endpoint's one shared
// bulk refresh. The scheduled timer keeps the idle 15-minute cadence.
// ---------------------------------------------------------------------------
describe('in-use cadence', () => {
  // A manual clock for Date.now: no test waits in real time.
  function setupClock() {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    return {
      now: () => clock,
      advance: (ms) => {
        clock += ms;
      },
      restore: () => nowSpy.mockRestore()
    };
  }

  test('a /latest read two minutes after the last fetch refreshes it', async () => {
    const clock = setupClock();
    try {
      const { service, axiosMock } = setup();
      await service.getLatest();
      expect(axiosMock.get).toHaveBeenCalledTimes(1);

      clock.advance(2 * 60 * 1000); // two minutes: past the one-minute in-use interval
      await service.getLatest();
      expect(axiosMock.get).toHaveBeenCalledTimes(2);
    } finally {
      clock.restore();
    }
  });

  test('/latest refreshes at its one-minute interval, not before', async () => {
    const clock = setupClock();
    try {
      const { service, axiosMock } = setup();
      await service.getLatest();

      clock.advance(service.IN_USE_INTERVAL_MS.latest - 1);
      await service.getLatest();
      expect(axiosMock.get).toHaveBeenCalledTimes(1); // still inside

      clock.advance(1);
      await service.getLatest();
      expect(axiosMock.get).toHaveBeenCalledTimes(2); // at the interval: refreshed
    } finally {
      clock.restore();
    }
  });

  test('/5m and /1h refresh at their five-minute interval, not before', async () => {
    const clock = setupClock();
    try {
      const { service, axiosMock } = setup();
      await service.getAverages('5m');
      await service.getAverages('1h');
      expect(axiosMock.get).toHaveBeenCalledTimes(2);

      clock.advance(service.IN_USE_INTERVAL_MS['5m'] - 1);
      await service.getAverages('5m');
      await service.getAverages('1h');
      expect(axiosMock.get).toHaveBeenCalledTimes(2); // still inside

      clock.advance(1);
      await service.getAverages('5m');
      await service.getAverages('1h');
      expect(axiosMock.get).toHaveBeenCalledTimes(4); // one per endpoint
    } finally {
      clock.restore();
    }
  });

  test('many reads in one second cause at most one upstream refresh per endpoint', async () => {
    const clock = setupClock();
    try {
      const { service, axiosMock } = setup();
      // Warm every endpoint, then let all three snapshots expire.
      await Promise.all([
        service.getLatest(),
        service.getAverages('5m'),
        service.getAverages('1h')
      ]);
      expect(axiosMock.get).toHaveBeenCalledTimes(3);
      clock.advance(5 * 60 * 1000);
      axiosMock.get.mockClear();

      // Twenty reads of each endpoint inside the same second: ten in
      // parallel (they share the in-flight request) and ten sequential (they
      // hit the snapshot the first refresh left). No clock movement between.
      const parallel = [];
      for (let i = 0; i < 10; i += 1) {
        parallel.push(service.getLatest(), service.getAverages('5m'), service.getAverages('1h'));
      }
      await Promise.all(parallel);
      for (let i = 0; i < 10; i += 1) {
        await service.getLatest();
        await service.getAverages('5m');
        await service.getAverages('1h');
      }

      const urls = axiosMock.get.mock.calls.map((call) => call[0]);
      expect(urls.filter((url) => url === LATEST_URL)).toHaveLength(1);
      expect(urls.filter((url) => url === FIVE_MIN_URL)).toHaveLength(1);
      expect(urls.filter((url) => url === ONE_HOUR_URL)).toHaveLength(1);
    } finally {
      clock.restore();
    }
  });

  test('stale-on-error keeps serving the last snapshot with its own age', async () => {
    const clock = setupClock();
    try {
      const { service, axiosMock } = setup();
      const first = await service.getLatest();

      clock.advance(2 * 60 * 1000); // due again
      axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
      const stale = await service.getLatest();
      expect(stale).toBe(first); // the previous object, unchanged
      expect(stale.fetchedAt).toBe(first.fetchedAt); // with its own age
      expect(stale.items).toEqual(first.items);

      // Inside the failure hold-off: no new request, the same snapshot.
      const calls = axiosMock.get.mock.calls.length;
      const again = await service.getLatest();
      expect(again.fetchedAt).toBe(first.fetchedAt);
      expect(axiosMock.get).toHaveBeenCalledTimes(calls);
    } finally {
      clock.restore();
    }
  });

  test("isStale follows each endpoint's own in-use interval", () => {
    const clock = setupClock();
    try {
      const { service } = setup();
      const fetchedAt = new Date(clock.now()).toISOString();
      expect(service.isStale('latest', fetchedAt)).toBe(false);
      expect(service.isStale('5m', fetchedAt)).toBe(false);
      expect(service.isStale('1h', fetchedAt)).toBe(false);

      clock.advance(60 * 1000); // one minute: only /latest is past its interval
      expect(service.isStale('latest', fetchedAt)).toBe(true);
      expect(service.isStale('5m', fetchedAt)).toBe(false);
      expect(service.isStale('1h', fetchedAt)).toBe(false);

      clock.advance(4 * 60 * 1000); // five minutes: the averages are too
      expect(service.isStale('5m', fetchedAt)).toBe(true);
      expect(service.isStale('1h', fetchedAt)).toBe(true);

      // An unreadable time is stale, never fresh.
      expect(service.isStale('latest', 'not a time')).toBe(true);
    } finally {
      clock.restore();
    }
  });
});

// ---------------------------------------------------------------------------
// Scheduled refresh: startLiveRefresh / stopLiveRefresh on fake timers.
// ---------------------------------------------------------------------------
describe('startLiveRefresh', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  function setupRefresh() {
    jest.useFakeTimers();
    jest.clearAllMocks();
    let service;
    let axiosMock;
    jest.isolateModules(() => {
      axiosMock = require('axios').default;
      service = require('../src/services/livePrices');
    });
    axiosMock.get.mockImplementation(async (url) => {
      if (url === LATEST_URL) return { data: LATEST };
      if (url === FIVE_MIN_URL) return { data: FIVE_MIN };
      if (url === ONE_HOUR_URL) return { data: ONE_HOUR };
      throw new Error(`unexpected URL ${url}`);
    });
    return { service, axiosMock };
  }

  async function flushTick() {
    // The idle timer fires after 15 minutes; the three polite requests inside
    // it are spaced by the shared budget, so advance a little further.
    await jest.advanceTimersByTimeAsync(15 * 60 * 1000 + 5 * MIN_INTERVAL_MS);
  }

  test('makes no request before the first tick', () => {
    const { service, axiosMock } = setupRefresh();
    service.startLiveRefresh();
    expect(axiosMock.get).toHaveBeenCalledTimes(0);
    service.stopLiveRefresh();
  });

  test('idle keeps the 15-minute interval: nothing before it, one batch at it', async () => {
    const { service, axiosMock } = setupRefresh();
    service.startLiveRefresh();

    await jest.advanceTimersByTimeAsync(service.REFRESH_INTERVAL_MS - 1);
    expect(axiosMock.get).toHaveBeenCalledTimes(0);

    await jest.advanceTimersByTimeAsync(1 + 5 * MIN_INTERVAL_MS);
    expect(axiosMock.get).toHaveBeenCalledTimes(3);

    service.stopLiveRefresh();
  });

  test('makes exactly one request per endpoint per interval', async () => {
    const { service, axiosMock } = setupRefresh();
    const requestTimes = [];
    axiosMock.get.mockImplementation(async (url) => {
      requestTimes.push({ url, at: jest.now() });
      if (url === LATEST_URL) return { data: LATEST };
      if (url === FIVE_MIN_URL) return { data: FIVE_MIN };
      if (url === ONE_HOUR_URL) return { data: ONE_HOUR };
      throw new Error(`unexpected URL ${url}`);
    });
    service.startLiveRefresh();

    await flushTick();
    expect(axiosMock.get).toHaveBeenCalledTimes(3);

    await flushTick();
    await flushTick();
    // Every endpoint is past its in-use interval at each 15-minute tick, so
    // each tick refreshes all three exactly once. The invariant is per
    // interval: no endpoint refreshes twice inside one idle interval.
    const urls = axiosMock.get.mock.calls.map((call) => call[0]);
    for (const url of [LATEST_URL, FIVE_MIN_URL, ONE_HOUR_URL]) {
      const times = requestTimes.filter((request) => request.url === url).map((request) => request.at);
      expect(urls.filter((u) => u === url).length).toBe(times.length);
      expect(times.length).toBe(3);
      for (let i = 1; i < times.length; i++) {
        expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(service.REFRESH_INTERVAL_MS);
      }
    }

    service.stopLiveRefresh();
  });

  test('a failed tick keeps the last snapshot and the timer keeps running', async () => {
    const { service, axiosMock } = setupRefresh();
    // Seed a snapshot first.
    await service.getLatest();
    const first = await service.getLatest();
    expect(first).toBeTruthy();

    // Make the next refresh of /latest fail.
    axiosMock.get.mockImplementation(async (url) => {
      if (url === LATEST_URL) throw new Error('upstream down');
      if (url === FIVE_MIN_URL) return { data: FIVE_MIN };
      if (url === ONE_HOUR_URL) return { data: ONE_HOUR };
      throw new Error(`unexpected URL ${url}`);
    });

    service.startLiveRefresh();
    await flushTick();

    // The failed tick recorded failedAt and kept serving the previous snapshot.
    const served = await service.getLatest();
    expect(served).toBe(first);
    expect(served.fetchedAt).toBe(first.fetchedAt);

    service.stopLiveRefresh();
  });

  test("a tick that fires while a page view's refresh is in flight adds no request", async () => {
    const { service, axiosMock } = setupRefresh();
    let releaseLatest;
    axiosMock.get.mockImplementation(async (url) => {
      if (url === LATEST_URL) {
        // Hold the page view's request open until we choose to finish it.
        return new Promise((resolve) => { releaseLatest = () => resolve({ data: LATEST }); });
      }
      if (url === FIVE_MIN_URL) return { data: FIVE_MIN };
      if (url === ONE_HOUR_URL) return { data: ONE_HOUR };
      throw new Error(`unexpected URL ${url}`);
    });

    const pageView = service.getLatest(); // on-demand refresh, still in flight
    service.startLiveRefresh();

    // The first tick fires while the page view's request is still pending.
    await jest.advanceTimersByTimeAsync(15 * 60 * 1000 + 5 * MIN_INTERVAL_MS);

    const urls = axiosMock.get.mock.calls.map((call) => call[0]);
    // The tick shared the page view's in-flight /latest refresh: one request.
    expect(urls.filter((u) => u === LATEST_URL)).toHaveLength(1);
    // The other two endpoints had no snapshot yet, so the tick refreshed them.
    expect(urls.filter((u) => u === FIVE_MIN_URL)).toHaveLength(1);
    expect(urls.filter((u) => u === ONE_HOUR_URL)).toHaveLength(1);

    releaseLatest();
    await pageView;

    service.stopLiveRefresh();
  });

  test('a tick right after an on-demand refresh makes no request while the snapshots are young', async () => {
    const { service, axiosMock } = setupRefresh();
    service.startLiveRefresh();

    // 14:30 in, a page view refreshes every endpoint on demand (the
    // limiter's sleeps are driven by the advance beside the awaits).
    await jest.advanceTimersByTimeAsync(14 * 60 * 1000 + 30 * 1000);
    const onDemand = Promise.all([
      service.getLatest(),
      service.getAverages('5m'),
      service.getAverages('1h')
    ]);
    await jest.advanceTimersByTimeAsync(5 * MIN_INTERVAL_MS);
    await onDemand;
    expect(axiosMock.get).toHaveBeenCalledTimes(3);

    // The first tick fires 30 seconds later: every snapshot is inside its
    // in-use interval.
    await jest.advanceTimersByTimeAsync(30 * 1000);
    expect(axiosMock.get).toHaveBeenCalledTimes(3);

    service.stopLiveRefresh();
  });

  test('a tick refreshes only the endpoints past their own in-use interval', async () => {
    const { service, axiosMock } = setupRefresh();
    service.startLiveRefresh();

    // 30 seconds before the tick, a page view refreshes only /latest.
    await jest.advanceTimersByTimeAsync(14 * 60 * 1000 + 30 * 1000);
    await service.getLatest();
    expect(axiosMock.get).toHaveBeenCalledTimes(1);

    // The tick fires: /latest is 30 seconds old (inside its minute, no
    // request) while the averages have no snapshot yet, so it fetches them.
    await jest.advanceTimersByTimeAsync(30 * 1000 + 5 * MIN_INTERVAL_MS);
    const urls = axiosMock.get.mock.calls.map((call) => call[0]);
    expect(urls.filter((url) => url === LATEST_URL)).toHaveLength(1);
    expect(urls.filter((url) => url === FIVE_MIN_URL)).toHaveLength(1);
    expect(urls.filter((url) => url === ONE_HOUR_URL)).toHaveLength(1);

    service.stopLiveRefresh();
  });

  test('a tick inside the failure hold-off makes no request and the last snapshot is still served', async () => {
    const { service, axiosMock } = setupRefresh();
    service.startLiveRefresh();
    await service.getLatest(); // seed a snapshot
    const seeded = await service.getLatest();

    axiosMock.get.mockImplementation(async (url) => {
      if (url === LATEST_URL) throw new Error('upstream down');
      if (url === FIVE_MIN_URL) return { data: FIVE_MIN };
      if (url === ONE_HOUR_URL) return { data: ONE_HOUR };
      throw new Error(`unexpected URL ${url}`);
    });

    // Tick 1 (15 minutes in) attempts /latest and fails.
    await jest.advanceTimersByTimeAsync(15 * 60 * 1000 + 5 * MIN_INTERVAL_MS);
    // An on-demand refresh 2 minutes before tick 2 fails too, inside no hold-off...
    await jest.advanceTimersByTimeAsync(13 * 60 * 1000);
    await expect(service.getLatest()).resolves.toBe(seeded); // stale-on-error
    // ...so tick 2 lands inside the FAILURE_TTL_MS hold-off.
    await jest.advanceTimersByTimeAsync(2 * 60 * 1000);

    const served = await service.getLatest();
    expect(served).toBe(seeded);

    const urls = axiosMock.get.mock.calls.map((call) => call[0]);
    // seed + tick 1 + failed on-demand: tick 2 added no request.
    expect(urls.filter((u) => u === LATEST_URL)).toHaveLength(3);

    service.stopLiveRefresh();
  });

  test('stopLiveRefresh clears the timer', async () => {
    const { service, axiosMock } = setupRefresh();
    service.startLiveRefresh();
    service.stopLiveRefresh();
    await jest.advanceTimersByTimeAsync(15 * 60 * 1000 * 3);
    expect(axiosMock.get).toHaveBeenCalledTimes(0);
  });
});
