// Client-level tests for the item catalogue refresh: source order, caching,
// stale-on-error and 429 back-off. No live network: axios and the wiki client
// are mocked; the pure parsing lives in itemData.test.js.
jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});
jest.mock('../src/services/wiki', () => ({ fetchRawPage: jest.fn() }));

const MAPPING = require('./fixtures/rs-mapping.json');
const PRICES = require('./fixtures/ge-prices-by-ids.json');
const VOLUMES = require('./fixtures/ge-volumes.json');

const MAPPING_URL = 'https://prices.runescape.wiki/api/v2/rs/mapping';
const PRICE_MODULE = 'Module:GEPricesByIDs/data.json';
const VOLUME_MODULE = 'Module:GEVolumes/data.json';

// Fresh module registry per test so the service's in-memory caches and the
// mock call history start empty.
function setup() {
  jest.clearAllMocks();
  let service;
  let axiosMock;
  let wikiMock;
  jest.isolateModules(() => {
    axiosMock = require('axios').default;
    wikiMock = require('../src/services/wiki');
    service = require('../src/services/weirdgloop');
  });

  axiosMock.get.mockImplementation(async (url) => {
    if (url === MAPPING_URL) return { data: MAPPING };
    throw new Error(`unexpected URL ${url}`);
  });
  wikiMock.fetchRawPage.mockImplementation(async (title) => {
    if (title === PRICE_MODULE) return JSON.stringify(PRICES);
    if (title === VOLUME_MODULE) return JSON.stringify(VOLUMES);
    throw new Error(`unexpected page ${title}`);
  });

  return { service, axiosMock, wikiMock };
}

describe('getItemMapping', () => {
  test('merges the mapping with the bulk modules, one bulk download at a time', async () => {
    const { service, axiosMock, wikiMock } = setup();

    const items = await service.getItemMapping();
    const whip = items.find((item) => item.id === 4151);
    expect(whip.price).toBe(1523456);
    expect(whip.volume).toBe(1234);
    expect(whip.highalch).toBe(72000);

    expect(axiosMock.get).toHaveBeenCalledTimes(1);
    expect(axiosMock.get).toHaveBeenCalledWith(MAPPING_URL, expect.anything());
    expect(axiosMock.get.mock.calls[0][1].headers['User-Agent']).toMatch(/^RS3-MoneyCalc\/2\.0 /);
    expect(wikiMock.fetchRawPage).toHaveBeenCalledTimes(2);

    const order = [
      axiosMock.get.mock.invocationCallOrder[0],
      wikiMock.fetchRawPage.mock.invocationCallOrder[0],
      wikiMock.fetchRawPage.mock.invocationCallOrder[1]
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test('caches the catalogue: a second call makes no upstream request', async () => {
    const { service, axiosMock, wikiMock } = setup();
    await service.getItemMapping();
    await service.getItemMapping();
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
    expect(wikiMock.fetchRawPage).toHaveBeenCalledTimes(2);
  });

  test('concurrent callers share one refresh', async () => {
    const { service, axiosMock, wikiMock } = setup();
    const [first, second] = await Promise.all([
      service.getItemMapping(),
      service.getItemMapping()
    ]);
    expect(first).toBe(second);
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
    expect(wikiMock.fetchRawPage).toHaveBeenCalledTimes(2);
  });

  test('serves the stale catalogue on failure, then negative-caches', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      await service.getItemMapping();

      clock += 60 * 60 * 1000 + 1; // expire the catalogue TTL
      axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
      const stale = await service.getItemMapping();
      expect(stale).toHaveLength(MAPPING.length);

      const callsAfterFailure = axiosMock.get.mock.calls.length;
      const again = await service.getItemMapping(); // inside the failure TTL
      expect(again).toHaveLength(MAPPING.length);
      expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('rejects when the mapping fails and nothing is cached', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
    await expect(service.getItemMapping()).rejects.toThrow('upstream down');

    const callsAfterFailure = axiosMock.get.mock.calls.length;
    const err = await service.getItemMapping().catch((e) => e);
    expect(err.message).toContain('Item data unavailable');
    // The negative cache carries status 502 so the shared classifier answers
    // upstream-unavailable for every request inside the failure TTL — a plain
    // Error would land as 500 'Internal server error'.
    expect(err.status).toBe(502);
    expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure);
  });

  test('retries a 429 after Retry-After', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockRejectedValueOnce(
      Object.assign(new Error('429'), {
        response: { status: 429, headers: { 'retry-after': '0.01' } }
      })
    );

    const items = await service.getItemMapping();
    expect(items).toHaveLength(MAPPING.length);
    expect(axiosMock.get).toHaveBeenCalledTimes(2);
  });

  test('a failing bulk module degrades price/volume instead of the whole catalogue', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { service, wikiMock } = setup();
      wikiMock.fetchRawPage.mockImplementation(async (title) => {
        if (title === PRICE_MODULE) throw new Error('404');
        return JSON.stringify(VOLUMES);
      });

      const items = await service.getItemMapping();
      const whip = items.find((item) => item.id === 4151);
      expect(whip.price).toBeNull();
      expect(whip.volume).toBe(1234);
      // The degrade logs the transport failure; the unreadable path (below)
      // never takes this line — its presence or absence tells the two apart.
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining(`[weirdgloop] bulk module ${PRICE_MODULE} unavailable`)
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('per-item /latest prices and volumes overlay the catalogue', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url === MAPPING_URL) return { data: MAPPING };
      if (url.endsWith('/latest')) return { data: { 4151: { price: 1600000, volume: 42 } } };
      throw new Error(`unexpected URL ${url}`);
    });

    await service.getLatestPrices([4151]);
    const items = await service.getItemMapping();
    const whip = items.find((item) => item.id === 4151);
    expect(whip.price).toBe(1600000);
    expect(whip.volume).toBe(42);
  });
});

