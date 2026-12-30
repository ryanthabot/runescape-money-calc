const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// Keep the suite offline: the bucket client is stubbed to empty result sets, so
// a read that started wiki work would show up in the no-upstream test.
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn().mockResolvedValue([]),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const wikiTitles = require('../src/services/wikiTitles');
const wikiHarvest = require('../src/services/wikiHarvest');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const PROFILE = 'Testy McTest';
const PREFIX = 'Profile test ';
// Part 2's profile: skills and a quest snapshot. Its methods use their own
// prefix so the part-1 counts above stay untouched.
const QUEST_PROFILE = 'Questy McQuestface';
const QUEST_PREFIX = 'Quest filter test ';
let slugCounter = 0;

function addMethod(name, requirements, prefix = PREFIX) {
  slugCounter += 1;
  const info = run(
    `INSERT INTO methods (slug, name, requirements, source)
     VALUES (?, ?, ?, 'custom')`,
    [`profile-filter-${slugCounter}`, `${prefix}${name}`, JSON.stringify(requirements)]
  );
  return Number(info.lastInsertRowid);
}

function seedProfile(name, skills) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  for (const [skill, level] of Object.entries(skills)) {
    run(
      `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
       VALUES (?, ?, ?, 0, 0)`,
      [name, skill, level]
    );
  }
}

// One stored quest row, as POST /api/profile writes it from the Player Data
// API: Jagex's internal id, its title (subquests as "Parent: Sub") and status.
function seedQuest(questId, title, status) {
  run(
    `INSERT INTO player_profile_quests (profile_name, quest_id, title, status)
     VALUES (?, ?, ?, ?)`,
    [QUEST_PROFILE, questId, title, status]
  );
}

const ids = {};

beforeAll(() => {
  seedProfile(PROFILE, {
    Overall: 1500,
    Attack: 70,
    Defence: 40,
    Magic: 50,
    Slayer: 1,
    Runecrafting: 1
  });
  ids.doable = addMethod('doable', [{ type: 'skill', label: 'Attack 60' }]);
  ids.cannot = addMethod('cannot', [{ type: 'skill', label: 'Defence 90' }]);
  ids.partial = addMethod('partial', [
    { type: 'skill', label: 'Attack 50' },
    { type: 'skill', label: 'Magic 99' }
  ]);
  ids.unknownSkill = addMethod('unknown skill', [{ type: 'skill', label: 'Combat 138' }]);
  ids.questOnly = addMethod('quest only', [{ type: 'quest', label: 'Family Crest' }]);
  ids.recommended = addMethod('recommended', [{ type: 'skill', label: 'Slayer 99 (recommended)' }]);

  // A profile with stored quest data: an exact completed quest, a parent
  // label spanning completed and started subquests, a leading "The" title
  // that is not started, and a label no stored quest matches.
  seedProfile(QUEST_PROFILE, { Attack: 70 });
  seedQuest('100', 'Desert Treasure', 'COMPLETED');
  seedQuest('200', 'Recipe for Disaster: Defeating the Culinaromancer', 'STARTED');
  seedQuest('201', 'Recipe for Disaster: Freeing Sir Amik Varze', 'COMPLETED');
  seedQuest('300', 'The Elder Kiln', 'NOT_STARTED');
  ids.questCompleted = addMethod('completed quest', [{ type: 'quest', label: 'Desert Treasure' }], QUEST_PREFIX);
  ids.questStarted = addMethod('started quest', [{ type: 'quest', label: 'Recipe for Disaster' }], QUEST_PREFIX);
  ids.questNotStarted = addMethod('not started quest', [{ type: 'quest', label: 'Elder Kiln' }], QUEST_PREFIX);
  ids.questUnmatched = addMethod('unmatched quest', [{ type: 'quest', label: 'Monkey Madness' }], QUEST_PREFIX);
  ids.questRecommended = addMethod(
    'recommended quest',
    [{ type: 'quest', label: 'The Elder Kiln (recommended)' }],
    QUEST_PREFIX
  );
});

function list(query = {}) {
  return request(app).get('/api/methods').query({ search: PREFIX, limit: 200, ...query });
}

function byName(res, name, prefix = PREFIX) {
  return res.body.methods.find((method) => method.name === `${prefix}${name}`);
}

