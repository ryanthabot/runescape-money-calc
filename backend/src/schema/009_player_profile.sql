-- Player profile: a character imported by name from Jagex's hiscores.
-- Skills only in this increment; quests and quest points follow. Additive
-- and re-runnable.

CREATE TABLE IF NOT EXISTS player_profiles (
  name TEXT PRIMARY KEY,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  refreshed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS player_profile_skills (
  profile_name TEXT NOT NULL REFERENCES player_profiles(name) ON DELETE CASCADE,
  skill TEXT NOT NULL,
  level INTEGER NOT NULL,
  xp INTEGER NOT NULL,
  rank INTEGER,
  PRIMARY KEY (profile_name, skill)
);

CREATE INDEX IF NOT EXISTS idx_player_profile_skills_profile
  ON player_profile_skills(profile_name);