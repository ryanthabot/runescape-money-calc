-- Jagex's Grand Exchange catalogue categories as a membership store
-- (Goal 5, part 1 of the curated price tables). One row per (category,
-- item) membership from the documented catalogue walk:
-- secure.runescape.com/m=itemdb_rs/api/catalogue/ (category.json for the
-- per-letter counts, items.json for the items themselves).
--
-- The store is priced-ready, not priced: item_id is the numeric game id (the
-- app's api_item_id everywhere else) and the read route joins current
-- catalogue prices per request. Prices are never stored here.
--
-- Category identity is NOT stored as rows: the 51 documented category ids
-- and names ship in backend/src/data/geCatalogueCategories.js (the bare
-- catalogue.json list path answers 404, so the constants are the source).
--
-- Every row's identity is its natural key (category_id, item_id), so a
-- re-harvest upserts in place and keeps ids stable. Additive and re-runnable.

CREATE TABLE IF NOT EXISTS ge_category_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL,  -- documented category id 0..50
  item_id INTEGER NOT NULL,      -- numeric game id (the app's api_item_id)
  name TEXT NOT NULL,            -- the catalogue's official name at harvest time
  members INTEGER NOT NULL,      -- 1 when the item is members-only
  UNIQUE (category_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_ge_category_items_item ON ge_category_items(item_id);
