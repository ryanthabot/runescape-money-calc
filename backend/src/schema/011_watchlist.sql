-- Watchlist: ordered items the player is tracking (Goal 6). Flat list, one
-- row per item, no quantities/groups. Additive only; re-runnable.
CREATE TABLE IF NOT EXISTS watchlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  api_item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  note TEXT DEFAULT NULL,
  position INTEGER NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_api_item_id ON watchlist(api_item_id);
CREATE INDEX IF NOT EXISTS idx_watchlist_position ON watchlist(position);
