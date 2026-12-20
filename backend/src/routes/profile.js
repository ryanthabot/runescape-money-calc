const express = require('express');
const router = express.Router();
const { run, getAll, getOne, getDatabase } = require('../models/database');
const hiscores = require('../services/hiscores');
const playerData = require('../services/playerData');
const {
  validationMessage,
  parseName
} = require('../middleware/validate');

// The age of a stored ISO timestamp, in whole elapsed seconds (never
// negative); null without a parseable timestamp — never a guessed age.
function ageSeconds(fetchedAt) {
  if (typeof fetchedAt !== 'string') return null;
  const parsed = Date.parse(fetchedAt);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor((Date.now() - parsed) / 1000));
}

// The quest snapshot's write: per-quest rows upsert in place by Jagex's
// internal quest id, quest ids that no longer appear upstream are deleted,
// and the snapshot header (top-level qp, qp_max, fetched_at) is upserted.
// Called inside storeProfile's transaction, so skills and quests land
// together or not at all.
function storeQuests(profileName, db, data) {
  const upsert = db.prepare(
    `INSERT INTO player_profile_quests
       (profile_name, quest_id, title, difficulty, members, qp, eligible, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_name, quest_id) DO UPDATE SET
       title = excluded.title,
       difficulty = excluded.difficulty,
       members = excluded.members,
       qp = excluded.qp,
       eligible = excluded.eligible,
       status = excluded.status`
  );
  for (const q of data.quests) {
    upsert.run(profileName, q.questId, q.title, q.difficulty, q.members, q.qp, q.eligible, q.status);
  }
  if (data.quests.length > 0) {
    const placeholders = data.quests.map(() => '?').join(', ');
    run(
      `DELETE FROM player_profile_quests
        WHERE profile_name = ? AND quest_id NOT IN (${placeholders})`,
      [profileName, ...data.quests.map((q) => q.questId)]
    );
  } else {
    run('DELETE FROM player_profile_quests WHERE profile_name = ?', [profileName]);
  }
  run(
    `INSERT INTO player_profile_quest_syncs (profile_name, qp, qp_max, fetched_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(profile_name) DO UPDATE SET
       qp = excluded.qp,
       qp_max = excluded.qp_max,
       fetched_at = excluded.fetched_at`,
    [profileName, data.qp, data.qpMax, data.fetchedAt]
  );
}

function storeProfile(profile, quests) {
  const db = getDatabase();
  const tx = db.transaction(() => {
    // Case-insensitive de-duplication: a character imported as "foo" must not
    // create a second profile when "Foo" already exists (and vice versa).
    const existing = getAll(
      'SELECT name FROM player_profiles WHERE LOWER(name) = LOWER(?)',
      [profile.name]
    );
    for (const row of existing) {
      run('DELETE FROM player_profile_skills WHERE profile_name = ?', [row.name]);
      run('DELETE FROM player_profile_quests WHERE profile_name = ?', [row.name]);
      run('DELETE FROM player_profile_quest_syncs WHERE profile_name = ?', [row.name]);
      run('DELETE FROM player_profiles WHERE name = ?', [row.name]);
    }
    run(
      `INSERT INTO player_profiles (name, imported_at, refreshed_at)
       VALUES (?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(name) DO UPDATE SET refreshed_at = CURRENT_TIMESTAMP`,
      [profile.name]
    );
    run('DELETE FROM player_profile_skills WHERE profile_name = ?', [profile.name]);
    for (const s of profile.skills || []) {
      run(
        `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
         VALUES (?, ?, ?, ?, ?)`,
        [profile.name, s.skill, s.level, s.xp, s.rank]
      );
    }
    if (quests) {
      storeQuests(profile.name, db, quests);
    }
  });
  tx();
}

function loadProfile(name) {
  const row = getOne('SELECT name, imported_at, refreshed_at FROM player_profiles WHERE LOWER(name) = LOWER(?)', [name]);
  if (!row) return null;
  const skills = getAll(
    'SELECT skill, level, xp, rank FROM player_profile_skills WHERE profile_name = ? ORDER BY skill',
    [row.name]
  );
  const sync = getOne(
    'SELECT qp, qp_max, fetched_at FROM player_profile_quest_syncs WHERE profile_name = ?',
    [row.name]
  );
  const quests = getAll(
    `SELECT quest_id, title, difficulty, members, qp, eligible, status
       FROM player_profile_quests WHERE profile_name = ? ORDER BY quest_id`,
    [row.name]
  );
  return {
    name: row.name,
    imported_at: row.imported_at,
    refreshed_at: row.refreshed_at,
    totalLevel: skills.find((s) => s.skill === 'Overall')?.level ?? null,
    totalXp: skills.find((s) => s.skill === 'Overall')?.xp ?? null,
    skills,
    // Quest snapshot: served from the stored rows only. A profile imported
    // before part 2 has no snapshot — nulls, never zeros.
    qp: sync ? sync.qp : null,
    qp_max: sync ? sync.qp_max : null,
    quests,
    quests_fetched_at: sync ? sync.fetched_at : null,
    quests_age_seconds: ageSeconds(sync ? sync.fetched_at : null),
    quests_note: sync ? playerData.FRESHNESS_NOTE : null
  };
}

// Import / refresh a character by name: skills from Jagex's documented
// hiscores API (part 1) and quests from its documented Player Data API
// (part 2). Both upstream fetches happen before any write, so a failure
// anywhere rejects into the shared error handler and writes nothing.
router.post('/', async (req, res, next) => {
  try {
    const { name } = req.body || {};
    const parsed = parseName(name, 'name');
    if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));

    const profile = await hiscores.fetchProfile(parsed.value);
    const quests = await playerData.fetchQuests(parsed.value);
    storeProfile(profile, quests);
    const stored = loadProfile(parsed.value);
    res.status(201).json({ profile: stored, ...stored });
  } catch (error) {
    next(error);
  }
});

// List stored profiles (read-only; never touches upstream).
router.get('/', (req, res, next) => {
  try {
    const rows = getAll('SELECT name FROM player_profiles ORDER BY name');
    const profiles = rows.map((r) => loadProfile(r.name));
    res.json({ profiles, items: profiles, count: profiles.length });
  } catch (error) {
    next(error);
  }
});

// Get one stored profile (read-only).
router.get('/:name', (req, res, next) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const profile = loadProfile(name);
    if (!profile) {
      return res.status(404).json({ error: { message: 'Profile not found', status: 404 } });
    }
    res.json({ profile, ...profile });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
