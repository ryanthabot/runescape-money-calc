const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

// GET /api/news/:id/impact (Vision Goal 9): one stored announcement answered
// from the app's own price history. The service math is pinned in
// updateImpact.test.js; here the route's 404, its two honest non-ok shapes and
// its read-only behaviour are pinned. Upstream is mocked and must stay unused.

const DAY = 86400000;
const NOW = Date.parse('2026-04-01T00:00:00Z');
const PUB = '2026-03-10T12:00:00.000Z';
const PUB_MS = Date.parse(PUB);
const PRE_START = new Date(PUB_MS - 7 * DAY).toISOString();
const POST_END = new Date(PUB_MS + 7 * DAY).toISOString();

const db = () => getDatabase();

let nowSpy;

function seedNews(entry = {}) {
  const info = db()
    .prepare(
      `INSERT INTO news_items (guid, title, description, category, link, pub_date, enclosure_url)
       VALUES (@guid, @title, @description, @category, @link, @pub_date, @enclosure_url)`
    )
    .run({
      guid: `news-${Math.random()}`,
      title: 'A rebalance',
      description: null,
      category: 'Game Updates',
      link: 'https://www.runescape.com/news/1',
      pub_date: PUB,
      enclosure_url: null,
      ...entry
    });
  return Number(info.lastInsertRowid);
}

function seedArchive(itemId, rows) {
  const stmt = db().prepare(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, ?, ?, ?)"
  );
  for (const row of rows) stmt.run(itemId, row.at, row.buy, null, row.sell === undefined ? null : row.sell, null);
}

beforeEach(() => {
  db().prepare('DELETE FROM news_items').run();
  db().prepare('DELETE FROM live_price_archive').run();
  db().prepare('DELETE FROM price_history').run();
  weirdgloop.getItemMapping.mockClear();
  weirdgloop.getItemMappingCached.mockReturnValue([{ id: 1, name: 'Bolt one' }]);
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  nowSpy.mockRestore();
});

describe('GET /api/news/:id/impact', () => {
  test('an unknown announcement id answers 404', async () => {
    const res = await request(app).get('/api/news/999999/impact');
    expect(res.status).toBe(404);
    expect(res.body.error).toEqual({ message: 'Announcement not found', status: 404 });
  });

  test('a non-numeric id answers 404', async () => {
    const res = await request(app).get('/api/news/not-an-id/impact');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Announcement not found');
  });

  test('an announcement whose post window is in the future answers impact unavailable', async () => {
    const id = seedNews({ category: 'Future Updates', pub_date: '2026-04-15T00:00:00.000Z' });
    const res = await request(app).get(`/api/news/${id}/impact`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'impact_unavailable',
      reason: 'the announcement is not published yet',
      items: null,
      announcement: { id, category: 'Future Updates', pub_date: '2026-04-15T00:00:00.000Z' }
    });
    expect(res.body.windows.pre_days).toBe(7);
    expect(res.body.windows.post_days).toBe(7);
  });

  test('an announcement outside the stored coverage answers insufficient coverage with the range named', async () => {
    const id = seedNews();
    const res = await request(app).get(`/api/news/${id}/impact`);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('insufficient_coverage');
    expect(res.body.coverage).toEqual({ from: null, to: null });
    expect(res.body.reason).toContain('covers nothing yet');
    expect(res.body.items).toBeNull();
  });

  test('stored rows answer ranked movers, and the route starts no upstream call', async () => {
    const id = seedNews();
    seedArchive(1, [
      { at: PRE_START, buy: 100 },
      { at: PUB, buy: 120 },
      { at: POST_END, buy: 150 }
    ]);

    const res = await request(app).get(`/api/news/${id}/impact`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({
      rank: 1,
      item_id: 1,
      name: 'Bolt one',
      direction: 'up',
      post_window_move: { pct: 25, direction: 'up' }
    });
    expect(res.body.ranked_by).toBe('absolute post-window move, descending, then item id ascending');

    // Read-only: no catalogue fetch and no feed read.
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  test('limit bounds are enforced: under-min and over-max answer 400, the cap is accepted', async () => {
    const id = seedNews();

    const underMin = await request(app).get(`/api/news/${id}/impact?limit=0`);
    expect(underMin.status).toBe(400);
    expect(underMin.body.error.message).toBe('limit must be at least 1');

    const overMax = await request(app).get(`/api/news/${id}/impact?limit=101`);
    expect(overMax.status).toBe(400);
    expect(overMax.body.error.message).toBe('limit must be at most 100');

    const atCap = await request(app).get(`/api/news/${id}/impact?limit=100`);
    expect(atCap.status).toBe(200);
  });
});
