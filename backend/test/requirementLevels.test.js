const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const {
  parseRequirement,
  parseRequirements,
  matchRequirements
} = require('../src/services/requirementLevels');

// The label shapes the harvest really writes (wikiHarvest.js):
// - skillRequirements: `${s.name} ${level}` or the bare name
// - parseSkillRequirements: `${name} ${level}` or the bare name, plus the
//   " (recommended)" suffix
// - quest/item/other attributes: a label and no level.
describe('parseRequirement (skill labels)', () => {
  it('parses a leveled skill label', () => {
    expect(parseRequirement({ type: 'skill', label: 'Attack 70' })).toEqual({
      type: 'skill',
      label: 'Attack 70',
      skill: 'Attack',
      level: 70,
      recommended: false
    });
  });

  it('parses a level-less skill label', () => {
    expect(parseRequirement({ type: 'skill', label: 'Runecrafting' })).toEqual({
      type: 'skill',
      label: 'Runecrafting',
      skill: 'Runecrafting',
      level: null,
      recommended: false
    });
  });

  it('strips the (recommended) suffix, with or without a level', () => {
    expect(parseRequirement({ type: 'skill', label: 'Slayer 85 (recommended)' })).toMatchObject({
      skill: 'Slayer',
      level: 85,
      recommended: true
    });
    expect(parseRequirement({ type: 'skill', label: 'Defence (recommended)' })).toMatchObject({
      skill: 'Defence',
      level: null,
      recommended: true
    });
  });

  it('handles case differences and extra whitespace', () => {
    expect(parseRequirement({ type: 'skill', label: 'attack 70' })).toMatchObject({
      skill: 'attack',
      level: 70
    });
    expect(parseRequirement({ type: 'skill', label: '  ATTACK   70   ( Recommended )  ' })).toMatchObject({
      skill: 'ATTACK',
      level: 70,
      recommended: true
    });
    expect(parseRequirement({ type: 'SKILL', label: 'Magic 99' })).toMatchObject({
      type: 'skill',
      skill: 'Magic',
      level: 99
    });
  });

  it('keeps a two-digit and a three-digit level', () => {
    expect(parseRequirement({ type: 'skill', label: 'Invention 1' }).level).toBe(1);
    expect(parseRequirement({ type: 'skill', label: 'Invention 120' }).level).toBe(120);
  });

  it('does not read a level out of a label that does not end in one', () => {
    expect(parseRequirement({ type: 'skill', label: 'Attack 70/75' })).toMatchObject({
      skill: 'Attack 70/75',
      level: null
    });
  });
});

describe('parseRequirement (non-skill labels)', () => {
  it('leaves quests and items exactly {type, label}', () => {
    expect(parseRequirement({ type: 'quest', label: 'Family Crest' })).toEqual({
      type: 'quest',
      label: 'Family Crest'
    });
    expect(parseRequirement({ type: 'item', label: 'Goldsmith gauntlets' })).toEqual({
      type: 'item',
      label: 'Goldsmith gauntlets'
    });
    // A trailing number in a quest title is not a skill level.
    expect(parseRequirement({ type: 'quest', label: 'Dragon Slayer 2' })).toEqual({
      type: 'quest',
      label: 'Dragon Slayer 2'
    });
  });

  it('returns null for a malformed entry', () => {
    expect(parseRequirement(null)).toBeNull();
    expect(parseRequirement('Attack 70')).toBeNull();
    expect(parseRequirement([])).toBeNull();
  });
});

describe('parseRequirements', () => {
  it('maps a stored list and drops malformed entries', () => {
    const parsed = parseRequirements([
      { type: 'skill', label: 'Attack 70' },
      null,
      { type: 'quest', label: 'Family Crest' },
      { type: 'skill', label: 'Runecrafting' }
    ]);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({ skill: 'Attack', level: 70 });
    expect(parsed[1]).toEqual({ type: 'quest', label: 'Family Crest' });
    expect(parsed[2]).toMatchObject({ skill: 'Runecrafting', level: null });
  });

  it('answers an empty list for a non-array', () => {
    expect(parseRequirements(undefined)).toEqual([]);
    expect(parseRequirements('[]')).toEqual([]);
  });
});

describe('matchRequirements', () => {
  const skills = [
    { skill: 'Overall', level: 1500 },
    { skill: 'Attack', level: 70 },
    { skill: 'Defence', level: 40 },
    { skill: 'Runecrafting', level: 1 }
  ];

  it('meets leveled and level-less requirements the profile has', () => {
    expect(
      matchRequirements(
        [
          { type: 'skill', label: 'Attack 70' },
          { type: 'skill', label: 'Runecrafting' }
        ],
        skills
      )
    ).toEqual({ can_do: true, missing_requirements: [], uncheckable_requirements: [] });
  });

  it('reports a skill below its label level with what is needed and had', () => {
    const result = matchRequirements([{ type: 'skill', label: 'Defence 90' }], skills);
    expect(result.can_do).toBe(false);
    expect(result.missing_requirements).toEqual([
      {
        type: 'skill',
        skill: 'Defence',
        label: 'Defence 90',
        needed: 90,
        have: 40,
        recommended: false
      }
    ]);
    expect(result.uncheckable_requirements).toEqual([]);
  });

  it('matches skill names case-insensitively', () => {
    expect(matchRequirements([{ type: 'skill', label: 'attack 60' }], skills).can_do).toBe(true);
  });

  it('does not let a merely recommended skill block the method', () => {
    const result = matchRequirements([{ type: 'skill', label: 'Defence 90 (recommended)' }], skills);
    expect(result.can_do).toBe(true);
    expect(result.missing_requirements).toHaveLength(1);
    expect(result.missing_requirements[0]).toMatchObject({ skill: 'Defence', needed: 90, recommended: true });
  });

  it('surfaces what it cannot check instead of guessing', () => {
    const result = matchRequirements(
      [
        { type: 'quest', label: 'Family Crest' },
        { type: 'item', label: 'Goldsmith gauntlets' },
        { type: 'skill', label: 'Combat 138' }
      ],
      skills
    );
    expect(result.can_do).toBe(true);
    expect(result.missing_requirements).toEqual([]);
    expect(result.uncheckable_requirements).toEqual([
      { type: 'quest', label: 'Family Crest' },
      { type: 'item', label: 'Goldsmith gauntlets' },
      { type: 'skill', label: 'Combat 138', skill: 'Combat', reason: 'unknown skill' }
    ]);
  });

  it('treats a missing profile level as not met, never as zero', () => {
    const result = matchRequirements([{ type: 'skill', label: 'Attack 70' }], [
      { skill: 'Attack', level: null }
    ]);
    expect(result.can_do).toBe(false);
    expect(result.missing_requirements[0]).toMatchObject({ skill: 'Attack', needed: 70, have: null });
  });
});
