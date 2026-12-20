-- Live-price archive (Vision Goal 9, part 1): the app's own compressed history
-- of the wiki's reported-trade feed. The hourly poller tick captures the feed's
-- /latest instant buy/sell prices change-only — a row is written only when an
-- item's price pair differs from its last stored row — so intraday history
-- accumulates beyond the wiki's own window while an idle item (most of the
-- catalogue) never writes at all. The daily price_history table above keeps
-- its current behaviour; this is the intraday half. Additive only; re-runnable.

CREATE TABLE IF NOT EXISTS live_price_archive (
  item_id INTEGER NOT NULL,
  captured_at TEXT NOT NULL,     -- ISO 8601 UTC: when this app stored the row
  kind TEXT NOT NULL,            -- feed endpoint the figures came from ('latest')
  buy INTEGER,                   -- instant-buy price (null: side never seen)
  buy_time TEXT,                 -- when that side last traded (the figure's age)
  sell INTEGER,                  -- instant-sell price
  sell_time TEXT,                -- when that side last traded (the figure's age)
  PRIMARY KEY (item_id, captured_at, kind)
);

-- Retention pruning reads captured_at; per-item series reads ride the PK's
-- item_id prefix.
CREATE INDEX IF NOT EXISTS idx_live_price_archive_time ON live_price_archive(captured_at);
