-- Watchlist: the player's ordered tracked items with an optional note
-- (Vision Goal 6). One row per item; `position` is the manual order key and
-- `api_item_id` is the item's identity, so the same item cannot be watched
-- twice. Additive only; re-runnable.

CREATE TABLE IF NOT EXISTS watchlist (
  api_item_id TEXT PRIMARY KEY,
  note TEXT DEFAULT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_watchlist_position ON watchlist(position);
