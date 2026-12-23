const fs = require('fs');
const path = require('path');
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// Upstream is stubbed so the offline guard stays satisfied: no test here may
// reach the network. The index sweep answers from the recorded `update` Bucket
// slice; page fetches (the house wiki client's politeGet) answer from the
// recorded rendered Update page — the December 14, 2026 bolts rebalance.
// The held items are read from the stored trades alone (no price read). A
// warning's identity name is the catalogue's current name for a resolved id
// (#948/#988), with the stored trade name only the fallback and an extra match
// phrase, so a test that seeds a catalogue entry for a held name pins that
// rule rather than regressing to the priced snapshot.
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));
jest.mock('../src/services/upstreamPolite', () => ({ politeGet: jest.fn(), USER_AGENT: 'news-warnings-test' }));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { politeGet } = require('../src/services/upstreamPolite');
const { fetchAllRows } = require('../src/services/wikiBucket');
const updateHarvest = require('../src/services/updateHarvest');
const newsHarvest = require('../src/services/newsHarvest');
const wikiRefresh = require('../src/services/wikiRefresh');
const updateMatcher = require('../src/services/updateMatcher');
const { getDatabase } = require('../src/models/database');

// --- Recorded fixtures ---------------------------------------------------------

// A recorded slice of bucket('update') — real rows, read 2026-12-20.
const BUCKET_ROWS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'update-bucket.json'), 'utf8')).rows;

const BOLTS_PAGE = 'Update:Enchanted Bolts Rebalance & Cosmetic Gifting';

// One captured instant for every warnings-window-relevant date (#929): the
// warnings route checks only announcements published in the last 90 days
// (routes/news.js WARNINGS_MAX_AGE_DAYS), so a seed pinned to a calendar date
// goes red the day the window passes it — the pinned December 2026 dates
// crossed it on 2027-03-18. The join carries the same clock from the other
// side: a candidate wiki Update page is an index row dated the announcement's
// own UTC day, so the recorded bucket row of the joined page moves with the
// seeded announcement below. The slice's other recorded days (December 2026
// and 2005) are fixed in the past, so the derived day never lands on one.
const NOW = Date.now();
const daysAgo = (days) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();
const BOLTS_PUB_DATE = daysAgo(5);
const BOLTS_DAY = new Date(Date.parse(BOLTS_PUB_DATE));
const BOLTS_DAY_START = Date.UTC(BOLTS_DAY.getUTCFullYear(), BOLTS_DAY.getUTCMonth(), BOLTS_DAY.getUTCDate()) / 1000;
const boltsBucketRow = BUCKET_ROWS.find((row) => row.page_name === BOLTS_PAGE);
boltsBucketRow.date = BOLTS_DAY_START;
boltsBucketRow.year = BOLTS_DAY.getUTCFullYear();
boltsBucketRow.month = BOLTS_DAY.getUTCMonth() + 1;
boltsBucketRow.day = BOLTS_DAY.getUTCDate();

// A later slice the accumulation test sweeps: one row's type edited, one row
// gone (the store must keep it), order shuffled.
const BUCKET_ROWS_LATER = [
  { ...BUCKET_ROWS[2] },
  { ...BUCKET_ROWS[0], type: 'Patch notes' },
  ...BUCKET_ROWS.slice(4)
].filter((row) => row.page_name !== 'Update:Grandmaster Clue Scrolls Launch January 2027');

// The recorded rendered Update page (trimmed) of the bolts rebalance.
const BOLTS_HTML = fs.readFileSync(path.join(__dirname, 'fixtures', 'update-page-bolts.html'), 'utf8');
const BOLTS_OFFICIAL_URL = 'https://rs.runescape.com/news/19770-enchanted-bolts-rebalance--cosmetic-gifting-';

// The recorded RSS feed (the existing news fixture): three announcements on
// the www.runescape.com spelling, which officialPostSlug does not resolve (it
// reads rs.runescape.com/news and secure.runescape.com/m=news only) — the join
// skips each as an unreadable address before any page lookup. The no-embed
// branch is exercised by the UNMATCHED seed below, whose m=news spelling is
// readable. Its pubDates stay as recorded — nothing here window-checks them:
// the join has no window, and the chained-join test counts rows, not dates.
const FEED_XML = fs.readFileSync(path.join(__dirname, 'fixtures', 'news-feed.rss'), 'utf8');

// --- Seed helpers ---------------------------------------------------------------

