-- Items Jagex removes from the exchange, labelled (Goal 5). One row per
-- catalogue item the last full successful GE catalogue sweep concluded
-- about: 'active' when the sweep's membership contained the item,
-- 'removed' when the item sat in the app's wiki catalogue but was absent
-- from Jagex's catalogue walk. Each row carries the sweep timestamp as the
-- label's honest age and, for removed items, the stated reason.
--
-- Conservative by construction: the walk is all-or-nothing and the
-- labelling runs only after it, so no item is ever marked from a partial
-- walk; a failed sweep writes nothing, so existing rows keep their
-- original sweep_at; and an item never covered by a successful sweep has
-- no row at all — the routes render exchange_status null, never a guess.
--
-- The label says the item left the EXCHANGE, not the game: items can
-- return, and a later sweep containing the item flips the row back to
-- 'active'. The table is rewritten whole by every successful sweep, so it
-- always describes the catalogue that sweep saw. Additive and re-runnable.

CREATE TABLE IF NOT EXISTS item_exchange_status (
  item_id INTEGER PRIMARY KEY,  -- numeric game id (the app's api_item_id)
  status TEXT NOT NULL CHECK (status IN ('active', 'removed')),
  reason TEXT,                  -- the stated reason; null for 'active'
  sweep_at TEXT NOT NULL        -- ISO timestamp of the sweep that set the row
);
