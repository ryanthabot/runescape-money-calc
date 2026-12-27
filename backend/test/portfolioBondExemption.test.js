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

describe('bond exemption with a cold catalogue (#1197): the stored-name fallback', () => {
  // The #1165 degrade: the mapping read fails, so nothing resolves through
  // the catalogue and each row's own stored name is the exemption identity —
  // for the replay's sale tax and for the served label alike. These pins
  // record what that fallback decides; 2 bought, 1 sold as above: an exempt
  // sale realizes 200,000, a taxed one 200,000 - 24,000.
  const outage = Object.assign(
    new Error('Item data unavailable (upstream failed recently)'),
    { status: 502 }
  );

  beforeEach(() => {
    weirdgloop.getItemMapping.mockRejectedValue(outage);
    weirdgloop.getCatalogueFetchedAt.mockReturnValue(null);
    run('DELETE FROM trades', []);
  });

  it('keeps a bond exempt on its stored name alone, with no catalogue to resolve the id', async () => {
    seedTrade({ name: 'Bond', id: 13131, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: 'Bond', id: 13131, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '13131');
    // The stored name drives the fallback, and it says Bond: exempt.
    expect(pos.item_name).toBe('Bond');
    expect(pos.realized_pnl).toBe(200_000);
  });

  it('taxes a bond stored under a stale name that says nothing about bonds — the flip of the warm case', async () => {
    // The same rows the warm catalogue exempts above: with no catalogue the
    // stale stored name is the only identity, and it is not a bond's.
    seedTrade({ name: 'Grand Exchange voucher', id: 13131, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: 'Grand Exchange voucher', id: 13131, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '13131');
    expect(pos.item_name).toBe('Grand Exchange voucher');
    expect(pos.realized_pnl).toBe(200_000 - 24_000);
  });

  it('exempts a non-bond whose stored trade name says Bond — whatever the stored-name fallback decides', async () => {
    // The flip of the warm case above: 453 is Coal, but no catalogue says so,
    // and the stored name drives the exemption.
    seedTrade({ name: 'Bond', id: 453, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: 'Bond', id: 453, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '453');
    expect(pos.item_name).toBe('Bond');
    expect(pos.realized_pnl).toBe(200_000);
  });

  it('labels a bare-id row as the id (linked nowhere) and gains it no exemption', async () => {
    // The offer-reader ingest stores the bare id as item_name when the
    // catalogue was cold at capture time (routes/trades.js): the id is no
    // page title and no bond name.
    seedTrade({ name: '13131', id: 13131, direction: 'buy', quantity: 2, priceEach: 1_000_000, tradedAt: '2026-01-01T00:00:00Z' });
    seedTrade({ name: '13131', id: 13131, direction: 'sell', quantity: 1, priceEach: 1_200_000, tradedAt: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio').expect(200);
    const pos = res.body.positions.find((p) => p.api_item_id === '13131');
    expect(pos.item_name).toBe('13131');
    expect(pos.wiki_url).toBeNull();
    expect(pos.realized_pnl).toBe(200_000 - 24_000);
  });
});