const BOLTS = {
  guid: 'https://secure.runescape.com/m=news/enchanted-bolts-rebalance--cosmetic-gifting-',
  title: 'Enchanted Bolts Rebalance & Cosmetic Gifting ',
  category: 'Game Updates',
  link: 'https://secure.runescape.com/m=news/enchanted-bolts-rebalance--cosmetic-gifting-',
  pub_date: BOLTS_PUB_DATE
};
// The same official post spelled the wiki's own way (the rs.runescape.com form
// carries the numeric post id) — the join must answer identically.
const BOLTS_RS_SPELLING = {
  guid: 'https://rs.runescape.com/news/19770-enchanted-bolts-rebalance--cosmetic-gifting-',
  title: 'Enchanted Bolts Rebalance & Cosmetic Gifting',
  category: 'Game Updates',
  link: BOLTS_OFFICIAL_URL,
  pub_date: BOLTS_PUB_DATE
};
const UNMATCHED = {
  guid: 'https://secure.runescape.com/m=news/a-post-no-page-embeds',
  title: 'A post no Update page embeds',
  category: 'Game Updates',
  link: 'https://secure.runescape.com/m=news/a-post-no-page-embeds',
  pub_date: BOLTS_PUB_DATE
};
const NO_DATE = {
  guid: 'https://secure.runescape.com/m=news/an-undated-announcement',
  title: 'An undated announcement',
  category: 'Community',
  link: 'https://secure.runescape.com/m=news/an-undated-announcement',
  pub_date: null
};

const db = () => getDatabase();

function seedAnnouncement(entry) {
  db()
    .prepare(
      `INSERT INTO news_items (guid, title, description, category, link, pub_date, enclosure_url)
       VALUES (@guid, @title, NULL, @category, @link, @pub_date, NULL)`
    )
    .run({ description: null, category: null, link: null, pub_date: null, ...entry });
}

function seedWatch(rawId, name, position) {
  db().prepare('INSERT INTO watchlist (item_name, api_item_id, position) VALUES (?, ?, ?)').run(name, String(rawId), position);
}