// Issue #1129: the exchange answers a /latest entry priced 0 for an item it
// has no usable quote for, and every consumer tests only typeof === 'number' -
// so a 0 was served as source/kind 'latest' and, through mergeItemData's
// firstNumber, replaced the bulk module's guide price for the whole catalogue.
// The rule is that a price that is not there is unknown, never 0: the latest
// cache keeps a non-positive price as null, which every consumer already
// treats as absent.
describe('non-positive /latest prices (issue #1129)', () => {
  function zeroPricedLatest() {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url === MAPPING_URL) return { data: MAPPING };
      if (url.endsWith('/latest')) {
        return { data: { 4151: { price: 0, volume: 42 }, 995: { price: -5 } } };
      }
      throw new Error(`unexpected URL ${url}`);
    });
    return { service, axiosMock };
  }

  test('a 0 or negative /latest price is served as unknown, never as a quote', async () => {
    const { service } = zeroPricedLatest();
    const latest = await service.getLatestPrices([4151, 995]);
    expect(latest[4151]).toBeNull();
    expect(latest[995]).toBeNull();
  });

  test('a 0 /latest entry never erases the bulk module guide price', async () => {
    const { service } = zeroPricedLatest();
    await service.getLatestPrices([4151, 995]);

    const items = await service.getItemMapping();
    const whip = items.find((item) => item.id === 4151);
    expect(whip.price).toBe(1523456); // Module:GEPricesByIDs, not the 0
    expect(whip.volume).toBe(42); // the volume the entry did carry is real
    expect(items.find((item) => item.id === 995).price).toBe(1);
  });
});

