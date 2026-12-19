-- The app's own hourly archive of the live reported-trade feed, change-only:
-- one row per item and hour, written only when the item's price differs from
-- its last stored row. Together with the daily price_history this lets the
-- app's history outlive the wiki's window. market_meta records the last
-- capture time (key 'last_archive_capture').

CREATE TABLE IF NOT EXISTS live_price_archive (
  item_id INTEGER NOT NULL,
  hour TEXT NOT NULL,            -- ISO-8601 UTC, the capture hour
  price INTEGER NOT NULL,
  volume INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, hour)
);

-- Retention prunes by hour alone (rows older than the documented window), so
-- the delete needs an index that does not start with item_id.
CREATE INDEX IF NOT EXISTS idx_live_price_archive_hour ON live_price_archive(hour);
