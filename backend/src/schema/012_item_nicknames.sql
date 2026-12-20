-- Player nicknames: short names the player gives to items ("my whip", "pvm
-- pot"). Foundation for nickname search (Vision Goal 5). Additive only;
-- re-runnable. Numbered 012 by allocation: parallel schema-changing pull
-- requests own 009-011 (player profile, drop tables, watchlist) and 013
-- (live-price archive). api_item_id is TEXT like saved_items and trades; the
-- same nickname may point at several items (search returns every candidate),
-- but one item carries a given nickname once.
CREATE TABLE IF NOT EXISTS item_nicknames (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  api_item_id TEXT NOT NULL,
  nickname TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (api_item_id, nickname)
);

CREATE INDEX IF NOT EXISTS idx_item_nicknames_nickname ON item_nicknames(nickname);