describe('unreadable item-mapping responses (issue #241)', () => {
  // Each shape parses to zero usable items in parseMapping, so each used to
  // cache [] as a SUCCESSFUL refresh and read as an empty catalogue for the
  // full TTL — and the methods harvest then swept every wiki-sourced method.
  const MALFORMED_BODIES = [
    ['an HTML error page', '<html><body>502 Service Unavailable</body></html>'],
    ['an empty object', {}],
    ['an envelope object', { data: [{ id: 4151, name: 'Abyssal whip' }] }],
    ['entries without usable ids', [{ name: 'Abyssal whip' }, 'junk', null]]
  ];

  test.each(MALFORMED_BODIES)(
    'a 200 mapping body that is %s rejects instead of caching an empty catalogue',
    async (_label, body) => {
      const { service, axiosMock, wikiMock } = setup();
      axiosMock.get.mockImplementation(async (url) => {
        if (url === MAPPING_URL) return { data: body };
        throw new Error(`unexpected URL ${url}`);
      });

      const err = await service.getItemMapping().catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toMatch(/item-mapping response shape/i);
      // Cold classification: the guard carries status 502 so the shared
      // classifier answers upstream-unavailable instead of 500.
      expect(err.status).toBe(502);
      // The unreadable answer ends the refresh: no bulk download follows it.
      expect(axiosMock.get).toHaveBeenCalledTimes(1);
      expect(wikiMock.fetchRawPage).not.toHaveBeenCalled();
    }
  );

  test('an unreadable mapping negative-caches like a failed fetch', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url === MAPPING_URL) return { data: '<html>502</html>' };
      throw new Error(`unexpected URL ${url}`);
    });

    await expect(service.getItemMapping()).rejects.toThrow(/item-mapping response shape/i);
    const callsAfterFailure = axiosMock.get.mock.calls.length;
    await expect(service.getItemMapping()).rejects.toThrow('Item data unavailable');
    expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure);
  });

  // Issue #603: the negative cache is a WINDOW, not a permanent state. With a
  // fake clock: an unreadable mapping throws inside CATALOG_FAILURE_TTL (the
  // behaviour the test above pins), and a call after the TTL lapses re-fetches
  // and succeeds, clearing the failure stamp. Without this pin the window
  // could silently grow to a permanent negative cache and no test would notice.
  test('the negative cache expires: past CATALOG_FAILURE_TTL the next call re-fetches and succeeds', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      axiosMock.get.mockImplementation(async (url) => {
        if (url === MAPPING_URL) return { data: '<html>502</html>' };
        throw new Error(`unexpected URL ${url}`);
      });
      await expect(service.getItemMapping()).rejects.toThrow(/item-mapping response shape/i);
      expect(service.getCatalogueState()).toEqual({ fetchedAt: null, failed: true });

      // Inside the window the failure stamp answers alone: no new upstream
      // call, the same 502-class throw.
      clock += 1000;
      const callsAfterFailure = axiosMock.get.mock.calls.length;
      const inside = await service.getItemMapping().catch((e) => e);
      expect(inside.message).toContain('Item data unavailable');
      expect(inside.status).toBe(502);
      expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure);

      // Past the TTL the window lapses: the next call re-fetches and succeeds.
      clock += 5 * 60 * 1000; // CATALOG_FAILURE_TTL
      axiosMock.get.mockImplementation(async (url) => {
        if (url === MAPPING_URL) return { data: MAPPING };
        throw new Error(`unexpected URL ${url}`);
      });
      const items = await service.getItemMapping();
      expect(items).toHaveLength(MAPPING.length);
      expect(items.find((item) => item.id === 4151).price).toBe(1523456);
      expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure + 1);
      // The failure stamp cleared: a fresh success's time, failed false.
      expect(service.getCatalogueState()).toEqual({ fetchedAt: clock, failed: false });
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('serves the stale catalogue when a refresh parses to zero items', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      await service.getItemMapping();

      clock += 60 * 60 * 1000 + 1; // expire the catalogue TTL
      axiosMock.get.mockImplementation(async (url) => {
        if (url === MAPPING_URL) return { data: { data: MAPPING } }; // envelope, parses to []
        throw new Error(`unexpected URL ${url}`);
      });
      const stale = await service.getItemMapping();
      expect(stale).toHaveLength(MAPPING.length);

      const callsAfterFailure = axiosMock.get.mock.calls.length;
      const again = await service.getItemMapping(); // inside the failure TTL
      expect(again).toHaveLength(MAPPING.length);
      expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterFailure);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// Issue #491 (re-entry of #364): an unreadable 200 body from a bulk module is
