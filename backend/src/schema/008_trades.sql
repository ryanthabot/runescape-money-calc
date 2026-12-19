-- Trade log: raw buys and sells recorded by the player. Foundation for the
-- portfolio (Vision Goal 6). Additive only; re-runnable.

CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  api_item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('buy', 'sell')),
  quantity INTEGER NOT NULL,
  price_each INTEGER NOT NULL,
  traded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  note TEXT DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_trades_traded_at ON trades(traded_at DESC);
CREATE INDEX IF NOT EXISTS idx_trades_api_item_id ON trades(api_item_id);