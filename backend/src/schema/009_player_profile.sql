-- Player profile: a character imported by name from Jagex's hiscores API.
-- Stored locally; only the name leaves the machine (on an explicit import).
-- Skills only in this first cut; quest statuses/points follow in later increments.
CREATE TABLE IF NOT EXISTS player_profiles (
  name TEXT PRIMARY KEY,
  fetched_at TEXT NOT NULL,
  total_level INTEGER,
  total_xp INTEGER
);

CREATE TABLE IF NOT EXISTS player_profile_skills (
  profile_name TEXT NOT NULL,
  skill TEXT NOT NULL,
  rank INTEGER,
  level INTEGER,
  xp INTEGER,
  PRIMARY KEY (profile_name, skill),
  FOREIGN KEY (profile_name) REFERENCES player_profiles(name) ON DELETE CASCADE
);