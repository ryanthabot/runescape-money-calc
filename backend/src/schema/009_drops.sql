-- PvM drop tables harvested from the wiki's structured buckets (Goal 7).
--
-- `monsters` holds one row per infobox_monster version: a page can describe
-- several versions ("Chicken#Brown", "Chicken#Blooming Burrow"), so identity
-- is (page_name, version_anchor). The stats stored are the ones a drop
-- calculator needs; the version's game ids and attack stats stay on the wiki.
--
-- `monster_drops` holds one row per dropsline entry, parsed out of its
-- drop_json: the quantity range, rolls, the rarity as the wiki states it and,
-- when that statement is a fraction, the exact chance. item_id is the RS3
-- item catalogue id when the dropped item resolves there; unresolved names
-- stay NULL and are counted by the harvest.
--
-- The dropsline bucket has no unique id, so line_key is a short hash of the
-- raw drop line and (page_name, line_key) is the row's stable identity across
-- harvests. Additive and re-runnable like every migration here.

CREATE TABLE IF NOT EXISTS monsters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_name TEXT NOT NULL,
  version_anchor TEXT NOT NULL DEFAULT '',
  name TEXT,
  combat_level INTEGER,
  life_points INTEGER,
  slayer_category TEXT,               -- JSON array of category names
  slayer_level INTEGER,
  is_members_only INTEGER NOT NULL DEFAULT 0,
  UNIQUE (page_name, version_anchor)
);
CREATE INDEX IF NOT EXISTS idx_monsters_name ON monsters(name);

CREATE TABLE IF NOT EXISTS monster_drops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_name TEXT NOT NULL,            -- the monster's wiki page
  dropped_from TEXT,                  -- drop_json "Dropped from" (may name a version)
  line_key TEXT NOT NULL,             -- sha1 of the raw drop line
  item_name TEXT NOT NULL,
  item_id INTEGER,                    -- RS3 catalogue id, NULL when unresolved
  quantity_low INTEGER,
  quantity_high INTEGER,
  rolls INTEGER,
  rarity_raw TEXT,                    -- the wiki's rarity text ("Always", "1/130", "Rare")
  rarity_fraction REAL,               -- exact chance when rarity_raw is a fraction
  rare_drop_table INTEGER NOT NULL DEFAULT 0,
  needs_exact_rarity TEXT,
  UNIQUE (page_name, line_key)
);
CREATE INDEX IF NOT EXISTS idx_monster_drops_item ON monster_drops(item_id);
CREATE INDEX IF NOT EXISTS idx_monster_drops_page ON monster_drops(page_name);