// an integrity problem, not an outage. fetchNumericModule used to catch it
// and return {}, so fetchCatalog merged a price-stripped catalogue and cached
// it as a successful refresh for the full TTL. The typed UnreadableGuideResponse
// now propagates into getItemMapping's serve-stale + negative-cache path, the
// same treatment the mapping path gives an unreadable body; transport failures
// keep the degrade-to-{} behaviour.
describe('unreadable bulk-module bodies (issue #491)', () => {
  function unreadableError() {
    return Object.assign(new Error('Unexpected parse response shape (wiki parse): {}'), {
      name: 'UnreadableGuideResponse',
      status: 502
    });
  }

  test('a cold refresh rejects with the typed unreadable error instead of caching a price-stripped catalogue', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { service, wikiMock } = setup();
      wikiMock.fetchRawPage.mockRejectedValue(unreadableError());

      await expect(service.getItemMapping()).rejects.toMatchObject({
        name: 'UnreadableGuideResponse',
        status: 502
      });
      // The typed rejection never takes the transport-failure log line.
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('a warm catalogue serves stale prices through an unreadable refresh and negative-caches', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { service, wikiMock } = setup();
      await service.getItemMapping();
      const fetchedAt = clock;

      clock += 60 * 60 * 1000 + 1; // expire the catalogue TTL
      wikiMock.fetchRawPage.mockRejectedValue(unreadableError());
      const stale = await service.getItemMapping();
      // The stale catalogue keeps its real prices and its honest age...
      expect(stale.find((item) => item.id === 4151).price).toBe(1523456);
      expect(service.getCatalogueState()).toEqual({ fetchedAt, failed: true });

      // ...and the five-minute negative cache means no new upstream work
      // inside the TTL. The failed refresh itself stopped at the price
      // module (2 warm calls + 1 rejected one; no volume download follows).
      const callsAfterFailure = wikiMock.fetchRawPage.mock.calls.length;
      expect(callsAfterFailure).toBe(3);
      const again = await service.getItemMapping();
      expect(again).toBe(stale);
      expect(wikiMock.fetchRawPage).toHaveBeenCalledTimes(callsAfterFailure);
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test('the unreadable error surfaces when nothing is cached', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { service, wikiMock } = setup();
      wikiMock.fetchRawPage.mockRejectedValue(unreadableError());
      await expect(service.getItemMapping()).rejects.toThrow(/response shape/i);
      expect(service.getCatalogueState()).toEqual({ fetchedAt: null, failed: true });
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('getCatalogueState', () => {
  test('is unfetched before the first refresh, and reading it makes no request', () => {
    const { service, axiosMock, wikiMock } = setup();
    expect(service.getCatalogueState()).toEqual({ fetchedAt: null, failed: false });
    expect(axiosMock.get).not.toHaveBeenCalled();
    expect(wikiMock.fetchRawPage).not.toHaveBeenCalled();
  });

  test('is the time of the last successful refresh', async () => {
    const clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = setup();
      await service.getItemMapping();
      expect(service.getCatalogueState()).toEqual({ fetchedAt: clock, failed: false });
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('says failed while a refresh has failed since the last success, and not after the next success', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      await service.getItemMapping();
      const fetchedAt = clock;

      clock += 60 * 60 * 1000 + 1; // expire the catalogue TTL
      axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
      await service.getItemMapping(); // the stale catalogue is served
      // The stale catalogue keeps being served: the age stays the last
      // success's, and the failure is on record.
      expect(service.getCatalogueState()).toEqual({ fetchedAt, failed: true });

      clock += 5 * 60 * 1000; // past the failure TTL
      await service.getItemMapping(); // succeeds
      expect(service.getCatalogueState()).toEqual({ fetchedAt: clock, failed: false });
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('says failed, with no fetch time, when the very first refresh fails', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
    await expect(service.getItemMapping()).rejects.toThrow('upstream down');
    expect(service.getCatalogueState()).toEqual({ fetchedAt: null, failed: true });
  });

  test('never refreshes: an expired catalogue is not fetched by a status read', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock, wikiMock } = setup();
      await service.getItemMapping();
      clock += 7 * 24 * 60 * 60 * 1000; // a week past the TTL
      const reads = [service.getCatalogueState(), service.getCatalogueState()];
      expect(reads).toEqual([
        { fetchedAt: clock - 7 * 24 * 60 * 60 * 1000, failed: false },
        { fetchedAt: clock - 7 * 24 * 60 * 60 * 1000, failed: false }
      ]);
      expect(axiosMock.get).toHaveBeenCalledTimes(1); // only the first refresh
      expect(wikiMock.fetchRawPage).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('getItemIndexCached', () => {
  test('is null before the first fetch, and reading it makes no request', () => {
    const { service, axiosMock, wikiMock } = setup();
    expect(service.getItemIndexCached()).toBeNull();
    expect(axiosMock.get).not.toHaveBeenCalled();
    expect(wikiMock.fetchRawPage).not.toHaveBeenCalled();
  });

  test('is built once with the catalogue and shared by every later read', async () => {
    const { service } = setup();
    const items = await service.getItemMapping();
    const index = service.getItemIndexCached();

    expect(index.byId.get(4151)).toBe(items.find((item) => item.id === 4151));

    await service.getItemMapping();
    expect(service.getItemIndexCached()).toBe(index);
  });

  test('is replaced together with a refreshed catalogue', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = setup();
      await service.getItemMapping();
      const first = service.getItemIndexCached();

      clock += 60 * 60 * 1000 + 1; // expire the catalogue TTL
      await service.getItemMapping();
      const second = service.getItemIndexCached();

      expect(second).not.toBe(first);
      expect(second.byId.size).toBe(first.byId.size);
      expect(second.byId.get(4151)).not.toBe(first.byId.get(4151));
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('is kept when a failed refresh serves the stale catalogue', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      await service.getItemMapping();
      const index = service.getItemIndexCached();

      clock += 60 * 60 * 1000 + 1; // expire the catalogue TTL
      axiosMock.get.mockRejectedValueOnce(new Error('upstream down'));
      await service.getItemMapping();

      expect(service.getItemIndexCached()).toBe(index);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('getLatestEntries', () => {
  const INDEX_IDS = [
    'GE Common Trade Index',
    'GE Food Index',
    'GE Herb Index',
    'GE Log Index',
    'GE Metal Index',
    'GE Rune Index'
  ];

  test('sends every id in one /latest request and keeps each own timestamp', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url.endsWith('/latest')) {
        return {
          data: {
            'GE Metal Index': {
              id: 'GE Metal Index',
              timestamp: '2026-12-17T03:23:59.000Z',
              price: 298,
              volume: null
            }
          }
        };
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const entries = await service.getLatestEntries(INDEX_IDS);

    expect(axiosMock.get).toHaveBeenCalledTimes(1);
    const [url, options] = axiosMock.get.mock.calls[0];
    expect(url).toBe('https://api.weirdgloop.org/exchange/history/rs/latest');
    expect(options.params.id).toBe(INDEX_IDS.join(','));
    expect(entries['GE Metal Index']).toEqual({
      price: 298,
      volume: null,
      timestamp: '2026-12-17T03:23:59.000Z'
    });
  });

  test('keeps a non-positive price as null: a non-positive price is not a price', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url.endsWith('/latest')) {
        return {
          data: {
            'GE Metal Index': { price: 0, volume: null, timestamp: '2026-12-17T03:23:59.000Z' },
            'GE Rune Index': { price: -5, volume: null, timestamp: '2026-12-17T03:23:59.000Z' },
            'GE Herb Index': { price: 'nonsense', volume: null, timestamp: '2026-12-17T03:23:59.000Z' },
            'GE Food Index': { price: 298, volume: null, timestamp: '2026-12-17T03:23:59.000Z' }
          }
        };
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const entries = await service.getLatestEntries(INDEX_IDS);

    // Same rule as fetchLatestPrices (#1129): the exchange answers a 0 price
    // for an entry it has no usable quote for, and the market-index strip
    // would serve that 0 as a live quote. A non-positive price is null, so
    // buildIndex's null path (and the front-end em dash) answers instead.
    expect(entries['GE Metal Index'].price).toBeNull();
    expect(entries['GE Rune Index'].price).toBeNull();
    expect(entries['GE Herb Index'].price).toBeNull(); // non-finite is not a price either
    expect(entries['GE Food Index'].price).toBe(298); // a real quote is kept
  });

  test('writes nothing to the item latest cache', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url, options) => {
      if (url === MAPPING_URL) return { data: MAPPING };
      if (url.endsWith('/latest')) {
        const ids = String(options.params.id).split(',');
        if (ids.includes('4151')) return { data: { 4151: { price: 1600000, volume: 42 } } };
        return {
          data: {
            'GE Metal Index': { price: 298, volume: null, timestamp: '2026-12-17T03:23:59.000Z' }
          }
        };
      }
      throw new Error(`unexpected URL ${url}`);
    });

    await service.getLatestPrices([4151]);
    await service.getLatestEntries(['GE Metal Index']);
    const callsAfterEntries = axiosMock.get.mock.calls.length;

    // The index id is not in latestCache, so the item path asks upstream again.
    await service.getLatestPrices(['GE Metal Index']);
    expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterEntries + 1);
  });
});

// Issue #594: a latest-priced portfolio figure wore the guide-price
// catalogue's age because the /latest path discarded the feed's own
// timestamps. Each /latest entry carries the ISO instant its price was
// recorded at; getLatestTimestamps exposes them beside getLatestPrices so a
// latest-priced view can label its own age.
describe('getLatestTimestamps', () => {
  test('exposes the /latest payload’s own per-entry timestamps beside the prices', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url.endsWith('/latest')) {
        return {
          data: {
            4151: { id: '4151', timestamp: '2026-12-19T12:00:00.000Z', price: 73121, volume: 569 },
            453: { id: '453', timestamp: '2026-12-19T11:43:33.000Z', price: 226, volume: 3585617 }
          }
        };
      }
      throw new Error(`unexpected URL ${url}`);
    });

    await service.getLatestPrices([4151, 453]);
    expect(service.getLatestTimestamps([4151, 453])).toEqual({
      4151: '2026-12-19T12:00:00.000Z',
      453: '2026-12-19T11:43:33.000Z'
    });
  });

  test('answers null for an entry without a timestamp, and omits ids the feed did not answer', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url.endsWith('/latest')) {
        return {
          data: {
            4151: { id: '4151', price: 73121, volume: 569 } // no timestamp field
          }
        };
      }
      throw new Error(`unexpected URL ${url}`);
    });

    await service.getLatestPrices([4151, 453]);
    const timestamps = service.getLatestTimestamps([4151, 453]);
    expect(timestamps[4151]).toBeNull();
    expect(timestamps).not.toHaveProperty('453');
  });

  test('serves from the warm cache with no request of its own, on the prices’ freshness window', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      axiosMock.get.mockImplementation(async (url) => {
        if (url.endsWith('/latest')) {
          return { data: { 4151: { id: '4151', timestamp: '2026-12-19T12:00:00.000Z', price: 73121, volume: 569 } } };
        }
        throw new Error(`unexpected URL ${url}`);
      });

      await service.getLatestPrices([4151]);
      const callsAfterPrices = axiosMock.get.mock.calls.length;
      expect(service.getLatestTimestamps([4151])).toEqual({ 4151: '2026-12-19T12:00:00.000Z' });
      expect(axiosMock.get).toHaveBeenCalledTimes(callsAfterPrices); // a warm read, never upstream

      clock += 5 * 60 * 1000 + 1; // past the /latest TTL
      // The stale entry no more serves a timestamp than it serves a price.
      expect(service.getLatestTimestamps([4151])).toEqual({});
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// Issue #1243: the catalogue merge swept latestCache with no age check, so an
// entry the per-id reads had long stopped serving (LATEST_TTL is 5 minutes)
// still displaced the bulk module's guide price at every hourly refresh — a
// days-old live quote standing in as 'guide price (daily)' for as long as the
// entry sat in the cache. A merged quote must be one the timestamp path would
// still answer a feed instant for.
describe('stale /latest entries in the catalogue merge (issue #1243)', () => {
  function latestAnswering() {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url === MAPPING_URL) return { data: MAPPING };
      if (url.endsWith('/latest')) {
        return { data: { 4151: { price: 1600000, volume: 42 } } };
      }
      throw new Error(`unexpected URL ${url}`);
    });
    return { service, axiosMock };
  }

  test('a fresh /latest quote overlays the guide price; one past the TTL does not', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = latestAnswering();

      // t=0: the /latest fetch fills the cache, and a refresh in the same
      // instant merges the live quote over the module price.
      await service.getLatestPrices([4151]);
      let items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).price).toBe(1600000);
      expect(items.find((item) => item.id === 4151).volume).toBe(42);

      // Past LATEST_TTL the per-id reads stop serving the entry —
      // getLatestTimestamps answers nothing for it...
      clock += 5 * 60 * 1000 + 1;
      expect(service.getLatestTimestamps([4151])).toEqual({});

      // ...so the hourly refresh must not serve it either: the guide price
      // from Module:GEPricesByIDs stands, and the volume falls back through
      // the history cache to the volume module.
      clock += 60 * 60 * 1000;
      items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).price).toBe(1523456);
      expect(items.find((item) => item.id === 4151).volume).toBe(1234);
    } finally {
      nowSpy.mockRestore();
    }
  });

  // Both edges of the window, each against an expired catalogue so the
  // refresh really happens: a moment inside it the live quote still overlays
  // the guide price; at the edge exactly the merge stops, on the same
  // instant getLatestTimestamps stops answering the entry.
  test('a moment inside the window the refresh still merges the live quote', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = latestAnswering();

      // Warm the catalogue without any /latest entry: the merge answers the
      // module's guide price, and the catalogue TTL runs from now.
      let items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).price).toBe(1523456);

      // Just under an hour later the /latest fetch fills the cache...
      clock += 60 * 60 * 1000 - 1;
      await service.getLatestPrices([4151]);

      // ...and a refresh a moment before the /latest TTL expires — the
      // catalogue TTL long past — still overlays the guide price.
      clock += 5 * 60 * 1000 - 1;
      expect(service.getLatestTimestamps([4151])).toEqual({ 4151: null });
      items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).price).toBe(1600000);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('at the window edge exactly the merge stops, with the timestamp path', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = latestAnswering();

      // Warm the catalogue, then fetch the /latest entry just under an hour
      // later — without refreshing the catalogue, so its TTL expires while
      // the entry reaches the window's edge.
      await service.getItemMapping();
      clock += 60 * 60 * 1000 - 1;
      await service.getLatestPrices([4151]);
      expect(service.getLatestTimestamps([4151])).toEqual({ 4151: null });

      // At the edge exactly — entry age LATEST_TTL — the per-id reads stop
      // serving the entry, and a refresh in the same instant must not serve
      // it either: the guide price stands.
      clock += 5 * 60 * 1000;
      expect(service.getLatestTimestamps([4151])).toEqual({});
      const items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).price).toBe(1523456);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// Issue #1275: the /last90d volume overlay swept historyVolumeCache with no
