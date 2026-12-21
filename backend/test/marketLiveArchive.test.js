const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// The route is a pure read over the stored archive: the mapping names the item
// (404 for ids it does not know) and the rows come from live_price_archive.
// The capture itself is tested in liveArchive.test.js; here the rows are
// seeded by hand so the response shape is pinned exactly.
const MAPPING = [
  { id: 4151, name: 'Abyssal whip', examine: 'fixture', members: true, icon: null, highalch: 72000, lowalch: 48000, limit: 4, value: 120001, price: 1523456, volume: 1234 },
  { id: 1513, name: 'Magic logs', examine: 'fixture', members: true, icon: null, highalch: 96, lowalch: 64, limit: 12000, value: 160, price: 211, volume: 45000 }
];

function seedArchive(itemId, rows) {
  const stmt = getDatabase().prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  for (const row of rows) {
    stmt.run(itemId, row.capturedAt, row.buy, row.buyTime, row.sell, row.sellTime);
  }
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
  },
  {
    capturedAt: '2026-12-20T13:00:00.000Z',
    buy: 71000,
    buyTime: '2026-12-20T12:30:00.000Z',
    sell: 76000,
    sellTime: '2026-12-20T12:29:00.000Z'
  }
];

beforeAll(() => {
  weirdgloop.getItemMapping.mockResolvedValue(MAPPING);
  // The route reads the display name from the warm catalogue
  // (getItemMappingCached), which in the real service holds the same array
  // getItemMapping serves when healthy. Warm it here for today's
  // healthy-catalogue responses; marketHistoryLocalFirst.test.js pins the
  // cold-catalogue answers.
  weirdgloop.getItemMappingCached.mockReturnValue(MAPPING);
});

beforeEach(() => {
  // The file's throwaway database persists across tests; start each test
  // from an empty archive so seeded rows never leak between tests.
  getDatabase().prepare('DELETE FROM live_price_archive').run();
});

