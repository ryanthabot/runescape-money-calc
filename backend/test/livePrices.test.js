// Regression tests for issue #842: an out-of-range upstream timestamp must
// not throw RangeError and fail the whole snapshot refresh.
jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});

const LATEST_URL = 'https://prices.runescape.wiki/api/v2/rs/latest';
const FIVE_MIN_URL = 'https://prices.runescape.wiki/api/v2/rs/5m';

function setup() {
  jest.clearAllMocks();
  let service;
  let axiosMock;
  jest.isolateModules(() => {
    axiosMock = require('axios').default;
    service = require('../src/services/livePrices');
  });
  return { service, axiosMock };
}

describe('livePrices out-of-range timestamps (#842)', () => {
  test('a /latest entry with an out-of-range side time is dropped, others keep parsing', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementationOnce(async () => ({
      data: {
        data: {
          '1': { high: 100, highTime: 1e20, low: 50, lowTime: 1797546000 }, // dropped
          '2': { high: 200, highTime: 1797545709, low: 150, lowTime: 1797546159 } // kept
        }
      }
    }));
    const snapshot = await service.getLatest();
    expect(snapshot.items['1']).toBeUndefined();
    expect(snapshot.items['2']).toBeDefined();
  });

  test('a /5m payload with an out-of-range top-level timestamp does not reject and yields blockTime null', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementationOnce(async () => ({
      data: {
        data: {
          '2': { avgHighPrice: 677, highPriceVolume: 10000, avgLowPrice: null, lowPriceVolume: 0 }
        },
        timestamp: 1e20
      }
    }));
    const snapshot = await service.getAverages('5m');
    expect(snapshot.blockTime).toBeNull();
    expect(snapshot.items['2']).toBeDefined();
  });

  test('a null/absent time parses exactly as before (never-seen side stays null/null)', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementationOnce(async () => ({
      data: {
        data: {
          '5': { high: null, highTime: null, low: null, lowTime: null }
        }
      }
    }));
    const snapshot = await service.getLatest();
    expect(snapshot.items['5']).toEqual({ buy: null, buyTime: null, sell: null, sellTime: null });
  });

  test('toIso does not throw on an out-of-range value and returns null', () => {
    const { service } = setup();
    expect(() => service.toIso(1e20)).not.toThrow();
    expect(service.toIso(1e20)).toBeNull();
    expect(service.toIso(1797545709)).not.toBeNull();
  });
});
