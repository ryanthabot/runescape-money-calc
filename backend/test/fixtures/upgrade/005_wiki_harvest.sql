-- Shop lines harvested from the wiki's structured `storeline` bucket:
-- every shop's stock with buy/sell prices. Powers the shop-deals screener
-- (buy from shop, sell on GE).
CREATE TABLE IF NOT EXISTS shop_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER,
  item_name TEXT NOT NULL,
  shop_page TEXT,
  store_sell_price REAL,
  store_buy_price REAL,
  store_stock INTEGER,
  stock_infinite INTEGER NOT NULL DEFAULT 0,
  currency TEXT,
  UNIQUE (item_name, shop_page)
);
CREATE INDEX IF NOT EXISTS idx_shop_lines_item_id ON shop_lines(item_id);
CREATE INDEX IF NOT EXISTS idx_shop_lines_sell_price ON shop_lines(store_sell_price);

-- Harvest bookkeeping shared by the wiki bucket harvests (recipes, mmg,
-- shop lines): progress and completion stamps.
CREATE TABLE IF NOT EXISTS harvest_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
