const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const { validationMessage, parseName } = require('../middleware/validate');
const hiscores = require('../services/hiscores');

function readSkills(profileName) {
  return getAll(
    'SELECT skill, rank, level, xp FROM player_profile_skills WHERE profile_name = ? ORDER BY skill',
    [profileName]
  );
}

function loadProfile(name) {
  const row = getOne(
    'SELECT name, fetched_at, total_level, total_xp FROM player_profiles WHERE name = ? COLLATE NOCASE',
    [name]
  );
  if (!row) return null;
  return {
    name: row.name,
    fetched_at: row.fetched_at,
    total_level: row.total_level,
    total_xp: row.total_xp,
    skills: readSkills(row.name)
  };
}

function upsertProfile(profile) {
  const existing = getOne(
    'SELECT name FROM player_profiles WHERE name = ? COLLATE NOCASE',
    [profile.name]
  );
  const keyName = existing ? existing.name : profile.name;

  run('DELETE FROM player_profile_skills WHERE profile_name = ?', [keyName]);
  run('DELETE FROM player_profiles WHERE name = ?', [keyName]);
  run(
    'INSERT INTO player_profiles (name, fetched_at, total_level, total_xp) VALUES (?, ?, ?, ?)',
    [keyName, profile.fetchedAt, profile.totalLevel, profile.totalXp]
  );
  for (const skill of profile.skills || []) {
    run(
      'INSERT INTO player_profile_skills (profile_name, skill, rank, level, xp) VALUES (?, ?, ?, ?, ?)',
      [keyName, skill.skill, skill.rank, skill.level, skill.xp]
    );
  }
  return loadProfile(keyName);
}

// GET /api/profile - list stored profiles (read-only, local-first)
router.get('/', (req, res, next) => {
  try {
    const rows = getAll('SELECT name FROM player_profiles ORDER BY name');
    const profiles = rows.map((r) => loadProfile(r.name));
    res.json({ count: profiles.length, profiles });
  } catch (error) {
    next(error);
  }
});

// GET /api/profile/:name - serve a stored profile only (read-only)
router.get('/:name', (req, res, next) => {
  try {
    const profile = loadProfile(req.params.name);
    if (!profile) {
      return res.status(404).json({ error: { message: 'Profile not found', status: 404 } });
    }
    res.json({ profile, ...profile });
  } catch (error) {
    next(error);
  }
});

// POST /api/profile - import/refresh a character (the only thing that leaves
// the machine is the name, to Jagex, on this explicit action).
router.post('/', async (req, res, next) => {
  try {
    const { name } = req.body || {};
    const parsed = parseName(name, 'name');
    if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));

    let profile;
    try {
      profile = await hiscores.fetchProfile(parsed.value, { force: true });
    } catch (err) {
      if (err && err.status) {
        return res.status(err.status).json({ error: { message: err.message, status: err.status } });
      }
      throw err;
    }

    const stored = upsertProfile(profile);
    res.status(201).json({ message: 'Profile imported', profile: stored, ...stored });
  } catch (error) {
    next(error);
  }
});

module.exports = router;