function seedTrade(rawId, name, direction, quantity, priceEach, tradedAt) {
  db()
    .prepare(
      'INSERT INTO trades (api_item_id, item_name, direction, quantity, price_each, traded_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(String(rawId), name, direction, quantity, priceEach, tradedAt);
}

function seedMeta(key, value) {
  db().prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

// A joined announcement seeded straight into the stores, for the read-side
// tests (the join's own mechanics are pinned by the join describe block).
function seedJoinedAnnouncement({ guid, title, pub_date, page_name, page_title, page_text, fetched_at }) {
  db()
    .prepare(
      `INSERT INTO wiki_updates (page_name, title, type, update_date, wiki_url, page_text, official_urls_json, text_fetched_at)
       VALUES (?, ?, 'Game update', ?, ?, ?, ?, ?)`
    )
    .run(page_name, page_title, Math.round(Date.parse(pub_date) / 1000), `https://runescape.wiki/w/${page_name}`, page_text, '[]', fetched_at);
  db().prepare('INSERT INTO announcement_updates (guid, page_name, matched_url) VALUES (?, ?, ?)').run(
    guid,
    page_name,
    'https://secure.runescape.com/m=news/from-the-page'
  );
  seedAnnouncement({ guid, title, category: 'Game Updates', link: guid, pub_date });
}

function clearStores() {
  db().exec(
    'DELETE FROM announcement_updates; DELETE FROM wiki_updates; DELETE FROM news_items;' +
      ' DELETE FROM watchlist; DELETE FROM trades; DELETE FROM harvest_meta;'
  );
}

function primeWikiPageFetch() {
  politeGet.mockImplementation((url, config) => {
    if (url === newsHarvest.NEWS_FEED_URL) {
      return Promise.resolve({ data: FEED_XML, status: 200, headers: {} });
    }
    if (url === 'https://runescape.wiki/api.php' && config && config.params && config.params.action === 'parse') {
      if (config.params.page === BOLTS_PAGE) {
        return Promise.resolve({ data: { parse: { title: BOLTS_PAGE, pageid: 1158755, text: BOLTS_HTML } }, status: 200, headers: {} });
      }
      return Promise.reject(new Error(`unexpected wiki page fetch in test: ${config.params.page}`));
    }
    return Promise.reject(new Error(`unexpected upstream call in test: ${url}`));
  });
}

// A single wait can take up to 5 s; under parallel load Jest's default 5 s
// test timeout can fire first and surface a bare timeout instead of this
// helper's message. Give the suite room beyond its longest wait.
const WAIT_TIMEOUT_MS = 5000;
jest.setTimeout(4 * WAIT_TIMEOUT_MS);

async function waitForUpdateStatus(expected, timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  let body;
  while (Date.now() - start < timeoutMs) {
    body = (await request(app).get('/api/news/updates/harvest-status')).body;
    if (body.status === expected) return body;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`update harvest status never reached "${expected}" (last: ${JSON.stringify(body)})`);
}

function joinedRows() {
  return db().prepare('SELECT guid, page_name, matched_url FROM announcement_updates ORDER BY guid').all();
}

function parseCalls() {
  return politeGet.mock.calls.filter((call) => call[1] && call[1].params && call[1].params.action === 'parse');
}

beforeEach(() => {
  clearStores();
  jest.clearAllMocks();
  fetchAllRows.mockReset();
  politeGet.mockReset();
  // clearAllMocks clears calls, never implementations: a test that warms a
  // catalogue read (mockResolvedValue tracks both reads) would otherwise hand
  // its catalogue to every later test. Start cold; a test that needs the
  // catalogue stubs it itself.
  weirdgloop.getItemMapping.mockReset();
});

// --- The Update index harvest -----------------------------------------------------

describe('the wiki Update index harvest', () => {
  it('answers 202 on POST, 409 while running, and stores the recorded slice by page_name', async () => {
    // Gate the sweep so the second POST arrives while the first still runs.
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    fetchAllRows.mockImplementation(() => gate.then(() => BUCKET_ROWS));
    primeWikiPageFetch();

    const first = await request(app).post('/api/news/updates/harvest');
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ status: 'running' });

    const second = await request(app).post('/api/news/updates/harvest');
    expect(second.status).toBe(409);
    expect(second.body.error.status).toBe(409);

    release();
    const status = await waitForUpdateStatus('done');
    expect(fetchAllRows).toHaveBeenCalledWith('update', updateHarvest.UPDATE_SELECT, {}, expect.any(Function));
    expect(status.rows_total).toBe(BUCKET_ROWS.length);
    expect(status.last_success.imported).toBe(BUCKET_ROWS.length);
    expect(typeof status.last_success.harvested_at).toBe('string');

    const rows = db().prepare('SELECT page_name, title, type, update_date, wiki_url FROM wiki_updates ORDER BY page_name').all();
    expect(rows).toHaveLength(BUCKET_ROWS.length);
    const bolts = rows.find((row) => row.page_name === BOLTS_PAGE);
    expect(bolts).toEqual({
      page_name: BOLTS_PAGE,
      title: 'Enchanted Bolts Rebalance & Cosmetic Gifting',
      type: 'Game update',
      update_date: BOLTS_DAY_START,
      wiki_url: 'https://runescape.wiki/w/Update:Enchanted%20Bolts%20Rebalance%20%26%20Cosmetic%20Gifting'
    });
    // The wiki module's type list is open-ended: stored verbatim, not validated.
    const technical = rows.find((row) => row.page_name === 'Update:The RuneScape Linux Launcher Beta is here!');
    expect(technical.type).toBe('Technical');

    // The index sweep fetches no page: the sweep is the bucket walk only.
    expect(politeGet).not.toHaveBeenCalled();
  });

  it('upserts by page_name: identity kept, fields updated, the store only accumulates', async () => {
    fetchAllRows.mockResolvedValue(BUCKET_ROWS);
    await updateHarvest.runUpdateHarvest();

    // What the join later caches must survive every later sweep untouched.
    db().prepare('UPDATE wiki_updates SET page_text = ?, official_urls_json = ?, text_fetched_at = ? WHERE page_name = ?').run(
      'cached page text',
      '[]',
      '2026-12-20T00:00:00.000Z',
      BOLTS_PAGE
    );

    fetchAllRows.mockResolvedValue(BUCKET_ROWS_LATER);
    await updateHarvest.runUpdateHarvest();

    const rows = db().prepare('SELECT page_name, type, page_text, official_urls_json, text_fetched_at FROM wiki_updates').all();
    expect(rows).toHaveLength(BUCKET_ROWS.length); // the dropped row kept its place
    const bolts = rows.find((row) => row.page_name === BOLTS_PAGE);
    expect(bolts.type).toBe('Patch notes'); // the edited field updated in place
    expect(bolts.page_text).toBe('cached page text'); // the join's cache untouched
    expect(bolts.text_fetched_at).toBe('2026-12-20T00:00:00.000Z');
    expect(rows.find((row) => row.page_name === 'Update:The Golem')).toBeDefined();
    expect(updateHarvest.getUpdateHarvestStatus().rows_total).toBe(BUCKET_ROWS.length);
  });

  it('records an error and writes nothing when the bucket sweep rejects (malformed 200)', async () => {
    fetchAllRows.mockRejectedValue(new Error('Unexpected Bucket response shape for bucket \'update\''));
    await expect(updateHarvest.runUpdateHarvest()).resolves.toBeUndefined();

    expect(updateHarvest.getUpdateHarvestStatus().status).toBe('error');
    expect(updateHarvest.getUpdateHarvestStatus().last_success).toBeNull();
    expect(db().prepare('SELECT COUNT(*) AS n FROM wiki_updates').get().n).toBe(0);
  });

  it('reports the join status beside the sweep counters', async () => {
    const idle = updateHarvest.getUpdateHarvestStatus();
    expect(idle.status).toBe('idle');
    expect(idle.join).toEqual({ status: 'idle', last_run: null, joined: 0 });
  });
});

// --- Only the POST harvest and the startup refresh start it -----------------------

