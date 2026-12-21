const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const livePricesMock = require('./livePricesMock');
const weirdgloopMock = require('./weirdgloopMock');

// Fixed clock so every age is exact: 22:30 on the feed's own day.
const NOW = Date.parse('2026-12-17T22:30:00.000Z');
const LATEST_FETCHED_AT = '2026-12-17T22:29:30.000Z';
const FIVE_FETCHED_AT = '2026-12-17T22:29:30.000Z';
const HOUR_FETCHED_AT = '2026-12-17T22:29:40.000Z';
const FIVE_BLOCK = '2026-12-17T22:25:00.000Z';
const HOUR_BLOCK = '2026-12-17T21:00:00.000Z';
const BUY_TIME = '2026-12-17T22:25:00.000Z';
const SELL_TIME = '2026-12-17T22:26:00.000Z';

function stubFeed({
  latest = {},
  five = {},
  hour = {},
  latestAt = LATEST_FETCHED_AT,
  fiveAt = FIVE_FETCHED_AT,
  hourAt = HOUR_FETCHED_AT
} = {}) {
  livePricesMock.getLatest.mockResolvedValue({ fetchedAt: latestAt, items: latest });
  livePricesMock.getAverages.mockImplementation(async (step) =>
    step === '5m'
      ? { fetchedAt: fiveAt, blockTime: FIVE_BLOCK, items: five }
      : { fetchedAt: hourAt, blockTime: HOUR_BLOCK, items: hour }
  );
}

function getHint(itemId) {
  return request(app).get('/api/market/offer_hint').query({ itemId });
}

let nowSpy;

beforeEach(() => {
  jest.clearAllMocks();
  livePricesMock.getLatest.mockReset();
  livePricesMock.getAverages.mockReset();
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  nowSpy.mockRestore();
});

