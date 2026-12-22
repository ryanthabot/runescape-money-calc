const fs = require('fs');
const path = require('path');
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// Upstream is stubbed so the offline guard stays satisfied: no test here may
// reach the network.
jest.mock('../src/services/upstreamPolite', () => ({ politeGet: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const { politeGet } = require('../src/services/upstreamPolite');
const newsHarvest = require('../src/services/newsHarvest');
const { getDatabase } = require('../src/models/database');

// A recorded RSS 2.0 slice in the shape of Jagex's official news feed:
// categories, RFC-822 dates, canonical links, guid == link and an enclosure.
const FEED = fs.readFileSync(path.join(__dirname, 'fixtures', 'news-feed.rss'), 'utf8');
const FEED_ITEMS = 3;

const db = () => getDatabase();

function feedResponse(xml = FEED) {
  return { data: xml, status: 200, headers: {} };
}

function rows() {
  return db().prepare('SELECT * FROM news_items ORDER BY id').all();
}

function clearStore() {
  db().exec('DELETE FROM news_items; DELETE FROM harvest_meta;');
}

// A single wait can take up to 5 s; under parallel load Jest's default 5 s
// test timeout can fire first and surface a bare timeout instead of this
// helper's message. Give the suite room beyond its longest wait.
const WAIT_TIMEOUT_MS = 5000;
jest.setTimeout(4 * WAIT_TIMEOUT_MS);

async function waitForStatus(expected, timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  let body;
  while (Date.now() - start < timeoutMs) {
    body = (await request(app).get('/api/news/harvest-status')).body;
    if (body.status === expected) return body;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`harvest status never reached "${expected}" (last: ${JSON.stringify(body)})`);
}

beforeEach(() => {
  clearStore();
  politeGet.mockReset();
  politeGet.mockResolvedValue(feedResponse());
});

describe('news harvest lifecycle', () => {
  it('starts idle with no counters and the default ttl', async () => {
    const res = await request(app).get('/api/news/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'idle',
      failed_at: null,
      last_success: null,
      ttl_minutes: newsHarvest.DEFAULT_TTL_MINUTES
    });
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", () => {
    db().prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('news_status', 'running')").run();
    expect(newsHarvest.getNewsHarvestStatus().status).toBe('error');
  });

  it('does not start a harvest when the status is read', async () => {
    await request(app).get('/api/news/harvest-status');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(politeGet).not.toHaveBeenCalled();
  });

  it('accepts a start (202), answers 409 while one is running, then completes', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    politeGet.mockImplementation(() => gate.then(() => feedResponse()));

    const first = await request(app).post('/api/news/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/news/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    const mid = await request(app).get('/api/news/harvest-status');
    expect(mid.body.status).toBe('running');

    release();
    const done = await waitForStatus('done');
    expect(done.last_success.imported).toBe(FEED_ITEMS);
    expect(typeof done.last_success.harvested_at).toBe('string');
    expect(done.ttl_minutes).toBe(30);
  });
});

describe('news harvest store rules', () => {
  it('parses the recorded feed into rows with categories, dates, links and enclosure images', async () => {
    await newsHarvest.runNewsHarvest();

    expect(politeGet).toHaveBeenCalledTimes(1);
    expect(politeGet).toHaveBeenCalledWith(newsHarvest.NEWS_FEED_URL);

    const stored = rows();
    expect(stored).toHaveLength(FEED_ITEMS);

    // Stored in feed order (newest first), the RFC-822 pubDate as an ISO timestamp.
    expect(stored.map((row) => row.pub_date)).toEqual([
      '2026-12-18T12:00:00.000Z',
      '2026-12-17T09:30:00.000Z',
      '2026-12-16T18:45:00.000Z'
    ]);

    const frost = stored.find((row) => row.title === 'Winter Update: The Frost Foundry');
    expect(frost).toMatchObject({
      guid: 'https://www.runescape.com/news/winter-update-frost-foundry',
      category: 'Game Updates',
      link: 'https://www.runescape.com/news/winter-update-frost-foundry',
      pub_date: '2026-12-18T12:00:00.000Z',
      enclosure_url: 'https://cdn.runescape.com/news/frost-foundry.jpg'
    });
    // The CDATA summary is unwrapped.
    expect(frost.description).toBe(
      'The Frost Foundry opens its doors, with new skilling content and a rebalanced drop table.'
    );

    expect(stored.map((row) => row.category).sort()).toEqual([
      'Future Updates',
      'Game Updates',
      'Game Updates'
    ]);

    const status = newsHarvest.getNewsHarvestStatus();
    expect(status).toMatchObject({ status: 'done', ttl_minutes: 30 });
    expect(status.last_success).toMatchObject({ imported: FEED_ITEMS, progress: FEED_ITEMS });
    expect(typeof status.last_success.harvested_at).toBe('string');
  });

  it('re-harvests by guid: an edited item updates in place instead of duplicating', async () => {
    await newsHarvest.runNewsHarvest();
    const before = db().prepare('SELECT id, guid, title FROM news_items ORDER BY id').all();

    const edited = FEED.replace(
      'Winter Update: The Frost Foundry',
      'Winter Update: The Frost Foundry (hotfixed)'
    );
    politeGet.mockResolvedValue(feedResponse(edited));
    await newsHarvest.runNewsHarvest();

    const after = db().prepare('SELECT id, guid, title FROM news_items ORDER BY id').all();
    expect(after).toHaveLength(before.length);
    // Stable identity: same row ids and guids, only the edited title changed.
    expect(after.map((row) => ({ id: row.id, guid: row.guid }))).toEqual(
      before.map((row) => ({ id: row.id, guid: row.guid }))
    );
    expect(after.find((row) => row.guid === before[0].guid).title).toBe(
      'Winter Update: The Frost Foundry (hotfixed)'
    );
  });

  it('only accumulates: an item that drops off the feed keeps its stored row', async () => {
    await newsHarvest.runNewsHarvest();
    const droppedGuid = rows()[0].guid;

    // The feed's recent window shrinks: the first item is gone.
    const shrunk = FEED.replace(/<item>[\s\S]*?<\/item>\s*/, '');
    expect(shrunk).not.toContain(droppedGuid);
    politeGet.mockResolvedValue(feedResponse(shrunk));
    await newsHarvest.runNewsHarvest();

    const after = rows();
    expect(after).toHaveLength(FEED_ITEMS);
    expect(after.map((row) => row.guid)).toContain(droppedGuid);
    expect(newsHarvest.getNewsHarvestStatus().last_success.imported).toBe(FEED_ITEMS - 1);
  });

  it('keeps the store and records an error when the feed request fails', async () => {
    await newsHarvest.runNewsHarvest();
    const before = rows();
    const lastHarvest = newsHarvest.getNewsHarvestStatus().last_success.harvested_at;

    politeGet.mockRejectedValue(new Error('feed down'));
    // The run promise always resolves: the failure is recorded, not thrown.
    await expect(newsHarvest.runNewsHarvest()).resolves.toBeUndefined();

    expect(newsHarvest.getNewsHarvestStatus().status).toBe('error');
    expect(rows()).toEqual(before);
    expect(newsHarvest.getNewsHarvestStatus().last_success.harvested_at).toBe(lastHarvest);

    // A later successful run recovers the status and the store.
    politeGet.mockResolvedValue(feedResponse());
    await newsHarvest.runNewsHarvest();
    expect(newsHarvest.getNewsHarvestStatus().status).toBe('done');
  });

  it.each([
    ['an HTML error page', '<html><body>Bad gateway</body></html>'],
    ['a truncated RSS document', '<rss version="2.0"><channel><item><title>truncated']
  ])('keeps the store and records an error on a malformed 200 body (%s)', async (_label, body) => {
    await newsHarvest.runNewsHarvest();
    const before = rows();
    const lastHarvest = newsHarvest.getNewsHarvestStatus().last_success.harvested_at;

    politeGet.mockResolvedValue({ data: body, status: 200, headers: {} });
    await expect(newsHarvest.runNewsHarvest()).resolves.toBeUndefined();

    expect(newsHarvest.getNewsHarvestStatus().status).toBe('error');
    expect(rows()).toEqual(before);
    expect(newsHarvest.getNewsHarvestStatus().last_success.harvested_at).toBe(lastHarvest);
  });
});

// --- Read route ----------------------------------------------------------------

const STORED = [
  {
    guid: 'news-old',
    title: 'Old announcement',
    category: 'Game Updates',
    link: 'https://www.runescape.com/news/old',
    pub_date: '2026-12-10T00:00:00.000Z'
  },
  {
    guid: 'news-new',
    title: 'New announcement',
    category: 'Future Updates',
    link: 'https://www.runescape.com/news/new',
    pub_date: '2026-12-18T00:00:00.000Z'
  },
  {
    guid: 'news-mid',
    title: 'Middle announcement',
    category: 'Game Updates',
    link: 'https://www.runescape.com/news/mid',
    pub_date: '2026-12-15T00:00:00.000Z'
  }
];

function seedNews(entries) {
  const insert = db().prepare(
    `INSERT INTO news_items (guid, title, description, category, link, pub_date, enclosure_url)
     VALUES (@guid, @title, @description, @category, @link, @pub_date, @enclosure_url)`
  );
  for (const entry of entries) {
    insert.run({
      description: null,
      category: null,
      link: null,
      pub_date: null,
      enclosure_url: null,
      ...entry
    });
  }
}

describe('GET /api/news', () => {
  beforeEach(() => {
    seedNews(STORED);
  });

  it('lists announcements newest first with the store\'s own fetched-at stamp', async () => {
    const res = await request(app).get('/api/news');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(STORED.length);
    expect(res.body.news.map((row) => row.title)).toEqual([
      'New announcement',
      'Middle announcement',
      'Old announcement'
    ]);
    for (const row of res.body.news) {
      expect(typeof row.created_at).toBe('string');
      expect(row.created_at).not.toBe('');
    }
  });

  it('filters by category', async () => {
    const res = await request(app).get('/api/news').query({ category: 'Game Updates' });
    expect(res.status).toBe(200);
    expect(res.body.news.map((row) => row.title)).toEqual(['Middle announcement', 'Old announcement']);
    expect(res.body.total).toBe(2);
  });

  it('answers 400 for an unknown category', async () => {
    const res = await request(app).get('/api/news').query({ category: 'Not A Category' });
    expect(res.status).toBe(400);
    expect(res.body.error.status).toBe(400);
    expect(typeof res.body.error.message).toBe('string');
  });

  it('filters by from/to dates (inclusive)', async () => {
    const res = await request(app)
      .get('/api/news')
      .query({ from: '2026-12-11T00:00:00.000Z', to: '2026-12-16T00:00:00.000Z' });
    expect(res.status).toBe(200);
    expect(res.body.news.map((row) => row.title)).toEqual(['Middle announcement']);
    expect(res.body.total).toBe(1);
  });

  it.each([
    ['from', 'not-a-date'],
    ['to', 'not-a-date'],
    ['from', '2026-13-40'],
    ['to', '2026-13-40']
  ])('answers 400 for a junk %s date (%s)', async (field, value) => {
    const res = await request(app).get('/api/news').query({ [field]: value });
    expect(res.status).toBe(400);
    expect(res.body.error.status).toBe(400);
    expect(res.body.error.message).toBe(`${field} must be an ISO 8601 date or timestamp`);
  });

  it('accepts an ISO date-only from/to and normalizes it before filtering', async () => {
    const res = await request(app).get('/api/news').query({ from: '2026-12-15', to: '2026-12-15' });
    expect(res.status).toBe(200);
    expect(res.body.news.map((row) => row.title)).toEqual(['Middle announcement']);
    expect(res.body.total).toBe(1);
  });

  it('a date-only to covers the whole day, not just its midnight', async () => {
    seedNews([
      {
        guid: 'news-late',
        title: 'Late announcement',
        category: 'Game Updates',
        pub_date: '2026-12-15T18:30:00.000Z'
      }
    ]);

    const res = await request(app)
      .get('/api/news')
      .query({ from: '2026-12-15', to: '2026-12-15' });
    expect(res.status).toBe(200);
    expect(res.body.news.map((row) => row.title)).toEqual([
      'Late announcement',
      'Middle announcement'
    ]);
    expect(res.body.total).toBe(2);
  });

  it('answers 400 when from is after to', async () => {
    const res = await request(app)
      .get('/api/news')
      .query({ from: '2026-12-18', to: '2026-12-15' });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ message: 'from must not be after to', status: 400 });
  });

  it('paginates with limit and offset', async () => {
    const res = await request(app).get('/api/news').query({ limit: 1, offset: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: STORED.length, limit: 1, offset: 1 });
    expect(res.body.news.map((row) => row.title)).toEqual(['Middle announcement']);
  });

  it('answers 400 for an invalid limit', async () => {
    const res = await request(app).get('/api/news').query({ limit: 0 });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ message: 'limit must be at least 1', status: 400 });
  });

  it('starts no upstream call', async () => {
    await request(app).get('/api/news');
    await request(app).get('/api/news/harvest-status');
    expect(politeGet).not.toHaveBeenCalled();
  });
});

