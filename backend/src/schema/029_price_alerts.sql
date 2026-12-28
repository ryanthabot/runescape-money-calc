-- Price alerts (Goal 6, issue #81 re-entered by #1291): the player's own
-- alert rules, one row each, evaluated against the hourly market snapshot by
-- backend/src/services/priceAlerts.js (runAlerts, called from the poller).
--
--   item_id      the game item id the alert watches
--   kind         above | below | percent_move | stops_falling | on_date
--   threshold    gp for above/below; a percent for the other two
--   direction    percent_move: up | down
--   target_date  on_date: YYYY-MM-DD
--   state        active | triggered — a triggered alert is never re-evaluated
--                until its re-arm route returns it to active
--   base_price   the guide price when the alert was armed (POST, re-arm);
--                the reference point for percent_move and stops_falling
--   triggered_at / trigger_price   when and at what price the alert fired
--
-- Additive and re-runnable: nothing here touches existing tables or rows,
-- and CREATE ... IF NOT EXISTS keeps a second pass a no-op.
CREATE TABLE IF NOT EXISTS price_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL,
  kind TEXT NOT NULL,                    -- above | below | percent_move | stops_falling | on_date
  threshold REAL,                        -- gp for above/below; a percent for the other two
  direction TEXT,                        -- percent_move: up | down
  target_date TEXT,                      -- on_date: YYYY-MM-DD
  state TEXT NOT NULL DEFAULT 'active',  -- active | triggered
  base_price INTEGER,                    -- the guide price when armed
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  triggered_at TEXT,
  trigger_price INTEGER
);
CREATE INDEX IF NOT EXISTS idx_price_alerts_state ON price_alerts(state);
