// Harvests the wiki's Update index (Goal 9) into the local `wiki_updates`
// store, and joins stored announcements to their wiki Update pages.
//
// The index comes from the wiki's `update` Bucket (Module:Update puts the unix
// date, type and year/month/day of every page in the Update namespace — about
// 5,145 rows back to 2004) through wikiBucket.fetchAllRows, whose every page
// start is reserved from the shared politeness budget. Rows upsert by
// page_name, the page's own stable identity; the store only accumulates, no
// deletion sweep. The bucket carries no official link, so the join fetches
// each candidate page's rendered text (politely, through the house wiki
// client) and caches it here: a candidate page is an index row dated the
// announcement's own UTC day, and the announcement joins the page whose
// rendered text embeds the announcement's official news post URL exactly
// (services/updateMatcher.officialPostSlug canonicalises the two host
// spellings; never keyword scoring). Announcements with no joined page stay
// unjoined and are retried by the next pass — page texts cache, so retries
// cost no new fetches.
//
// Wiki work starts only on the POST harvest route, the startup refresh
// (wikiRefresh.refreshUpdates) and the tail of the news harvest — never on a
// GET. Status/counters live in harvest_meta under wiki_updates_* and
// news_join_* keys; runs are fire-and-forget safe (errors are logged and
// recorded, never thrown).

const { fetchAllRows } = require('./wikiBucket');
const wiki = require('./wiki');
const updateMatcher = require('./updateMatcher');
const { getDatabase } = require('../models/database');

const UPDATE_BUCKET = 'update';
const UPDATE_SELECT = ['page_name', 'date', 'type', 'year', 'month', 'day'];
const UPDATE_PAGE_PREFIX = 'Update:';
const PAGE_SIZE = 500;

let currentRun = null;
let currentJoin = null;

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

// One bucket row -> one store row, or null for a row without its identity.
// The wiki module's type list is open-ended (Game update, Website update,
// Support, Technical, Behind the Scenes, Community, Feedback, Developer blog,
// ...), so the type is kept verbatim and never validated against a list.
function storeRowFromBucketRow(row) {
  const pageName = row && typeof row.page_name === 'string' ? row.page_name.trim() : '';
  if (!pageName) return null;
  const title = pageName.startsWith(UPDATE_PAGE_PREFIX)
    ? pageName.slice(UPDATE_PAGE_PREFIX.length)
    : pageName;
  const date = Number(row.date);
  return {
    page_name: pageName,
    title,
    type: typeof row.type === 'string' && row.type.trim() ? row.type.trim() : null,
    update_date: Number.isFinite(date) ? Math.round(date) : null,
    wiki_url: wiki.pageUrl(pageName)
  };
}

// ---------------------------------------------------------------------------
// The index sweep
// ---------------------------------------------------------------------------

async function performUpdateHarvest() {
  const db = getDatabase();
  setMeta(db, 'wiki_updates_status', 'running');
  setMeta(db, 'wiki_updates_progress', 0);

  const rows = await fetchAllRows(UPDATE_BUCKET, UPDATE_SELECT, {}, (done) => {
    try {
      setMeta(getDatabase(), 'wiki_updates_progress', done);
    } catch {
      // progress is advisory; the sweep must not die on its own counter
    }
  });
  if (!Array.isArray(rows)) {
    throw new Error('Update bucket response is not a row list');
  }
  const storeRows = rows.map(storeRowFromBucketRow).filter(Boolean);
  // A 200 that yields rows but none with a page name is UNREADABLE, not empty:
  // reading it as an empty index would still store nothing, but claiming a
  // clean sweep hides the break. Reject into the error path like the news
  // feed's no-items case.
  if (storeRows.length === 0) {
    throw new Error('Update bucket produced no usable rows');
  }

  // Upsert by page_name. The join's cached columns (page_text,
  // official_urls_json, text_fetched_at) are deliberately absent from both
  // branches: an index sweep never touches what the join cached.
  const upsert = db.prepare(
    `INSERT INTO wiki_updates (page_name, title, type, update_date, wiki_url)
     VALUES (@page_name, @title, @type, @update_date, @wiki_url)
     ON CONFLICT(page_name) DO UPDATE SET
       title = excluded.title,
       type = excluded.type,
       update_date = excluded.update_date,
       wiki_url = excluded.wiki_url`
  );
  const tx = db.transaction(() => {
    for (const row of storeRows) upsert.run(row);
  });
  tx();

  setMeta(db, 'wiki_updates_imported', storeRows.length);
  setMeta(db, 'wiki_updates_progress', storeRows.length);
  setMeta(db, 'wiki_updates_last_harvest', new Date().toISOString());
  setMeta(db, 'wiki_updates_status', 'done');
}