// age check, the same way #1243's /latest overlays once did. The map holds
// bare numbers written once by getLast90d — no timestamp, no bound, no
// eviction — so an item charted once put its /last90d last point into
// item.volume at every hourly refresh, indefinitely, and the last successful
// fetch before an upstream outage lingered the same way. Worse than passive
// staleness: the aged figure shadows the fresh one, because mergeItemData
// ranks the history volume ahead of Module:GEVolumes, which every refresh
// refetches. A merged history volume must be one getLast90d's own
// HISTORY_TTL window would still serve.
describe('stale /last90d volume entries in the catalogue merge (issue #1275)', () => {
  const LAST90D_POINTS = {
    4151: [
      [1765000000000, 1520000, 700],
      [1765086400000, 1523456, 777]
    ],
    1038: [
      [1765000000000, 10, 400],
      [1765086400000, 11, 555]
    ]
  };

  function last90dAnswering() {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url === MAPPING_URL) return { data: MAPPING };
      if (url.endsWith('/last90d')) return { data: LAST90D_POINTS };
      throw new Error(`unexpected URL ${url}`);
    });
    return { service, axiosMock };
  }

  test('a fresh /last90d volume overlays the bulk module; one past the TTL does not', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = last90dAnswering();

      // t=0: the player charts the whip — the /last90d fetch fills the
      // volume cache — and a refresh in the same instant overlays the
      // module's hourly-fresh figure with the series' last point.
      await service.getLast90d(4151);
      let items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).volume).toBe(777);

      // Past HISTORY_TTL the /last90d series is older than getLast90d's own
      // cache would serve, so the hourly refresh must not serve that aged
      // point either: Module:GEVolumes, refetched fresh with every refresh,
      // stands. (The bug: the aged 777 shadowed the module's 1234 at every
      // refresh, indefinitely.)
      clock += 30 * 60 * 1000 + 1;
      clock += 60 * 60 * 1000; // expire the catalogue TTL so a refresh really happens
      items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).volume).toBe(1234);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('an expired history volume falls through to the module, and to null when the module does not know the item', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = last90dAnswering();

      // Both items charted at t=0: the partyhat has no Module:GEVolumes row,
      // so the history point is its only volume source.
      await service.getLast90d(4151);
      await service.getLast90d(1038);
      let items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).volume).toBe(777);
      expect(items.find((item) => item.id === 1038).volume).toBe(555);

      // Once expired, the whip falls to the module's fresh figure and the
      // partyhat to null — the aged points never linger as the item's volume.
      clock += 30 * 60 * 1000 + 1;
      clock += 60 * 60 * 1000;
      items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).volume).toBe(1234);
      expect(items.find((item) => item.id === 1038).volume).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  // Both edges of the window, each against an expired catalogue so the
  // refresh really happens: a moment inside it the history volume still
  // overlays the module's figure; at the edge exactly the merge stops, on
  // the same instant getLast90d's own cache stops serving the series.
  test('a moment inside the window the refresh still merges the history volume', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = last90dAnswering();

      // Warm the catalogue without any charted item: the merge answers the
      // module's figure, and the catalogue TTL runs from now.
      let items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).volume).toBe(1234);

      // Just under an hour later the /last90d fetch fills the volume cache...
      clock += 60 * 60 * 1000 - 1;
      await service.getLast90d(4151);

      // ...and a refresh a moment before the history TTL expires — the
      // catalogue TTL long past — still overlays the module's figure.
      clock += 30 * 60 * 1000 - 1;
      items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).volume).toBe(777);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('at the window edge exactly the merge stops', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service } = last90dAnswering();

      // Warm the catalogue, then chart the whip just under an hour later —
      // without refreshing the catalogue, so its TTL expires while the
      // history entry reaches the window's edge.
      await service.getItemMapping();
      clock += 60 * 60 * 1000 - 1;
      await service.getLast90d(4151);

      // At the edge exactly — entry age HISTORY_TTL — getLast90d's own cache
      // would refetch the series, and a refresh in the same instant must not
      // serve the aged point either: the module's figure stands.
      clock += 30 * 60 * 1000;
      const items = await service.getItemMapping();
      expect(items.find((item) => item.id === 4151).volume).toBe(1234);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// The per-item /latest path had neither of the two holds every other upstream
