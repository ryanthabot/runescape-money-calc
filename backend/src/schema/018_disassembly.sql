-- Invention disassembly profiles harvested from the wiki's structured
-- `disassembly` bucket (Goal 7, part 1 of the disassembly calculator). The
-- store is priced-ready, not priced: item_id points into the RS3 item
-- catalogue and the later calculator joins current prices.
--
-- One row per disassembly profile. A bucket row's identity is its item name
-- plus its Invention level plus a content hash of the whole row
-- (profile_key): one item can carry several profiles (Onyx amulet has a
-- jewellery and an unstrung-jewellery profile at level 90; Warpriest armour
-- repeats its name across its level tiers), while the bucket itself repeats
-- some byte-identical rows (Clue scroll (CS Week) 29 times), which the hash
-- collapses to one stored row. A re-harvest upserts in place and keeps ids
-- stable.
--
-- normal_materials, special_materials and transformed_items are repeated
-- bucket fields, kept as JSON arrays of the wiki's component names.
-- estimated_cost and recurring_cost stay TEXT exactly as the bucket states
-- them; raw_json keeps the bucket's `json` column verbatim — it carries the
-- resolved material weights, the wiki's own master modifier, the junk-chance
-- array, XP and any special-material definition, which the calculator joins
-- later. The per-category chance table itself is repository data
-- (backend/src/data/disassembly-chances.json), not database rows.
--
-- Additive and re-runnable like every migration here.

CREATE TABLE IF NOT EXISTS disassembly_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,                  -- item name as the bucket states it
  level INTEGER,                       -- Invention level requirement
  category TEXT,                       -- the wiki's disassembly category
  normal_materials TEXT,               -- JSON array of component names
  special_materials TEXT,              -- JSON array of component names
  augmented INTEGER NOT NULL DEFAULT 0,
  estimated_cost TEXT,                 -- wiki-stated, kept as text
  estimated_cost_per INTEGER,
  transformed_items TEXT,              -- JSON array of item names
  recurring_cost TEXT,                 -- wiki-stated, kept as text
  recurring_cost_per INTEGER,
  required_quantity INTEGER,           -- items consumed per disassembly
  normal_material_quantity INTEGER,    -- material rolls per disassembly
  item_id INTEGER,                     -- RS3 catalogue id, NULL when unresolved
  raw_json TEXT,                       -- the bucket's json column, verbatim
  profile_key TEXT NOT NULL,           -- sha1 over the whole bucket row
  UNIQUE (name, level, profile_key)
);
CREATE INDEX IF NOT EXISTS idx_disassembly_items_item_id ON disassembly_items(item_id);
CREATE INDEX IF NOT EXISTS idx_disassembly_items_category ON disassembly_items(category);
