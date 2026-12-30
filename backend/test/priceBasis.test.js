// The price basis (services/priceBasis.js, issue #1513): the pure seam every
// money figure is priced through. The live quotes here are the recorded feed
// fixture's (fixtures/rs-live-latest.json, mirrored by livePricesMock.js):
// Magic logs (1513) trade on both sides, the whip (4151) on both, 2227 has
// never been instant-bought and 1875 never instant-sold. `now` is pinned to
// the fixture's own evening so its trades are fresh, as the route's clock
// would see them; nothing here reaches the network.
const { LATEST_ITEMS } = require('./livePricesMock');
const priceBasis = require('../src/services/priceBasis');
const livePrices = require('../src/services/livePrices');

const { KIND, BASIS, FRESH_WINDOW_MS, priceFor, createPriceBasis, ageSeconds } = priceBasis;

// 2026-12-17T22:28:00Z: the logs bought 3 min and sold 1 min ago, the whip
// bought 13 min and sold 5 min ago (all inside the 15-minute window).
const NOW = Date.parse('2026-12-17T22:28:00.000Z');
const GUIDE_TIME = '2026-12-17T20:00:00.000Z';
const LATEST = { fetchedAt: '2026-12-17T22:27:00.000Z', items: LATEST_ITEMS };

const basis = (overrides = {}) => createPriceBasis({ latest: LATEST, guideTime: GUIDE_TIME, now: NOW, ...overrides });

describe('priceBasis: inputs at instant-buy, outputs at instant-sell', () => {
  it('prices an input at the instant-buy price with its trade time and age', () => {
    const priced = basis().price({ side: 'buy', id: 1513, guide: 800 });
    expect(priced).toEqual({
      price: 736,
      price_kind: 'instant-buy',
      price_time: '2026-12-17T22:24:50.000Z',
      price_age_seconds: 190,
      guide_price: 800
    });
  });

  it('prices an output at the instant-sell price — the honest two-sided profit', () => {
    const priced = basis().price({ side: 'sell', id: 1513, guide: 700 });
    expect(priced).toEqual({
      price: 721,
      price_kind: 'instant-sell',
      price_time: '2026-12-17T22:26:50.000Z',
      price_age_seconds: 70,
      guide_price: 700
    });
    // The whip's two sides differ by 5,159 gp: buying it costs 69,841 and
    // selling it pays 75,000, never one figure for both.
    const whip = createPriceBasis({ latest: LATEST, guideTime: GUIDE_TIME, now: NOW });
    expect(whip.price({ side: 'buy', id: 4151 }).price).toBe(69841);
    expect(whip.price({ side: 'sell', id: 4151 }).price).toBe(75000);
  });

  it('the two-sided rule is what the calculation uses, not the guide price', () => {
    // Magic logs: the guide says 800; a method buying and selling one log in
    // the same iteration makes 721 - 736 = -15 on the real market, not
    // 800 - 800 = 0 on the guide price.
    const b = basis();
    const buy = b.price({ side: 'buy', id: 1513, guide: 800 });
    const sell = b.price({ side: 'sell', id: 1513, guide: 800 });
    expect(sell.price - buy.price).toBe(-15);
  });
});

describe('priceBasis: the guide price is the shown fallback, never a silent mix', () => {
  it('falls back to the guide price when the side has never traded (2227 has no instant-buy)', () => {
    const priced = basis().price({ side: 'buy', id: 2227, guide: 150 });
    expect(priced).toEqual({
      price: 150,
      price_kind: 'guide',
      price_time: GUIDE_TIME,
      price_age_seconds: 2 * 3600 + 28 * 60,
      guide_price: 150
    });
  });

  it('falls back to the guide price when the trade is older than the window', () => {
    // 1875's instant-buy is from 2026-12-14: days old, no quote.
    const old = basis().price({ side: 'buy', id: 1875, guide: 40 });
    expect(old.price_kind).toBe('guide');
    expect(old.price).toBe(40);
    // The whip's instant-buy at exactly the window edge (22:15:09 + 15 min)
    // is not fresh: the bound is inclusive of "too old".
    const edge = createPriceBasis({
      latest: LATEST,
      guideTime: GUIDE_TIME,
      now: Date.parse('2026-12-17T22:30:09.000Z')
    });
    expect(edge.price({ side: 'buy', id: 4151, guide: 120001 }).price_kind).toBe('guide');
    // One second inside the window it still prices from the trade.
    const inside = createPriceBasis({
      latest: LATEST,
      guideTime: GUIDE_TIME,
      now: Date.parse('2026-12-17T22:30:08.000Z')
    });
    expect(inside.price({ side: 'buy', id: 4151, guide: 120001 })).toMatchObject({
      price: 69841,
      price_kind: 'instant-buy'
    });
  });

  it('a non-positive live price is no quote (#1129) and falls back to the guide price', () => {
    const zeroFeed = { fetchedAt: LATEST.fetchedAt, items: { '1513': { buy: 0, buyTime: NOW, sell: 721, sellTime: NOW } } };
    const priced = createPriceBasis({ latest: zeroFeed, guideTime: GUIDE_TIME, now: NOW }).price({
      side: 'buy',
      id: 1513,
      guide: 800
    });
    expect(priced).toMatchObject({ price: 800, price_kind: 'guide' });
  });

  it('an unknown price is null with no kind, never 0 — and a guide 0 is the catalogue\'s own figure', () => {
    const unknown = basis().price({ side: 'sell', id: 999999, guide: null });
    expect(unknown).toEqual({
      price: null,
      price_kind: null,
      price_time: null,
      price_age_seconds: null,
      guide_price: null
    });
    const zero = basis().price({ side: 'sell', id: 999999, guide: 0 });
    expect(zero).toMatchObject({ price: 0, price_kind: 'guide', guide_price: 0 });
  });

  it('with no feed every entry is on the guide price', () => {
    const b = createPriceBasis({ latest: null, guideTime: GUIDE_TIME, now: NOW });
    expect(b.price({ side: 'buy', id: 1513, guide: 800 })).toMatchObject({ price: 800, price_kind: 'guide' });
    expect(b.summary()).toMatchObject({ basis: 'guide', fetched_at: null, guide_fetched_at: GUIDE_TIME });
  });
});

