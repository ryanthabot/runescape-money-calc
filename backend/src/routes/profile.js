const express = require('express');
const router = express.Router();
const { run, getAll, getOne, getDatabase } = require('../models/database');
const hiscores = require('../services/hiscores');
const {
  validationMessage,
  parseName
} = require('../middleware/validate');

function storeProfile(profile) {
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
  return {
    name: row.name,
    imported_at: row.imported_at,
    refreshed_at: row.refreshed_at,
    totalLevel: skills.find((s) => s.skill === 'Overall')?.level ?? null,
    totalXp: skills.find((s) => s.skill === 'Overall')?.xp ?? null,
    skills
  };
}

// Import / refresh a character by name.
router.post('/', async (req, res, next) => {
  try {
    const { name } = req.body || {};
    const parsed = parseName(name, 'name');
    if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));

    const profile = await hiscores.fetchProfile(parsed.value);
    storeProfile(profile);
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