describe('GET /api/methods without a profile', () => {
  it('answers exactly today\'s list: no profile fields, no annotation', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('profile');
    expect(res.body.total).toBe(6);
    for (const method of res.body.methods) {
      expect(method).not.toHaveProperty('can_do');
      expect(method).not.toHaveProperty('missing_requirements');
      expect(method).not.toHaveProperty('uncheckable_requirements');
    }
  });
});

describe('GET /api/methods?profile=', () => {
  it('annotates every method: can do, cannot do and partially lacks', async () => {
    const res = await list({ profile: PROFILE });
    expect(res.status).toBe(200);
    expect(res.body.profile).toEqual({ name: PROFILE });

    const doable = byName(res, 'doable');
    expect(doable.can_do).toBe(true);
    expect(doable.missing_requirements).toEqual([]);
    expect(doable.uncheckable_requirements).toEqual([]);

    const cannot = byName(res, 'cannot');
    expect(cannot.can_do).toBe(false);
    expect(cannot.missing_requirements).toEqual([
      {
        type: 'skill',
        skill: 'Defence',
        label: 'Defence 90',
        needed: 90,
        have: 40,
        recommended: false
      }
    ]);

    // Partially lacks: the met Attack 50 is not listed, the unmet Magic 99 is.
    const partial = byName(res, 'partial');
    expect(partial.can_do).toBe(false);
    expect(partial.missing_requirements).toEqual([
      {
        type: 'skill',
        skill: 'Magic',
        label: 'Magic 99',
        needed: 99,
        have: 50,
        recommended: false
      }
    ]);
  });

  it('labels an unknown skill name uncheckable instead of guessing', async () => {
    const res = await list({ profile: PROFILE });
    const method = byName(res, 'unknown skill');
    expect(method.can_do).toBe(true);
    expect(method.missing_requirements).toEqual([]);
    expect(method.uncheckable_requirements).toEqual([
      { type: 'skill', label: 'Combat 138', skill: 'Combat', reason: 'unknown skill' }
    ]);
  });

  it('does not filter on quests or items: they surface as uncheckable', async () => {
    const res = await list({ profile: PROFILE });
    const method = byName(res, 'quest only');
    expect(method.can_do).toBe(true);
    expect(method.uncheckable_requirements).toEqual([{ type: 'quest', label: 'Family Crest' }]);
  });

  it('lists a merely recommended skill as missing without blocking the method', async () => {
    const res = await list({ profile: PROFILE });
    const method = byName(res, 'recommended');
    expect(method.can_do).toBe(true);
    expect(method.missing_requirements).toEqual([
      {
        type: 'skill',
        skill: 'Slayer',
        label: 'Slayer 99 (recommended)',
        needed: 99,
        have: 1,
        recommended: true
      }
    ]);
  });

  it('matches the profile name case-insensitively and serves its stored spelling', async () => {
    const res = await list({ profile: PROFILE.toLowerCase() });
    expect(res.status).toBe(200);
    expect(res.body.profile).toEqual({ name: PROFILE });
  });
});