describe('what starts the Update index harvest', () => {
  beforeEach(() => {
    primeWikiPageFetch();
  });

  it.each([
    ['/api/news'],
    ['/api/news/warnings'],
    ['/api/news/harvest-status'],
    ['/api/news/updates/harvest-status']
  ])('GET %s starts no sweep and no page fetch', async (route) => {
    const res = await request(app).get(route);
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchAllRows).not.toHaveBeenCalled();
    expect(politeGet).not.toHaveBeenCalled();
  });

  it('the startup refresh starts it when stale and skips it when fresh', async () => {
    fetchAllRows.mockResolvedValue(BUCKET_ROWS);
    // No stamp at all: stale.
    expect(wikiRefresh.refreshUpdates()).toBe(true);
    await waitForUpdateStatus('done');

    // Freshly swept: not stale.
    seedMeta('wiki_updates_last_harvest', new Date().toISOString());
    fetchAllRows.mockClear();
    expect(wikiRefresh.refreshUpdates()).toBe(false);
    expect(fetchAllRows).not.toHaveBeenCalled();
  });
});

// --- The join: announcement -> wiki Update page ------------------------------------

describe('the announcement join', () => {
  it('joins by the exact official post address across both host spellings', async () => {
    fetchAllRows.mockResolvedValue(BUCKET_ROWS);
    await updateHarvest.runUpdateHarvest();

    seedAnnouncement(BOLTS);
    seedAnnouncement(BOLTS_RS_SPELLING);
    seedAnnouncement(UNMATCHED);
    seedAnnouncement(NO_DATE);
    primeWikiPageFetch();

    const result = await updateHarvest.joinNewsUpdates();
    expect(result).toEqual({ joined: 2, considered: 4 });

    const rows = joinedRows();
    expect(rows).toEqual([
      { guid: BOLTS_RS_SPELLING.guid, page_name: BOLTS_PAGE, matched_url: BOLTS_OFFICIAL_URL },
      { guid: BOLTS.guid, page_name: BOLTS_PAGE, matched_url: BOLTS_OFFICIAL_URL }
    ]);

    // The joined page's rendered text and embedded official URLs are cached.
    const page = db()
      .prepare('SELECT page_text, official_urls_json, text_fetched_at FROM wiki_updates WHERE page_name = ?')
      .get(BOLTS_PAGE);
    expect(page.page_text).toContain('Enchanted bolts have been rebalanced');
    expect(JSON.parse(page.official_urls_json)).toEqual([
      'https://rs.runescape.com/news/19770-enchanted-bolts-rebalance--cosmetic-gifting-',
      'https://rs.runescape.com/news/19771-what-happens-at-the-end-of-the-free-membership-trial',
      'https://rs.runescape.com/news/19769-rs-plugins---behind-the-scenes-december'
    ]);
    expect(typeof page.text_fetched_at).toBe('string');

    // Only the announcement's own day was a candidate: the recorded slice's
    // other index rows sit on other days and were never fetched, and the
    // unmatchable announcement fetched the same page once (shared cache) and
    // stayed unjoined.
    const parseCallsMade = parseCalls();
    expect(parseCallsMade).toHaveLength(1);
    expect(parseCallsMade[0][1].params.page).toBe(BOLTS_PAGE);

    const join = updateHarvest.getUpdateHarvestStatus().join;
    expect(join.status).toBe('done');
    expect(join.joined).toBe(2);
    expect(typeof join.last_run).toBe('string');
  });

  it('a later pass re-scans cached pages without fetching them again', async () => {
    fetchAllRows.mockResolvedValue(BUCKET_ROWS);
    await updateHarvest.runUpdateHarvest();
    seedAnnouncement(BOLTS);
    seedAnnouncement(UNMATCHED);
    primeWikiPageFetch();
    await updateHarvest.joinNewsUpdates();
    expect(parseCalls()).toHaveLength(1);

    await updateHarvest.joinNewsUpdates();

    expect(parseCalls()).toHaveLength(1); // nothing new fetched: texts cache
    expect(joinedRows()).toHaveLength(1); // the join is stable, never duplicated
    expect(updateHarvest.getUpdateHarvestStatus().join.status).toBe('done');
  });

  it('a page fetch that fails leaves the announcement unjoined and records the error', async () => {
    fetchAllRows.mockResolvedValue(BUCKET_ROWS);
    await updateHarvest.runUpdateHarvest(); // populate the index; nothing announced yet
    seedAnnouncement(BOLTS);
    politeGet.mockImplementation((_url, config) =>
      Promise.reject(new Error(`wiki parse down for ${config && config.params && config.params.page}`))
    );

    // The run never rejects (the failure is recorded, the pass answers
    // nothing), and the fetch failure left the announcement unjoined.
    await expect(updateHarvest.joinNewsUpdates()).resolves.toBeUndefined();

    expect(joinedRows()).toEqual([]);
    expect(updateHarvest.getUpdateHarvestStatus().join.status).toBe('error');
    // A failed page fetch must not cache: the next pass fetches again.
    expect(
      db().prepare('SELECT page_text, text_fetched_at FROM wiki_updates WHERE page_name = ?').get(BOLTS_PAGE).text_fetched_at
    ).toBeNull();
  });

  it('the news harvest chains the join after a clean feed upsert', async () => {
    fetchAllRows.mockResolvedValue(BUCKET_ROWS);
    await updateHarvest.runUpdateHarvest();
    seedAnnouncement(BOLTS);
    primeWikiPageFetch();

    // The run promise covers the chained join, so one await is the whole pass.
    await expect(newsHarvest.runNewsHarvest()).resolves.toBeUndefined();

    // The feed's own announcements (the www spelling officialPostSlug does not
    // resolve) stored and stayed unjoined; the seeded one joined through the
    // recorded page.
    expect(db().prepare('SELECT COUNT(*) AS n FROM news_items').get().n).toBe(4);
    expect(joinedRows()).toEqual([{ guid: BOLTS.guid, page_name: BOLTS_PAGE, matched_url: BOLTS_OFFICIAL_URL }]);
    expect(newsHarvest.getNewsHarvestStatus().status).toBe('done');
    expect(parseCalls()).toHaveLength(1);
  });
});

