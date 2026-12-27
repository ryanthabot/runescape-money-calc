// Service-level tests for the six wiki Grand Exchange market indexes.
// No live network: the weirdgloop client is mocked.
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const TIMESTAMP = '2026-12-17T03:23:59.000Z';
const INDEX_IDS = [
  'GE Common Trade Index',
  'GE Food Index',
  'GE Herb Index',
  'GE Log Index',
  'GE Metal Index',
  'GE Rune Index'
];

function latestEntries(overrides = {}) {
  const entries = {};
  for (const id of INDEX_IDS) {
    entries[id] = { price: 100, volume: null, timestamp: TIMESTAMP };
  }
  return { ...entries, ...overrides };
}

// /last90d index points are objects (items use arrays).
function series(lastPrice = 100, previousPrice = 95) {
  return [
    { id: 'index', price: previousPrice - 5, volume: null, timestamp: 1 },
    { id: 'index', price: previousPrice, volume: null, timestamp: 2 },
    { id: 'index', price: lastPrice, volume: null, timestamp: 3 }
  ];
}

// Fresh module registry per test so the service's cache and the mock call
// history start empty.
function setup() {
  jest.clearAllMocks();
  let service;
  let weirdgloop;
  jest.isolateModules(() => {
    weirdgloop = require('../src/services/weirdgloop');
    service = require('../src/services/marketIndexes');
  });
  weirdgloop.getLatestEntries.mockResolvedValue(latestEntries());
  weirdgloop.getLast90d.mockResolvedValue(series());
  return { service, weirdgloop };
}

describe('INDEXES', () => {
  test('lists the six wiki market indexes in a fixed order', () => {
    const { service } = setup();
    expect(service.INDEXES.map((index) => index.id)).toEqual(INDEX_IDS);
    expect(service.INDEXES.map((index) => index.name)).toEqual([
      'Common Trade Index',
      'Food Index',
      'Herb Index',
      'Log Index',
      'Metal Index',
      'Rune Index'
    ]);
    expect(service.INDEXES[4].page).toBe(
      'RuneScape:Grand Exchange Market Watch/Metal Index'
    );
  });

  test('makes no upstream request before the first refresh', () => {
    const { service, weirdgloop } = setup();
    expect(service.hasCompleteIndexes()).toBe(false);
    expect(service.getCachedIndexes()).toBeNull();
    expect(weirdgloop.getLatestEntries).not.toHaveBeenCalled();
    expect(weirdgloop.getLast90d).not.toHaveBeenCalled();
  });
});

