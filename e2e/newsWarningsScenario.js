const { expect } = require('@playwright/test');
const path = require('path');
const { deleteSeededTrades } = require('./tradesCleanup');

// better-sqlite3 is a backend dependency: resolve it from there and open the
// run's database read-only. The backend's own database module is a singleton,
// and the clock-advanced pass runs a second server on its own data directory,
// so the scenario must read the directory it is given, never a cached handle.
const Database = require(require.resolve('better-sqlite3', { paths: [path.join(__dirname, '..', 'backend')] }));

const DECOY_PAGE = 'Update:Double XP Weekend Returns';
const FROST_FOUNDRY_OFFICIAL_URL = 'https://rs.runescape.com/news/19780-winter-update-frost-foundry';

function readUpdatePage(dataDir, pageName) {
  const db = new Database(path.join(dataDir, 'runescape_calc.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare('SELECT official_urls_json, text_fetched_at FROM wiki_updates WHERE page_name = ?').get(pageName);
  } finally {
    db.close();
  }
}

// The news-warnings scenario as one async pass over a Playwright
// APIRequestContext and the backend base URL. Both e2e passes share this body
// so the clock-advanced guard (news-warnings-clock.spec.js) checks exactly
// what the normal spec asserts, against a backend whose clock sits years past
// the warnings window (#972): a served pubDate re-pinned to a literal
// calendar date is stale there the day the pin lands, and these assertions
// fail at once instead of months later.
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

async function runNewsWarningsScenario(request, API, dataDir) {
  // Absolute URLs: the normal pass's `request` fixture is bound to the Vite
  // origin, so every read here targets the backend explicitly.
  async function getJson(path) {
    const res = await request.get(`${API}${path}`);
    expect(res.status()).toBe(200);
    return res.json();
  }

  const seededIds = [];
  try {
    for (const trade of [MENTIONED, UNMENTIONED]) {
      const created = await request.post(`${API}/api/trades`, { data: trade });
      expect(created.status()).toBe(201);
      seededIds.push((await created.json()).trade.id);
    }

    // The join reads the stored announcements: wait for the feed first.
    await expect
      .poll(async () => (await getJson('/api/news/harvest-status')).status, {
        timeout: 30_000
      })
      .toMatch(/^(done|error)$/);
    expect((await getJson('/api/news/harvest-status')).status).toBe('done');

    // Let the startup index sweep and any join it chained settle.
    await expect
      .poll(
        async () => {
          const status = await getJson('/api/news/updates/harvest-status');
          return { harvest: status.status, join: status.join.status };
        },
        { timeout: 30_000 }
      )
      .toEqual({
        harvest: expect.stringMatching(/^(done|error)$/),
        join: expect.stringMatching(/^(done|error)$/)
      });

    const before = (await getJson('/api/news/updates/harvest-status')).join.last_run;

    // Re-run the index sweep now that the announcements are stored: the
    // startup join may have raced the news harvest, and the join counters are
    // the last run's, not a total. Polling last_run pins that new run.
    const started = await request.post(`${API}/api/news/updates/harvest`);
    expect(started.status()).toBe(202);
    await expect
      .poll(
        async () => {
          const { join } = await getJson('/api/news/updates/harvest-status');
          return join.status === 'done' && join.last_run !== before;
        },
        { timeout: 30_000 }
      )
      .toBe(true);

    const answer = await getJson('/api/news/warnings');

    // Only the Frost Foundry announcement has a matching Update page. The
    // Double XP post carries the secure.runescape.com/m=news spelling the
    // join resolves slugs from (backend/test/e2eNewsFeedFixture.test.js pins
    // that), and its own UTC day carries a decoy Update page that embeds the
    // Frost Foundry post instead: the join fetches and scans that page, finds
    // no embed of the Double XP slug and leaves the post unjoined on the
    // no-embed branch (#953, #1037) — never the unreadable-address skip, and
    // never an empty-day lookup.
    expect(answer.announcements_checked).toBe(1);
    expect(answer.unjoined.map((row) => row.title)).toEqual(['Double XP Weekend Returns']);

    // The decoy page was really fetched and scanned: its cached text stamp
    // and embedded official URLs are the proof the no-embed branch ran, not
    // an empty day lookup. A join that skipped the day would leave both null.
    const decoy = readUpdatePage(dataDir, DECOY_PAGE);
    expect(decoy).toBeDefined();
    expect(decoy.text_fetched_at).toEqual(expect.any(String));
    expect(JSON.parse(decoy.official_urls_json)).toEqual([FROST_FOUNDRY_OFFICIAL_URL]);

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
    return answer;
  } finally {
    // Asserted cleanup (e2e/tradesCleanup.js, #1159): a cleanup DELETE that
    // fails fails the run with the URL in the message, instead of warning and
    // leaving the seeded trades in the shared throwaway database.
    await deleteSeededTrades({ request, ids: seededIds, baseUrl: API, label: 'news-warnings' });
  }
}

module.exports = { runNewsWarningsScenario };