describe('GET /api/market/archive/:itemId', () => {
  test('serves one item’s stored series ascending, kind and ages on every figure', async () => {
    seedArchive(4151, WHIP_ROWS);

    const res = await request(app).get('/api/market/archive/4151');
    expect(res.status).toBe(200);
    expect(res.body.itemId).toBe(4151);
    expect(res.body.name).toBe('Abyssal whip');
    expect(res.body.count).toBe(3);
    expect(res.body.source).toBe(
      'RuneScape Wiki reported-trade feed (/latest), captured locally'
    );
    expect(res.body.points).toEqual([
      {
        capturedAt: '2026-12-20T11:00:00.000Z',
        kind: 'latest',
        buy: 69841,
        buyTime: '2026-12-20T10:59:01.000Z',
        sell: 75000,
        sellTime: '2026-12-20T10:58:33.000Z'
      },
      {
        capturedAt: '2026-12-20T12:00:00.000Z',
        kind: 'latest',
        buy: 70000,
        buyTime: '2026-12-20T11:45:10.000Z',
        sell: 75000,
        sellTime: '2026-12-20T10:58:33.000Z'
      },
      {
        capturedAt: '2026-12-20T13:00:00.000Z',
        kind: 'latest',
        buy: 71000,
        buyTime: '2026-12-20T12:30:00.000Z',
        sell: 76000,
        sellTime: '2026-12-20T12:29:00.000Z'
      }
    ]);
  });

  test('a null side is served as null, never 0', async () => {
    seedArchive(1513, [
      {
        capturedAt: '2026-12-20T11:00:00.000Z',
        buy: null,
        buyTime: null,
        sell: 721,
        sellTime: '2026-12-20T10:58:33.000Z'
      }
    ]);

    const res = await request(app).get('/api/market/archive/1513');
    expect(res.status).toBe(200);
    expect(res.body.points[0]).toMatchObject({ buy: null, buyTime: null, sell: 721 });
  });

  test('limit returns the newest rows, still ascending', async () => {
    seedArchive(4151, WHIP_ROWS);

    const res = await request(app).get('/api/market/archive/4151?limit=2');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.points.map((p) => p.buy)).toEqual([70000, 71000]);
  });

  test('from and to bound the window by captured_at, inclusive on both ends', async () => {
    seedArchive(4151, WHIP_ROWS);

    const res = await request(app).get(
      '/api/market/archive/4151?from=2026-12-20T11:00:00.000Z&to=2026-12-20T12:00:00.000Z'
    );
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.points.map((p) => p.buy)).toEqual([69841, 70000]);
  });

  test('a date-only from/to works, and empty values count as absent', async () => {
    seedArchive(4151, WHIP_ROWS);

    // Date-only `from` includes everything on that UTC date from midnight.
    const fromDay = await request(app).get('/api/market/archive/4151?from=2026-12-20');
    expect(fromDay.status).toBe(200);
    expect(fromDay.body.count).toBe(3);

    // Date-only `to` covers the whole day, so every point captured on it is
    // kept, not just those before its midnight.
    const toDay = await request(app).get('/api/market/archive/4151?to=2026-12-20');
    expect(toDay.status).toBe(200);
    expect(toDay.body.count).toBe(3);

    // The documented ?from=&to= shape (blank values) answers the unbounded
    // default window.
    const blank = await request(app).get('/api/market/archive/4151?from=&to=');
    expect(blank.status).toBe(200);
    expect(blank.body.count).toBe(3);
  });

  test('a junk from or to answers 400, and from after to answers 400', async () => {
    const junkFrom = await request(app).get('/api/market/archive/4151?from=not-a-time');
    expect(junkFrom.status).toBe(400);
    expect(junkFrom.body.error.message).toBe('from must be an ISO 8601 date or timestamp');

    const junkTo = await request(app).get('/api/market/archive/4151?to=yesterday');
    expect(junkTo.status).toBe(400);
    expect(junkTo.body.error.message).toBe('to must be an ISO 8601 date or timestamp');

    const inverted = await request(app).get(
      '/api/market/archive/4151?from=2026-12-20T13:00:00.000Z&to=2026-12-20T11:00:00.000Z'
    );
    expect(inverted.status).toBe(400);
    expect(inverted.body.error.message).toBe('from must not be after to');
  });

  test('a junk limit answers 400', async () => {
    const res = await request(app).get('/api/market/archive/4151?limit=yesterday');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('limit must be a whole number');
  });

  test('a limit past the 2000 cap answers 400', async () => {
    const res = await request(app).get('/api/market/archive/4151?limit=2001');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('limit must be at most 2000');
  });

  test('a limit below 1 answers 400', async () => {
    const res = await request(app).get('/api/market/archive/4151?limit=0');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('limit must be at least 1');
  });

  test('a non-numeric id answers 404', async () => {
    const res = await request(app).get('/api/market/archive/whip');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Item not found');
  });

  test('an id the catalogue does not know answers 404', async () => {
    const res = await request(app).get('/api/market/archive/999999');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Item not found');
  });

  test('a known item with no archived rows answers an empty series, not 404', async () => {
    const res = await request(app).get('/api/market/archive/1513');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ itemId: 1513, name: 'Magic logs', count: 0, points: [] });
  });

  // Issue #648: the 404 was decided from the windowed rows, so an id the
  // archive holds, asked for a from/to window that excludes every stored row,
  // was 404'd whenever the warm catalogue could not name it. The archive, not
  // the window, decides answerability; the catalogue only supplies the name.
  test('a window excluding every stored row still serves the item on a cold catalogue', async () => {
    seedArchive(4151, WHIP_ROWS);
    weirdgloop.getItemMappingCached.mockReturnValueOnce(null);

    const res = await request(app).get(
      '/api/market/archive/4151?from=2026-12-19T00:00:00.000Z&to=2026-12-19T23:59:59.999Z'
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ itemId: 4151, name: null, count: 0, points: [] });
  });

  test('a window excluding every stored row still serves an id the catalogue dropped', async () => {
    // The warm catalogue is healthy, it just no longer knows this id.
    seedArchive(9001, WHIP_ROWS);

    const res = await request(app).get(
      '/api/market/archive/9001?from=2026-12-19T00:00:00.000Z&to=2026-12-19T23:59:59.999Z'
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ itemId: 9001, name: null, count: 0, points: [] });
  });
});
