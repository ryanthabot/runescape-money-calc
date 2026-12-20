const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const { SKILLS, parseCsv } = require('../src/services/hiscores');

const EXPECTED_SKILLS = [
  'Overall', 'Attack', 'Defence', 'Strength', 'Hitpoints', 'Ranged', 'Prayer',
  'Magic', 'Cooking', 'Woodcutting', 'Fletching', 'Fishing', 'Firemaking',
  'Crafting', 'Smithing', 'Mining', 'Herblore', 'Agility', 'Thieving', 'Slayer',
  'Farming', 'Runecrafting', 'Hunter', 'Construction', 'Summoning',
  'Dungeoneering', 'Divination', 'Invention', 'Archaeology', 'Necromancy'
];

describe('hiscores SKILLS order', () => {
  it('uses the lite-ws protocol order, not the website display order', () => {
    expect(SKILLS).toEqual(EXPECTED_SKILLS);
    expect(SKILLS.length).toBe(30);
  });

  it('pins every skill to its protocol position', () => {
    EXPECTED_SKILLS.forEach((name, i) => {
      expect(SKILLS[i]).toBe(name);
    });
  });
});

describe('parseCsv', () => {
  it('maps each CSV row to the skill at that position', () => {
    const csv = EXPECTED_SKILLS.map((_, i) => `${i + 100},${i + 1},${(i + 1) * 1000}`).join('\n');
    const parsed = parseCsv(csv);
    expect(parsed.skills.length).toBe(EXPECTED_SKILLS.length);
    EXPECTED_SKILLS.forEach((name, i) => {
      expect(parsed.skills[i].skill).toBe(name);
      expect(parsed.skills[i].rank).toBe(i + 100);
      expect(parsed.skills[i].level).toBe(i + 1);
      expect(parsed.skills[i].xp).toBe((i + 1) * 1000);
    });
    expect(parsed.totalLevel).toBe(1);
    expect(parsed.totalXp).toBe(1000);
  });

  it('ignores a two-field activity row after the 30 skill rows', () => {
    const rows = EXPECTED_SKILLS.map((_, i) => `${i + 1},${i + 1},${(i + 1) * 1000}`);
    rows.push('1234,5678'); // activity row: rank,score
    const parsed = parseCsv(rows.join('\n'));
    expect(parsed.skills.length).toBe(EXPECTED_SKILLS.length);
    expect(parsed.skills[0].skill).toBe('Overall');
  });

  it('tolerates an unranked row (-1 rank) without leaking into level/xp', () => {
    const rows = EXPECTED_SKILLS.map((_, i) => `${i + 1},${i + 1},${(i + 1) * 1000}`);
    rows[2] = '-1,50,12345'; // Defence unranked
    const parsed = parseCsv(rows.join('\n'));
    const defence = parsed.skills[2];
    expect(defence.skill).toBe('Defence');
    expect(defence.level).toBe(50);
    expect(defence.xp).toBe(12345);
    // rank is either -1 (tolerated) or null (mapped); never a level/xp value
    expect(defence.rank === -1 || defence.rank === null).toBe(true);
  });

  it('leaves the display-order skills out of their wrong slots', () => {
    // Defence (protocol index 2) must not be labelled Strength, etc.
    const csv = EXPECTED_SKILLS.map((_, i) => `${i + 1},${i + 1},${(i + 1) * 1000}`).join('\n');
    const parsed = parseCsv(csv);
    expect(parsed.skills[2].skill).toBe('Defence');
    expect(parsed.skills[3].skill).toBe('Strength');
    expect(parsed.skills[4].skill).toBe('Hitpoints');
    expect(parsed.skills[8].skill).toBe('Cooking');
    expect(parsed.skills[17].skill).toBe('Agility');
    expect(parsed.skills[21].skill).toBe('Runecrafting');
    expect(parsed.skills[22].skill).toBe('Hunter');
    expect(parsed.skills[23].skill).toBe('Construction');
  });
});
