const { test, expect } = require('./fixtures');
const { resolvePorts } = require('./ports');

// The backend this run started. The config pins the probed ports in the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

// The first announcement of e2e/fixtures/news-feed.rss, and the wiki Update
// page e2e/server.js answers for it. The page text embeds the rs.runescape.com
// spelling of the post while the feed carries the secure.runescape.com one:
// the join matches on the slug, not the host.
const ANNOUNCEMENT = {
  title: 'Winter Update: The Frost Foundry',
  link: 'https://secure.runescape.com/m=news/winter-update-frost-foundry'
};
const UPDATE_PAGE = {
  title: 'Winter Update: The Frost Foundry',
  url: 'https://runescape.wiki/w/Update:Winter%20Update:%20The%20Frost%20Foundry',
  matched_url: 'https://rs.runescape.com/news/19780-winter-update-frost-foundry'
};

// Held trades: the page text mentions the godsword, never the whip. The
// trades replay compares traded_at pairwise (the held set has no window), but
// the seeds stay on the run's clock like the rest of the warnings fixtures,
// which e2e/server.js derives at startup (#929).
const TRADED_AT = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
const MENTIONED = {
  item_name: 'Saradomin godsword',
  api_item_id: 11698,
  direction: 'buy',
  quantity: 1,
  price_each: 1000000,
  traded_at: TRADED_AT
};
const UNMENTIONED = {
  item_name: 'Abyssal whip',
  api_item_id: 4151,
  direction: 'buy',
  quantity: 1,
  price_each: 1600000,
  traded_at: TRADED_AT
};

async function getJson(request, path) {
  const res = await request.get(`${API}${path}`);
  expect(res.status()).toBe(200);
  return res.json();
}

// The startup harvests are fire-and-forget, so each wait below polls the
// harvest's own status endpoint instead of racing it (as news.spec.js does).
test('a joined Update page warns about held items it mentions', async ({ request }) => {
  const seededIds = [];
  try {
    for (const trade of [MENTIONED, UNMENTIONED]) {
      const created = await request.post(`${API}/api/trades`, { data: trade });
      expect(created.status()).toBe(201);
      seededIds.push((await created.json()).trade.id);
    }

    // The join reads the stored announcements: wait for the feed first.
    await expect
      .poll(async () => (await getJson(request, '/api/news/harvest-status')).status, {
        timeout: 30_000
      })
      .toMatch(/^(done|error)$/);
    expect((await getJson(request, '/api/news/harvest-status')).status).toBe('done');

    // Let the startup index sweep and any join it chained settle.
    await expect
      .poll(
        async () => {
          const status = await getJson(request, '/api/news/updates/harvest-status');
          return { harvest: status.status, join: status.join.status };
        },
        { timeout: 30_000 }
      )
      .toEqual({
        harvest: expect.stringMatching(/^(done|error)$/),
        join: expect.stringMatching(/^(done|error)$/)
      });

    const before = (await getJson(request, '/api/news/updates/harvest-status')).join.last_run;

    // Re-run the index sweep now that the announcements are stored: the
    // startup join may have raced the news harvest, and the join counters are
    // the last run's, not a total. Polling last_run pins that new run.
    const started = await request.post(`${API}/api/news/updates/harvest`);
    expect(started.status()).toBe(202);
    await expect
      .poll(
        async () => {
          const { join } = await getJson(request, '/api/news/updates/harvest-status');
          return join.status === 'done' && join.last_run !== before;
        },
        { timeout: 30_000 }
      )
      .toBe(true);

    const answer = await getJson(request, '/api/news/warnings');

    // Only the Frost Foundry announcement has a matching Update page. The
    // Double XP post carries the secure.runescape.com/m=news spelling the
    // join resolves slugs from (backend/test/e2eNewsFeedFixture.test.js pins
    // that), so its unjoined classification is the no-embed branch — no
    // Update page embeds its slug — never the unreadable-address skip (#953).
    expect(answer.announcements_checked).toBe(1);
    expect(answer.unjoined.map((row) => row.title)).toEqual(['Double XP Weekend Returns']);

    expect(answer.warnings).toHaveLength(1);
    const warning = answer.warnings[0];
    expect(warning).toMatchObject({
      api_item_id: '11698',
      item_name: 'Saradomin godsword',
      wiki_url: 'https://runescape.wiki/w/Saradomin%20godsword',
      match: 'match',
      announcement: {
        title: ANNOUNCEMENT.title,
        link: ANNOUNCEMENT.link,
        category: 'Game Updates'
      },
      update_page: {
        title: UPDATE_PAGE.title,
        url: UPDATE_PAGE.url,
        matched_url: UPDATE_PAGE.matched_url
      }
    });
    expect(warning.kinds).toContain('held');
    expect(warning.update_page.fetched_at).toEqual(expect.any(String));
    // The route checks only announcements inside its 90-day window: the
    // served pubDate must sit inside it at this run's clock, well away from
    // the edge, not pinned to a calendar date (#929).
    expect(warning.announcement.age_seconds).toBeGreaterThan(0);
    expect(warning.announcement.age_seconds).toBeLessThan(90 * 24 * 60 * 60);

    // The held item the page text never mentions produced no warning.
    expect(answer.warnings.map((row) => row.item_name)).not.toContain('Abyssal whip');
  } finally {
    for (const id of seededIds) {
      try {
        await request.delete(`${API}/api/trades/${id}`);
      } catch (error) {
        console.warn('news-warnings: cleanup failed:', error.message);
      }
    }
  }
});