describe('refreshIndexes', () => {
  test('one /latest request for all six, then one series request per index', async () => {
    const { service, weirdgloop } = setup();
    await service.refreshIndexes();
    expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestEntries).toHaveBeenCalledWith(INDEX_IDS);
    expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);
    for (const id of INDEX_IDS) {
      expect(weirdgloop.getLast90d).toHaveBeenCalledWith(id);
    }
  });

  test('concurrent callers share one refresh', async () => {
    const { service, weirdgloop } = setup();
    await Promise.all([service.refreshIndexes(), service.refreshIndexes()]);
    expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
  });

  test('the cache is complete only once every index has its series', async () => {
    const { service } = setup();
    expect(service.hasCompleteIndexes()).toBe(false);

    await service.refreshIndexes();
    expect(service.hasCompleteIndexes()).toBe(true);
  });

  // An id the /latest response omits is answered by absence (#1238): the run
  // stamps the attempt and still fills the series, so the cache converges
  // instead of missing that index forever, and the row keeps serving nulls.
  test('an index the /latest response omits is answered and held, its series still cached', async () => {
    const { service, weirdgloop } = setup();
    weirdgloop.getLatestEntries.mockResolvedValueOnce(
      latestEntries({ 'GE Rune Index': undefined })
    );
    await service.refreshIndexes();

    // The series lands for the omitted id too, so the cache is complete in
    // the series sense; the price itself is the feed's answer: null.
    expect(service.hasCompleteIndexes()).toBe(true);
    expect(weirdgloop.getLast90d).toHaveBeenCalledWith('GE Rune Index');
    // The missing index still gets its fixed-order row, answered as nulls.
    const rune = service.getCachedIndexes().indexes.find((index) => index.id === 'GE Rune Index');
    expect(rune.price).toBeNull();
    expect(rune.previous).toBe(95);
    expect(rune.change).toBeNull();
  });

  test('an index the exchange priced 0 serves null, never 0 (#1171)', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { service, weirdgloop } = setup();
      // What the client hands over for an entry the upstream priced 0: the
      // non-positive price is not a price, so the entry arrives with null
      // (weirdgloopClient.test.js pins that half). The cached row must then
      // serve the null path — the tile's em dash — never the 0 as a quote.
      weirdgloop.getLatestEntries.mockResolvedValueOnce(
        latestEntries({
          'GE Metal Index': { price: null, volume: null, timestamp: TIMESTAMP }
        })
      );
      await service.refreshIndexes();

      const metal = service.getCachedIndexes().indexes.find(
        (index) => index.id === 'GE Metal Index'
      );
      expect(metal.price).toBeNull();
      expect(metal.previous).toBe(95); // the series is real; only the quote is unknown
      expect(metal.change).toBeNull();
      expect(metal.change_pct).toBeNull();
      expect(metal.updated_at).toBe(TIMESTAMP); // the entry's own fields still land
    } finally {
      errorSpy.mockRestore();
    }
  });

  // Regression tests for #1238: a /latest run that leaves an index without a
  // finite price — the 0-priced shape the client hands over as null (#1171),
  // or an id the response omits — has answered that index. The answer must
  // hold, or needsRefresh counts the index as missing on every later read
  // and each sequential read pays one real /latest request from the shared
  // politeness budget.
  test('a null-priced index holds the line instead of re-reading /latest on every read', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      weirdgloop.getLatestEntries.mockResolvedValue(
        latestEntries({ 'GE Metal Index': { price: null, volume: null, timestamp: TIMESTAMP } })
      );
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);

      // Sequential reads while the price stays null: answered from the cache,
      // no upstream request.
      await service.refreshIndexes();
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);

      // Past the refresh interval the feed is probed once — and the next
      // read inside the fresh interval holds again, not once per read.
      clock += 5 * 60 * 1000 + 1;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('an index the /latest response omits holds the line instead of re-reading /latest on every read', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      weirdgloop.getLatestEntries.mockResolvedValue(
        latestEntries({ 'GE Rune Index': undefined })
      );
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);

      // Sequential reads while the id stays absent: answered from the cache,
      // no upstream request.
      await service.refreshIndexes();
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);

      // Past the refresh interval the feed is probed once, then holds again.
      clock += 5 * 60 * 1000 + 1;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('completeness survives the 30-minute series TTL', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      await service.refreshIndexes();

      clock += 30 * 60 * 1000 + 1;
      // The cached series is now stale enough to re-read on the next refresh,
      // but the cache still holds a value and a day change for all six.
      expect(service.hasCompleteIndexes()).toBe(true);
      await service.refreshIndexes();
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(12);
      expect(service.hasCompleteIndexes()).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('keeps each index own timestamp', async () => {
    const { service, weirdgloop } = setup();
    weirdgloop.getLatestEntries.mockResolvedValueOnce(
      latestEntries({
        'GE Metal Index': { price: 298, volume: null, timestamp: TIMESTAMP }
      })
    );
    await service.refreshIndexes();
    const metal = service.getCachedIndexes().indexes.find((index) => index.id === 'GE Metal Index');
    expect(metal.updated_at).toBe(TIMESTAMP);
  });

  test('keeps fractional prices at two decimals and never rounds a value to an integer', async () => {
    const { service, weirdgloop } = setup();
    weirdgloop.getLatestEntries.mockResolvedValueOnce(
      latestEntries({
        'GE Common Trade Index': { price: 12.345, volume: null, timestamp: TIMESTAMP },
        'GE Food Index': { price: 298.4, volume: null, timestamp: TIMESTAMP },
        'GE Metal Index': { price: 298, volume: null, timestamp: TIMESTAMP }
      })
    );
    await service.refreshIndexes();
    const byId = Object.fromEntries(
      service.getCachedIndexes().indexes.map((index) => [index.id, index])
    );
    expect(byId['GE Common Trade Index'].price).toBe(12.35);
    expect(byId['GE Food Index'].price).toBe(298.4);
    expect(byId['GE Metal Index'].price).toBe(298);
  });

  // Regression test for #931: each served row must name when its own 90-day
  // series was last fetched (series_fetched_at), so a day change from a
  // backed-off series carries its own age instead of dressing in the latest
  // run's fetched_at.
  test('serves each series own fetch time, null when a series never fetched', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { service, weirdgloop } = setup();
      // First refresh: the rune series fails without ever landing, the other
      // five succeed.
      weirdgloop.getLast90d.mockImplementation((id) =>
        id === 'GE Rune Index' ? Promise.reject(new Error('rune down')) : Promise.resolve(series())
      );
      await service.refreshIndexes();

      const cached = service.getCachedIndexes();
      const rune = cached.indexes.find((index) => index.id === 'GE Rune Index');
      const metal = cached.indexes.find((index) => index.id === 'GE Metal Index');
      // Never fetched: null, never the run's own stamp.
      expect(rune.series_fetched_at).toBeNull();
      expect(metal.series_fetched_at).toBeTruthy();
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('a backed-off series keeps its earlier series_fetched_at while fetched_at moves on', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      // First refresh: every series lands.
      await service.refreshIndexes();
      const first = service.getCachedIndexes();
      const runeFirst = first.indexes.find((index) => index.id === 'GE Rune Index');
      const metalFirst = first.indexes.find((index) => index.id === 'GE Metal Index');
      expect(runeFirst.series_fetched_at).toBeTruthy();

      // After the TTL, the rune series fails while /latest succeeds: the run
      // is healthy, so every other series refetches, but the rune row's
      // series stamp must stay at its own last fetch.
      clock += 30 * 60 * 1000 + 1;
      weirdgloop.getLast90d.mockImplementation((id) =>
        id === 'GE Rune Index' ? Promise.reject(new Error('rune down')) : Promise.resolve(series())
      );
      await service.refreshIndexes();

      const cached = service.getCachedIndexes();
      const rune = cached.indexes.find((index) => index.id === 'GE Rune Index');
      const metal = cached.indexes.find((index) => index.id === 'GE Metal Index');
      expect(rune.series_fetched_at).toBe(runeFirst.series_fetched_at);
      // A healthy series' stamp moves with its own fetch, not the rune's.
      expect(metal.series_fetched_at).not.toBe(metalFirst.series_fetched_at);
      // The response's own stamp moves with the healthy run: fetched_at
      // names the run that just landed, while the rune row keeps its older
      // series stamp — the distinction #931 was about, pinned end to end.
      expect(first.fetched_at).toBeTruthy();
      expect(cached.fetched_at).toBeTruthy();
      expect(cached.fetched_at).not.toBe(first.fetched_at);
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test('computes the day change from the point before the latest one', async () => {
    const { service, weirdgloop } = setup();
    weirdgloop.getLatestEntries.mockResolvedValueOnce(
      latestEntries({
        'GE Metal Index': { price: 100, volume: null, timestamp: TIMESTAMP }
      })
    );
    weirdgloop.getLast90d.mockResolvedValue(series(100, 95));

    await service.refreshIndexes();
    const metal = service.getCachedIndexes().indexes.find((index) => index.id === 'GE Metal Index');
    expect(metal.previous).toBe(95);
    expect(metal.change).toBe(5);
    expect(metal.change_pct).toBe(5.26);
    expect(metal.wiki_url).toBe(
      'https://runescape.wiki/w/RuneScape:Grand%20Exchange%20Market%20Watch/Metal%20Index'
    );
  });

  test('refreshes nothing again until a series TTL or back-off elapses', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);

      // A read right after the refresh has nothing due: no upstream request.
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);

      clock += 30 * 60 * 1000 + 1;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(12);
    } finally {
      nowSpy.mockRestore();
    }
  });

  // The lower-bound companion of the +TTL+1 steps above: a healthy series is
  // not due one millisecond inside its 30-minute TTL, and is due at it — so
  // the pinned neighbourhood is 29:59..30:00, not just "at most 30:00". A
  // shorter SERIES_TTL_MS fails the first half; a `>` for `>=` in seriesDue
  // fails the second.
  test('a healthy series is not due at 29:59 and is due at exactly 30:00', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);

      // One millisecond inside the TTL: nothing is due, the read makes no
      // upstream request at all.
      clock += 30 * 60 * 1000 - 1;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);

      // At exactly the TTL the series is due: the run re-reads every series.
      clock += 1;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(12);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('one failing series keeps the other five and backs off instead of retrying each read', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      weirdgloop.getLast90d.mockImplementation((id) =>
        id === 'GE Rune Index' ? Promise.reject(new Error('rune down')) : Promise.resolve(series())
      );

      await service.refreshIndexes();
      expect(service.hasCompleteIndexes()).toBe(false);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);
      const cached = service.getCachedIndexes().indexes;
      expect(cached.filter((index) => index.previous !== null)).toHaveLength(5);
      expect(cached.find((index) => index.id === 'GE Rune Index').previous).toBeNull();

      // Within the back-off window a second read starts no refresh at all.
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(1);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);

      // Past it, only the failed series (and the bulk /latest) is retried.
      clock += 5 * 60 * 1000 + 1;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(7);
      expect(weirdgloop.getLast90d).toHaveBeenLastCalledWith('GE Rune Index');
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test('a series that fails after a success backs off instead of retrying on every read', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      // First refresh: every series succeeds.
      await service.refreshIndexes();
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);

      // After the TTL, the rune series fails while the other five succeed.
      clock += 30 * 60 * 1000 + 1;
      weirdgloop.getLast90d.mockImplementation((id) =>
        id === 'GE Rune Index' ? Promise.reject(new Error('rune down')) : Promise.resolve(series())
      );
      await service.refreshIndexes();
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(12);

      // The failure sets the back-off even though the series succeeded once:
      // a read right after it starts no refresh at all.
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(12);

      // Past the 5-minute back-off, only the failed series is retried; its
      // success clears the failure count and restores the 30-minute TTL.
      clock += 5 * 60 * 1000 + 1;
      weirdgloop.getLast90d.mockResolvedValue(series());
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(3);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(13);
      expect(weirdgloop.getLast90d).toHaveBeenLastCalledWith('GE Rune Index');

      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(3);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(13);

      // The restored wait is the series' own 30-minute TTL, not the back-off
      // again: five minutes after the recovery nothing is due yet.
      clock += 5 * 60 * 1000;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(3);
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(13);

      // At the 30-minute mark the recovered series is due like any healthy
      // series and the refresh runs again (the other five are past their own
      // TTL by then too, so they refetch in the same run).
      clock += 30 * 60 * 1000;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(4);
      const runeCallsAfterRecovery = () =>
        weirdgloop.getLast90d.mock.calls.filter(([id]) => id === 'GE Rune Index').length;
      expect(runeCallsAfterRecovery()).toBe(4);
      expect(weirdgloop.getLast90d).toHaveBeenLastCalledWith('GE Rune Index');
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test('a series failing after a success backs off 5, 10, 20, then 30 minutes', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      await service.refreshIndexes();
      expect(weirdgloop.getLast90d).toHaveBeenCalledTimes(6);

      weirdgloop.getLast90d.mockImplementation((id) =>
        id === 'GE Rune Index' ? Promise.reject(new Error('rune down')) : Promise.resolve(series())
      );
      clock += 30 * 60 * 1000 + 1;
      await service.refreshIndexes();
      const runeSeriesCalls = () =>
        weirdgloop.getLast90d.mock.calls.filter(([id]) => id === 'GE Rune Index').length;
      // One success, then the failure the back-off now follows.
      let expectedRuneCalls = 2;
      expect(runeSeriesCalls()).toBe(expectedRuneCalls);

      // Each failed retry doubles the wait, capped at 30 minutes.
      for (const minutes of [5, 10, 20, 30]) {
        clock += minutes * 60 * 1000 - 1;
        await service.refreshIndexes();
        expect(runeSeriesCalls()).toBe(expectedRuneCalls);

        clock += 2;
        await service.refreshIndexes();
        expectedRuneCalls += 1;
        expect(runeSeriesCalls()).toBe(expectedRuneCalls);
      }
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test('a recovered series is refilled on the next bounded refresh', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      weirdgloop.getLast90d.mockImplementation((id) =>
        id === 'GE Rune Index' ? Promise.reject(new Error('rune down')) : Promise.resolve(series())
      );
      await service.refreshIndexes();
      expect(service.hasCompleteIndexes()).toBe(false);

      clock += 5 * 60 * 1000 + 1;
      weirdgloop.getLast90d.mockResolvedValue(series());
      await service.refreshIndexes();

      expect(service.hasCompleteIndexes()).toBe(true);
      const rune = service.getCachedIndexes().indexes.find((index) => index.id === 'GE Rune Index');
      expect(rune.previous).toBe(95);
      expect(rune.change).toBe(5);
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test('a failed /latest keeps the last values, logs one line and waits before retrying', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      await service.refreshIndexes();
      const before = service.getCachedIndexes();

      clock += 30 * 60 * 1000 + 1;
      weirdgloop.getLatestEntries.mockRejectedValueOnce(new Error('upstream down'));
      await expect(service.refreshIndexes()).resolves.toBeUndefined();

      expect(service.getCachedIndexes().indexes).toEqual(before.indexes);
      expect(errorSpy).toHaveBeenCalledTimes(1);

      // Within the refresh interval the outage is not probed again.
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(2);

      clock += 5 * 60 * 1000 + 1;
      await service.refreshIndexes();
      expect(weirdgloop.getLatestEntries).toHaveBeenCalledTimes(3);
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test('rejects when the first refresh fails and nothing is cached', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { service, weirdgloop } = setup();
      weirdgloop.getLatestEntries.mockRejectedValueOnce(new Error('upstream down'));
      await expect(service.refreshIndexes()).rejects.toThrow('upstream down');
      expect(service.hasCompleteIndexes()).toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('keeps serving the cached rows when the next refresh fails', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, weirdgloop } = setup();
      // The first refresh's /latest leaves one index unanswered (its id was
      // omitted) and its series lands; the cache holds all six rows.
      weirdgloop.getLatestEntries
        .mockResolvedValueOnce(latestEntries({ 'GE Rune Index': undefined }))
        .mockRejectedValueOnce(new Error('upstream down'));

      await service.refreshIndexes();
      expect(service.hasCompleteIndexes()).toBe(true);

      // Past the held answer the read re-probes; this time /latest fails
      // outright. One held index must not throw away the cached rows.
      clock += 5 * 60 * 1000 + 1;
      await expect(service.refreshIndexes()).resolves.toBeUndefined();
      expect(service.getCachedIndexes().indexes).toHaveLength(6);
      expect(service.hasCompleteIndexes()).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
