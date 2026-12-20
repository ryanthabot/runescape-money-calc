const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

// Issue #261 regression: the market list routes used to build a full
// response view (icon URL, wiki URL, rounding — see buildItemView and the
// alch route's inline view) for EVERY filter-passing item of the ~40k
// catalogue, then sort and return at most `limit` rows. pageUrl is called
// once per built view, so counting its calls per request measures the
// view-building work directly: it must be proportional to the returned
// page, never to the catalogue. The wrapper has to be installed before
// src/index is required (market.js destructures pageUrl at require time),
// so it lives in this hoisted factory.
let mockPageUrlCalls = 0;
jest.mock('../src/services/wiki', () => {
  const actual = jest.requireActual('../src/services/wiki');
  return {
    ...actual,
    pageUrl: (title) => {
      mockPageUrlCalls += 1;
      return actual.pageUrl(title);
    }
  };
});

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

const BULK_COUNT = 40000; // ~40k items: the real catalogue's scale
const RUNE_COUNT = 2; // the alch runes 562/554 ride along in every mapping

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedHistory(itemId, prices, volume = 10) {
  const db = getDatabase();
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  prices.forEach((price, i) => {
    stmt.run(itemId, dayOffset(prices.length - 1 - i), price, volume);
  });
}

// A deterministic stand-in for the live catalogue. Every bulk item has a
// name (so it passes every route's name filter), a highalch (so the alch
// route lists it) and mostly-null stats (so screener/summary sorting rides
// the id tiebreak like the real cold-start bulk does).
function buildBulkItem(i) {
  const value = 10 + ((i * 7919) % 50000);
  return {
    id: 100000 + i,
    name: `Bulk item ${i}`,
    examine: 'fixture',
    members: i % 3 === 0,
    icon: null,
    highalch: Math.max(1, Math.floor(value * 0.6)),
    lowalch: Math.max(1, Math.floor(value * 0.3)),
    limit: 100,
    value,
    price: i % 50 === 0 ? 0 : 5 + ((i * 104729) % 60000),
    volume: i % 7 === 0 ? (i % 1000) * 25 : i % 11
  };
}

// Six catalogue items get stored history so the screener's deviation sorts
// and the summary's potential_deals have non-null stats to work with — the
// other 40k stay cold-start, as the real long tail does.
const SPOTLIGHT_INDEXES = [5, 105, 205, 305, 405, 505];

function buildCatalogue() {
  const items = Array.from({ length: BULK_COUNT }, (_, i) => buildBulkItem(i));
  for (const [k, idx] of SPOTLIGHT_INDEXES.entries()) {
    const item = items[idx];
    item.volume = 5000 + k * 100; // >= the summary's 500-volume deal floor
    item.price = 100 + k * 20;
  }
  // The alch runes ride along in every mapping (see market.test.js).
  items.push(
    { id: 562, name: 'Nature rune', examine: 'fixture', members: false, icon: null, highalch: 216, lowalch: 144, limit: 25000, value: 432, price: 214, volume: 50 },
    { id: 554, name: 'Fire rune', examine: 'fixture', members: false, icon: null, highalch: 2, lowalch: 1, limit: 25000, value: 4, price: 4, volume: 40 }
  );
  return items;
}

beforeAll(() => {
  for (const [k, idx] of SPOTLIGHT_INDEXES.entries()) {
    const latest = 100 + k * 20;
    seedHistory(100000 + idx, [100, 100, latest]);
  }
});

describe('market list routes build response views for the returned page only (#261)', () => {
  it('GET /screener builds one view per returned row, not per catalogue item', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(buildCatalogue());
    mockPageUrlCalls = 0;
    const res = await request(app).get('/api/market/screener');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(BULK_COUNT + RUNE_COUNT); // the whole catalogue was screened...
    expect(res.body.items).toHaveLength(50); // ...but only the default page came back
    expect(mockPageUrlCalls).toBe(res.body.items.length);
  });

  it('GET /screener?limit=200 builds at most the 200 returned views', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(buildCatalogue());
    mockPageUrlCalls = 0;
    const res = await request(app).get('/api/market/screener').query({ limit: 200 });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(200);
    expect(mockPageUrlCalls).toBe(200);
  });

  it('GET /alch builds one view per returned row, not per catalogue item', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(buildCatalogue());
    mockPageUrlCalls = 0;
    const res = await request(app).get('/api/market/alch');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(BULK_COUNT + RUNE_COUNT); // every named alchable screened...
    expect(res.body.items).toHaveLength(50); // ...but only the default page came back
    expect(mockPageUrlCalls).toBe(res.body.items.length);
  });

  it('GET /summary builds one view per returned row, not per catalogue item', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(buildCatalogue());
    mockPageUrlCalls = 0;
    const res = await request(app).get('/api/market/summary');
    expect(res.status).toBe(200);
    expect(res.body.most_active).toHaveLength(5);
    expect(res.body.potential_deals).toHaveLength(5);
    const returnedRows = [
      'most_active',
      'potential_deals',
      'most_traded',
      'movers_guide',
      'movers_live',
      'volume_anomalies'
    ].reduce((sum, key) => sum + res.body[key].length, 0);
    expect(mockPageUrlCalls).toBe(returnedRows); // one identity view per returned row
    expect(returnedRows).toBeLessThan(BULK_COUNT); // ...never one per catalogue item
  });
});
