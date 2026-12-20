const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// Seasonal patterns (Vision Goal 9) read side: the calendar ships in the data
// file (works with an empty archive), and api_item_id adds one item's track
// record from the live-price archive. Upstream is mocked; the archive rows are
// seeded by hand so the answer is pinned exactly.

const MAPPING = [
  {
    id: 4151,
    name: 'Abyssal whip',
    examine: 'fixture',
    members: true,
    icon: null,
    highalch: 72000,
    lowalch: 48000,
    limit: 4,
    value: 120001,
    price: 1523456,
    volume: 1234
  }
];

// Halloween 2026 runs, Christmas 2026 is upcoming, everything else is past.
const NOW = Date.parse('2026-10-20T12:00:00Z');

function seedArchive(itemId, rows) {
  const stmt = getDatabase().prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  for (const row of rows) {
    stmt.run(itemId, row.capturedAt, row.buy, row.buyTime, row.sell, row.sellTime);
  }
}

// The 2026 Double XP window, covered on all four measured boundaries.
const DXP_ROWS = [
  { capturedAt: '2026-10-30T00:00:00.000Z', buy: 100, buyTime: null, sell: null, sellTime: null },
  { capturedAt: '2026-11-06T00:00:00.000Z', buy: 110, buyTime: null, sell: null, sellTime: null },
  { capturedAt: '2026-11-16T23:59:59.999Z', buy: 140, buyTime: null, sell: null, sellTime: null },
  { capturedAt: '2026-11-24T00:00:00.000Z', buy: 130, buyTime: null, sell: null, sellTime: null }
];

let nowSpy;

beforeEach(() => {
  getDatabase().prepare('DELETE FROM live_price_archive').run();
  weirdgloop.getItemMapping.mockResolvedValue(MAPPING);
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  nowSpy.mockRestore();
});

describe('GET /api/market/seasonal', () => {
  test('the calendar answers from the data file alone, before any history exists', async () => {
    const res = await request(app).get('/api/market/seasonal');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'accessed',
      'as_of',
      'attribution',
      'current',
      'source_url',
      'upcoming'
    ]);
    expect(res.body.attribution).toBe('Data from the RuneScape Wiki');
    expect(res.body.source_url).toBe('https://runescape.wiki/w/Double_XP');
    expect(res.body.accessed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(res.body.as_of).toBe('2026-10-20T12:00:00.000Z');

    const current = res.body.current.find((entry) => entry.type_id === 'halloween-event');
    expect(current).toMatchObject({
      start: '2026-10-12',
      end: '2026-11-02',
      status: 'current',
      wiki_url: 'https://runescape.wiki/w/2026_Halloween_event'
    });
    expect(current.ends_in_seconds).toBeGreaterThan(0);

    const upcoming = res.body.upcoming.find((entry) => entry.type_id === 'christmas-event');
    expect(upcoming).toMatchObject({ start: '2026-12-08', status: 'upcoming' });
    expect(upcoming.starts_in_seconds).toBeGreaterThan(0);
  });

  test('with api_item_id it adds the track record, and an empty archive observes nothing', async () => {
    const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
    expect(res.status).toBe(200);
    expect(res.body.item).toEqual({ id: 4151, name: 'Abyssal whip' });

    const doubleXp = res.body.event_types.find((type) => type.id === 'double-xp');
    expect(doubleXp.label).toBe('insufficient_history');
    expect(doubleXp.recommended).toBe(false);
    expect(doubleXp.observed_count).toBe(0);
    expect(doubleXp.hold_rate).toBeNull();
    expect(doubleXp.occurrences.every((entry) => entry.observed === false)).toBe(true);
    expect(doubleXp.occurrences[0].figures).toBeNull();
  });

  test('seeded archive rows produce per-occurrence figures with kind and age', async () => {
    seedArchive(4151, DXP_ROWS);
    const res = await request(app).get('/api/market/seasonal?api_item_id=4151');
    expect(res.status).toBe(200);

    const doubleXp = res.body.event_types.find((type) => type.id === 'double-xp');
    expect(doubleXp.observed_count).toBe(1);
    expect(doubleXp.held_count).toBe(1);
    expect(doubleXp.hold_rate).toBe(1);
    // One observation is under the minimum, so it is never labelled holding.
    expect(doubleXp.label).toBe('insufficient_history');

    const observed = doubleXp.occurrences.find((entry) => entry.start === '2026-11-06');
    expect(observed.observed).toBe(true);
    expect(observed.figures.during_window_move.value).toBe(0.272727);
    expect(observed.figures.during_window_move.kind).toEqual(expect.any(String));
    expect(observed.figures.during_window_move.age.at).toBe('2026-11-16T23:59:59.999Z');
  });

  test('a junk or zero api_item_id answers 400', async () => {
    for (const value of ['abc', '0', '-1', '1.5']) {
      const res = await request(app).get(`/api/market/seasonal?api_item_id=${value}`);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('api_item_id');
    }
  });

  test('an unknown item answers 404', async () => {
    const res = await request(app).get('/api/market/seasonal?api_item_id=999999');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Item not found');
  });
});
