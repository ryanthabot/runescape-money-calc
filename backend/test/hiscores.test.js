const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const { parseCsv, SKILLS } = require('../src/services/hiscores');

// A realistic index_lite.ws body: 30 three-column skill rows (rank,level,xp),
// then the two-column activity/boss rows the endpoint appends. Each skill row
// carries values derived from its position so a mislabelled row is obvious.
const skillRows = SKILLS.map((name, i) => `${1000 + i},${10 + i},${20000 + i}`);
const activityRows = ['-1,-1', '5,3', '42,18'];
const csv = [...skillRows, ...activityRows].join('\n');

describe('hiscores parseCsv', () => {
  it('labels all 30 skill rows in the official order with rank, level and xp', () => {
    expect(SKILLS).toHaveLength(30);
    expect(SKILLS).toEqual([
      'Overall', 'Attack', 'Strength', 'Defence', 'Ranged', 'Prayer', 'Magic',
      'Runecrafting', 'Hitpoints', 'Crafting', 'Mining', 'Smithing', 'Fishing',
      'Cooking', 'Firemaking', 'Woodcutting', 'Agility', 'Herblore', 'Thieving',
      'Fletching', 'Slayer', 'Farming', 'Construction', 'Hunter', 'Summoning',
      'Dungeoneering', 'Divination', 'Invention', 'Archaeology', 'Necromancy'
    ]);

    const { skills, totalLevel, totalXp } = parseCsv(csv);
    expect(skills).toHaveLength(30);
    skills.forEach((row, i) => {
      expect(row).toEqual({
        skill: SKILLS[i],
        rank: 1000 + i,
        level: 10 + i,
        xp: 20000 + i
      });
    });
    expect(totalLevel).toBe(10);
    expect(totalXp).toBe(20000);
  });

  it('never falls back to a "Skill N" label', () => {
    const { skills } = parseCsv(csv);
    skills.forEach((row) => {
      expect(row.skill.startsWith('Skill ')).toBe(false);
    });
  });

  it('drops the two-column activity rows', () => {
    const { skills } = parseCsv(csv);
    expect(skills).toHaveLength(30);
    expect(skills.some((row) => row.level === 3 && row.rank === 5)).toBe(false);
    expect(skills.some((row) => row.level === 18 && row.rank === 42)).toBe(false);
  });
});
