// Requirement labels -> structured requirements. Pure: no I/O, no database.
//
// The wiki harvest stores every requirement as {type, label}. Skill labels are
// `${skillName} ${level}` (wikiHarvest.js skillRequirements), or the bare skill
// name when the wiki states no level, with an optional " (recommended)" suffix
// (the mmg skill attributes). Quest labels are wiki page titles ("Desert
// Treasure", "Recipe for Disaster: Defeating the Culinaromancer"), matched to
// the stored quest snapshot from Jagex's Player Data API by title under
// normalizeQuestTitle. Item labels carry no level at all.
// This module reads the skill and quest shapes and leaves every other type
// exactly {type, label} - it never guesses that an item label is a skill.

const { compareCodeUnits } = require('./compareCodeUnits');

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

// --- Quests -----------------------------------------------------------------

// The three statuses Jagex's Player Data API documents, least progressed
// first. Anything else ranks below them, so an unexpected stored status can
// never read as completed.
const QUEST_STATUS_RANK = { NOT_STARTED: 0, STARTED: 1, COMPLETED: 2 };

function questStatusRank(status) {
  return Object.prototype.hasOwnProperty.call(QUEST_STATUS_RANK, status)
    ? QUEST_STATUS_RANK[status]
    : -1;
}

// Fold a wiki page title and a stored Jagex quest title onto the same key:
// lower case; typographic apostrophes dropped and dashes/ampersands folded;
// every other punctuation mark becomes a space; whitespace collapsed; and a
// leading "The " dropped from the title and from each "Parent: Sub" segment.
// So "The Elder Kiln" = "Elder Kiln", "Hero's Welcome" = "Heros Welcome", and
// "Recipe for Disaster: Defeating the Culinaromancer" keeps its parent prefix.
function normalizeQuestTitle(title) {
  if (typeof title !== 'string') return '';
  return title
    .toLowerCase()
    .replace(/['\u2018\u2019\u0060\u00b4]/g, '')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9:]+/g, ' ')
    .split(':')
    .map((segment) => segment.replace(/\s+/g, ' ').trim().replace(/^the /, ''))
    .filter(Boolean)
    .join(': ');
}

// Least progressed first, then Jagex's quest id, then title: the one order
// that makes a duplicate title resolve the same way on every request. The
// title tie-break is code-unit order (services/compareCodeUnits.js), not
// localeCompare — the machine's locale would decide it otherwise.
function compareQuestEntries(a, b) {
  const rank = questStatusRank(a.status) - questStatusRank(b.status);
  if (rank !== 0) return rank;
  const aId = a.quest_id == null ? '' : String(a.quest_id);
  const bId = b.quest_id == null ? '' : String(b.quest_id);
  if (aId !== bId) return aId < bId ? -1 : 1;
  return compareCodeUnits(a.title, b.title);
}

// Stored quests ([{quest_id, title, status}]) grouped by normalized title.
// Rows without a title or status are skipped: they cannot answer anything.
function buildQuestIndex(quests) {
  const byTitle = new Map();
  for (const quest of Array.isArray(quests) ? quests : []) {
    if (!quest || typeof quest !== 'object') continue;
    const title = typeof quest.title === 'string' ? quest.title.trim() : '';
    const status = typeof quest.status === 'string' ? quest.status.trim().toUpperCase() : '';
    const key = normalizeQuestTitle(title);
    if (!key || !status) continue;
    const entry = {
      quest_id: quest.quest_id == null ? null : String(quest.quest_id),
      title,
      status
    };
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(entry);
  }
  for (const entries of byTitle.values()) entries.sort(compareQuestEntries);
  return byTitle;
}

// Resolve one stored {type:'quest', label} against the quest index (a Map from
// buildQuestIndex, or the stored array). A label matches its exact normalized
// title, and when it names a parent also every "Parent: Sub" entry below it;
// the least progressed match wins, so a parent is COMPLETED only when all its
// subquests are. Null when nothing matches - the caller reports it uncheckable.
function matchQuestRequirement(requirement, quests) {
  const index = quests instanceof Map ? quests : buildQuestIndex(quests);
  const raw = requirement && typeof requirement.label === 'string' ? requirement.label.trim() : '';
  const key = normalizeQuestTitle(raw.replace(RECOMMENDED_SUFFIX, ''));
  if (!key) return null;
  const candidates = [...(index.get(key) || [])];
  for (const [title, entries] of index) {
    if (title.startsWith(`${key}: `)) candidates.push(...entries);
  }
  if (candidates.length === 0) return null;
  candidates.sort(compareQuestEntries);
  return candidates[0];
}

// Compare parsed requirements against a stored profile's skills
// ([{skill, level}]) and, when the profile has a quest snapshot, its stored
// quests ([{quest_id, title, status}]). Returns the method-level answer:
//   can_do                  no required skill is below its label's level and
//                           no matched quest is short of COMPLETED (a merely
//                           recommended one does not block)
//   missing_requirements    skill labels the character does not meet, by
//                           skill, needed level and current level; quest
//                           labels whose stored status is not COMPLETED, by
//                           quest title and status
//   uncheckable_requirements  what the profile cannot check: items, quest
//                           labels that match no stored quest (or every one
//                           when the profile has no quest snapshot), and
//                           skill labels whose skill is not one of the
//                           profile's skills (never guessed at)
function matchRequirements(requirements, skills, quests) {
  const bySkill = new Map();
  for (const entry of Array.isArray(skills) ? skills : []) {
    if (!entry || typeof entry.skill !== 'string') continue;
    bySkill.set(entry.skill.trim().toLowerCase(), entry);
  }
  const questIndex = quests == null ? null : quests instanceof Map ? quests : buildQuestIndex(quests);

  const missing = [];
  const uncheckable = [];
  for (const requirement of parseRequirements(requirements)) {
    const type = typeof requirement.type === 'string' ? requirement.type.trim().toLowerCase() : '';
    if (type === 'quest') {
      const match = questIndex ? matchQuestRequirement(requirement, questIndex) : null;
      if (!match) {
        uncheckable.push({ type: requirement.type, label: requirement.label });
        continue;
      }
      if (match.status !== 'COMPLETED') {
        const label = typeof requirement.label === 'string' ? requirement.label : '';
        missing.push({
          type: 'quest',
          label: requirement.label,
          quest: match.title,
          status: match.status,
          recommended: RECOMMENDED_SUFFIX.test(label.trim())
        });
      }
      continue;
    }
    if (type !== 'skill') {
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
  normalizeQuestTitle,
  buildQuestIndex,
  matchQuestRequirement,
  matchRequirements
};
