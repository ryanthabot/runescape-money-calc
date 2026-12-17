CREATE TABLE IF NOT EXISTS wiki_titles (input_title TEXT PRIMARY KEY, title TEXT, page_id INTEGER, missing INTEGER NOT NULL DEFAULT 0, checked_at TEXT);