describe('newsHarvest.isStale', () => {
  const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', '']
  ])('treats a missing date (%s) as stale', (_label, iso) => {
    expect(newsHarvest.isStale(iso, 30)).toBe(true);
  });

  it('treats an unparseable date as stale', () => {
    expect(newsHarvest.isStale('not-a-date', 30)).toBe(true);
  });

  it('treats a date inside a custom ttl as fresh', () => {
    expect(newsHarvest.isStale(minutesAgo(5), 30)).toBe(false);
  });

  it('treats a date older than a custom ttl as stale', () => {
    expect(newsHarvest.isStale(minutesAgo(31), 30)).toBe(true);
  });

  it('reads the ttl it is given, not a fixed one', () => {
    const iso = minutesAgo(10);
    expect(newsHarvest.isStale(iso, 30)).toBe(false);
    expect(newsHarvest.isStale(iso, 5)).toBe(true);
  });

  it('falls back to the default ttl when none is given', () => {
    const justInside = minutesAgo(newsHarvest.DEFAULT_TTL_MINUTES - 1);
    const justOutside = minutesAgo(newsHarvest.DEFAULT_TTL_MINUTES + 1);
    expect(newsHarvest.isStale(justInside)).toBe(false);
    expect(newsHarvest.isStale(justOutside)).toBe(true);
  });
});
