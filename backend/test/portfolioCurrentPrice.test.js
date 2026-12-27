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

  it('reports the latest branch as kind latest, aged by the feed’s own instant', () => {
    const latestAt = new Date(weirdgloop.LATEST_FETCHED_AT).toISOString();
    const view = currentPriceView({ id: 4151, name: 'Abyssal whip', price: 100 }, 250, fetchedAt, latestAt);
    expect(view).toMatchObject({
      value: 250,
      kind: 'latest',
      fetched_at: latestAt
    });
    expect(typeof view.age_seconds).toBe('number');
    expect(view.age_seconds).toBeGreaterThanOrEqual(0);
  });

  it('answers a latest price with no readable instant the unknown age, not the catalogue’s (#1197)', () => {
    const view = currentPriceView({ id: 4151, name: 'Abyssal whip', price: 100 }, 250, fetchedAt, null);
    // The catalogue's instant describes its guide price, never this quote.
    expect(view).toMatchObject({ value: 250, kind: 'latest', fetched_at: null, age_seconds: null });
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

  it('reports the unknown branch as kind unknown when the item or its price is missing', () => {
    const missingItem = currentPriceView(undefined, undefined, fetchedAt);
    expect(missingItem).toMatchObject({
      value: null,
      kind: 'unknown',
      fetched_at: new Date(fetchedAt).toISOString()
    });
    expect(typeof missingItem.age_seconds).toBe('number');

    const unpriced = currentPriceView({ id: 901, name: 'Unpriced relic', price: null, value: null }, undefined, fetchedAt);
    expect(unpriced.value).toBeNull();
    expect(unpriced.kind).toBe('unknown');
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
});
