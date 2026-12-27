// Regression tests for issue #1164 at the consuming surfaces that have no
// non-positive guard of their own: the offer hint (routes/offerHint.js serves
// any Number.isFinite figure) and the live-prices figures route
// (routes/prices.js /live passes the feed's sides through raw). The feed's 0
// must reach them as the documented null "no quote" — parsed by the real
// services/livePrices.js here, with only axios stubbed — never as a 0 gp
// figure. (The other consumers guard themselves: the flip finder excludes
// non-positive quotes (flipFinder.test.js), the screener's wide_spread signal
// needs live.buy > 0 and live.sell > 0 (marketSignals.test.js), and the
// archive stores a null side as null (liveArchive.test.js).)
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

// The live client calls axios.get; the app's other clients build an instance
// with axios.create at load, so the mock answers both with the same spy
// (the marketStatusRoute.test.js pattern).
jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get }));
  return { __esModule: true, default: { get, create }, get, create };
});

const request = require('supertest');
const app = require('../src/index');
const axiosMock = require('axios').default;

// Fixed clock so every age is exact: the trades are minutes old, well inside
// the 15-minute staleness rule the offer hint applies to an instant side.
const NOW = Date.parse('2026-12-17T22:30:00.000Z');
const NOW_S = NOW / 1000;
const BUY_TRADE_S = NOW_S - 60; // the whip's bogus 0 gp instant-buy trade
const SELL_TRADE_S = NOW_S - 120;
const FIVE_BLOCK_S = NOW_S - 60;
const HOUR_BLOCK_S = NOW_S - 300;

const iso = (unixSeconds) => new Date(unixSeconds * 1000).toISOString();

const BASE_URL = 'https://prices.runescape.wiki/api/v2/rs';

// A market the defect shape describes: the whip's instant-buy side is 0
// beside a valid trade time and a real sell side, its 5-minute buy average is
// 0 with a 0 volume; Magic logs' instant-sell side is 0; the whip's 1-hour
// sell average is negative. Every valid side stays valid.
const PAYLOADS = {
  [`${BASE_URL}/latest`]: {
    data: {
      '4151': { high: 0, highTime: BUY_TRADE_S, low: 75000, lowTime: SELL_TRADE_S },
      '1513': { high: 736, highTime: BUY_TRADE_S, low: 0, lowTime: SELL_TRADE_S }
    }
  },
  [`${BASE_URL}/5m`]: {
    data: {
      '4151': { avgHighPrice: 0, highPriceVolume: 0, avgLowPrice: 74000, lowPriceVolume: 10 }
    },
    timestamp: FIVE_BLOCK_S
  },
  [`${BASE_URL}/1h`]: {
    data: {
      '4151': { avgHighPrice: 69000, highPriceVolume: 100, avgLowPrice: -1, lowPriceVolume: 5 }
    },
    timestamp: HOUR_BLOCK_S
  }
};

let nowSpy;

beforeEach(() => {
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  axiosMock.get.mockImplementation(async (url) => {
    if (!PAYLOADS[url]) throw new Error(`unexpected URL ${url}`);
    return { data: PAYLOADS[url] };
  });
});

afterEach(() => {
  nowSpy.mockRestore();
  axiosMock.get.mockReset();
});

describe('a feed that answers 0 (#1164)', () => {
  test('the offer hint answers the 0 side as no instant trade, never a 0 gp suggestion', async () => {
    const res = await request(app).get('/api/market/offer_hint').query({ itemId: 4151 });
    expect(res.status).toBe(200);

    // The buy side: instant 0 and 5m average 0 are no quotes at all — the
    // suggestion is null with its reason, and no 0 gp figure anywhere.
    expect(res.body.buy).toEqual({
      suggestion: null,
      reason: 'no instant buy trade',
      instant: null,
      avg5m: null,
      // The 1-hour buy average is a real figure and stays served.
      avg1h: { value: 69000, kind: '1h-average', time: iso(HOUR_BLOCK_S), age_seconds: 300 }
    });

    // The sell side is a real quote and keeps its suggestion.
    expect(res.body.sell.suggestion).toEqual({
      value: 75000,
      kind: 'reported-trades',
      basis: 'instant',
      time: iso(SELL_TRADE_S),
      age_seconds: 120
    });

    // One side without a suggestion: no margin, never a margin off a 0.
    expect(res.body.margin).toBeNull();
    expect(res.body.margin_after_tax).toBeNull();
    expect(res.body.stale).toBe(false);
  });

  test('the live figures route answers 0 sides as null, keeping valid sides and volumes', async () => {
    const res = await request(app).get('/api/prices/live').query({ ids: '4151,1513' });
    expect(res.status).toBe(200);

    // The whip: the 0 instant-buy side is null with its bogus time gone; the
    // real sell side and the 0-volume "no trades" fact stay exactly as fed.
    expect(res.body.prices['4151']).toEqual({
      buy: null,
      buyTime: null,
      sell: 75000,
      sellTime: iso(SELL_TRADE_S),
      avg5m: {
        buy: null,
        sell: 74000,
        buyVolume: 0,
        sellVolume: 10,
        blockTime: iso(FIVE_BLOCK_S)
      },
      avg1h: {
        buy: 69000,
        sell: null, // the negative average is no quote either
        buyVolume: 100,
        sellVolume: 5,
        blockTime: iso(HOUR_BLOCK_S)
      },
      source: 'reported-trades'
    });

    // Magic logs: a real buy side, a 0 instant-sell side that is no quote.
    expect(res.body.prices['1513']).toEqual({
      buy: 736,
      buyTime: iso(BUY_TRADE_S),
      sell: null,
      sellTime: null,
      avg5m: null,
      avg1h: null,
      source: 'reported-trades'
    });
  });
});
