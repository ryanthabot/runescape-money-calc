const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { buildPortfolioSnapshot, currentPriceView } = require('../src/services/portfolioSnapshot');

// The honest-numbers bar: a holding's current_price carries the kind of the
// price it actually used (a live latest price, the catalogue dump price or
// unknown) with its age meta beside it - never one fixed kind for every branch.
describe('currentPriceView', () => {
  const fetchedAt = weirdgloop.CATALOG_FETCHED_AT;

  beforeEach(() => {
    jest.clearAllMocks();
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  });

  it('reports the latest branch as kind latest, with the feed instant’s age meta', () => {
    const view = currentPriceView(
      { id: 4151, name: 'Abyssal whip', price: 100 },
      250,
      fetchedAt,
      weirdgloop.LATEST_TIMESTAMPS['4151']
    );
    expect(view).toMatchObject({
      value: 250,
      kind: 'latest',
      fetched_at: weirdgloop.LATEST_TIMESTAMPS['4151']
    });
    expect(typeof view.age_seconds).toBe('number');
    expect(view.age_seconds).toBeGreaterThanOrEqual(0);
  });

  it('reports the catalogue dump branch as kind dump, with the kind and age meta', () => {
    const view = currentPriceView({ id: 453, name: 'Coal', price: 167 }, undefined, fetchedAt);
    expect(view).toMatchObject({
      value: 167,
      kind: 'dump',
      fetched_at: new Date(fetchedAt).toISOString()
    });
    expect(typeof view.age_seconds).toBe('number');
  });

  // The unknown branches carry NO_INSTANT_META, not the catalogue's instant:
  // the instant describes the guide prices, never a figure that does not exist
  // (#1244) - the same null/null GET /api/prices serves an unknown.
  it('reports the missing-item unknown branch with no instant, not the catalogue fetched_at', () => {
    const missingItem = currentPriceView(undefined, undefined, fetchedAt);
    expect(missingItem).toEqual({
      value: null,
      kind: 'unknown',
      fetched_at: null,
      age_seconds: null
    });
  });

  it('reports the unpriced-item unknown branch with no instant, not the catalogue fetched_at', () => {
    const unpriced = currentPriceView({ id: 901, name: 'Unpriced relic', price: null, value: null }, undefined, fetchedAt);
    expect(unpriced).toEqual({
      value: null,
      kind: 'unknown',
      fetched_at: null,
      age_seconds: null
    });
  });

  it('keeps the latest price ahead of a catalogue dump price', () => {
    const view = currentPriceView({ id: 4151, price: 100 }, 250, fetchedAt);
    expect(view.value).toBe(250);
    expect(view.kind).toBe('latest');
  });
});

describe('GET /api/portfolio current price kind', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  });

  it('reports a live-priced holding as latest instead of the fixed guide-price kind', async () => {
    await request(app)
      .post('/api/trades')
      .send({ item_name: 'Abyssal whip', api_item_id: 4151, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await request(app)
      .post('/api/trades')
      .send({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-02T00:00:00Z' });

    const snapshot = await buildPortfolioSnapshot();
    const whip = snapshot.positions.find((p) => p.api_item_id === '4151');
    const coal = snapshot.positions.find((p) => p.api_item_id === '453');
    // The whip has a /latest entry, Coal falls back to the dump price.
    expect(whip.current_price.kind).toBe('latest');
    expect(coal.current_price.kind).toBe('dump');
  });

  it('serves a held unpriced position an unknown current_price with no instant, not the catalogue fetched_at', async () => {
    await request(app)
      .post('/api/trades')
      .send({ item_name: 'Unpriced relic', api_item_id: 901, direction: 'buy', quantity: 1, price_each: 100, traded_at: '2026-01-03T00:00:00Z' });

    const snapshot = await buildPortfolioSnapshot();
    const relic = snapshot.positions.find((p) => p.api_item_id === '901');
    // Warm catalogue, no price and no value on the item: the unknown branch's
    // meta is the honest null/null (#1244), never the catalogue's instant.
    expect(relic.current_price).toEqual({
      value: null,
      kind: 'unknown',
      fetched_at: null,
      age_seconds: null
    });
  });
});
