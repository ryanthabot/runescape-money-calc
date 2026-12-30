const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
// The guides list must never start wiki work; the wiki client is a bare mock,
// so a read that began a sync would surface in the no-wiki-work test below.
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: jest.fn(),
  fetchGuidePage: jest.fn(),
  MAX_CONCURRENT: 3
}));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const wikiTitles = require('../src/services/wikiTitles');
const wiki = require('../src/services/wiki');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const PROFILE = 'Testy McTest';
const PREFIX = 'Profile guide test ';
// Part 2's profile: skills and a quest snapshot. Its guides use their own
// prefix so the part-1 counts above stay untouched.
const QUEST_PROFILE = 'Questy McQuestface';
const QUEST_PREFIX = 'Quest guide test ';
let keyCounter = 0;

function addGuide(name, requirements, prefix = PREFIX) {
  keyCounter += 1;
  const info = run(
    `INSERT INTO guides (wiki_key, origin, name, requirements)
     VALUES (?, 'copy', ?, ?)`,
    [`guide-profile-filter-${keyCounter}`, `${prefix}${name}`, JSON.stringify(requirements)]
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

beforeAll(() => {
  seedProfile(PROFILE, {
    Attack: 70,
    Defence: 40,
    Magic: 50,
    Slayer: 1
  });
  addGuide('doable', [{ type: 'skill', label: 'Attack 60' }]);
  addGuide('cannot', [{ type: 'skill', label: 'Defence 90' }]);
  addGuide('partial', [
    { type: 'skill', label: 'Attack 50' },
    { type: 'skill', label: 'Magic 99' }
  ]);
  addGuide('unknown skill', [{ type: 'skill', label: 'Combat 138' }]);
  addGuide('other only', [{ type: 'other', label: 'First age outfit' }]);
  addGuide('recommended', [{ type: 'skill', label: 'Slayer 99 (recommended)' }]);

  // A profile with stored quest data: an exact completed quest, a parent
  // label spanning completed and started subquests, a leading "The" title
  // that is not started, and a label no stored quest matches.
  seedProfile(QUEST_PROFILE, { Attack: 70 });
  seedQuest('100', 'Desert Treasure', 'COMPLETED');
  seedQuest('200', 'Recipe for Disaster: Defeating the Culinaromancer', 'STARTED');
  seedQuest('201', 'Recipe for Disaster: Freeing Sir Amik Varze', 'COMPLETED');
  seedQuest('300', 'The Elder Kiln', 'NOT_STARTED');
  addGuide('completed quest', [{ type: 'quest', label: 'Desert Treasure' }], QUEST_PREFIX);
  addGuide('started quest', [{ type: 'quest', label: 'Recipe for Disaster' }], QUEST_PREFIX);
  addGuide('not started quest', [{ type: 'quest', label: 'Elder Kiln' }], QUEST_PREFIX);
  addGuide('unmatched quest', [{ type: 'quest', label: 'Monkey Madness' }], QUEST_PREFIX);
  addGuide('recommended quest', [{ type: 'quest', label: 'The Elder Kiln (recommended)' }], QUEST_PREFIX);
});

function list(query = {}) {
  return request(app).get('/api/guides').query({ search: PREFIX, limit: 200, ...query });
}

function byName(res, name, prefix = PREFIX) {
  return res.body.guides.find((guide) => guide.name === `${prefix}${name}`);
}

describe('GET /api/guides without a profile', () => {
  it("answers exactly today's list: no profile fields, no annotation", async () => {
    const res = await list();
    expect(res.status).toBe(200);
    // The whole body, key for key: nothing is added without profile params —
    // the price basis the live cross-check would carry (issue #1513) is null
    // here, since none of these guides' pages has a harvested method.
    expect(res.body).toEqual({
      guides: expect.any(Array),
      total: 6,
      limit: 200,
      offset: 0,
      price_basis: null
    });
    for (const guide of res.body.guides) {
      expect(guide).not.toHaveProperty('can_do');
      expect(guide).not.toHaveProperty('missing_requirements');
      expect(guide).not.toHaveProperty('uncheckable_requirements');
    }
  });
});

describe('GET /api/guides?profile=', () => {
  it('annotates every guide: can do, cannot do and partially lacks', async () => {
    const res = await list({ profile: PROFILE });
    expect(res.status).toBe(200);
    expect(res.body.profile).toEqual({ name: PROFILE });
    expect(res.body.total).toBe(6);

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
    const guide = byName(res, 'unknown skill');
    expect(guide.can_do).toBe(true);
    expect(guide.missing_requirements).toEqual([]);
    expect(guide.uncheckable_requirements).toEqual([
      { type: 'skill', label: 'Combat 138', skill: 'Combat', reason: 'unknown skill' }
    ]);
  });

  it('leaves a requirement of another type uncheckable instead of filtering on it', async () => {
    const res = await list({ profile: PROFILE });
    const guide = byName(res, 'other only');
    expect(guide.can_do).toBe(true);
    expect(guide.missing_requirements).toEqual([]);
    expect(guide.uncheckable_requirements).toEqual([{ type: 'other', label: 'First age outfit' }]);
  });

  it('lists a merely recommended skill as missing without blocking the guide', async () => {
    const res = await list({ profile: PROFILE });
    const guide = byName(res, 'recommended');
    expect(guide.can_do).toBe(true);
    expect(guide.missing_requirements).toEqual([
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

describe('GET /api/guides?profile=&can_do=1', () => {
  it('keeps only the guides the character can do, total over the filtered set', async () => {
    const res = await list({ profile: PROFILE, can_do: '1' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    const names = res.body.guides.map((guide) => guide.name).sort();
    expect(names).toEqual([
      `${PREFIX}doable`,
      `${PREFIX}other only`,
      `${PREFIX}recommended`,
      `${PREFIX}unknown skill`
    ].sort());
    expect(res.body.guides.every((guide) => guide.can_do)).toBe(true);
    expect(byName(res, 'cannot')).toBeUndefined();
    expect(byName(res, 'partial')).toBeUndefined();
  });

  it('slices the filtered set by limit and offset', async () => {
    // Default sort is name: the can-do set is doable, other only, recommended,
    // unknown skill — a page of two from offset 1 must carry total 4.
    const res = await list({ profile: PROFILE, can_do: '1', limit: 2, offset: 1 });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    expect(res.body.limit).toBe(2);
    expect(res.body.offset).toBe(1);
    expect(res.body.guides.map((guide) => guide.name)).toEqual([
      `${PREFIX}other only`,
      `${PREFIX}recommended`
    ]);
  });

  it('can_do=0 keeps every guide (annotation only)', async () => {
    const res = await list({ profile: PROFILE, can_do: '0' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(6);
    expect(res.body.guides.every((guide) => guide.can_do !== undefined)).toBe(true);
  });
});

describe('GET /api/guides?profile= with stored quests', () => {
  // The profile's own guides only: part 1's prefix is a different search.
  function questList(query = {}) {
    return list({ search: QUEST_PREFIX, ...query });
  }

  it('keeps a COMPLETED quest and drops uncompleted ones under can_do=1', async () => {
    const res = await questList({ profile: QUEST_PROFILE, can_do: '1' });
    expect(res.status).toBe(200);
    const names = res.body.guides.map((guide) => guide.name).sort();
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

  it('reports a recommended quest without blocking the guide', async () => {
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

describe('GET /api/guides profile errors', () => {
  it('answers 404 for an unknown profile', async () => {
    const res = await request(app).get('/api/guides').query({ profile: 'Nobody Here' });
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
      const res = await request(app).get('/api/guides').query(query);
      expect(res.status).toBe(422);
      expect(res.body.error.status).toBe(422);
      expect(typeof res.body.error.message).toBe('string');
    }
  });
});

describe('GET /api/guides starts no wiki work', () => {
  it('runs no sync and schedules no wiki title pass while filtering', async () => {
    const titlesSpy = jest.spyOn(wikiTitles, 'schedulePendingTitlesResolution');
    try {
      const res = await list({ profile: PROFILE, can_do: '1' });
      expect(res.status).toBe(200);
      expect(wiki.fetchGuideIndex).not.toHaveBeenCalled();
      expect(wiki.fetchGuidePage).not.toHaveBeenCalled();
      expect(titlesSpy).not.toHaveBeenCalled();
    } finally {
      titlesSpy.mockRestore();
    }
  });
});
