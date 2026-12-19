const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/livePrices', () => ({
  peekSnapshot: jest.fn(),
  getLatest: jest.fn(),
  getAverages: jest.fn()
}));
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const livePrices = require('../src/services/livePrices');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');
const marketArchive = require('../src/services/marketArchive');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NOW = new Date('2026-12-19T12:34:56.000Z');
const NOW_HOUR = '2026-12-19T12:00:00.000Z';

function seedArchive(itemId, hour, price, volume = 0) {
  getDatabase()
    .prepare('INSERT OR REPLACE INTO live_price_archive (item_id, hour, price, volume) VALUES (?, ?, ?, ?)')
    .run(itemId, hour, price, volume);
}

function archiveRows(itemId) {
  return getDatabase()
    .prepare('SELECT hour, price, volume FROM live_price_archive WHERE item_id = ? ORDER BY hour ASC')
    .all(itemId);
}

function snapshotOf(items) {
  return { fetchedAt: NOW.toISOString(), blockTime: NOW_HOUR, items };
}

function metaValue(key) {
  const row = getDatabase().prepare('SELECT value FROM market_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

beforeEach(() => {
  jest.clearAllMocks();
  getDatabase().prepare('DELETE FROM live_price_archive').run();
  getDatabase().prepare('DELETE FROM market_meta WHERE key = ?').run(marketArchive.META_KEY);
  weirdgloop.getItemMappingCached.mockReturnValue(null);
});

describe('captureLiveArchive', () => {
  it('captures from the in-memory snapshot without any upstream call', () => {
    livePrices.peekSnapshot.mockReturnValue(snapshotOf({ '100': { buy: 150, buyVolume: 10 } }));

    const result = marketArchive.captureLiveArchive(getDatabase(), NOW);

    expect(livePrices.peekSnapshot).toHaveBeenCalledWith('1h');
    expect(livePrices.getLatest).not.toHaveBeenCalled();
    expect(livePrices.getAverages).not.toHaveBeenCalled();
    expect(result.written).toBe(1);
    expect(archiveRows(100)).toEqual([{ hour: NOW_HOUR, price: 150, volume: 10 }]);
    expect(metaValue(marketArchive.META_KEY)).toBe(NOW.toISOString());
  });

  it('writes nothing for identical consecutive ticks', () => {
    livePrices.peekSnapshot.mockReturnValue(snapshotOf({ '100': { buy: 150, buyVolume: 10 } }));

    marketArchive.captureLiveArchive(getDatabase(), new Date('2026-12-19T10:10:00.000Z'));
    const second = marketArchive.captureLiveArchive(
      getDatabase(),
      new Date('2026-12-19T11:10:00.000Z')
    );

    expect(second.written).toBe(0);
    expect(archiveRows(100)).toEqual([
      { hour: '2026-12-19T10:00:00.000Z', price: 150, volume: 10 }
    ]);
  });

  it('writes exactly one row when the price changes, and skips volume-only changes', () => {
    livePrices.peekSnapshot.mockReturnValue(snapshotOf({ '100': { buy: 150, buyVolume: 10 } }));
    marketArchive.captureLiveArchive(getDatabase(), new Date('2026-12-19T10:10:00.000Z'));

    livePrices.peekSnapshot.mockReturnValue(snapshotOf({ '100': { buy: 151, buyVolume: 12 } }));
    const changed = marketArchive.captureLiveArchive(
      getDatabase(),
      new Date('2026-12-19T11:10:00.000Z')
    );
    expect(changed.written).toBe(1);

    // Same price, different volume: the price is what is archived.
    livePrices.peekSnapshot.mockReturnValue(snapshotOf({ '100': { buy: 151, buyVolume: 999 } }));
    const volumeOnly = marketArchive.captureLiveArchive(
      getDatabase(),
      new Date('2026-12-19T12:10:00.000Z')
    );
    expect(volumeOnly.written).toBe(0);

    expect(archiveRows(100)).toEqual([
      { hour: '2026-12-19T10:00:00.000Z', price: 150, volume: 10 },
      { hour: '2026-12-19T11:00:00.000Z', price: 151, volume: 12 }
    ]);
  });

  it('skips items with no buy price instead of inventing one', () => {
    livePrices.peekSnapshot.mockReturnValue(
      snapshotOf({
        '100': { buy: null, buyVolume: 0 },
        '101': { buy: 50, buyVolume: 3 }
      })
    );

    marketArchive.captureLiveArchive(getDatabase(), NOW);

    expect(archiveRows(100)).toHaveLength(0);
    expect(archiveRows(101)).toHaveLength(1);
  });

  it('does nothing without a snapshot, but still prunes', () => {
    livePrices.peekSnapshot.mockReturnValue(null);
    seedArchive(100, new Date(NOW.getTime() - 401 * DAY_MS).toISOString(), 5);

    const result = marketArchive.captureLiveArchive(getDatabase(), NOW);

    expect(result).toEqual({ written: 0, pruned: 1, capturedAt: null });
    expect(archiveRows(100)).toHaveLength(0);
    expect(metaValue(marketArchive.META_KEY)).toBeNull();
  });

  it('prunes rows older than the 400-day window and keeps the rest', () => {
    livePrices.peekSnapshot.mockReturnValue(snapshotOf({ '100': { buy: 150, buyVolume: 10 } }));
    const justInside = new Date(NOW.getTime() - 400 * DAY_MS + HOUR_MS).toISOString();
    const justOutside = new Date(NOW.getTime() - 400 * DAY_MS - HOUR_MS).toISOString();
    seedArchive(100, justInside, 10);
    seedArchive(100, justOutside, 20);
    seedArchive(100, new Date(NOW.getTime() - DAY_MS).toISOString(), 30);

    const result = marketArchive.captureLiveArchive(getDatabase(), NOW);

    expect(marketArchive.RETENTION_DAYS).toBeGreaterThanOrEqual(400);
    expect(result.pruned).toBe(1);
    expect(archiveRows(100).map((r) => r.price)).toEqual([10, 30, 150]);
    expect(archiveRows(100).some((r) => r.hour === justOutside)).toBe(false);
    expect(archiveRows(100).some((r) => r.hour === justInside)).toBe(true);
  });

  it('a prune failure never stops the capture', () => {
    const real = getDatabase();
    const failingPrune = {
      prepare(sql) {
        if (sql.startsWith('DELETE FROM live_price_archive')) throw new Error('prune down');
        return real.prepare(sql);
      },
      transaction: (fn) => real.transaction(fn)
    };
    livePrices.peekSnapshot.mockReturnValue(snapshotOf({ '100': { buy: 150, buyVolume: 10 } }));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = marketArchive.captureLiveArchive(failingPrune, NOW);

      expect(result.written).toBe(1);
      expect(result.pruned).toBe(0);
      expect(archiveRows(100)).toEqual([{ hour: NOW_HOUR, price: 150, volume: 10 }]);
      expect(metaValue(marketArchive.META_KEY)).toBe(NOW.toISOString());
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('GET /api/market/archive/:itemId', () => {
  const HOURS = [
    '2026-12-17T10:00:00.000Z',
    '2026-12-17T12:00:00.000Z',
    '2026-12-18T09:00:00.000Z'
  ];

  beforeEach(() => {
    weirdgloop.getItemMappingCached.mockReturnValue([
      { id: 4151, name: 'Abyssal whip' },
      { id: 1513, name: 'Magic logs' }
    ]);
    seedArchive(4151, HOURS[0], 100, 5);
    seedArchive(4151, HOURS[1], 120, 7);
    seedArchive(4151, HOURS[2], 90, 2);
  });

  it('serves the stored series ascending with kind and age on every point', async () => {
    const res = await request(app).get('/api/market/archive/4151');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      itemId: 4151,
      name: 'Abyssal whip',
      kind: 'live-computed archive',
      count: 3
    });
    expect(res.body.points.map((p) => p.hour)).toEqual(HOURS);
    for (const point of res.body.points) {
      expect(point.kind).toBe('live-computed archive');
      expect(Number.isInteger(point.age_seconds)).toBe(true);
      expect(point.age_seconds).toBeGreaterThanOrEqual(0);
    }
    expect(res.body.points[1]).toMatchObject({ price: 120, volume: 7 });
  });

  it('filters by from/to, with a date-only to covering the whole day', async () => {
    const res = await request(app).get('/api/market/archive/4151?from=2026-12-17&to=2026-12-17');

    expect(res.status).toBe(200);
    expect(res.body.points.map((p) => p.hour)).toEqual(HOURS.slice(0, 2));

    const exact = await request(app).get(
      '/api/market/archive/4151?from=2026-12-17T11:00:00.000Z&to=2026-12-18T09:00:00.000Z'
    );
    expect(exact.body.points.map((p) => p.hour)).toEqual(HOURS.slice(1));
  });

  it('answers 422 for a malformed or reversed range', async () => {
    for (const query of [
      'from=not-a-date',
      'to=2026-13-99',
      'from=2026-12-18&to=2026-12-17',
      'from=2026-12-17&from=2026-12-18'
    ]) {
      const res = await request(app).get(`/api/market/archive/4151?${query}`);
      expect(res.status).toBe(422);
      expect(res.body.error).toBeDefined();
      expect(typeof res.body.error.message).toBe('string');
    }
  });

  it('answers 404 for an unknown or invalid item', async () => {
    for (const id of ['999', 'abc', '0', '-1']) {
      const res = await request(app).get(`/api/market/archive/${id}`);
      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Item not found');
    }
  });

  it('does no upstream work: it only reads the cached catalogue and local rows', async () => {
    const before = getDatabase().prepare('SELECT COUNT(*) AS n FROM live_price_archive').get().n;
    const res = await request(app).get('/api/market/archive/4151');
    expect(res.status).toBe(200);

    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    expect(weirdgloop.getItemMappingCached).toHaveBeenCalled();
    expect(livePrices.getLatest).not.toHaveBeenCalled();
    expect(livePrices.getAverages).not.toHaveBeenCalled();
    expect(livePrices.peekSnapshot).not.toHaveBeenCalled();
    expect(getDatabase().prepare('SELECT COUNT(*) AS n FROM live_price_archive').get().n).toBe(before);
    expect(metaValue(marketArchive.META_KEY)).toBeNull();
  });
});
