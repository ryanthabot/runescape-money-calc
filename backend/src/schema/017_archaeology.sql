-- Archaeology collections harvested from the wiki's structured buckets
-- (Goal 7, part 1 of the collections calculator). The store is priced-ready,
-- not priced: item_ids point into the RS3 item catalogue and the later
-- calculator joins current prices.
--
-- `archaeology_collections` is one row per collection page (the wiki module's
-- own exclusions already applied). Collection names stay wiki page names; the
-- repeated infobox fields are kept as JSON arrays.
--
-- `archaeology_collection_artefacts` is the ordered membership of a
-- collection (`position` is the wiki's index), one row per artefact.
--
-- `archaeology_artefacts` is the artefact's economics: its chronotes from
-- infobox_artefact and the Archaeology level/experience from its recipe.
--
-- `archaeology_artefact_materials` is the recipe's material list (the
-- damaged-artefact input excluded), joined to the catalogue where possible.
--
-- Every row's identity is its natural key (page names / material name), so a
-- re-harvest upserts in place and keeps ids stable. Additive and re-runnable.

CREATE TABLE IF NOT EXISTS archaeology_collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_name TEXT NOT NULL,
  name TEXT NOT NULL,
  level INTEGER,
  chronotes INTEGER,
  artefacts_count INTEGER,
  collector TEXT,
  achievement TEXT,
  release_date TEXT,
  first TEXT,                    -- JSON array of artefact page names
  first_quantity TEXT,           -- JSON array of quantities
  recurring TEXT,                -- JSON array of recurring item names
  recurring_quantity TEXT,       -- JSON array of quantities
  UNIQUE (page_name)
);

CREATE TABLE IF NOT EXISTS archaeology_collection_artefacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  collection_page_name TEXT NOT NULL,
  artefact_page_name TEXT NOT NULL,
  position INTEGER,
  item_id INTEGER,               -- RS3 catalogue id, NULL when unresolved
  UNIQUE (collection_page_name, artefact_page_name)
);
CREATE INDEX IF NOT EXISTS idx_arch_collection_artefacts_artefact
  ON archaeology_collection_artefacts(artefact_page_name);
CREATE INDEX IF NOT EXISTS idx_arch_collection_artefacts_item
  ON archaeology_collection_artefacts(item_id);

CREATE TABLE IF NOT EXISTS archaeology_artefacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_name TEXT NOT NULL,
  item_id INTEGER,               -- RS3 catalogue id, NULL when unresolved
  chronotes INTEGER,
  level INTEGER,                 -- Archaeology requirement from the recipe
  experience REAL,
  UNIQUE (page_name)
);
CREATE INDEX IF NOT EXISTS idx_arch_artefacts_item ON archaeology_artefacts(item_id);

CREATE TABLE IF NOT EXISTS archaeology_artefact_materials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artefact_page_name TEXT NOT NULL,
  material_name TEXT NOT NULL,
  item_id INTEGER,               -- RS3 catalogue id, NULL when unresolved
  quantity INTEGER,
  UNIQUE (artefact_page_name, material_name)
);
CREATE INDEX IF NOT EXISTS idx_arch_artefact_materials_artefact
  ON archaeology_artefact_materials(artefact_page_name);
CREATE INDEX IF NOT EXISTS idx_arch_artefact_materials_item
  ON archaeology_artefact_materials(item_id);
