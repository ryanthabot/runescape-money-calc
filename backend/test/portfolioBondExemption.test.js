// Issue #1001: the bond exemption in the trade replay must key on the same
// resolved identity as the break-even - the catalogue's current name for a
// resolved api_item_id, the stored trade name only the fallback. Before the
// fix positions.applyTrade taxed each sale by its own stored row name, so a
// bond logged under a stale or hand-typed name paid the 2% Grand Exchange tax
// in realized P/L and in the replayed net worth while the same holding's
// break-even (portfolioSnapshot.js) was exempt: three figures about one
// holding disagreed about whether it is a bond.

const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run, getDatabase } = require('../src/models/database');

// A bond as the catalogue knows it, priced so the snapshot serves a break-even.
const BOND = {
  id: 13131,
  name: 'Bond',
  examine: 'Good for one month of membership.',
  members: false,
  icon: null,
  highalch: null,
  lowalch: null,
  limit: null,
  value: 1_000_000,
  price: 1_000_000,
  volume: null
};

function seedTrade({ name, id, direction, quantity, priceEach, tradedAt }) {
  run(
    `INSERT INTO trades (api_item_id, item_name, direction, quantity, price_each, traded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [String(id), name, direction, quantity, priceEach, tradedAt]
  );
}

function seedPrice(itemId, day, price) {
  getDatabase()
    .prepare('INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)')
    .run(Number(itemId), day, price, 1000);
}

beforeEach(() => {
  jest.clearAllMocks();
  weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS, BOND]);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  run('DELETE FROM trades', []);
});

describe('bond exemption in the trade replay (#1001)', () => {
  it('realized P/L exempts a bond whose id resolves in the catalogue, though the trade rows carry a stale name', async () => {
    // 2 bought, 1 sold: the sale's proceeds are 1,200,000, its basis 1,000,000.
    // A bond pays no tax, so realized is 200,000; taxed it is 200,000 - 24,000.
    seedTrade({ name: 'Grand Exchange voucher', id: 13131, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: 'Grand Exchange voucher', id: 13131, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '13131');
    expect(pos.item_name).toBe('Bond');
    expect(pos.break_even_price).toBe(1_000_000); // the break-even already exempts it
    expect(pos.realized_pnl).toBe(200_000); // the realized P/L must agree
  });

  it('the net-worth replay exempts it too, day by day', async () => {
    seedTrade({ name: 'Grand Exchange voucher', id: 13131, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: 'Grand Exchange voucher', id: 13131, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });
    seedPrice(13131, '2026-01-01', 1_000_000);
    seedPrice(13131, '2026-01-02', 1_000_000);

    const res = await request(app)
      .get('/api/portfolio/networth')
      .query({ from: '2026-01-01', to: '2026-01-02' })
      .expect(200);
    const saleDay = res.body.series.find((p) => p.day === '2026-01-02');
    expect(saleDay.realized).toBe(200_000);
  });

  it('still taxes a non-bond whose stored trade name says Bond', async () => {
    // 453 is Coal in the fixture catalogue: a taxed item above 50 gp.
    seedTrade({ name: 'Bond', id: 453, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: 'Bond', id: 453, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '453');
    expect(pos.item_name).toBe('Coal');
    expect(pos.realized_pnl).toBe(200_000 - 24_000);
  });
});

// (#1197) The cold-catalogue degrade (#1165: the snapshot answers 200 with an
// empty mapping) leaves each row's stored trade name the only identity a bond
// exemption can resolve through - the replay's per-sale fallback and the
// break-even's. These pin what the stored-name-only fallback decides, so the
// degrade can never quietly change it.
describe('bond exemption under a cold catalogue (empty mapping)', () => {
  const coldOutage = () =>
    Object.assign(new Error('Item data unavailable (upstream failed recently)'), { status: 502 });

  beforeEach(() => {
    weirdgloop.getItemMapping.mockRejectedValue(coldOutage());
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(null);
  });

  it('a bond logged under a stale name keeps its exemption: the stored name drives the fallback', async () => {
    // The catalogue is gone, so the id resolves to nothing; the row's own
    // name is all the app knows, and it still says Bond - hand-typed
    // spellings included, exactly as the warm exemption keys names.
    seedTrade({ name: 'BOND', id: 13131, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: 'BOND', id: 13131, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '13131');
    expect(pos.item_name).toBe('BOND'); // no catalogue to rename it with
    expect(pos.realized_pnl).toBe(200_000); // exempt through the stored name
  });

  it('a non-bond whose stored name says Bond is exempt on the stored name alone', async () => {
    // The warm catalogue taxes this holding by Coal's catalogue name; cold,
    // the stored name is the only identity, and it says Bond. Pinned as the
    // stored-name-only fallback decides it: exempt.
    seedTrade({ name: 'Bond', id: 453, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: 'Bond', id: 453, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '453');
    expect(pos.item_name).toBe('Bond');
    expect(pos.realized_pnl).toBe(200_000);
  });

  it('a bare-id row (its stored name is the id) labels as the id and gains no exemption', async () => {
    // The offer-reader ingest stores the bare id as item_name when the
    // catalogue was cold at capture time (routes/trades.js): a digits-only
    // name is no name - no exemption, and no wiki link from the digits.
    seedTrade({ name: '13131', id: 13131, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: '13131', id: 13131, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '13131');
    expect(pos.item_name).toBe('13131');
    expect(pos.wiki_url).toBeNull();
    expect(pos.realized_pnl).toBe(200_000 - 24_000); // taxed: no name says Bond
  });
});