// --- GET /api/news/warnings ---------------------------------------------------------

describe('GET /api/news/warnings', () => {
  it('answers an honest empty list with nothing stored', async () => {
    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      warnings: [],
      unjoined: [],
      announcements_checked: 0,
      checked_at: expect.any(String),
      window_days: 90
    });
    expect(politeGet).not.toHaveBeenCalled();
  });

  it('labels matches, candidates and absent items from the recorded page (watched and held)', async () => {
    fetchAllRows.mockResolvedValue(BUCKET_ROWS);
    await updateHarvest.runUpdateHarvest();
    seedAnnouncement(BOLTS);
    seedAnnouncement(UNMATCHED);
    seedAnnouncement(NO_DATE);
    primeWikiPageFetch();
    await updateHarvest.joinNewsUpdates();

    seedWatch(1603, 'Ruby', 1); // watched only; the page names the gem in a table
    seedWatch(4151, 'Abyssal whip', 2); // watched, unmentioned
    seedWatch(995, 'Coins', 3); // watched; the page only says "RuneCoins" — no boundary
    seedWatch(9341, 'Onyx bolts', 4); // watched AND held
    // The held set replays the trades pairwise (no window), but the seeds stay
    // on the derived clock like the rest of the window-relevant dates (#929).
    seedTrade(9342, 'Dragonstone bolts', 'buy', 500, 900, daysAgo(7)); // held only
    seedTrade(9341, 'Onyx bolts', 'buy', 100, 5000, daysAgo(7));
    seedTrade(9340, 'Diamond bolts', 'buy', 10, 300, daysAgo(7));
    seedTrade(9340, 'Diamond bolts', 'sell', 10, 300, daysAgo(6)); // sold out: holds nothing

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.announcements_checked).toBe(1);

    const warnings = res.body.warnings;
    expect(warnings.map((w) => [w.item_name, w.match, w.kinds])).toEqual([
      ['Dragonstone bolts', 'match', ['held']],
      ['Onyx bolts', 'match', ['held', 'watched']],
      ['Ruby', 'candidate', ['watched']]
    ]);

    const first = warnings[0];
    expect(first.api_item_id).toBe('9342');
    expect(first.wiki_url).toBe('https://runescape.wiki/w/Dragonstone%20bolts');
    expect(first.announcement).toEqual({
      guid: BOLTS.guid,
      title: BOLTS.title,
      category: BOLTS.category,
      link: BOLTS.link,
      published_at: BOLTS.pub_date,
      age_seconds: expect.any(Number)
    });
    expect(first.announcement.age_seconds).toBeGreaterThan(0);
    expect(first.update_page).toEqual({
      title: 'Enchanted Bolts Rebalance & Cosmetic Gifting',
      url: 'https://runescape.wiki/w/Update:Enchanted%20Bolts%20Rebalance%20%26%20Cosmetic%20Gifting',
      matched_url: BOLTS_OFFICIAL_URL,
      fetched_at: expect.any(String),
      age_seconds: expect.any(Number)
    });

    // The unjoined announcement surfaces honestly; the undated one is outside
    // every window.
    expect(res.body.unjoined).toEqual([
      { guid: UNMATCHED.guid, title: UNMATCHED.title, link: UNMATCHED.link, published_at: UNMATCHED.pub_date }
    ]);
  });

  it('answers newest first across joined announcements', async () => {
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/whipsword-tune',
      title: 'A Whipsword Tune',
      pub_date: daysAgo(4), // newer than the bolts announcement below
      page_name: 'Update:A Whipsword Tune',
      page_title: 'A Whipsword Tune',
      page_text: 'The abyssal whip special attack loses five percent. Whisper of the whip is unchanged.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    seedJoinedAnnouncement({
      guid: BOLTS.guid,
      title: BOLTS.title,
      pub_date: BOLTS.pub_date,
      page_name: BOLTS_PAGE,
      page_title: BOLTS_PAGE,
      page_text: updateMatcher.htmlToText(BOLTS_HTML),
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    seedWatch(4151, 'Abyssal whip', 1);
    seedWatch(1603, 'Ruby', 2);

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => w.announcement.title)).toEqual(['A Whipsword Tune', BOLTS.title]);
    expect(res.body.warnings.map((w) => w.item_name)).toEqual(['Abyssal whip', 'Ruby']);
    expect(res.body.announcements_checked).toBe(2);
  });

  it('breaks same-time ties by item name in code-unit order, not the machine locale (#879)', async () => {
    // One joined announcement, two held items: the warnings share a
    // published_at, so the item-name tie-break decides. 'B' sorts before 'a'
    // as UTF-16 code units, but every locale-aware collation orders the
    // lowercase name first at primary strength, so localeCompare would flip
    // this pair depending on the machine's locale.
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/charms-of-a-dual-name',
      title: 'Charms of a Dual Name',
      pub_date: daysAgo(6),
      page_name: 'Update:Charms of a Dual Name',
      page_title: 'Charms of a Dual Name',
      page_text: 'The apple charm joins the Banana charm on the drop table.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    seedTrade(91001, 'apple charm', 'buy', 10, 100, daysAgo(4));
    seedTrade(91002, 'Banana charm', 'buy', 10, 100, daysAgo(4));

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => w.item_name)).toEqual(['Banana charm', 'apple charm']);
  });

  it('stays inside its window: older joined announcements are not checked', async () => {
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/old-whipsword-news',
      title: 'Old whipsword news',
      pub_date: daysAgo(100),
      page_name: 'Update:Old whipsword news',
      page_title: 'Old whipsword news',
      page_text: 'The abyssal whip was rebalanced a season ago.',
      fetched_at: '2026-09-01T00:00:00.000Z'
    });
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/recent-whipsword-news',
      title: 'Recent whipsword news',
      pub_date: daysAgo(5),
      page_name: 'Update:Recent whipsword news',
      page_title: 'Recent whipsword news',
      page_text: 'The abyssal whip sees a fresh adjustment.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    seedWatch(4151, 'Abyssal whip', 1);

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.announcements_checked).toBe(1);
    expect(res.body.warnings.map((w) => w.announcement.title)).toEqual(['Recent whipsword news']);
    expect(res.body.unjoined).toEqual([]);
  });

  it('answers the held warnings from the trades replay when the catalogue and /latest feed fail', async () => {
    // The held set needs neither read: a route that prices holdings through the
    // portfolio snapshot would answer 500 here instead of the warning.
    const published = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/bolt-tuning',
      title: 'Bolt tuning',
      pub_date: published,
      page_name: 'Update:Bolt tuning',
      page_title: 'Bolt tuning',
      page_text: 'Dragonstone bolts gained a new effect.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    seedTrade(9342, 'Dragonstone bolts', 'buy', 500, 900, daysAgo(3));
    // Restore the shared mock's own implementations afterwards: clearAllMocks
    // clears calls, never implementations.
    const mappingImpl = weirdgloop.getItemMapping.getMockImplementation();
    const latestImpl = weirdgloop.getLatestPrices.getMockImplementation();
    weirdgloop.getItemMapping.mockRejectedValue(new Error('catalogue unavailable'));
    weirdgloop.getLatestPrices.mockRejectedValue(new Error('latest feed unavailable'));
    let res;
    try {
      res = await request(app).get('/api/news/warnings');
    } finally {
      weirdgloop.getItemMapping.mockImplementation(mappingImpl);
      weirdgloop.getLatestPrices.mockImplementation(latestImpl);
    }

    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.item_name, w.kinds])).toEqual([['Dragonstone bolts', ['held']]]);
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
  });

  it('seeds its window-relevant dates inside the window, derived from the run clock (#929)', () => {
    // The route checks only announcements with pub_date >= now - 90 days, and
    // the join matches a candidate wiki page on the announcement's own UTC
    // day: a seed (or bucket row) pinned to a calendar date goes red the day
    // the window passes it — the December 2026 fixtures crossed it on
    // 2027-03-18. The fixtures derive from one captured instant instead, well
    // inside the window; this pins that construction.
    const windowMs = 90 * 24 * 60 * 60 * 1000;
    const marginMs = 30 * 24 * 60 * 60 * 1000;
    for (const pubDate of [BOLTS.pub_date, BOLTS_RS_SPELLING.pub_date, UNMATCHED.pub_date]) {
      const age = NOW - Date.parse(pubDate);
      expect(age).toBeGreaterThan(0);
      expect(age).toBeLessThan(marginMs);
      expect(age).toBeLessThan(windowMs);
    }
    // The recorded bucket row for the joined page sits on the seeded
    // announcement's own UTC day, so the join finds its candidate at any run
    // date (a day apart in either direction would leave the announcement
    // unjoined and the warnings empty).
    expect(BUCKET_ROWS.find((row) => row.page_name === BOLTS_PAGE).date).toBe(BOLTS_DAY_START);
    // And the helper really does escape the window at 100 days, the shape the
    // route must exclude.
    expect(NOW - Date.parse(daysAgo(100))).toBeGreaterThan(windowMs);
  });

  // Issue #969: a target whose api_item_id resolves in the (cached, never
  // fetched) catalogue matches an update page against the catalogue's current
  // name - the stored trade name is the display fallback and may additionally
  // match - so a holding logged under a stale name still warns. A target the
  // catalogue does not resolve keeps its stored-name matching.
  it('warns a held item logged under a stale name when the page carries the catalogue name (#969)', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/magic-log-tuning',
      title: 'Magic log tuning',
      pub_date: daysAgo(3),
      page_name: 'Update:Magic log tuning',
      page_title: 'Magic log tuning',
      page_text: 'Magic logs burn longer: the burn rate changed this week.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    // Held under a stored name the catalogue no longer carries: only the
    // resolved identity name (1513 -> 'Magic logs') matches the page.
    seedTrade(1513, 'Magic timber', 'buy', 10, 100, daysAgo(2));

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.item_name, w.match, w.kinds])).toEqual([
      ['Magic logs', 'match', ['held']]
    ]);
    // The label and the wiki link agree on the catalogue's current name.
    expect(res.body.warnings[0].wiki_url).toBe('https://runescape.wiki/w/Magic%20logs');
  });

  it('warns a watched item whose stored name the catalogue has since renamed (#969)', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/shark-tuning',
      title: 'Shark tuning',
      pub_date: daysAgo(4),
      page_name: 'Update:Shark tuning',
      page_title: 'Shark tuning',
      page_text: 'Raw shark catches improved across the board.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    // Watched as 'Old shark'; 383 resolves to 'Raw shark' in the catalogue.
    seedWatch(383, 'Old shark', 1);

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.item_name, w.match, w.kinds])).toEqual([
      ['Raw shark', 'match', ['watched']]
    ]);
  });

  it('a stored name the identity does not cover still matches, and the label stays the catalogue name (#969)', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/shark-demand',
      title: 'Shark demand',
      pub_date: daysAgo(2),
      page_name: 'Update:Shark demand',
      page_title: 'Shark demand',
      page_text: 'Sharks see a drop in demand this month.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    // Held under the player's own shorthand 'Shark' (383 resolves to
    // 'Raw shark'): the identity phrase 'raw shark' is absent from the page,
    // the stored phrase catches it (short name: candidate), and the served
    // label still resolves to the catalogue name.
    seedTrade(383, 'Shark', 'buy', 5, 100, daysAgo(1));

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.item_name, w.match, w.kinds])).toEqual([
      ['Raw shark', 'candidate', ['held']]
    ]);
  });

  // Issue #1016: the route resolves names through the service's shared byId
  // index (one O(1) lookup per target) instead of rebuilding a name map over
  // the whole catalogue per request. byId is keyed Number(item.id) while the
  // route's ids are canonical strings, so a stored '04151' still resolves 4151.
  it('resolves names from the shared catalogue index without walking the catalogue (#1016)', async () => {
    // The beforeEach starts cold: this test needs the catalogue's index.
    weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/abyssal-whip-tuning',
      title: 'Abyssal whip tuning',
      pub_date: daysAgo(2),
      page_name: 'Update:Abyssal whip tuning',
      page_title: 'Abyssal whip tuning',
      page_text: 'The abyssal whip special attack changed this week.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    // Stored with leading zeros and under a name the catalogue no longer
    // carries: only the index lookup resolves the current name.
    seedWatch('04151', 'Old whip', 1);

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.api_item_id, w.item_name])).toEqual([['4151', 'Abyssal whip']]);
    // The catalogue array itself is never walked: the service's index is the
    // one source of names.
    expect(weirdgloop.getItemMappingCached).not.toHaveBeenCalled();
    expect(weirdgloop.getItemIndexCached).toHaveBeenCalled();
  });

  // Issue #1016: an item seen from more than one source keeps every stored
  // spelling as a match phrase, not just the first. The identity name stays
  // the first spelling (the display fallback), so the warning is labelled
  // 'Dragonstone bolts' even when the page carries the trade's 'Dstone bolts'.
  it('matches every stored spelling an item carries across sources (#1016)', async () => {
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/dragonstone-tuning',
      title: 'Dragonstone tuning',
      pub_date: daysAgo(2),
      page_name: 'Update:Dragonstone tuning',
      page_title: 'Dragonstone tuning',
      page_text: 'Dstone bolts gained a new effect.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    seedWatch(9342, 'Dragonstone bolts', 1);
    seedTrade(9342, 'Dstone bolts', 'buy', 500, 900, daysAgo(1));

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.item_name, w.match, w.kinds])).toEqual([
      ['Dragonstone bolts', 'match', ['held', 'watched']]
    ]);
  });

  it('keeps stored-name matching for an id the catalogue does not resolve, even with a warm catalogue (#969)', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/dragonstone-tuning',
      title: 'Dragonstone tuning',
      pub_date: daysAgo(2),
      page_name: 'Update:Dragonstone tuning',
      page_title: 'Dragonstone tuning',
      page_text: 'Dragonstone bolts gained a new effect.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    // 9342 is not in the fixture catalogue: the stored name is all the target
    // has, and it still matches as before.
    seedTrade(9342, 'Dragonstone bolts', 'buy', 500, 900, daysAgo(1));

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.item_name, w.match, w.kinds])).toEqual([
      ['Dragonstone bolts', 'match', ['held']]
    ]);
    // A stored real item name is a page title even when the id never
    // resolves: the legitimate fallback keeps its link.
    expect(res.body.warnings[0].wiki_url).toBe('https://runescape.wiki/w/Dragonstone%20bolts');
  });

  // Issue #1040: the warnings' wiki link follows the same rule the portfolio
  // snapshot set (#1004) - a stored name made only of digits is a stored item
  // id, not a page title.
  it('serves no wiki link for a stored bare-digit name (a stored id, not a page title)', async () => {
    // The offer-reader ingest stores the bare id as item_name when the
    // catalogue was cold at capture time (routes/trades.js), and this id
    // never resolves: the label may honestly stay the id, but a link built
    // from it would be a page that does not exist.
    // The route reads the shared index; a cold catalogue is a null index.
    const indexImpl = weirdgloop.getItemIndexCached.getMockImplementation();
    weirdgloop.getItemIndexCached.mockReturnValue(null);
    try {
      seedJoinedAnnouncement({
        guid: 'https://secure.runescape.com/m=news/item-204-tuning',
        title: 'Item 204 tuning',
        pub_date: daysAgo(2),
        page_name: 'Update:Item 204 tuning',
        page_title: 'Item 204 tuning',
        page_text: 'The drop rate of item 204 changed this week.',
        fetched_at: '2026-12-19T00:00:00.000Z'
      });
      seedTrade(204, '204', 'buy', 1, 100, daysAgo(1));

      const res = await request(app).get('/api/news/warnings');
      expect(res.status).toBe(200);
      expect(res.body.warnings.map((w) => [w.item_name, w.wiki_url])).toEqual([['204', null]]);
    } finally {
      weirdgloop.getItemIndexCached.mockImplementation(indexImpl);
    }
  });

  it('keeps the catalogue name\'s wiki link for a resolved id stored as bare digits', async () => {
    weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/abyssal-whip-tuning',
      title: 'Abyssal whip tuning',
      pub_date: daysAgo(2),
      page_name: 'Update:Abyssal whip tuning',
      page_title: 'Abyssal whip tuning',
      page_text: 'The abyssal whip special attack changed this week.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    // Stored as the bare id; 4151 resolves to 'Abyssal whip' in the catalogue.
    seedTrade(4151, '4151', 'buy', 1, 100, daysAgo(1));

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.item_name, w.wiki_url])).toEqual([
      ['Abyssal whip', 'https://runescape.wiki/w/Abyssal%20whip']
    ]);
  });

  // Regression for a catalogue implementation leaking out of a test above:
  // clearAllMocks clears calls, never implementations (the neighbouring test
  // that stubs a failed catalogue restores its own for exactly that reason),
  // so a test that warms getItemMapping used to hand its catalogue to every
  // later test. This test means to prove the COLD path - the stored name kept
  // when the catalogue is unavailable - and it runs after every warming test,
  // so its premise is asserted first: if a warm catalogue is still installed,
  // 4151 resolves to 'Abyssal whip' and the result below would describe a warm
  // catalogue while claiming a cold one.
  it('keeps the stored name for a resolvable id when the catalogue is cold', async () => {
    // Both reads are cold after the beforeEach reset: only a leaked
    // mockResolvedValue warms them.
    expect(weirdgloop.getItemMappingCached()).toBeNull();
    expect(weirdgloop.getItemIndexCached()).toBeNull();
    seedJoinedAnnouncement({
      guid: 'https://secure.runescape.com/m=news/old-whip-tuning',
      title: 'Old whip tuning',
      pub_date: daysAgo(2),
      page_name: 'Update:Old whip tuning',
      page_title: 'Old whip tuning',
      page_text: 'The old whip special attack changed this week.',
      fetched_at: '2026-12-19T00:00:00.000Z'
    });
    // 4151 is in the fixture catalogue: a warm catalogue renames it.
    seedTrade(4151, 'Old whip', 'buy', 1, 100, daysAgo(1));

    const res = await request(app).get('/api/news/warnings');
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => [w.item_name, w.match, w.kinds])).toEqual([
      ['Old whip', 'match', ['held']]
    ]);
    expect(res.body.warnings[0].wiki_url).toBe('https://runescape.wiki/w/Old%20whip');
  });
});
