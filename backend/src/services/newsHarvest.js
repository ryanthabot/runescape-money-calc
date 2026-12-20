// Harvests Jagex's official RuneScape news RSS feed into the local
// `news_items` store (Goal 9). The feed is RSS 2.0 with a short recent
// window; the store accumulates across refreshes, so older announcements are
// never lost and the app never claims coverage it does not have.
//
// Every outbound request goes through upstreamPolite.politeGet (shared
// politeness budget, identifying User-Agent, 429 handling). Status/counters
// live in harvest_meta under news_* keys; runs are fire-and-forget safe
// (errors are logged and recorded, never thrown).

const { politeGet } = require('./upstreamPolite');
const { joinNewsUpdates } = require('./updateHarvest');
const { getDatabase } = require('../models/database');

const NEWS_FEED_URL = 'https://secure.runescape.com/m=news/latest_news.rss';

// Feed ttl is 30 minutes; used when the feed omits <ttl> or it is invalid.
const DEFAULT_TTL_MINUTES = 30;
const DEFAULT_TTL_MS = DEFAULT_TTL_MINUTES * 60 * 1000;

let currentRun = null;

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function getMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function getMetaInt(db, key) {
  const parsed = Number(getMetaValue(db, key));
  return Number.isFinite(parsed) ? parsed : 0;
}

// Strip CDATA wrappers and trim.
function cleanText(raw) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw).trim();
  s = s.replace(/^<!\[CDATA\[/i, '').replace(/\]\]>$/i, '').trim();
  return s;
}

function getTag(block, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i');
  const m = block.match(re);
  return m ? cleanText(m[1]) : '';
}

function getAttr(block, tag, attr) {
  const re = new RegExp(`<${tag}\\b[^>]*?\\b${attr}\\s*=\\s*["']([^"']*)["']`, 'i');
  const m = block.match(re);
  return m ? m[1].trim() : '';
}

function parsePubDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function parseItems(xml) {
  const items = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const title = getTag(block, 'title');
    const link = getTag(block, 'link');
    const guid = getTag(block, 'guid') || link;
    const description = getTag(block, 'description');
    const category = getTag(block, 'category');
    const pubDate = parsePubDate(getTag(block, 'pubDate'));
    const enclosure = getAttr(block, 'enclosure', 'url');
    if (!guid || !title) continue;
    items.push({
      guid,
      title,
      description: description || null,
      category: category || null,
      link: link || null,
      pub_date: pubDate,
      enclosure_url: enclosure || null
    });
  }
  return items;
}

function parseTtl(xml) {
  const m = xml.match(/<ttl>\s*(\d+)\s*<\/ttl>/i);
  if (!m) return DEFAULT_TTL_MINUTES;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TTL_MINUTES;
}

async function performHarvest() {
  const db = getDatabase();
  setMeta(db, 'news_status', 'running');
  setMeta(db, 'news_progress', 0);

  const response = await politeGet(NEWS_FEED_URL);
  const xml = typeof response.data === 'string' ? response.data : String(response.data || '');
  // A 200 is not proof of a feed: an error page or a truncated body parses to
  // no items. Reject it into the failure path so the store keeps its rows and
  // the status records the error instead of a fake empty harvest.
  if (!/<rss\b/i.test(xml) || !/<channel\b/i.test(xml)) {
    throw new Error('News feed response is not an RSS document');
  }
  const items = parseItems(xml);
  if (items.length === 0) {
    throw new Error('News feed response contained no items');
  }
  const ttlMinutes = parseTtl(xml);

  const upsert = db.prepare(
    `INSERT INTO news_items (guid, title, description, category, link, pub_date, enclosure_url)
     VALUES (@guid, @title, @description, @category, @link, @pub_date, @enclosure_url)
     ON CONFLICT(guid) DO UPDATE SET
       title = excluded.title,
       description = excluded.description,
       category = excluded.category,
       link = excluded.link,
       pub_date = excluded.pub_date,
       enclosure_url = excluded.enclosure_url`
  );

  const tx = db.transaction(() => {
    for (const item of items) upsert.run(item);
  });
  tx();

  setMeta(db, 'news_imported', items.length);
  setMeta(db, 'news_progress', items.length);
  setMeta(db, 'news_ttl', ttlMinutes);
  setMeta(db, 'news_last_harvest', new Date().toISOString());
  setMeta(db, 'news_status', 'done');
}

function runNewsHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    // After a clean feed upsert, retry the announcement -> Update page join
    // (updateHarvest.joinNewsUpdates never rejects: its own failures land in
    // news_join_status, so a join error must not mark the feed run failed).
    .then(async () => {
      await joinNewsUpdates();
    })
    .catch((error) => {
      console.error('News harvest failed:', error && error.message);
      try {
        setMeta(getDatabase(), 'news_status', 'error');
      } catch (metaError) {
        console.error('News harvest status update failed:', metaError && metaError.message);
      }
    })
    .finally(() => {
      currentRun = null;
    });
  return currentRun;
}

function isRunning() {
  return currentRun !== null;
}

function getNewsHarvestStatus() {
  const db = getDatabase();
  let status = getMetaValue(db, 'news_status') || 'idle';
  if (status === 'running' && !currentRun) status = 'error';
  if (currentRun) status = 'running';
  const ttlMinutes = getMetaInt(db, 'news_ttl') || DEFAULT_TTL_MINUTES;
  return {
    status,
    imported: getMetaInt(db, 'news_imported'),
    progress: getMetaInt(db, 'news_progress'),
    last_harvest: getMetaValue(db, 'news_last_harvest'),
    ttl_minutes: ttlMinutes
  };
}

// Staleness helper used by wikiRefresh: a missing or older-than-ttl stamp is stale.
function isStale(iso, ttlMinutes) {
  if (!iso) return true;
  const ttl = (ttlMinutes || DEFAULT_TTL_MINUTES) * 60 * 1000;
  const ageMs = Date.now() - Date.parse(iso);
  return !Number.isFinite(ageMs) || ageMs > ttl;
}

module.exports = {
  runNewsHarvest,
  isRunning,
  getNewsHarvestStatus,
  isStale,
  NEWS_FEED_URL,
  DEFAULT_TTL_MINUTES,
  DEFAULT_TTL_MS
};