// Fire-and-forget safe, like every harvest: after a clean sweep it attempts
// the announcement join (which records its own errors separately), so a fresh
// install's first startup joins as soon as the index lands.
function runUpdateHarvest() {
  if (currentRun) return currentRun;
  currentRun = performUpdateHarvest()
    .then(() => joinNewsUpdates())
    .catch((error) => {
      console.error('Update index harvest failed:', error && error.message);
      try {
        setMeta(getDatabase(), 'wiki_updates_status', 'error');
      } catch (metaError) {
        console.error('Update harvest status update failed:', metaError && metaError.message);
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

function countRows(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM wiki_updates').get().n;
}

function getJoinStatus(db) {
  let status = getMetaValue(db, 'news_join_status') || 'idle';
  if (status === 'running' && !currentJoin) status = 'error';
  if (currentJoin) status = 'running';
  return {
    status,
    last_run: getMetaValue(db, 'news_join_last_run'),
    joined: getMetaInt(db, 'news_join_last_joined')
  };
}

function getUpdateHarvestStatus() {
  const db = getDatabase();
  let status = getMetaValue(db, 'wiki_updates_status') || 'idle';
  if (status === 'running' && !currentRun) status = 'error';
  if (currentRun) status = 'running';
  return {
    status,
    imported: getMetaInt(db, 'wiki_updates_imported'),
    progress: getMetaInt(db, 'wiki_updates_progress'),
    last_harvest: getMetaValue(db, 'wiki_updates_last_harvest'),
    rows_total: countRows(db),
    join: getJoinStatus(db)
  };
}

// ---------------------------------------------------------------------------
// The join: stored announcements -> their wiki Update pages
// ---------------------------------------------------------------------------

// The announcement's UTC day as [start, end) unix seconds — the wiki module
// stamps each Update page with the official post's own date, so the page to
// look for sits on the announcement's day. Candidates beyond that day are
// never fetched: the exact-URL rule decides, and this only bounds the politeness.
function utcDayRangeSeconds(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return { start: start / 1000, end: start / 1000 + 86400 };
}

// The cached columns are valid when the URLs JSON parses to an array; anything
// else (a hand-edited row, a partial write) refetches once and re-caches.
function cachedOfficialUrls(page) {
  if (typeof page.official_urls_json !== 'string' || !page.official_urls_json) return null;
  try {
    const parsed = JSON.parse(page.official_urls_json);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function fetchUpdatePageHtml(pageName) {
  const data = await wiki.apiGet({ action: 'parse', page: pageName, prop: 'text', redirects: 1 });
  const text = data && data.parse && typeof data.parse === 'object' ? data.parse.text : undefined;
  if (typeof text !== 'string' || !text) {
    throw new Error(`Unexpected parse response shape (wiki parse) for ${pageName}`);
  }
  return text;
}

async function performJoin() {
  const db = getDatabase();
  setMeta(db, 'news_join_status', 'running');

  const announcements = db
    .prepare(
      `SELECT n.guid, n.link, n.pub_date
       FROM news_items n
       LEFT JOIN announcement_updates a ON a.guid = n.guid
       WHERE a.guid IS NULL
       ORDER BY n.id ASC`
    )
    .all();

  let joined = 0;
  for (const announcement of announcements) {
    const slug = updateMatcher.officialPostSlug(announcement.link);
    const day = utcDayRangeSeconds(announcement.pub_date);
    // Without a readable post address or date there is nothing exact to join
    // on; the announcement stays unjoined rather than being guessed.
    if (!slug || day === null) continue;

    const candidates = db
      .prepare(
        `SELECT page_name, official_urls_json
         FROM wiki_updates
         WHERE update_date IS NOT NULL AND update_date >= ? AND update_date < ?
         ORDER BY page_name ASC`
      )
      .all(day.start, day.end);

    for (const page of candidates) {
      let urls = cachedOfficialUrls(page);
      if (urls === null) {
        const html = await fetchUpdatePageHtml(page.page_name);
        urls = updateMatcher.extractOfficialUrls(html);
        db.prepare(
          `UPDATE wiki_updates
           SET page_text = ?, official_urls_json = ?, text_fetched_at = ?
           WHERE page_name = ?`
        ).run(updateMatcher.htmlToText(html), JSON.stringify(urls), new Date().toISOString(), page.page_name);
      }
      const matched = urls.find((url) => updateMatcher.officialPostSlug(url) === slug);
      if (matched) {
        db.prepare(
          `INSERT INTO announcement_updates (guid, page_name, matched_url)
           VALUES (?, ?, ?)
           ON CONFLICT(guid) DO NOTHING`
        ).run(announcement.guid, page.page_name, matched);
        joined += 1;
        break;
      }
    }
  }

  setMeta(db, 'news_join_last_run', new Date().toISOString());
  setMeta(db, 'news_join_last_joined', joined);
  setMeta(db, 'news_join_status', 'done');
  return { joined, considered: announcements.length };
}

// Non-throwing by contract: a failed join is recorded, never surfaced as a
// news-harvest failure, and the next pass retries the announcements left.
function joinNewsUpdates() {
  if (currentJoin) return currentJoin;
  currentJoin = performJoin()
    .catch((error) => {
      console.error('Announcement join failed:', error && error.message);
      try {
        setMeta(getDatabase(), 'news_join_status', 'error');
      } catch (metaError) {
        console.error('Announcement join status update failed:', metaError && metaError.message);
      }
    })
    .finally(() => {
      currentJoin = null;
    });
  return currentJoin;
}

module.exports = {
  runUpdateHarvest,
  joinNewsUpdates,
  isRunning,
  getUpdateHarvestStatus,
  UPDATE_BUCKET,
  UPDATE_SELECT,
  PAGE_SIZE
};
