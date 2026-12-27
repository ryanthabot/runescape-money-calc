// Regression tests for issue #842: an out-of-range upstream timestamp must
// not throw RangeError and fail the whole snapshot refresh.
jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});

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

const iso = (unixSeconds) => new Date(unixSeconds * 1000).toISOString();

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

// Regression tests for issue #1164: the exchange answers a 0 price for a side
// it has no usable quote for (#1129, kept as null on the catalogue path since
// #1140). The reported-trades feeds must hold the same rule — a non-positive
// price is not a price, so the side parses as the documented null "never seen
// this side", never as a live quote of 0 gp.
describe('livePrices non-positive prices (#1164)', () => {
  test('a /latest side with a 0 price parses as never seen, the bogus time with it', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementationOnce(async () => ({
      data: {
        data: {
          // The defect shape: a 0 instant-buy beside a valid trade time, with
          // a real sell side that must survive.
          '1': { high: 0, highTime: 1797545709, low: 50, lowTime: 1797546159 },
          // 0 with the epoch time: still no quote, not a 0 trade at 1970.
          '2': { high: 0, highTime: 0, low: null, lowTime: null },
          // Negative: not a price either.
          '3': { high: -5, highTime: 1797545709, low: null, lowTime: null }
        }
      }
    }));

    const snapshot = await service.getLatest();
    expect(snapshot.items['1']).toEqual({
      buy: null,
      buyTime: null,
      sell: 50,
      sellTime: iso(1797546159)
    });
    expect(snapshot.items['2']).toEqual({ buy: null, buyTime: null, sell: null, sellTime: null });
    expect(snapshot.items['3']).toEqual({ buy: null, buyTime: null, sell: null, sellTime: null });
  });

  test('a /5m entry with a non-positive average price parses as no trades on that side, volumes untouched', async () => {
    const { service, axiosMock } = setup();
    axiosMock.get.mockImplementationOnce(async () => ({
      data: {
        data: {
          // 0 buy average beside a real sell average; the 0 volume stays 0
          // (no trades is a volume fact, not a price).
          '1': { avgHighPrice: 0, highPriceVolume: 0, avgLowPrice: 722, lowPriceVolume: 173 },
          // Negative average: not a price on that side either.
          '2': { avgHighPrice: 677, highPriceVolume: 10, avgLowPrice: -1, lowPriceVolume: 5 }
        },
        timestamp: 1797546000
      }
    }));

    const snapshot = await service.getAverages('5m');
    expect(snapshot.items['1']).toEqual({ buy: null, sell: 722, buyVolume: 0, sellVolume: 173 });
    expect(snapshot.items['2']).toEqual({ buy: 677, sell: null, buyVolume: 10, sellVolume: 5 });
  });
});
