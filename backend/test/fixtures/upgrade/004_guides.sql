-- RS3 wiki money-making guides (Phase 4b).
--
-- Rows with origin='wiki' mirror a live wiki page identified by wiki_key
-- (the canonical MediaWiki page title). origin='copy' rows are user-made
-- duplicates of another guide (parent_id); they are fully editable and
-- deletable, and never refreshed from the wiki.
--
-- original_snapshot stores the untouched wiki values (JSON) the first time
-- a wiki row is edited, so modifications can be reset or kept across a
-- re-fetch from the wiki.

CREATE TABLE IF NOT EXISTS guides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wiki_key TEXT UNIQUE,            -- canonical wiki page/title identity (null for pure copies)
  origin TEXT NOT NULL DEFAULT 'wiki',   -- 'wiki' | 'copy'
  parent_id INTEGER,               -- set on duplicates
  name TEXT NOT NULL,
  category TEXT,
  members INTEGER,                 -- 1/0; null when the wiki page doesn't say
  profit_per_hour_stated REAL,     -- what the wiki claims (their math, not ours)
  requirements TEXT NOT NULL DEFAULT '[]',  -- JSON [{type, label}]
  description TEXT,
  wiki_url TEXT,
  raw_wikitext TEXT,               -- last fetched original (refresh anchor)
  wiki_fetched_at TEXT,
  is_modified INTEGER NOT NULL DEFAULT 0,
  original_snapshot TEXT,          -- JSON of pre-edit wiki values; null until first edit
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (parent_id) REFERENCES guides(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_guides_category ON guides(category);
CREATE INDEX IF NOT EXISTS idx_guides_origin ON guides(origin);

-- Key/value state for the background wiki sync (last_sync, sync_status,
-- sync_progress). Kept in the DB so the API reports state that survives a
-- restart of the sync loop within the process lifetime.
CREATE TABLE IF NOT EXISTS guides_sync (
  key TEXT PRIMARY KEY, value TEXT
);