describe('priceBasis: a wiki fixed cost overrides every market price', () => {
  it('prices a fixed cost as wiki-stated, with the guide price still shown beside', () => {
    const priced = basis().price({ side: 'buy', id: 1513, guide: 800, fixedCost: 500 });
    expect(priced).toEqual({
      price: 500,
      price_kind: 'fixed-cost',
      price_time: null,
      price_age_seconds: null,
      guide_price: 800
    });
    // A fixed cost of 0 is a known price (a free input), not a missing one.
    expect(basis().price({ side: 'buy', id: 1513, guide: 800, fixedCost: 0 })).toMatchObject({
      price: 0,
      price_kind: 'fixed-cost'
    });
  });
});

describe('priceBasis: the response-level summary counts each kind', () => {
  it('counts every entry it priced and names the basis the figures are on', () => {
    const b = basis();
    // One method: logs bought live and sold live, a never-bought item on the
    // guide price, a fixed shop cost, and an item no source prices.
    b.price({ side: 'buy', id: 1513, guide: 800 });
    b.price({ side: 'sell', id: 1513, guide: 800 });
    b.price({ side: 'buy', id: 2227, guide: 150 });
    b.price({ side: 'buy', id: 4151, guide: 120001, fixedCost: 1000 });
    b.price({ side: 'sell', id: 999999, guide: null });
    expect(b.summary()).toEqual({
      basis: 'realtime',
      assumptions: priceBasis.assumptionsText(),
      fetched_at: LATEST.fetchedAt,
      guide_fetched_at: GUIDE_TIME,
      counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 1, 'fixed-cost': 1, unknown: 1 }
    });
  });

  it('says guide when nothing priced from a trade, even with a feed in hand', () => {
    const b = basis();
    b.price({ side: 'buy', id: 2227, guide: 150 });
    b.price({ side: 'sell', id: 999999, guide: null });
    expect(b.summary()).toMatchObject({
      basis: 'guide',
      counts: { 'instant-buy': 0, 'instant-sell': 0, guide: 1, 'fixed-cost': 0, unknown: 1 }
    });
  });

  it('the assumption sentence states the two-sided rule and the window in one breath', () => {
    const text = priceBasis.assumptionsText();
    expect(text).toBe(
      'Inputs are priced at the instant-buy price (what a buyer paid) and outputs at the ' +
        'instant-sell price (what a seller received); an item with no trade in the last 15 ' +
        'minutes uses its guide price.'
    );
  });

  it('a child basis tallies into its own summary and the parent alike', () => {
    const parent = basis();
    const method = parent.child();
    method.price({ side: 'buy', id: 1513, guide: 800 });
    method.price({ side: 'sell', id: 999999, guide: null });
    expect(method.summary()).toMatchObject({
      counts: { 'instant-buy': 1, 'instant-sell': 0, guide: 0, 'fixed-cost': 0, unknown: 1 }
    });
    parent.price({ side: 'sell', id: 4151, guide: 120001 });
    expect(parent.summary()).toMatchObject({
      counts: { 'instant-buy': 1, 'instant-sell': 1, guide: 0, 'fixed-cost': 0, unknown: 1 }
    });
  });
});

describe('priceBasis: the seam is pure and pinned to the item page\'s window', () => {
  it('takes the clock from its caller: no now, no basis', () => {
    expect(() => createPriceBasis({ latest: LATEST, guideTime: GUIDE_TIME })).toThrow(/now/);
    expect(() => priceFor({ side: 'buy', id: 1513, guide: 1 })).toThrow(/now/);
  });

  it('refuses a side that is neither buy nor sell', () => {
    expect(() => priceFor({ side: 'mid', id: 1513, guide: 1, now: NOW })).toThrow(/side/);
  });

  it('judges a trade by the same window the item page\'s offer hint does', () => {
    expect(FRESH_WINDOW_MS).toBe(livePrices.REFRESH_INTERVAL_MS);
    expect(FRESH_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(KIND).toEqual({
      BUY: 'instant-buy',
      SELL: 'instant-sell',
      GUIDE: 'guide',
      FIXED: 'fixed-cost'
    });
    expect(BASIS).toEqual({ REALTIME: 'realtime', GUIDE: 'guide' });
  });

  it('ages an instant in whole seconds and never guesses one', () => {
    expect(ageSeconds('2026-12-17T22:27:59.400Z', NOW)).toBe(1);
    expect(ageSeconds(null, NOW)).toBeNull();
    expect(ageSeconds('not a time', NOW)).toBeNull();
    // An instant ahead of now (clock skew) is 0, never negative.
    expect(ageSeconds('2026-12-17T23:00:00.000Z', NOW)).toBe(0);
  });
});
