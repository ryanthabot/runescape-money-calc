-- Skilling money-making methods engine. Seed rows ship in
-- src/data/seed-methods.json and are upserted at first use keyed on slug
-- (see src/services/methodsSeed.js), so seed fixes reach existing databases.

CREATE TABLE IF NOT EXISTS methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE,
  name TEXT NOT NULL,
  skill TEXT,
  category TEXT,               -- processing | production | gathering | combat | other
  members INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  requirements TEXT NOT NULL DEFAULT '[]',   -- JSON [{type:'skill'|'quest'|'item'|'other', label}]
  inputs TEXT NOT NULL DEFAULT '[]',         -- JSON [{id, name, quantity}]
  outputs TEXT NOT NULL DEFAULT '[]',        -- JSON [{id, name, quantity}]
  base_xp REAL NOT NULL DEFAULT 0,           -- xp per iteration
  iterations_per_hour INTEGER,               -- assumed rate (nullable = unknown)
  wiki_url TEXT,
  intensity TEXT,                            -- wiki guide intensity: Low | Medium | High (free text)
  stated_profit REAL,                        -- wiki's own cached profit/hr (added at runtime pre-migration)
  source TEXT NOT NULL DEFAULT 'seed',       -- 'seed' | 'custom'
  is_seed_visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
