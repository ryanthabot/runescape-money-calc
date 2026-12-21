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
    // The stored row is upserted in place — never deleted, which reset
    // imported_at on every re-import — so it keeps the first import's name
    // and imported_at, and only refreshed_at moves. A stray second row under
    // another casing (not reachable through the API) collapses into the
    // first, its children going with it by ON DELETE CASCADE.
    const existingRows = getAll(
      'SELECT name, imported_at FROM player_profiles WHERE LOWER(name) = LOWER(?) ORDER BY name',
      [profile.name]
    );
    const existing = existingRows[0];
    for (const row of existingRows.slice(1)) {
      run('DELETE FROM player_profiles WHERE name = ?', [row.name]);
    }
    const canonicalName = existing ? existing.name : profile.name;
    run(
      `INSERT INTO player_profiles (name, imported_at, refreshed_at)
       VALUES (?, COALESCE(?, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP)
       ON CONFLICT(name) DO UPDATE SET refreshed_at = CURRENT_TIMESTAMP`,
      [canonicalName, existing ? existing.imported_at : null]
    );
    run('DELETE FROM player_profile_skills WHERE profile_name = ?', [canonicalName]);
    for (const s of profile.skills || []) {
      run(
        `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
         VALUES (?, ?, ?, ?, ?)`,
        [canonicalName, s.skill, s.level, s.xp, s.rank]
      );
    }
    if (quests) {
      storeQuests(canonicalName, db, quests);
    }
  });
  tx();
}

// Skill labels move with the data, not the rows: (1) a profile imported
// before the protocol-order fix (#472) stored lite-ws slot i's values under
// the website display order's name — the rows' rowid order still carries the
// slot order, so rows whose labels are the legacy display sequence in order
// are relabelled to the protocol name at the matched slot; (2) any row
// still carrying the pre-2026-12 label Hitpoints (a profile imported between
// the two fixes) maps to RS3's official name Constitution. The legacy
// sequence is matched as a subsequence of the stored rows, not position for
// position: legacy code skipped a malformed upstream CSV row, so one missing
// label must shift the match rather than cancel it (a clean profile's labels
// are the same sequence without gaps and relabel identically).
//
// Order alone is not legacy evidence (#743): a protocol-order profile with a
// missing row is an increasing subsequence too. Overall, Attack, Defence,
// Ranged, Prayer (Strength's row absent) matches legacy slots 0, 1, 3, 4, 5
// and would serve Defence's values under Strength's name. So relabel only on
// positive evidence: a pair of stored labels whose relative order the two
// orders disagree on (#860). The rows are already an increasing legacy
// subsequence, so such a pair is stored the legacy way round; a protocol-
// order profile keeps protocol order for every pair, so one inversion proves
// the labels legacy. Hitpoints is compared as its protocol name
// Constitution. With no inversion the profile is ambiguous and is served in
// protocol order. The trade-off: a legacy profile so sparse that no
// disagreeing pair is complete is no longer relabelled; today a protocol-
// order import is the common case, so the ambiguity resolves that way.
//
// Every legacy label is distinct, so each stored row's slot is unambiguous
// once the profile is judged legacy. The values are never touched, and
// nothing is written back: the stored rows keep their shape, every read
// serves the labels the rest of the app expects.
function legacySlotAlignment(rows) {
  if (rows.length === 0 || rows.length > hiscores.LEGACY_DISPLAY_SKILLS.length) {
    return null;
  }
  const slots = [];
  // Where protocol order puts each stored row's label, with the legacy
  // Hitpoints label read as Constitution (its protocol name).
  const protocolSlots = [];
  let previous = -1;
  for (const row of rows) {
    const slot = hiscores.LEGACY_DISPLAY_SKILLS.indexOf(row.skill);
    // Not a legacy label at all (-1 fails every comparison), or the labels
    // leave the legacy sequence's order: not a legacy profile, no relabel.
    if (slot <= previous) return null;
    slots.push(slot);
    protocolSlots.push(hiscores.SKILLS.indexOf(row.skill === 'Hitpoints' ? 'Constitution' : row.skill));
    previous = slot;
  }
  // Positive legacy evidence: any stored pair the two orders disagree on.
  // Every label is distinct here (a repeat fails the order check above), so
  // each row is its label's only row.
  for (let first = 0; first < slots.length; first += 1) {
    for (let second = first + 1; second < slots.length; second += 1) {
      if (protocolSlots[first] > protocolSlots[second]) return slots;
    }
  }
  return null;
}

function relabelSkills(rows) {
  const slots = legacySlotAlignment(rows);
  return rows.map((row, index) => {
    const skill = slots ? hiscores.SKILLS[slots[index]] : row.skill;
    return { ...row, skill: skill === 'Hitpoints' ? 'Constitution' : skill };
  });
}

function loadProfile(name) {
  const row = getOne('SELECT name, imported_at, refreshed_at FROM player_profiles WHERE LOWER(name) = LOWER(?)', [name]);
  if (!row) return null;
  // The slot order lives in the rows' insertion (rowid) order, which is what
  // the relabel reads; the served array keeps the alphabetical order the
  // route has always answered with.
  const storedSkills = getAll(
    'SELECT skill, level, xp, rank FROM player_profile_skills WHERE profile_name = ? ORDER BY rowid',
    [row.name]
  );
  const skills = relabelSkills(storedSkills).sort((a, b) =>
    a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : 0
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
    // Express has already decoded the route param once: read it directly.
    // A second decodeURIComponent answers 500 for a name containing a
    // percent ("100%"'s trailing lone percent throws URIError where the
    // client wrote "100%25") and silently mis-reads stored names like
    // "Zez%100", where "%10" is a valid escape.
    const profile = loadProfile(req.params.name);
    if (!profile) {
      return res.status(404).json({ error: { message: 'Profile not found', status: 404 } });
    }
    res.json({ profile, ...profile });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
