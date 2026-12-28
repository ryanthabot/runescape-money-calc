// The player-profile filter shared by the methods list, the guides list and
// the machine calculators: ?profile=<name> annotates a list with what the
// stored profile can do; &can_do=1 keeps only what it can do. can_do needs a
// profile; a bare profile only annotates, so a caller can still see what the
// character lacks.
const { getAll, getOne } = require('../models/database');
const { parseName } = require('../middleware/validate');

function parseProfileQuery(query) {
  const hasProfile = query.profile !== undefined;
  const hasCanDo = query.can_do !== undefined;
  if (!hasProfile && !hasCanDo) return { ok: true, value: null };
  if (!hasProfile) {
    return { ok: false, message: 'profile is required when can_do is set' };
  }
  const profile = parseName(query.profile, 'profile');
  if (!profile.ok) return profile;
  let canDo = false;
  if (hasCanDo) {
    const raw = typeof query.can_do === 'string' ? query.can_do.trim().toLowerCase() : null;
    if (raw === '1' || raw === 'true') canDo = true;
    else if (raw === '0' || raw === 'false') canDo = false;
    else return { ok: false, message: 'can_do must be 1 or 0' };
  }
  return { ok: true, value: { name: profile.value, canDo } };
}

// The stored profile's skills and quest snapshot, or null when no profile of
// that name exists (matched case-insensitively, as the profile routes do).
// A profile imported before the quest half has no quest rows: the filter then
// reports quest requirements uncheckable, exactly as part 1 did.
function loadProfile(name) {
  const row = getOne('SELECT name FROM player_profiles WHERE LOWER(name) = LOWER(?)', [name]);
  if (!row) return null;
  return {
    name: row.name,
    skills: getAll(
      'SELECT skill, level FROM player_profile_skills WHERE profile_name = ?',
      [row.name]
    ),
    quests: getAll(
      'SELECT quest_id, title, status FROM player_profile_quests WHERE profile_name = ? ORDER BY quest_id',
      [row.name]
    )
  };
}

module.exports = { parseProfileQuery, loadProfile };
