// Requirement labels -> structured requirements. Pure: no I/O, no database.
//
// The wiki harvest stores every requirement as {type, label}. Skill labels are
// `${skillName} ${level}` (wikiHarvest.js skillRequirements), or the bare skill
// name when the wiki states no level, with an optional " (recommended)" suffix
// (the mmg skill attributes). Quest and item labels carry no level at all.
// This module reads the skill shapes and leaves every other type exactly
// {type, label} - it never guesses that a quest or item label is a skill.

// " (recommended)", "(Recommended)", "( recommended )" at the end of a label.
const RECOMMENDED_SUFFIX = /\s*\(\s*recommended\s*\)\s*$/i;
// A skill label ends in its level: "Attack 70", "Runecrafting 120".
const LEVEL_SUFFIX = /^(.*?)\s+(\d{1,3})$/;

// One stored requirement. Skill labels gain {skill, level, recommended}; every
// other type stays the stored {type, label} pair. A malformed entry is null.
function parseRequirement(requirement) {
  if (!requirement || typeof requirement !== 'object' || Array.isArray(requirement)) {
    return null;
  }
  const rawType = requirement.type;
  const rawLabel = requirement.label;
  const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
  const label = typeof rawLabel === 'string' ? rawLabel : '';

  if (type !== 'skill') {
    return { type: rawType, label: rawLabel };
  }

  const trimmed = label.trim();
  const recommended = RECOMMENDED_SUFFIX.test(trimmed);
  const text = trimmed.replace(RECOMMENDED_SUFFIX, '').trim();
  if (!text) {
    return { type: 'skill', label, skill: null, level: null, recommended };
  }
  const match = LEVEL_SUFFIX.exec(text);
  if (!match) {
    // A level-less skill label ("Runecrafting"): the skill is known, the level
    // is not stated.
    return { type: 'skill', label, skill: text, level: null, recommended };
  }
  return {
    type: 'skill',
    label,
    skill: match[1].trim(),
    level: Number(match[2]),
    recommended
  };
}

function parseRequirements(requirements) {
  if (!Array.isArray(requirements)) return [];
  return requirements.map(parseRequirement).filter(Boolean);
}

// Compare parsed requirements against a stored profile's skills
// ([{skill, level}]). Returns the method-level answer:
//   can_do                  no required skill is below its label's level
//                           (a merely recommended one does not block)
//   missing_requirements    skill labels the character does not meet, by
//                           skill, needed level and current level
//   uncheckable_requirements  what the profile cannot check: quests, items,
//                           and skill labels whose skill is not one of the
//                           profile's skills (never guessed at)
function matchRequirements(requirements, skills) {
  const bySkill = new Map();
  for (const entry of Array.isArray(skills) ? skills : []) {
    if (!entry || typeof entry.skill !== 'string') continue;
    bySkill.set(entry.skill.trim().toLowerCase(), entry);
  }

  const missing = [];
  const uncheckable = [];
  for (const requirement of parseRequirements(requirements)) {
    if (requirement.type !== 'skill') {
      uncheckable.push({ type: requirement.type, label: requirement.label });
      continue;
    }
    const entry = requirement.skill ? bySkill.get(requirement.skill.toLowerCase()) : null;
    if (!entry) {
      uncheckable.push({
        type: 'skill',
        label: requirement.label,
        skill: requirement.skill,
        reason: requirement.skill ? 'unknown skill' : 'unrecognised skill label'
      });
      continue;
    }
    if (requirement.level == null) continue;
    const have = Number.isFinite(entry.level) ? entry.level : null;
    if (have == null || have < requirement.level) {
      missing.push({
        type: 'skill',
        skill: entry.skill,
        label: requirement.label,
        needed: requirement.level,
        have,
        recommended: requirement.recommended
      });
    }
  }

  return {
    can_do: missing.every((entry) => entry.recommended),
    missing_requirements: missing,
    uncheckable_requirements: uncheckable
  };
}

module.exports = {
  parseRequirement,
  parseRequirements,
  matchRequirements
};
