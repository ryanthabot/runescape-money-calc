-- Farming seed substrate harvested from the wiki's structured `infobox_seed`
-- bucket (Goal 7, part 1 of the Farming money-maker). The store is
-- priced-ready, not priced: crop names are resolved against the RS3 item
-- catalogue where possible and a later calculator joins current prices.
--
-- One row per infobox seed page; page_name is the stable identity across
-- harvests. Repeated bucket fields (patch) are kept as JSON arrays, and the
-- two raw JSON columns (protections_json, crop_json) are kept verbatim so no
-- wiki-stated payment, gemw price marker or crop detail is lost. crop_names_json
-- and crop_item_ids_json are aligned arrays: an unresolved crop keeps a null id
-- (never silently dropped) and is counted by the harvest.
--
-- Additive and re-runnable like every migration here.

CREATE TABLE IF NOT EXISTS farming_seeds (
  page_name TEXT PRIMARY KEY,          -- the wiki page, the stable identity
  seed_name TEXT,                      -- the seed item as the wiki states it
  level INTEGER,                       -- Farming level requirement
  patches_json TEXT,                   -- JSON array of patch names
  seed_amount INTEGER,                 -- seeds planted per patch
  growth_cycles INTEGER,               -- the bucket's `cycle`
  cycle_minutes INTEGER,               -- the bucket's `cycle_length`
  yield_per_harvest_raw TEXT,           -- wiki-stated yield, kept as text
  plant_xp REAL,
  check_xp REAL,
  harvest_xp REAL,
  patch_xp REAL,
  crop_names_json TEXT,                -- JSON array of harvested crop names
  crop_item_ids_json TEXT,             -- aligned JSON array of ids or null
  protections_json TEXT,               -- raw bucket JSON (payments/flowers)
  crop_json TEXT,                      -- raw bucket JSON (harvested crops)
  updated_at TEXT
);
