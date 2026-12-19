-- Player-chosen item nicknames, searched beside the shipped community list
-- (backend/src/data/item-nicknames.json). Additive only; re-runnable.

CREATE TABLE IF NOT EXISTS item_nicknames (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  api_item_id TEXT NOT NULL,
  nickname TEXT NOT NULL COLLATE NOCASE,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_item_nicknames_nickname ON item_nicknames(nickname COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_item_nicknames_api_item_id ON item_nicknames(api_item_id);