describe('GET /api/methods?profile=&can_do=1', () => {
  it('keeps only the methods the character can do', async () => {
    const res = await list({ profile: PROFILE, can_do: '1' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    const names = res.body.methods.map((method) => method.name).sort();
    expect(names).toEqual([
      `${PREFIX}doable`,
      `${PREFIX}quest only`,
      `${PREFIX}recommended`,
      `${PREFIX}unknown skill`
    ].sort());
    expect(res.body.methods.every((method) => method.can_do)).toBe(true);
    expect(byName(res, 'cannot')).toBeUndefined();
    expect(byName(res, 'partial')).toBeUndefined();
  });

  it('can_do=0 keeps every method (annotation only)', async () => {
    const res = await list({ profile: PROFILE, can_do: '0' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(6);
  });
});

describe('GET /api/methods?profile= with stored quests', () => {
  // The profile's own methods only: part 1's prefix is a different search.
  function questList(query = {}) {
    return list({ search: QUEST_PREFIX, ...query });
  }

  it('keeps a COMPLETED quest and drops uncompleted ones under can_do=1', async () => {
    const res = await questList({ profile: QUEST_PROFILE, can_do: '1' });
    expect(res.status).toBe(200);
    const names = res.body.methods.map((method) => method.name).sort();
    expect(names).toEqual(
      [
        `${QUEST_PREFIX}completed quest`,
        `${QUEST_PREFIX}recommended quest`,
        `${QUEST_PREFIX}unmatched quest`
      ].sort()
    );
    expect(byName(res, 'started quest', QUEST_PREFIX)).toBeUndefined();
    expect(byName(res, 'not started quest', QUEST_PREFIX)).toBeUndefined();
  });

  it('names the uncompleted quest with its status when only annotating', async () => {
    const res = await questList({ profile: QUEST_PROFILE });

    const completed = byName(res, 'completed quest', QUEST_PREFIX);
    expect(completed.can_do).toBe(true);
    expect(completed.missing_requirements).toEqual([]);
    expect(completed.uncheckable_requirements).toEqual([]);

    // A parent label spans its subquests: the least advanced one decides, so
    // the started subquest is named even though its sibling is completed.
    const started = byName(res, 'started quest', QUEST_PREFIX);
    expect(started.can_do).toBe(false);
    expect(started.missing_requirements).toEqual([
      {
        type: 'quest',
        label: 'Recipe for Disaster',
        quest: 'Recipe for Disaster: Defeating the Culinaromancer',
        status: 'STARTED',
        recommended: false
      }
    ]);

    // "Elder Kiln" matches the stored "The Elder Kiln".
    const notStarted = byName(res, 'not started quest', QUEST_PREFIX);
    expect(notStarted.can_do).toBe(false);
    expect(notStarted.missing_requirements).toEqual([
      {
        type: 'quest',
        label: 'Elder Kiln',
        quest: 'The Elder Kiln',
        status: 'NOT_STARTED',
        recommended: false
      }
    ]);
  });

  it('keeps a label no stored quest matches uncheckable', async () => {
    const res = await questList({ profile: QUEST_PROFILE });
    const unmatched = byName(res, 'unmatched quest', QUEST_PREFIX);
    expect(unmatched.can_do).toBe(true);
    expect(unmatched.missing_requirements).toEqual([]);
    expect(unmatched.uncheckable_requirements).toEqual([{ type: 'quest', label: 'Monkey Madness' }]);
  });

  it('reports a recommended quest without blocking the method', async () => {
    const res = await questList({ profile: QUEST_PROFILE });
    const recommended = byName(res, 'recommended quest', QUEST_PREFIX);
    expect(recommended.can_do).toBe(true);
    expect(recommended.missing_requirements).toEqual([
      {
        type: 'quest',
        label: 'The Elder Kiln (recommended)',
        quest: 'The Elder Kiln',
        status: 'NOT_STARTED',
        recommended: true
      }
    ]);
  });
});

describe('GET /api/methods deterministic ordering', () => {
  const ORDER_PREFIX = 'Order test ';
  let tieIds;

  beforeAll(() => {
    // Identical names and economics: only the id can decide the order.
    tieIds = [
      addMethod('tie', [], ORDER_PREFIX),
      addMethod('tie', [], ORDER_PREFIX)
    ];
  });

  it('breaks an equal name and economics tie by id, in both directions', async () => {
    for (const direction of ['asc', 'desc']) {
      const res = await list({ search: ORDER_PREFIX, sort: 'name', direction });
      expect(res.status).toBe(200);
      expect(res.body.methods.map((method) => method.id)).toEqual(tieIds);
    }
  });
});

describe('GET /api/methods profile errors', () => {
  it('answers 404 for an unknown profile', async () => {
    const res = await request(app).get('/api/methods').query({ profile: 'Nobody Here' });
    expect(res.status).toBe(404);
    expect(res.body.error).toEqual({ message: 'Profile not found', status: 404 });
  });

  it('answers 422 for malformed profile/can_do params', async () => {
    const cases = [
      { can_do: '1' },
      { profile: '' },
      { profile: 'x'.repeat(201) },
      { profile: PROFILE, can_do: 'maybe' },
      { profile: ['a', 'b'] }
    ];
    for (const query of cases) {
      const res = await request(app).get('/api/methods').query(query);
      expect(res.status).toBe(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
    }
  });
});

describe('GET /api/methods starts no upstream work', () => {
  it('runs no harvest and schedules no wiki title pass', async () => {
    const harvestSpy = jest.spyOn(wikiHarvest, 'runMethodsHarvest');
    const titlesSpy = jest.spyOn(wikiTitles, 'schedulePendingTitlesResolution');
    try {
      const res = await list({ profile: PROFILE, can_do: '1' });
      expect(res.status).toBe(200);
      expect(harvestSpy).not.toHaveBeenCalled();
      expect(titlesSpy).not.toHaveBeenCalled();
    } finally {
      harvestSpy.mockRestore();
      titlesSpy.mockRestore();
    }
  });
});
