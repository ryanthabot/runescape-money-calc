-- Jagex news feed harvested from the official RuneScape news RSS (Goal 9).
--
-- Accumulates across refreshes: each item is upserted by its guid (which the
-- feed sets equal to the canonical news page link), so re-running never
-- duplicates and older announcements survive. The app never claims coverage
-- beyond what the feed's recent window has provided.
CREATE TABLE IF NOT EXISTS news_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guid TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT,
  link TEXT,
  pub_date TEXT,
  enclosure_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_news_items_pub_date ON news_items(pub_date DESC);
CREATE INDEX IF NOT EXISTS idx_news_items_category ON news_items(category);