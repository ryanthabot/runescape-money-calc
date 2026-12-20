-- The wiki's Update index (Goal 9): every page in the wiki's Update namespace,
-- harvested from the `update` Bucket that Module:Update fills (page_name, unix
-- date, type, year, month, day — back to 2004). Accumulates across refreshes,
-- keyed by the page's own name, so re-running never duplicates and a row the
-- bucket misses one sweep keeps its place. The rendered page text and the
-- official news-post URLs a page embeds are cached here later, by the
-- announcement join (services/updateHarvest.js joinNewsUpdates) — never by the
-- index sweep itself. Additive only; re-runnable.
CREATE TABLE IF NOT EXISTS wiki_updates (
  page_name TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT,
  update_date INTEGER,
  wiki_url TEXT NOT NULL,
  page_text TEXT,
  official_urls_json TEXT,
  text_fetched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wiki_updates_date ON wiki_updates(update_date);

-- The join: a stored announcement (news_items.guid) to the wiki Update page
-- whose rendered text embeds the announcement's official news post URL exactly
-- (never keyword scoring). One row per announcement; never deleted — the store
-- only accumulates, like the indexes it sits between.
CREATE TABLE IF NOT EXISTS announcement_updates (
  guid TEXT PRIMARY KEY,
  page_name TEXT NOT NULL,
  matched_url TEXT,
  joined_at TEXT NOT NULL DEFAULT (datetime('now'))
);
