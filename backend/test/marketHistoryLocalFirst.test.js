const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// Issue #562: both routes that serve the app's OWN stored market history —
// GET /api/market/archive/:itemId and GET /api/market/history/:itemId —
// demanded the live catalogue first (await getItemMapping()) and 404'd any id
// the wiki mapping lacks, before reading a single stored row. On a fresh boot
// with upstream trouble that call throws, so the shared handler answered
// 502/500 for fully local data, and an id absent from the mapping but present
// in the store was 404'd away. Local-first says the opposite: the stores are
// the app's own, so their rows answer; the display name resolves from the
// warm catalogue when it happens to be available and stays null when it is
// not; the 404 keeps only today's healthy-catalogue shape (an id nobody holds
// and the warm catalogue does not know).
const MAPPING_IDS = weirdgloop.FIXTURE_ITEMS.map((item) => item.id);

// An upstream outage as getItemMapping itself reports it on a fresh boot:
// nothing cached, the fetch failed, the 502-class error propagates.
function upstreamOutage() {
  weirdgloop.getItemMapping.mockRejectedValue(
    Object.assign(new Error('Item data unavailable (upstream failed recently)'), { status: 502 })
  );
  // The cached accessor answers null — a fresh boot has never fetched.
  weirdgloop.getItemMappingCached.mockReturnValue(null);
}

function seedArchive(itemId, rows) {
  const stmt = getDatabase().prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  for (const row of rows) {
    stmt.run(itemId, row.capturedAt, row.buy, row.buyTime, row.sell, row.sellTime);
  }
}

function dayOffset(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

function seedHistory(itemId, prices, volume = 10) {
  const stmt = getDatabase().prepare(
    'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)'
  );
  prices.forEach((price, i) => {
    stmt.run(itemId, dayOffset(prices.length - 1 - i), price, volume);
  });
}

const WHIP_ROWS = [
  {
    capturedAt: '2026-12-20T11:00:00.000Z',
    buy: 69841,
    buyTime: '2026-12-20T10:59:01.000Z',
    sell: 75000,
    sellTime: '2026-12-20T10:58:33.000Z'
  },
  {
    capturedAt: '2026-12-20T12:00:00.000Z',
    buy: 70000,
    buyTime: '2026-12-20T11:45:10.000Z',
    sell: 75000,
    sellTime: '2026-12-20T10:58:33.000Z'
  }
];

beforeEach(() => {
  weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
  weirdgloop.getItemMappingCached.mockReturnValue(null);
  weirdgloop.getItemMapping.mockClear();
  getDatabase().prepare('DELETE FROM live_price_archive').run();
  getDatabase().prepare('DELETE FROM price_history').run();
});

describe('GET /api/market/archive/:itemId serves stored rows without the catalogue', () => {
  test('an upstream outage still serves the stored series, name left null', async () => {
    seedArchive(4151, WHIP_ROWS);
    upstreamOutage();

    const res = await request(app).get('/api/market/archive/4151');
    expect(res.status).toBe(200);
    expect(res.body.itemId).toBe(4151);
    expect(res.body.name).toBeNull();
    expect(res.body.count).toBe(2);
    expect(res.body.points.map((p) => p.buy)).toEqual([69841, 70000]);
    // The route must not demand the catalogue to answer local data.
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  test('an id absent from the mapping but present in the store serves its rows', async () => {
    expect(MAPPING_IDS).not.toContain(9001);
    seedArchive(9001, WHIP_ROWS);
    // The catalogue is warm and healthy — and still must not 404 the id away.

    const res = await request(app).get('/api/market/archive/9001');
    expect(res.status).toBe(200);
    expect(res.body.itemId).toBe(9001);
    expect(res.body.name).toBeNull();
    expect(res.body.count).toBe(2);
    expect(res.body.points.map((p) => p.buy)).toEqual([69841, 70000]);
  });

  test('an id nobody holds and the warm catalogue does not know still answers 404', async () => {
    weirdgloop.getItemMappingCached.mockReturnValue(weirdgloop.FIXTURE_ITEMS);

    const res = await request(app).get('/api/market/archive/999999');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Item not found');
  });

  test('a warm catalogue names the item on the stored rows (today\'s response kept)', async () => {
    seedArchive(4151, WHIP_ROWS);
    weirdgloop.getItemMappingCached.mockReturnValue(weirdgloop.FIXTURE_ITEMS);

    const res = await request(app).get('/api/market/archive/4151');
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Abyssal whip');
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });
});

describe('GET /api/market/history/:itemId serves stored rows without the catalogue', () => {
  test('an upstream outage still serves the stored daily series, name left null', async () => {
    seedHistory(4151, [100, 200], 25);
    upstreamOutage();

    const res = await request(app).get('/api/market/history/4151');
    expect(res.status).toBe(200);
    expect(res.body.itemId).toBe(4151);
    expect(res.body.name).toBeNull();
    expect(res.body.days).toBe(2);
    expect(res.body.points).toEqual([
      { day: dayOffset(1), price: 100, volume: 25 },
      { day: dayOffset(0), price: 200, volume: 25 }
    ]);
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  test('an upstream outage serves the ranged days answer too', async () => {
    seedHistory(4151, [100, 200], 25);
    upstreamOutage();

    const res = await request(app).get('/api/market/history/4151?days=30');
    expect(res.status).toBe(200);
    expect(res.body.name).toBeNull();
    expect(res.body.points.map((p) => p.price)).toEqual([100, 200]);
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  test('an id absent from the mapping but present in the store serves its rows', async () => {
    expect(MAPPING_IDS).not.toContain(9002);
    seedHistory(9002, [100, 200], 25);
    // Warm, healthy catalogue — and still must not 404 the id away.

    const res = await request(app).get('/api/market/history/9002');
    expect(res.status).toBe(200);
    expect(res.body.itemId).toBe(9002);
    expect(res.body.name).toBeNull();
    expect(res.body.days).toBe(2);
  });

  test('an id nobody holds and the warm catalogue does not know still answers 404', async () => {
    weirdgloop.getItemMappingCached.mockReturnValue(weirdgloop.FIXTURE_ITEMS);

    const res = await request(app).get('/api/market/history/999999');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Item not found');
  });

  test('a warm catalogue names the item on the stored rows (today\'s response kept)', async () => {
    seedHistory(4151, [100, 200], 25);
    weirdgloop.getItemMappingCached.mockReturnValue(weirdgloop.FIXTURE_ITEMS);

    const res = await request(app).get('/api/market/history/4151');
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Abyssal whip');
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });
});
