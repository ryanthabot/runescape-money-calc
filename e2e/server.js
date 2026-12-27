// Starts the real backend for the end-to-end suite with every upstream
// request intercepted from fixtures: a test run must never reach
// runescape.wiki, weirdgloop.org or any other host.
const fs = require('fs');
const path = require('path');
const nock = require('nock');

const mapping = require('./fixtures/rs-mapping.json');
const gePrices = require('./fixtures/ge-prices-by-ids.json');
const geVolumes = require('./fixtures/ge-volumes.json');
const latestPrices = require('./fixtures/latest-prices.json');
const liveLatest = require('../backend/test/fixtures/rs-live-latest.json');
const live5m = require('../backend/test/fixtures/rs-live-5m.json');
const live1h = require('../backend/test/fixtures/rs-live-1h.json');
const marketIndexes = require('./fixtures/market-indexes.json');
const newsFeedRecorded = fs.readFileSync(path.join(__dirname, 'fixtures', 'news-feed.rss'), 'utf8');
const updateBucket = require('./fixtures/update-bucket.json');
const updatePageHtml = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'update-page-frost-foundry.html'),
  'utf8'
);
const doubleXpDecoyHtml = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'update-page-double-xp-decoy.html'),
  'utf8'
);
const UPDATE_PAGE = 'Update:Winter Update: The Frost Foundry';
const DOUBLE_XP_DECOY_PAGE = 'Update:Double XP Weekend Returns';

