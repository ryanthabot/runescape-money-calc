-- Canonical wiki page titles resolved through the MediaWiki API (issue #61).
--
-- Methods and guides store requirements as plain { type, label } labels. This
-- table remembers, for each candidate title derived from such a label, the
-- canonical title and page id the wiki returns after redirects, plus whether
-- the page is missing. Survives restarts so the read path never calls the wiki.
CREATE TABLE IF NOT EXISTS wiki_titles (
  input_title TEXT PRIMARY KEY,
  title TEXT,
  page_id INTEGER,
  missing INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT
);