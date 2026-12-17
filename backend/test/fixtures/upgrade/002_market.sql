-- Market data engine: full-market daily price snapshots plus arbitrary
-- metadata (last snapshot time, per-item backfill rate limits).

CREATE TABLE IF NOT EXISTS price_history (
  item_id INTEGER NOT NULL,
  day TEXT NOT NULL,            -- YYYY-MM-DD (UTC)
  price INTEGER,
  volume INTEGER,
  PRIMARY KEY (item_id, day)
);

CREATE INDEX IF NOT EXISTS idx_price_history_day ON price_history(day);

CREATE TABLE IF NOT EXISTS market_meta (key TEXT PRIMARY KEY, value TEXT);