describe('GET /api/market/offer_hint', () => {
  it('suggests both sides from a fresh, consistent feed with kind and age', async () => {
    stubFeed({
      latest: { '4151': { buy: 100, buyTime: BUY_TIME, sell: 200, sellTime: SELL_TIME } },
      five: { '4151': { buy: 110, sell: 190, buyVolume: 5, sellVolume: 6 } },
      hour: { '4151': { buy: 120, sell: 180, buyVolume: 50, sellVolume: 60 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.item).toEqual({ id: 4151, name: 'Abyssal whip' });
    expect(res.body.source).toBe('reported-trades');
    expect(res.body.fetchedAt).toBe(LATEST_FETCHED_AT);
    expect(res.body.stale).toBe(false);

    expect(res.body.buy.suggestion).toEqual({
      value: 100,
      kind: 'reported-trades',
      basis: 'instant',
      time: BUY_TIME,
      age_seconds: 300
    });
    expect(res.body.buy.instant).toEqual({
      value: 100,
      kind: 'reported-trade',
      time: BUY_TIME,
      age_seconds: 300
    });
    expect(res.body.buy.avg5m).toEqual({
      value: 110,
      kind: '5m-average',
      time: FIVE_BLOCK,
      age_seconds: 300
    });
    expect(res.body.buy.avg1h).toEqual({
      value: 120,
      kind: '1h-average',
      time: HOUR_BLOCK,
      age_seconds: 5400
    });
    expect(res.body.buy.reason).toBeNull();

    expect(res.body.sell.suggestion).toEqual({
      value: 200,
      kind: 'reported-trades',
      basis: 'instant',
      time: SELL_TIME,
      age_seconds: 240
    });
    expect(res.body.sell.reason).toBeNull();
  });

  it("marks the hint stale when /latest is past its one-minute interval", async () => {
    stubFeed({
      latest: { '4151': { buy: 100, buyTime: BUY_TIME, sell: 200, sellTime: SELL_TIME } },
      five: { '4151': { buy: 110, sell: 190, buyVolume: 5, sellVolume: 6 } },
      latestAt: '2026-12-17T22:28:00.000Z' // two minutes before NOW
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.stale).toBe(true);
  });

  it('marks the hint stale when an average is past its five-minute interval, even with a fresh /latest', async () => {
    stubFeed({
      latest: { '4151': { buy: 100, buyTime: BUY_TIME, sell: 200, sellTime: SELL_TIME } },
      five: { '4151': { buy: 110, sell: 190, buyVolume: 5, sellVolume: 6 } },
      fiveAt: '2026-12-17T22:24:59.000Z' // 5 minutes 1 second before NOW
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.stale).toBe(true);
  });

  it('clamps a buy down to the 5m average and a sell up to it', async () => {
    stubFeed({
      latest: { '4151': { buy: 120, buyTime: BUY_TIME, sell: 180, sellTime: SELL_TIME } },
      five: { '4151': { buy: 110, sell: 190, buyVolume: 5, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.buy.suggestion).toEqual({
      value: 110,
      kind: 'reported-trades',
      basis: '5m-average',
      time: FIVE_BLOCK,
      age_seconds: 300
    });
    expect(res.body.sell.suggestion).toEqual({
      value: 190,
      kind: 'reported-trades',
      basis: '5m-average',
      time: FIVE_BLOCK,
      age_seconds: 300
    });
  });

  it('answers one stale side null with its reason and keeps the fresh side', async () => {
    stubFeed({
      latest: {
        '4151': { buy: 100, buyTime: '2026-12-17T22:10:00.000Z', sell: 200, sellTime: SELL_TIME }
      },
      five: { '4151': { buy: 110, sell: 190, buyVolume: 5, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.buy.suggestion).toBeNull();
    expect(res.body.buy.reason).toBe('instant buy trade is stale');
    expect(res.body.buy.instant).toEqual({
      value: 100,
      kind: 'reported-trade',
      time: '2026-12-17T22:10:00.000Z',
      age_seconds: 1200
    });
    expect(res.body.sell.suggestion.value).toBe(200);
    expect(res.body.sell.reason).toBeNull();
  });

  it('answers a missing instant side null with its reason', async () => {
    stubFeed({
      latest: { '4151': { buy: null, buyTime: null, sell: 200, sellTime: SELL_TIME } },
      five: { '4151': { buy: 110, sell: 190, buyVolume: 5, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.buy).toEqual({
      suggestion: null,
      reason: 'no instant buy trade',
      instant: null,
      avg5m: { value: 110, kind: '5m-average', time: FIVE_BLOCK, age_seconds: 300 },
      avg1h: null
    });
    expect(res.body.sell.suggestion.value).toBe(200);
  });

  it('answers a side without a 5m average null with its reason', async () => {
    stubFeed({
      latest: { '4151': { buy: 100, buyTime: BUY_TIME, sell: 200, sellTime: SELL_TIME } },
      five: { '4151': { buy: null, sell: 190, buyVolume: 0, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.buy.suggestion).toBeNull();
    expect(res.body.buy.reason).toBe('no 5-minute buy average');
    expect(res.body.buy.avg5m).toBeNull();
    // The sell is still answered from its own instant quote and 5m average.
    expect(res.body.sell.suggestion.value).toBe(200);
  });

  it('keeps the price when the instant quote equals the 5m average', async () => {
    stubFeed({
      latest: { '4151': { buy: 100, buyTime: BUY_TIME, sell: 200, sellTime: SELL_TIME } },
      five: { '4151': { buy: 100, sell: 200, buyVolume: 5, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.buy.suggestion.value).toBe(100);
    expect(res.body.buy.suggestion.basis).toBe('instant');
    expect(res.body.sell.suggestion.value).toBe(200);
    expect(res.body.sell.suggestion.basis).toBe('instant');
  });

  it('answers margin and margin after tax from both fresh sides', async () => {
    stubFeed({
      latest: { '4151': { buy: 1000, buyTime: BUY_TIME, sell: 1200, sellTime: SELL_TIME } },
      five: { '4151': { buy: 1100, sell: 1100, buyVolume: 5, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    // The older side is the buy (300s) over the sell (240s).
    expect(res.body.margin).toEqual({
      value: 200,
      profit_kind: 'live-computed',
      time: BUY_TIME,
      age_seconds: 300
    });
    // 2% of 1,200 rounded down is 24.
    expect(res.body.margin_after_tax).toEqual({
      value: 176,
      profit_kind: 'live-computed',
      time: BUY_TIME,
      age_seconds: 300
    });
  });

  it('charges no tax on a suggested sell below 50 gp', async () => {
    stubFeed({
      latest: { '4151': { buy: 10, buyTime: BUY_TIME, sell: 40, sellTime: SELL_TIME } },
      five: { '4151': { buy: 20, sell: 30, buyVolume: 5, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.margin.value).toBe(30);
    expect(res.body.margin_after_tax.value).toBe(30);
  });

  it('answers both margins null when one side is stale, keeping that side reason', async () => {
    stubFeed({
      latest: {
        '4151': { buy: 100, buyTime: '2026-12-17T22:10:00.000Z', sell: 200, sellTime: SELL_TIME }
      },
      five: { '4151': { buy: 110, sell: 190, buyVolume: 5, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.buy.reason).toBe('instant buy trade is stale');
    expect(res.body.margin).toBeNull();
    expect(res.body.margin_after_tax).toBeNull();
  });

  it('answers both margins null when one side is missing', async () => {
    stubFeed({
      latest: { '4151': { buy: null, buyTime: null, sell: 200, sellTime: SELL_TIME } },
      five: { '4151': { buy: 110, sell: 190, buyVolume: 5, sellVolume: 6 } }
    });

    const res = await getHint('4151');
    expect(res.status).toBe(200);
    expect(res.body.buy.reason).toBe('no instant buy trade');
    expect(res.body.margin).toBeNull();
    expect(res.body.margin_after_tax).toBeNull();
  });

  it('answers 404 for an item the catalogue does not know, without touching the live feed', async () => {
    stubFeed();

    const res = await getHint('987654');
    expect(res.status).toBe(404);
    expect(res.body.error).toEqual({ message: 'Item not found', status: 404 });
    expect(livePricesMock.getLatest).not.toHaveBeenCalled();
    expect(livePricesMock.getAverages).not.toHaveBeenCalled();
  });

  it('answers 400 for a missing or malformed itemId', async () => {
    stubFeed();

    const missing = await request(app).get('/api/market/offer_hint');
    expect(missing.status).toBe(400);
    expect(missing.body.error.message).toMatch(/itemId is required/i);

    for (const itemId of ['abc', '0', '-5', '1.5']) {
      const res = await getHint(itemId);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBeTruthy();
    }
    expect(livePricesMock.getLatest).not.toHaveBeenCalled();
  });

  it('makes no upstream call beyond the live price path it reads', async () => {
    stubFeed();

    await getHint('4151').expect(200);

    expect(weirdgloopMock.getItemMapping).toHaveBeenCalledTimes(1);
    expect(livePricesMock.getLatest).toHaveBeenCalledTimes(1);
    expect(livePricesMock.getAverages.mock.calls).toEqual([['5m'], ['1h']]);
    // No daily-price / history client is involved, and no new upstream client exists.
    expect(weirdgloopMock.getLatestPrices).not.toHaveBeenCalled();
    expect(weirdgloopMock.getLast90d).not.toHaveBeenCalled();
  });

  it('charges no GE tax on a Bond suggested sell, but does on a taxable item at the same prices', async () => {
    const bondId = 732001;
    const taxableId = 4151;
    const catalogue = [
      ...weirdgloopMock.FIXTURE_ITEMS,
      { id: bondId, name: 'Bond', examine: 'A bond.', members: true, icon: null, highalch: 0, lowalch: 0, limit: null, value: 1000, price: 1000, volume: 1 }
    ];
    weirdgloopMock.getItemMapping.mockResolvedValueOnce(catalogue);
    weirdgloopMock.getItemIndexCached.mockReturnValueOnce(weirdgloopMock.buildIndex(catalogue));

    const prices = { buy: 1000, buyTime: BUY_TIME, sell: 1200, sellTime: SELL_TIME };
    stubFeed({
      latest: { [bondId]: { ...prices }, [taxableId]: { ...prices } },
      five: {
        [bondId]: { buy: 1100, sell: 1100, buyVolume: 5, sellVolume: 6 },
        [taxableId]: { buy: 1100, sell: 1100, buyVolume: 5, sellVolume: 6 }
      }
    });

    const bondRes = await getHint(String(bondId));
    expect(bondRes.status).toBe(200);
    expect(bondRes.body.item).toEqual({ id: bondId, name: 'Bond' });
    expect(bondRes.body.margin.value).toBe(200);
    // Bonds are exempt: margin after tax equals the raw margin.
    expect(bondRes.body.margin_after_tax.value).toBe(200);

    const taxableRes = await getHint(String(taxableId));
    expect(taxableRes.status).toBe(200);
    expect(taxableRes.body.margin.value).toBe(200);
    // 2% of 1,200 rounded down is 24, so a taxable item keeps the tax.
    expect(taxableRes.body.margin_after_tax.value).toBe(176);
  });
});
