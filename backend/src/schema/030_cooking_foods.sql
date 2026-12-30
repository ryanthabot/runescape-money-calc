-- Cooking food substrate harvested from the wiki's structured `recipe` bucket,
-- Category:Food with conditional burn immunity (Goal 7, the Cooking
-- money-maker). This is the same data the wiki's own Cooking burn-level table
-- renders (Module:Cooking burn level table on Cooking/Burn level) and that
-- Calculator:Cooking/Fish profit prices against. The store is priced-ready,
-- not priced: raw and cooked names are resolved against the RS3 item catalogue
-- where possible and the calculator joins current prices on every request.
--
-- One row per recipe the bucket states: page_name repeats legitimately (one
-- page cooks several raw foods — Cooked meat from beef, rat, bear and wolf
-- meat), so the identity is the (page_name, raw_name, facility) triple kept
-- in store_key. The stop-burn levels are kept as the wiki states them — a
-- number, "Never" (the food never stops burning on that variant), "Unknown"
-- or NULL when unstated — and the calculator parses them, so no stated
-- distinction (range vs fire, cooking gauntlets, Cook-o-matic 25) is lost.
--
-- Additive and re-runnable like every migration here.

CREATE TABLE IF NOT EXISTS cooking_foods (
  store_key TEXT PRIMARY KEY,          -- page_name \u0000 raw_name \u0000 facility
  page_name TEXT NOT NULL,             -- the wiki recipe page (the cooked food's article)
  raw_name TEXT,                       -- the raw food (the recipe's first material)
  raw_item_id INTEGER,                 -- catalogue id or null when unresolved
  cooked_name TEXT,                    -- the cooked food (the recipe's first output)
  cooked_item_id INTEGER,              -- catalogue id or null when unresolved
  level INTEGER,                       -- Cooking level requirement
  xp REAL,                             -- Cooking XP per cooked item
  ticks TEXT,                          -- the wiki-stated ticks per cook, kept as text
  members INTEGER,                     -- 1 when the bucket states members-only
  facility_json TEXT,                  -- JSON array of stated facilities ("Range, Fire", ...)
  stops_burning_range TEXT,            -- noburnlevel: "34", "Never", "Unknown" or NULL
  stops_burning_fire TEXT,             -- fireburn, same shapes
  stops_burning_gauntlets_range TEXT,  -- gauntlets, same shapes
  stops_burning_gauntlets_fire TEXT,   -- firegaunt, same shapes
  stops_burning_cook_o_matic TEXT,     -- cookmatic, same shapes
  process TEXT,                        -- the bucket's process ("Bake Pie" rows are skipped)
  production_json TEXT,                -- raw bucket JSON, kept verbatim
  updated_at TEXT
);
