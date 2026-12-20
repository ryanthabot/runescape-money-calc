-- Harvested seasonal event windows (Goal 9): the occurrences the wiki's event
-- listing pages state, stored beside the curated calendar in
-- backend/src/data/seasonal-events.json.
--
-- One row per occurrence, in the data file's shape: the event type it belongs
-- to, the announcement/start/end UTC days, the notes and the occurrence's own
-- wiki link (the yearly event page, when the listing names one). The primary
-- key is the type and the window, so a re-harvest updates a row in place and
-- the same window is never stored twice. Rows are only ever upserted, never
-- swept: a payload that no longer lists a window does not delete it, so a bad
-- or failed refresh can never empty the calendar.
--
-- Additive and re-runnable like every migration here.

CREATE TABLE IF NOT EXISTS seasonal_occurrences (
  event_type_id TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  announcement TEXT,
  notes TEXT NOT NULL DEFAULT '',
  wiki_url TEXT,
  harvested_at TEXT NOT NULL,
  PRIMARY KEY (event_type_id, start, end)
);

CREATE INDEX IF NOT EXISTS idx_seasonal_occurrences_start
  ON seasonal_occurrences(start);
