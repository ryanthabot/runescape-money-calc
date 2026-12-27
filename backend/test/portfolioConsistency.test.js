const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run } = require('../src/models/database');

// GET /api/portfolio (the live snapshot) and GET /api/portfolio/networth (the
// daily series) replay the same stored trades through services/positions.js.
// These are the regressions for where they still disagreed: item-id spelling
// and the name a sale's tax exemption keys on.

async function postTrade(body) {
  return request(app).post('/api/trades').send(body);
}

function seedPrice(itemId, day, price) {
  run('INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)', [
    Number(itemId),
    day,
    price,
    1000
  ]);
}

describe('portfolio snapshot and net worth agree', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
    run('DELETE FROM trades', []);
    run('DELETE FROM price_history', []);
  });

  it('prices a trade recorded with a leading-zero api_item_id in both endpoints', async () => {
    // api_item_id is TEXT; '0453' is Coal (453). The catalogue and
    // price_history know it as 453, so both routes must normalize before
    // looking it up.
    run(
      `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
       VALUES ('Coal', '0453', 'buy', 10, 100, '2026-04-01T00:00:00Z')`,
      []
    );
    seedPrice(453, '2026-04-01', 200);

    const snapshot = await request(app).get('/api/portfolio').expect(200);
    const position = snapshot.body.positions.find((p) => p.api_item_id === '453' || p.api_item_id === '0453');
    expect(position).toBeDefined();
    expect(position.prices_known).toBe(true);
    expect(position.price).toBe(167);

    const networth = await request(app)
      .get('/api/portfolio/networth')
      .query({ from: '2026-04-01', to: '2026-04-01' })
      .expect(200);
    expect(networth.body.series).toHaveLength(1);
    expect(networth.body.series[0].prices_known).toBe(true);
    expect(networth.body.series[0].unrealized).toBe(10 * (200 - 100));
  });

  it('reports identical tax totals when a taxable item is renamed to Bond and back', async () => {
    await postTrade({ item_name: 'Rune sword', api_item_id: 1342, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-05-01T00:00:00Z' });
    await postTrade({ item_name: 'Bond', api_item_id: 1342, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-05-02T00:00:00Z' });
    await postTrade({ item_name: 'Rune sword', api_item_id: 1342, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-05-03T00:00:00Z' });

    const snapshot = await request(app).get('/api/portfolio').expect(200);
    const networth = await request(app)
      .get('/api/portfolio/networth')
      .query({ from: '2026-05-01', to: '2026-05-03' })
      .expect(200);
    const last = networth.body.series[networth.body.series.length - 1];

    // Both sells were on the same item, and id 1342 is Rune sword in the
    // catalogue: both are taxed whichever name the row was stored under. The
    // snapshot and the series must resolve each row the same way (#1001), not
    // apply the newest name to every sale.
    expect(last.realized).toBe(snapshot.body.totals.realized);
  });

  it('replays two spellings of the same day in instant order in both endpoints', async () => {
    // 23:00+02:00 is 21:00Z, an hour before 22:00Z, though its text sorts
    // after it. A lexical replay applies the sale before the buy.
    run(
      `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
       VALUES ('Coal', '453', 'buy', 1, 1000, '2026-03-25T23:00:00+02:00')`,
      []
    );
    run(
      `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
       VALUES ('Coal', '453', 'sell', 1, 2000, '2026-03-25T22:00:00Z')`,
      []
    );

    const snapshot = await request(app).get('/api/portfolio').expect(200);
    const networth = await request(app)
      .get('/api/portfolio/networth')
      .query({ from: '2026-03-25', to: '2026-03-25' })
      .expect(200);
    const last = networth.body.series[networth.body.series.length - 1];

    // Buy at 1000, then sell at 2000 with 40 tax: 2000 - 40 - 1000.
    expect(snapshot.body.totals.realized).toBe(960);
    expect(last.realized).toBe(960);
  });

  it('reports identical tax totals when an exempt item is renamed away from Bond and back', async () => {
    await postTrade({ item_name: 'Bond', api_item_id: 13190, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-06-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 13190, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-06-02T00:00:00Z' });
    await postTrade({ item_name: 'Bond', api_item_id: 13190, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-06-03T00:00:00Z' });

    const snapshot = await request(app).get('/api/portfolio').expect(200);
    const networth = await request(app)
      .get('/api/portfolio/networth')
      .query({ from: '2026-06-01', to: '2026-06-03' })
      .expect(200);
    const last = networth.body.series[networth.body.series.length - 1];

    // 13190 resolves to nothing in the catalogue, so each sale keeps its own
    // stored name: the first was Coal (taxed), the second Bond (exempt).
    expect(last.realized).toBe(snapshot.body.totals.realized);
  });
});