// The warnings route (backend/src/routes/news.js) checks only announcements
// published in the last 90 days, and news-warnings.spec.js asserts the served
// announcements are checked — so the recorded feed's December pubDates are
// recomputed at startup (#929): the joined Frost Foundry post five days back,
// the unjoined Double XP post six, keeping their recorded order and the
// recorded feed's shape otherwise. The join needs a candidate Update page on
// each announcement's own UTC day, so the two stand-in bucket rows move with
// them: the Frost Foundry page onto the first post's day, and a decoy page
// that embeds the Frost Foundry post (never the Double XP one) onto the
// second's, so the unjoined case fetches and scans a page instead of finding
// an empty day (#1037). The fixture file keeps the recorded December dates for
// provenance.
const DAY_MS = 24 * 60 * 60 * 1000;
function rfc1123(date) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${days[date.getUTCDay()]}, ${pad(date.getUTCDate())} ${months[date.getUTCMonth()]} ` +
    `${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} GMT`
  );
}
const frostFoundryPubDate = rfc1123(new Date(Date.now() - 5 * DAY_MS));
const doubleXpPubDate = rfc1123(new Date(Date.now() - 6 * DAY_MS));
// One global pass over the pubDate elements: the callback consumes the next
// computed date per match, in the feed's own item order — Frost Foundry
// first, Double XP second.
const feedPubDates = [frostFoundryPubDate, doubleXpPubDate];
let feedPubDateIndex = 0;
const newsFeed = newsFeedRecorded
  .replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, `<lastBuildDate>${rfc1123(new Date(Date.now()))}</lastBuildDate>`)
  .replace(/<pubDate>[^<]*<\/pubDate>/g, () => `<pubDate>${feedPubDates[feedPubDateIndex++]}</pubDate>`);
const servedPubDates = newsFeed.match(/<pubDate>[^<]*<\/pubDate>/g) || [];
if (
  servedPubDates.length !== 2 ||
  servedPubDates[0] !== `<pubDate>${frostFoundryPubDate}</pubDate>` ||
  servedPubDates[1] !== `<pubDate>${doubleXpPubDate}</pubDate>`
) {
  throw new Error('e2e news feed fixture lost its <pubDate> elements — the warnings dates went stale');
}
// Pin one stand-in bucket row to the UTC day of a served announcement.
function pinToDay(row, pubDate) {
  const day = new Date(Date.parse(pubDate));
  row.date = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) / 1000;
  row.year = day.getUTCFullYear();
  row.month = day.getUTCMonth() + 1;
  row.day = day.getUTCDate();
}
pinToDay(updateBucket.rows[0], frostFoundryPubDate);
pinToDay(updateBucket.rows[1], doubleXpPubDate);

const PRICE_MODULE = 'Module:GEPricesByIDs/data.json';
const VOLUME_MODULE = 'Module:GEVolumes/data.json';

// The seasonal calendar harvest's listing pages, derived from the shipped
// calendar itself (the same wiki_url -> page title rule the harvest uses), and
// one dated table every one of them answers with.
const seasonalEvents = require('../backend/src/data/seasonal-events');
const SEASONAL_TITLES = new Set(
  seasonalEvents.event_types.map((type) => {
    const pathname = new URL(type.wiki_url).pathname;
    const marker = pathname.startsWith('/wiki/') ? '/wiki/' : '/w/';
    return decodeURIComponent(pathname.slice(marker.length)).replace(/_/g, ' ');
  })
);
const SEASONAL_TABLE = `{| class="wikitable"
! Start date
! End date
|-
| [[8 December]] [[2026]] || [[3 January]] [[2027]]
|}`;

// Any host without an interceptor below fails the request instead of
// letting it out of the machine.
nock.disableNetConnect();

// RS3 item catalogue: the mapping API carries the item fields.
nock('https://prices.runescape.wiki')
  .persist()
  .get('/api/v2/rs/mapping')
  .reply(200, mapping);

// Real-time reported-trade feed: the three bulk endpoints.
nock('https://prices.runescape.wiki')
  .persist()
  .get('/api/v2/rs/latest')
  .reply(200, liveLatest);
nock('https://prices.runescape.wiki')
  .persist()
  .get('/api/v2/rs/5m')
  .reply(200, live5m);
nock('https://prices.runescape.wiki')
  .persist()
  .get('/api/v2/rs/1h')
  .reply(200, live1h);

// The wiki API serves the GE bulk modules (prices and volumes), the methods
// harvest's Bucket queries and a guide sync: answer every shape from fixtures.
nock('https://runescape.wiki')
  .persist()
  .get('/api.php')
  .query(true)
  .reply((uri) => {
    const url = new URL(uri, 'https://runescape.wiki');
    const action = url.searchParams.get('action');
    const page = url.searchParams.get('page');
    if (page === PRICE_MODULE) {
      return [200, { parse: { wikitext: JSON.stringify(gePrices) } }];
    }
    if (page === VOLUME_MODULE) {
      return [200, { parse: { wikitext: JSON.stringify(geVolumes) } }];
    }
    if (action === 'bucket') {
      // The update index is the one bucket with rows: the announcement join
      // needs a candidate page on the announcement's UTC day. Every other
      // harvest keeps the empty answer it had before.
      const query = url.searchParams.get('query') || '';
      if (query.startsWith("bucket('update')")) return [200, { bucket: updateBucket.rows }];
      return [200, { bucket: [] }];
    }
    if (url.searchParams.get('list') === 'embeddedin') {
      return [200, { query: { embeddedin: [] } }];
    }
    // The seasonal calendar harvest reads each event type's listing page at
    // startup. Answer them with one stand-in dated window so the pass finds
    // rows and completes instead of recording an error in the background; the
    // shipped calendar file stays the baseline the read route merges under.
    if (action === 'parse' && SEASONAL_TITLES.has(page)) {
      return [200, { parse: { wikitext: SEASONAL_TABLE, text: '' } }];
    }
    // The announcement join fetches a candidate Update page's rendered text,
    // then matches the official post URL embedded in it against the RSS item.
    if (action === 'parse' && page === UPDATE_PAGE) {
      return [200, { parse: { title: UPDATE_PAGE, pageid: 1158755, text: updatePageHtml } }];
    }
    // The Double XP post's same-day decoy: it embeds the Frost Foundry post,
    // never the Double XP one, so the join's fetch-and-scan finds no match.
    if (action === 'parse' && page === DOUBLE_XP_DECOY_PAGE) {
      return [200, { parse: { title: DOUBLE_XP_DECOY_PAGE, pageid: 1158756, text: doubleXpDecoyHtml } }];
    }
    if (action === 'parse') return [200, { parse: { wikitext: '', text: '' } }];
    if (action === 'query' && url.searchParams.get('titles')) {
      return [200, { query: { pages: [] } }];
    }
    return [200, {}];
  });

// Jagex's documented Grand Exchange catalogue: the startup harvest's walk
// answers from the recorded page shape. Category 1 (Ammo) documents 6 items
// under 'a'; every other category and letter is empty, so the walk is bounded
// (51 category-count requests + one items page).
const geCataloguePage = require('./fixtures/ge-catalogue-items.json');
const GE_EMPTY_ALPHA = ['#', ...'abcdefghijklmnopqrstuvwxyz'].map((letter) => ({
  letter,
  items: 0
}));
const GE_AMMO_ALPHA = GE_EMPTY_ALPHA.map((entry) =>
  entry.letter === 'a' ? { letter: 'a', items: 6 } : entry
);
nock('https://secure.runescape.com')
  .persist()
  .get('/m=itemdb_rs/api/catalogue/category.json')
  .query(true)
  .reply((uri) => {
    const category = new URL(uri, 'https://secure.runescape.com').searchParams.get('category');
    return [200, { types: [], alpha: category === '1' ? GE_AMMO_ALPHA : GE_EMPTY_ALPHA }];
  });
nock('https://secure.runescape.com')
  .persist()
  .get('/m=itemdb_rs/api/catalogue/items.json')
  .query(true)
  .reply((uri) => {
    const url = new URL(uri, 'https://secure.runescape.com');
    const matches =
      url.searchParams.get('category') === '1' &&
      url.searchParams.get('alpha') === 'a' &&
      url.searchParams.get('page') === '1';
    return [200, matches ? geCataloguePage : { total: 0, items: [] }];
  });

// Jagex's official news feed: the startup refresh harvests it into the local
// news store. Answer it with a small recorded RSS document so the harvest
// completes and stores rows instead of failing in the background.
nock('https://secure.runescape.com')
  .persist()
  .get('/m=news/latest_news.rss')
  .reply(200, newsFeed, { 'Content-Type': 'application/rss+xml' });

// WeirdGloop exchange history: latest prices for items and market indexes,
// and the 90-day bootstrap series (index series are objects, item series []).
const exchange = nock('https://api.weirdgloop.org').persist();
exchange
  .get('/exchange/history/rs/latest')
  .query(true)
  .reply(200, (uri) => {
    const ids = (new URL(uri, 'https://api.weirdgloop.org').searchParams.get('id') || '').split(',');
    const body = {};
    for (const id of ids) {
      // The real feed carries each entry's own ISO timestamp (the instant the
      // price was recorded at); items answer with a fresh one so the views
      // that age a figure exercise the feed-instant path, not just the
      // catalogue fallback.
      if (latestPrices[id] !== undefined) body[id] = { price: latestPrices[id], timestamp: new Date().toISOString() };
      else if (marketIndexes.latest[id] !== undefined) body[id] = marketIndexes.latest[id];
    }
    return body;
  });
const last90dFixture = require('./fixtures/last90d-4151.json');
exchange
  .get('/exchange/history/rs/last90d')
  .query(true)
  .reply(200, (uri) => {
    const id = new URL(uri, 'https://api.weirdgloop.org').searchParams.get('id') || '';
    if (marketIndexes.series[id]) return { [id]: marketIndexes.series[id] };
    if (last90dFixture[id]) return { [id]: last90dFixture[id] };
    return {};
  });

const { startServer } = require('../backend/src/index');

startServer().catch((error) => {
  console.error('E2E backend failed to start:', error);
  process.exit(1);
});
