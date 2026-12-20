// Issue #603 (re-entry of #584): a bulk-module parse body whose parse object
// has NO wikitext key must not read as an empty page. Before the fetchRawPage
// guard it resolved '', parseJsonDocument('') parsed to null, the numeric
// module degraded to {}, and fetchCatalog merged and cached a price-stripped
// catalogue as a successful refresh for the full hour. The typed
// UnreadableGuideResponse must reach getItemMapping's failure path instead:
// the warm catalogue keeps serving its real prices and the refresh is stamped
// failed, never a silent price-stripped success.
//
// Only axios is mocked: the real wiki client's fetchRawPage guard and the real
// weirdgloop catalogue path run, so the pin covers the whole chain. No live
// network (the offline guard holds); the throwaway data dir follows setup.js.
jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});

const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const MAPPING = require('./fixtures/rs-mapping.json');
const PRICES = require('./fixtures/ge-prices-by-ids.json');
const VOLUMES = require('./fixtures/ge-volumes.json');

const MAPPING_URL = 'https://prices.runescape.wiki/api/v2/rs/mapping';
const WIKI_API_URL = 'https://runescape.wiki/api.php';
const PRICE_MODULE = 'Module:GEPricesByIDs/data.json';
const VOLUME_MODULE = 'Module:GEVolumes/data.json';

function setup() {
  jest.clearAllMocks();
  let service;
  let axiosMock;
  jest.isolateModules(() => {
    axiosMock = require('axios').default;
    service = require('../src/services/weirdgloop');
  });
  axiosMock.get.mockImplementation(async (url, config) => {
    if (url === MAPPING_URL) return { data: MAPPING };
    if (url === WIKI_API_URL && config.params.action === 'parse') {
      const page = config.params.page;
      if (page === PRICE_MODULE) return { data: { parse: { wikitext: JSON.stringify(PRICES) } } };
      if (page === VOLUME_MODULE) return { data: { parse: { wikitext: JSON.stringify(VOLUMES) } } };
    }
    throw new Error(`unexpected URL ${url}`);
  });
  return { service, axiosMock };
}

describe('a bulk-module parse body with no wikitext key (issue #603)', () => {
  test('cannot cache a price-stripped catalogue: the rejection reaches the stale-with-real-prices path', async () => {
    let clock = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { service, axiosMock } = setup();

      // Warm the catalogue: a readable mapping and readable bulk modules.
      const first = await service.getItemMapping();
      const fetchedAt = clock;
      const whip = first.find((item) => item.id === 4151);
      expect(whip.price).toBe(1523456);
      expect(whip.volume).toBe(1234);

      // Expire the catalogue TTL; the price module now answers a 200 whose
      // parse object carries no wikitext key at all.
      clock += 60 * 60 * 1000 + 1;
      axiosMock.get.mockImplementation(async (url, config) => {
        if (url === MAPPING_URL) return { data: MAPPING };
        if (url === WIKI_API_URL && config.params.action === 'parse') {
          const page = config.params.page;
          if (page === PRICE_MODULE) return { data: { parse: {} } };
          if (page === VOLUME_MODULE) {
            return { data: { parse: { wikitext: JSON.stringify(VOLUMES) } } };
          }
        }
        throw new Error(`unexpected URL ${url}`);
      });

      const stale = await service.getItemMapping();
      // The old catalogue object is served on, with its real prices — not a
      // fresh merge whose price module degraded to {}.
      expect(stale).toBe(first);
      expect(stale.find((item) => item.id === 4151).price).toBe(1523456);
      expect(stale.find((item) => item.id === 4151).volume).toBe(1234);
      // The refresh is stamped failed at the last success's age — the empty
      // module never read as a successful refresh.
      expect(service.getCatalogueState()).toEqual({ fetchedAt, failed: true });
    } finally {
      nowSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