// path in this client keeps. An id the exchange does not answer was never
// written to latestCache, so every read that named it paid a fresh request —
// the bug #1238 closed for the market indexes ("one /latest probe per
// interval instead of one per read"), still open here. And a failed request
// recorded nothing at all, so the catch in getLatestPrices swallowed it and
// the very next read tried again: a retry with no back-off, while
// getItemMapping (CATALOG_FAILURE_TTL) and livePrices (FAILURE_TTL_MS) hold
// off for five minutes after the same outage. The routes that price a list —
// Saved, Frequent, Watchlist, Collections, the item page, the calculators —
// all read through this one door, so during an outage every page view was a
// fresh attempt (through politeGet's four-retry loop) against a wiki that
// had just refused the last one.
describe('getLatestPrices holds what it asked for (the #1238 rule on the per-item path)', () => {
  const latestCalls = (axiosMock) =>
    axiosMock.get.mock.calls.filter(([url]) => url.endsWith('/latest')).length;

  test('an id the exchange does not answer costs one /latest request per interval, not one per read', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      axiosMock.get.mockImplementation(async (url) => {
        if (url === MAPPING_URL) return { data: MAPPING };
        if (url.endsWith('/latest')) return { data: {} }; // the exchange knows neither id
        throw new Error(`unexpected URL ${url}`);
      });

      // Five reads of two ids nobody has a quote for: one request, not five.
      const reads = [];
      for (let read = 0; read < 5; read += 1) {
        reads.push(await service.getLatestPrices([4151, 995]));
      }
      expect(latestCalls(axiosMock)).toBe(1);
      // The honest answer for an unanswered id is unknown — the same null a
      // 0-priced entry stores (#1129) — never a price, and never absent one
      // read and present the next.
      for (const latest of reads) {
        expect(latest[4151]).toBeNull();
        expect(latest[995]).toBeNull();
      }

      // Inside the freshness window the held answer stands: no request.
      clock += 5 * 60 * 1000 - 1;
      await service.getLatestPrices([4151, 995]);
      expect(latestCalls(axiosMock)).toBe(1);

      // Past it the ids are asked again — once, and held again after that.
      clock += 1;
      await service.getLatestPrices([4151, 995]);
      await service.getLatestPrices([4151, 995]);
      expect(latestCalls(axiosMock)).toBe(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('a partial answer holds the ids it left out, and the next read asks for none of them', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url === MAPPING_URL) return { data: MAPPING };
      if (url.endsWith('/latest')) return { data: { 4151: { price: 1600000, volume: 42 } } };
      throw new Error(`unexpected URL ${url}`);
    });

    const first = await service.getLatestPrices([4151, 995]);
    const second = await service.getLatestPrices([4151, 995]);
    expect(latestCalls(axiosMock)).toBe(1);
    expect(first[4151]).toBe(1600000);
    expect(first[995]).toBeNull();
    expect(second[4151]).toBe(1600000);
    expect(second[995]).toBeNull();
  });

  test('after a failed /latest request the next reads make none until the hold-off has passed', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { service, axiosMock } = setup();
      let failing = true;
      axiosMock.get.mockImplementation(async (url) => {
        if (url === MAPPING_URL) return { data: MAPPING };
        if (url.endsWith('/latest')) {
          // A 503, not a 429: politeGet throws a non-429 straight away, while
          // a 429 would sleep through its own four-retry back-off (2+4+8+16 s
          // per read on master) and the test would time out rather than count.
          if (failing) throw Object.assign(new Error('Request failed with status code 503'), { response: { status: 503 } });
          return { data: { 4151: { price: 1600000, volume: 42 } } };
        }
        throw new Error(`unexpected URL ${url}`);
      });

      // An outage: five reads of different pages' ids — Saved, the item page,
      // the watchlist — cost ONE attempt between them, and none of them
      // throws: the catalogue's guide prices price the rows, as they always
      // did when the feed had no quote.
      for (const ids of [[4151], [995], [4151, 995], [1038], [4151]]) {
        const latest = await service.getLatestPrices(ids);
        expect(latest[4151] == null).toBe(true);
      }
      expect(latestCalls(axiosMock)).toBe(1);

      // A moment inside the hold-off: still no request.
      clock += 5 * 60 * 1000 - 1;
      await service.getLatestPrices([4151]);
      expect(latestCalls(axiosMock)).toBe(1);

      // Past it, the upstream is asked again — and an answer that lands
      // clears the hold, so the ordinary freshness window governs from there.
      clock += 1;
      failing = false;
      const recovered = await service.getLatestPrices([4151]);
      expect(recovered[4151]).toBe(1600000);
      expect(latestCalls(axiosMock)).toBe(2);
      await service.getLatestPrices([4151]); // inside the window: no request
      expect(latestCalls(axiosMock)).toBe(2);
      // 995 never got an answer — the outage saw to that — so its first read
      // since is the one probe the window allows, and the read after it is
      // held: the hold-off is not a cache of ids the feed never spoke for.
      const other = await service.getLatestPrices([995]);
      expect(other[995]).toBeNull();
      await service.getLatestPrices([995]);
      expect(latestCalls(axiosMock)).toBe(3);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('the held-out answer never reaches the catalogue merge or the timestamps', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementation(async (url) => {
      if (url === MAPPING_URL) return { data: MAPPING };
      if (url.endsWith('/latest')) return { data: {} };
      throw new Error(`unexpected URL ${url}`);
    });

    await service.getLatestPrices([4151]);
    // No timestamp is invented for an id the feed never spoke for — it is
    // omitted, as it always was — ...
    expect(service.getLatestTimestamps([4151])).not.toHaveProperty('4151');
    // ...and the module's guide price still prices the item.
    const items = await service.getItemMapping();
    expect(items.find((item) => item.id === 4151).price).toBe(1523456);
    expect(items.find((item) => item.id === 4151).volume).toBe(1234);
  });
});
