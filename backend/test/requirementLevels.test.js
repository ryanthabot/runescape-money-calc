const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const {
  parseRequirement,
  parseRequirements,
  normalizeQuestTitle,
  buildQuestIndex,
  matchQuestRequirement,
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

// The stored quest snapshot is Jagex's own quest map (Player Data API), keyed
// by internal quest id with titles that include subquests and miniquests; the
// method labels are wiki page titles.
describe('normalizeQuestTitle', () => {
  it('folds case, whitespace and punctuation', () => {
    expect(normalizeQuestTitle('Recipe for Disaster: Defeating the Culinaromancer')).toBe(
      normalizeQuestTitle('  recipe for disaster :  defeating the culinaromancer! ')
    );
    expect(normalizeQuestTitle('Once Upon a Time in Gielinor...')).toBe('once upon a time in gielinor');
  });

  it('drops a leading "The" from the title and from each subquest segment', () => {
    expect(normalizeQuestTitle('The Elder Kiln')).toBe(normalizeQuestTitle('Elder Kiln'));
    expect(normalizeQuestTitle('Dimension of Disaster: The Curse of Arrav')).toBe(
      normalizeQuestTitle('Dimension of Disaster: Curse of Arrav')
    );
  });

  it('folds apostrophes, dashes and ampersands', () => {
    expect(normalizeQuestTitle("Hero's Welcome")).toBe(normalizeQuestTitle('Heros Welcome'));
    expect(normalizeQuestTitle('Hero\u2019s Welcome')).toBe('heros welcome');
    expect(normalizeQuestTitle('Half-Blood')).toBe(normalizeQuestTitle('Half Blood'));
    expect(normalizeQuestTitle('Monkey Madness & More')).toBe(normalizeQuestTitle('Monkey Madness and More'));
  });

  it('answers an empty key for a non-string or an empty title', () => {
    expect(normalizeQuestTitle(null)).toBe('');
    expect(normalizeQuestTitle('  !!!  ')).toBe('');
  });
});

describe('matchQuestRequirement', () => {
  const quests = [
    { quest_id: '350', title: 'Let Them Eat Pie', status: 'COMPLETED' },
    { quest_id: '371', title: 'Dimension of Disaster', status: 'STARTED' },
    { quest_id: '373', title: 'Dimension of Disaster: Shield of Arrav', status: 'NOT_STARTED' },
    { quest_id: '376', title: 'Dimension of Disaster: Curse of Arrav', status: 'STARTED' },
    { quest_id: '480', title: 'Extinction', status: 'COMPLETED' }
  ];

  it('resolves an exact normalized title to its stored status', () => {
    expect(matchQuestRequirement({ type: 'quest', label: 'extinction' }, quests)).toMatchObject({
      quest_id: '480',
      title: 'Extinction',
      status: 'COMPLETED'
    });
    expect(matchQuestRequirement({ type: 'quest', label: 'The Elder Kiln' }, quests)).toBeNull();
  });

  it('resolves a parent label across its subquests to the least progressed one', () => {
    // The parent row itself says STARTED; the not-started subquest still wins.
    expect(matchQuestRequirement({ type: 'quest', label: 'Dimension of Disaster' }, quests)).toMatchObject({
      quest_id: '373',
      title: 'Dimension of Disaster: Shield of Arrav',
      status: 'NOT_STARTED'
    });
  });

  it('resolves a full subquest label exactly', () => {
    expect(
      matchQuestRequirement({ type: 'quest', label: 'Dimension of Disaster: Curse of Arrav' }, quests)
    ).toMatchObject({ quest_id: '376', status: 'STARTED' });
  });

  it('resolves duplicate titles deterministically to the least progressed', () => {
    const duplicates = [
      { quest_id: '9', title: 'Same Quest', status: 'COMPLETED' },
      { quest_id: '10', title: 'Same Quest', status: 'STARTED' },
      { quest_id: '11', title: 'Same Quest', status: 'STARTED' }
    ];
    expect(matchQuestRequirement({ type: 'quest', label: 'Same Quest' }, duplicates)).toMatchObject({
      quest_id: '10',
      status: 'STARTED'
    });
    expect(matchQuestRequirement({ type: 'quest', label: 'Same Quest' }, [...duplicates].reverse())).toMatchObject({
      quest_id: '10',
      status: 'STARTED'
    });
  });

  it('breaks title ties in code-unit order, not the machine locale (#879)', () => {
    // Two stored rows normalizing onto one title, with the same status and
    // quest id, so the stored title is the last tie-break. 'A' sorts before
    // 'a' as UTF-16 code units, but every locale-aware collation orders the
    // lowercase spelling first at tertiary strength, so localeCompare would
    // flip this pair depending on the machine's locale.
    const duplicates = [
      { quest_id: '47', title: 'apple quest', status: 'COMPLETED' },
      { quest_id: '47', title: 'Apple quest', status: 'COMPLETED' }
    ];
    for (const rows of [duplicates, [...duplicates].reverse()]) {
      expect(matchQuestRequirement({ type: 'quest', label: 'Apple Quest' }, rows)).toMatchObject({
        quest_id: '47',
        title: 'Apple quest'
      });
    }
  });

  it('matches a recommended suffix and answers null when nothing matches', () => {
    expect(
      matchQuestRequirement({ type: 'quest', label: 'Extinction (recommended)' }, quests)
    ).toMatchObject({ quest_id: '480', status: 'COMPLETED' });
    expect(matchQuestRequirement({ type: 'quest', label: 'Monkey Madness' }, quests)).toBeNull();
    expect(matchQuestRequirement({ type: 'quest', label: '' }, quests)).toBeNull();
  });

  it('builds the same index from the stored rows', () => {
    const index = buildQuestIndex(quests);
    expect(index.get(normalizeQuestTitle('Extinction'))).toHaveLength(1);
    expect(buildQuestIndex([null, { title: null, status: 'COMPLETED' }]).size).toBe(0);
  });
});

describe('matchRequirements (quests)', () => {
  const skills = [{ skill: 'Attack', level: 70 }];
  const quests = [
    { quest_id: '1', title: 'Desert Treasure', status: 'COMPLETED' },
    { quest_id: '2', title: 'Recipe for Disaster: Defeating the Culinaromancer', status: 'STARTED' },
    { quest_id: '3', title: 'The Elder Kiln', status: 'NOT_STARTED' }
  ];

  it('keeps a COMPLETED quest and reports the uncompleted ones with their status', () => {
    const result = matchRequirements(
      [
        { type: 'quest', label: 'Desert Treasure' },
        { type: 'quest', label: 'Recipe for Disaster' },
        { type: 'quest', label: 'Elder Kiln' }
      ],
      skills,
      quests
    );
    expect(result.can_do).toBe(false);
    expect(result.missing_requirements).toEqual([
      {
        type: 'quest',
        label: 'Recipe for Disaster',
        quest: 'Recipe for Disaster: Defeating the Culinaromancer',
        status: 'STARTED',
        recommended: false
      },
      {
        type: 'quest',
        label: 'Elder Kiln',
        quest: 'The Elder Kiln',
        status: 'NOT_STARTED',
        recommended: false
      }
    ]);
    expect(result.uncheckable_requirements).toEqual([]);
  });

  it('does not let a recommended quest block the method', () => {
    const result = matchRequirements(
      [{ type: 'quest', label: 'The Elder Kiln (recommended)' }],
      skills,
      quests
    );
    expect(result.can_do).toBe(true);
    expect(result.missing_requirements).toEqual([
      {
        type: 'quest',
        label: 'The Elder Kiln (recommended)',
        quest: 'The Elder Kiln',
        status: 'NOT_STARTED',
        recommended: true
      }
    ]);
  });

  it('keeps an unmatched label uncheckable', () => {
    const result = matchRequirements([{ type: 'quest', label: 'Monkey Madness' }], skills, quests);
    expect(result.can_do).toBe(true);
    expect(result.missing_requirements).toEqual([]);
    expect(result.uncheckable_requirements).toEqual([{ type: 'quest', label: 'Monkey Madness' }]);
  });

  it('answers part 1 exactly when the profile has no quest snapshot', () => {
    for (const noQuests of [undefined, [], buildQuestIndex([])]) {
      const result = matchRequirements(
        [
          { type: 'quest', label: 'Family Crest' },
          { type: 'item', label: 'Goldsmith gauntlets' }
        ],
        skills,
        noQuests
      );
      expect(result).toEqual({
        can_do: true,
        missing_requirements: [],
        uncheckable_requirements: [
          { type: 'quest', label: 'Family Crest' },
          { type: 'item', label: 'Goldsmith gauntlets' }
        ]
      });
    }
  });

  it('keeps part 1\'s skill answer beside the quest answer', () => {
    const result = matchRequirements(
      [
        { type: 'skill', label: 'Attack 70' },
        { type: 'skill', label: 'Defence 90' }
      ],
      [...skills, { skill: 'Defence', level: 40 }],
      quests
    );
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
  });
});
