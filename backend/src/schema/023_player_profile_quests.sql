-- Player profile, part 2: quest statuses and quest points from Jagex's
-- documented Player Data API (Adventurer's Log module), imported by name
-- alongside part 1's hiscores skills on the same explicit POST.
--
-- Two additive tables, both re-runnable (CREATE TABLE IF NOT EXISTS):
--   player_profile_quest_syncs — one row per profile: the API's top-level
--     qp and qp_max (quest points come from the stored top-level value,
--     never summed from completed quests: Jagex documents in-game special
--     cases that break summing) and fetched_at, the snapshot's age.
--   player_profile_quests — one row per quest, keyed by Jagex's internal
--     quest id (a stable identity that survives renames), carrying the
--     entry's title, difficulty (0 Novice to 4 Grandmaster, 250 the parent
--     nodes of grouped quests), members flag, qp, eligible flag ("meets
--     the requirements to do this quest") and status
--     (NOT_STARTED / STARTED / COMPLETED).
--
-- Re-running the import upserts in place; quest ids that no longer appear
-- upstream are deleted, so the tables always describe the last successful
-- import. Unknown values are stored as NULL, never guessed or zeroed.
CREATE TABLE IF NOT EXISTS player_profile_quest_syncs (
  profile_name TEXT PRIMARY KEY REFERENCES player_profiles(name) ON DELETE CASCADE,
  qp INTEGER,
  qp_max INTEGER,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS player_profile_quests (
  profile_name TEXT NOT NULL REFERENCES player_profiles(name) ON DELETE CASCADE,
  quest_id TEXT NOT NULL,
  title TEXT,
  difficulty INTEGER,
  members INTEGER,
  qp INTEGER,
  eligible INTEGER,
  status TEXT NOT NULL,
  PRIMARY KEY (profile_name, quest_id)
);

CREATE INDEX IF NOT EXISTS idx_player_profile_quests_profile
  ON player_profile_quests(profile_name);
