-- Equipment bonuses harvested from the wiki's structured `infobox_bonuses`
-- bucket (Goal 5). This is a local, priced-ready store: it keeps what the
-- wiki states about each equipment page, joined to the RS3 item catalogue so
-- later features (item detail stats, comparisons) can price and group it.
--
-- A page can describe several versions (charged amulets, Barrows "new" vs
-- degraded, recolours), so identity is (page_name, page_name_sub) exactly as
-- the bucket states it; page_name_sub is '' when the bucket omits it.
-- api_item_id is the catalogue id resolved from page_name by normalized name
-- (the app's api_item_id convention); unresolved pages keep NULL and are
-- counted by the harvest.
--
-- The bucket's `json` column is kept verbatim in raw_json so nothing the wiki
-- stated is lost when only some fields are promoted to columns. Additive and
-- re-runnable like every migration here.

CREATE TABLE IF NOT EXISTS equipment_bonuses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_name TEXT NOT NULL,
  page_name_sub TEXT NOT NULL DEFAULT '',
  api_item_id TEXT,
  combat_class TEXT,
  equipment_slot TEXT,
  equipment_type TEXT,
  weapon_damage REAL,
  weapon_accuracy REAL,
  attack_style TEXT,
  attack_range INTEGER,
  equipment_armour REAL,
  equipment_life_points INTEGER,
  weapon_attack_speed TEXT,
  prayer_bonus REAL,
  strength_bonus REAL,
  ranged_bonus REAL,
  magic_bonus REAL,
  necromancy_bonus REAL,
  equipment_tier INTEGER,
  degradation_charges INTEGER,
  invention_tier INTEGER,
  pvm_damage_reduction REAL,
  pvp_damage_reduction REAL,
  raw_json TEXT,
  UNIQUE (page_name, page_name_sub)
);
CREATE INDEX IF NOT EXISTS idx_equipment_bonuses_api_item_id ON equipment_bonuses(api_item_id);
