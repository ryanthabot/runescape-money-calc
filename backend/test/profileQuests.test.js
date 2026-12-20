const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get: jest.fn(), interceptors: { response: { use: jest.fn() } } }));
  return { __esModule: true, default: { get, create }, get, create };
});
jest.mock('../src/services/upstreamLimiter', () => ({
  reserve: jest.fn().mockResolvedValue(undefined),
  slowDown: jest.fn(),
  penalizeUntil: jest.fn()
}));

const request = require('supertest');
const app = require('../src/index');
const { getDatabase } = require('../src/models/database');
const hiscores = require('../src/services/hiscores');
const playerData = require('../src/services/playerData');

const SKILL_COUNT = 30;

// A minimal hiscores CSV, so the skills half of the import succeeds and the
// tests below exercise the quest half specifically.
function makeCsv() {
  return Array.from({ length: SKILL_COUNT }, (_, i) => {
    const lvl = 1 + i;
    return `${i + 1},${lvl},${lvl * 1000}`;
  }).join('\n');
}

// Recorded from the live Player Data API on 2026-12-20 (response for a real
// character, trimmed to ten entries that cover every documented cell: the
// three status values, difficulty 0-4 plus the 250 parent nodes, eligible
// true and false, members true and false). Each entry is verbatim from the
// recording; the top-level qp/qp_max are the recording's own values, so the
// completed quests in the trimmed map sum to 11 while the API's top-level
// qp says 471 — exactly the gap that pins "never summed".
function recordedPlayerData() {
  return {
    name: 'Zezima',
    qp_max: 477,
    qp: 471,
    quests: {
      350: { difficulty: 0, eligible: true, members: false, title: 'Let Them Eat Pie', qp: 1, status: 'COMPLETED' },
      351: { difficulty: 3, eligible: true, members: true, title: 'The Elder Kiln', qp: 2, status: 'COMPLETED' },
      371: { difficulty: 250, eligible: true, members: true, title: 'Dimension of Disaster', qp: 2, status: 'STARTED' },
      373: { difficulty: 0, eligible: false, members: true, title: 'Dimension of Disaster: Shield of Arrav', qp: 1, status: 'NOT_STARTED' },
      376: { difficulty: 3, eligible: true, members: true, title: 'Dimension of Disaster: Curse of Arrav', qp: 1, status: 'STARTED' },
      470: { difficulty: 2, eligible: true, members: true, title: 'The Vault of Shadows', qp: 0, status: 'COMPLETED' },
      471: { difficulty: 0, eligible: true, members: true, title: 'Foreshadowing', qp: 0, status: 'COMPLETED' },
      473: { difficulty: 1, eligible: true, members: true, title: 'Battle of the Monolith', qp: 0, status: 'COMPLETED' },
      477: { difficulty: 250, eligible: true, members: true, title: 'Once Upon a Time in Gielinor', qp: 4, status: 'COMPLETED' },
      480: { difficulty: 4, eligible: true, members: true, title: 'Extinction', qp: 4, status: 'COMPLETED' }
    }
  };
}

const HISCORES_URL = 'https://services.runescape.com/m=hiscore/index_lite.ws?player=Zezima';
const QUESTS_URL = 'https://secure.runescape.com/m=adventurers-log/api/v1/playerData/Zezima?includeQuests=true';

// Dispatch on the upstream URL, so a test pins only the upstream it cares
// about and the call order of the two clients stays free to change.
function stubUpstream({ hiscores = makeCsv(), playerDataBody = recordedPlayerData() } = {}) {
  require('axios').default.get.mockImplementation(async (url) => {
    const target = String(url);
    if (target.includes('/m=hiscore/')) {
      if (hiscores instanceof Error) throw hiscores;
      return { status: 200, data: hiscores };
    }
    if (target.includes('/m=adventurers-log/')) {
      if (playerDataBody instanceof Error) throw playerDataBody;
      return { status: 200, data: playerDataBody };
    }
    throw new Error(`unexpected upstream URL in test: ${target}`);
  });
}

function axiosCalls() {
  return require('axios').default.get.mock.calls;
}

// Both upstream clients keep their own in-memory response caches (part 1's
// hiscores, part 2's Player Data); the tests' throwaway database is fresh
// per file, but these caches are module state and must be cleared so a
// test's POST really reaches the mocked HTTP and its call assertions.
function clearUpstreamCaches() {
  hiscores.clearCache();
  playerData.clearCache();
}

function questsByName(profile, questId) {
  return profile.quests.find((q) => q.quest_id === questId);
}

describe('POST /api/profile: quest import (Player Data API)', () => {
  beforeEach(() => {
    clearUpstreamCaches();
    require('axios').default.get.mockReset();
  });

  it('imports quests beside skills and serves the documented shape (201)', async () => {
    stubUpstream();
    const res = await request(app).post('/api/profile').send({ name: 'Zezima' });
    expect(res.status).toBe(201);
    expect(res.body.profile.name).toBe('Zezima');
    expect(res.body.profile.skills.length).toBe(SKILL_COUNT);

    expect(res.body.profile.qp).toBe(471);
    expect(res.body.profile.qp_max).toBe(477);
    expect(res.body.profile.quests.length).toBe(10);

    // Every entry keyed by Jagex's internal quest id, carrying the recorded
    // fields. Spot rows by id — the array order is the client's stable
    // quest_id ordering, never the upstream map's insertion order.
    const shield = questsByName(res.body.profile, '373');
    expect(shield).toEqual({
      quest_id: '373',
      title: 'Dimension of Disaster: Shield of Arrav',
      difficulty: 0,
      members: 1,
      qp: 1,
      eligible: 0,
      status: 'NOT_STARTED'
    });
    expect(questsByName(res.body.profile, '371')).toMatchObject({ status: 'STARTED', difficulty: 250 });
    expect(questsByName(res.body.profile, '480')).toMatchObject({ status: 'COMPLETED', difficulty: 4, eligible: 1 });
    expect(questsByName(res.body.profile, '350')).toMatchObject({ members: 0, eligible: 1 });

    // The pins the issue asks for, across the whole snapshot: the three
    // status values, difficulty 0-4 and 250, both eligible flags.
    expect(new Set(res.body.profile.quests.map((q) => q.status))).toEqual(
      new Set(['NOT_STARTED', 'STARTED', 'COMPLETED'])
    );
    expect(new Set(res.body.profile.quests.map((q) => q.difficulty))).toEqual(
      new Set([0, 1, 2, 3, 4, 250])
    );
    expect(new Set(res.body.profile.quests.map((q) => q.eligible))).toEqual(new Set([0, 1]));
  });

  it('serves qp from the stored top-level value, never summed from completed quests', async () => {
    stubUpstream();
    const res = await request(app).post('/api/profile').send({ name: 'Zezima' });
    expect(res.status).toBe(201);
    const completedSum = res.body.profile.quests
      .filter((q) => q.status === 'COMPLETED')
      .reduce((total, q) => total + q.qp, 0);
    expect(completedSum).toBe(11);
    // The API's top-level qp, verbatim — not the sum above.
    expect(res.body.profile.qp).toBe(471);
    expect(res.body.profile.qp_max).toBe(477);
  });

  it('carries the snapshot age and the freshness note', async () => {
    stubUpstream();
    const res = await request(app).post('/api/profile').send({ name: 'Zezima' });
    expect(res.status).toBe(201);
    expect(typeof res.body.profile.quests_fetched_at).toBe('string');
    expect(Number.isNaN(Date.parse(res.body.profile.quests_fetched_at))).toBe(false);
    expect(res.body.profile.quests_age_seconds).toBeGreaterThanOrEqual(0);
    expect(res.body.profile.quests_age_seconds).toBeLessThan(5);
    expect(res.body.profile.quests_note).toBe(playerData.FRESHNESS_NOTE);
    expect(res.body.profile.quests_note).toMatch(/Adventurer's Log/);
    expect(res.body.profile.quests_note).toMatch(/ten minutes/);
  });

  it('sends only the name upstream, on the documented Player Data URL', async () => {
    stubUpstream();
    await request(app).post('/api/profile').send({ name: 'Zezima' });
    const calls = axiosCalls();
    expect(calls.length).toBe(2);
    // Exact URLs: nothing but the (encoded) name and the documented
    // includeQuests flag travels — no skills, no other parameter.
    expect(calls.map((c) => c[0]).sort()).toEqual([HISCORES_URL, QUESTS_URL].sort());
  });

  it('serves stored quests on GET without any upstream call', async () => {
    stubUpstream();
    await request(app).post('/api/profile').send({ name: 'Zezima' });
    const before = axiosCalls().length;

    const one = await request(app).get('/api/profile/Zezima');
    expect(one.status).toBe(200);
    expect(one.body.profile.qp).toBe(471);
    expect(one.body.profile.quests.length).toBe(10);
    expect(one.body.profile.quests_note).toBe(playerData.FRESHNESS_NOTE);

    const list = await request(app).get('/api/profile');
    expect(list.status).toBe(200);
    const listed = list.body.profiles.find((p) => p.name === 'Zezima');
    expect(listed.quests.length).toBe(10);
    expect(listed.qp).toBe(471);

    expect(axiosCalls().length).toBe(before);
  });

  it('returns 404 with no upstream call for an unknown profile', async () => {
    stubUpstream();
    const res = await request(app).get('/api/profile/NeverImported');
    expect(res.status).toBe(404);
    expect(axiosCalls().length).toBe(0);
  });

  it('serves nulls (never zeros) for a profile imported before quests existed', async () => {
    // A part-1 profile, written the way master stored it: no quest rows.
    const db = getDatabase();
    db.prepare(
      `INSERT INTO player_profiles (name, imported_at, refreshed_at)
       VALUES ('OldChar', '2026-01-01 00:00:00', '2026-01-01 00:00:00')`
    ).run();
    db.prepare(
      `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
       VALUES ('OldChar', 'Overall', 1000, 50000000, NULL)`
    ).run();

    const res = await request(app).get('/api/profile/OldChar');
    expect(res.status).toBe(200);
    expect(res.body.profile.skills.length).toBe(1);
    expect(res.body.profile.qp).toBeNull();
    expect(res.body.profile.qp_max).toBeNull();
    expect(res.body.profile.quests).toEqual([]);
    expect(res.body.profile.quests_fetched_at).toBeNull();
    expect(res.body.profile.quests_age_seconds).toBeNull();
    expect(res.body.profile.quests_note).toBeNull();
  });
});

describe('POST /api/profile: malformed 200 bodies reject and write nothing', () => {
  beforeEach(() => {
    clearUpstreamCaches();
    require('axios').default.get.mockReset();
  });

  // A fresh name per case: the throwaway database is shared across the
  // file's tests, so "writes nothing" is only observable as a 404 for a
  // profile no earlier test created.
  async function importAndExpectRejection(name, body) {
    stubUpstream({ playerDataBody: body });
    const res = await request(app).post('/api/profile').send({ name });
    expect(res.status).toBe(502);
    expect(res.body.error.message).toBe('Upstream player data was malformed');
    // Nothing was written: skills neither, the profile does not exist.
    const check = await request(app).get(`/api/profile/${name}`);
    expect(check.status).toBe(404);
    return res;
  }

  it('rejects a body without the quests map', async () => {
    await importAndExpectRejection('MissingQuests', { name: 'MissingQuests', qp: 471, qp_max: 477 });
  });

  it('rejects a quests map with a non-object entry', async () => {
    const body = recordedPlayerData();
    body.quests['350'] = 3;
    await importAndExpectRejection('NonObjectEntry', body);
  });

  it('rejects an entry with an unknown status string', async () => {
    const body = recordedPlayerData();
    body.quests['480'] = { ...body.quests['480'], status: 'DONE' };
    await importAndExpectRejection('BadStatus', body);
  });

  it('rejects a quests map that is an array, not a map', async () => {
    const body = recordedPlayerData();
    body.quests = [];
    await importAndExpectRejection('ArrayQuests', body);
  });
});

describe('POST /api/profile: upstream failure classification (quests)', () => {
  beforeEach(() => {
    clearUpstreamCaches();
    require('axios').default.get.mockReset();
  });

  const failure = (props) => Object.assign(new Error('upstream failure'), props);

  it('maps an upstream 404 to 404', async () => {
    stubUpstream({ playerDataBody: failure({ response: { status: 404, headers: {} } }) });
    const res = await request(app).post('/api/profile').send({ name: 'Quest404' });
    expect(res.status).toBe(404);
    const check = await request(app).get('/api/profile/Quest404');
    expect(check.status).toBe(404);
  });

  it('maps an upstream 500 to 502', async () => {
    stubUpstream({ playerDataBody: failure({ response: { status: 500, headers: {} } }) });
    const res = await request(app).post('/api/profile').send({ name: 'Quest500' });
    expect(res.status).toBe(502);
    const check = await request(app).get('/api/profile/Quest500');
    expect(check.status).toBe(404);
  });

  it('maps a timeout (ECONNABORTED) to 504', async () => {
    stubUpstream({ playerDataBody: failure({ code: 'ECONNABORTED', request: {} }) });
    const res = await request(app).post('/api/profile').send({ name: 'QuestTimeout' });
    expect(res.status).toBe(504);
    const check = await request(app).get('/api/profile/QuestTimeout');
    expect(check.status).toBe(404);
  });
});

describe('re-running the import upserts the quest snapshot in place', () => {
  beforeEach(() => {
    clearUpstreamCaches();
    require('axios').default.get.mockReset();
  });

  it('updates changed rows, removes vanished quest ids and adds new ones without duplicates', async () => {
    stubUpstream();
    const first = await request(app).post('/api/profile').send({ name: 'Zezima' });
    expect(first.status).toBe(201);

    // A later import: Shield of Arrav has progressed, Extinction dropped off
    // (as the Adventurer's Log occasionally does), a new quest appeared.
    const second = recordedPlayerData();
    second.quests['373'] = { ...second.quests['373'], status: 'STARTED', eligible: true };
    delete second.quests['480'];
    second.quests['999'] = { difficulty: 1, eligible: true, members: true, title: 'A Brand New Quest', qp: 1, status: 'NOT_STARTED' };
    playerData.clearCache();
    stubUpstream({ playerDataBody: second });

    const res = await request(app).post('/api/profile').send({ name: 'Zezima' });
    expect(res.status).toBe(201);

    const quests = res.body.profile.quests;
    const ids = quests.map((q) => q.quest_id);
    expect(new Set(ids).size).toBe(ids.length); // no duplicates
    expect(ids.length).toBe(10);
    expect(ids).toContain('999');
    expect(ids).not.toContain('480');
    expect(questsByName(res.body.profile, '373')).toMatchObject({ status: 'STARTED', eligible: 1 });

    // The stored row count agrees with the served snapshot.
    const db = getDatabase();
    const stored = db
      .prepare('SELECT COUNT(*) AS n FROM player_profile_quests WHERE profile_name = ?')
      .get(res.body.profile.name);
    expect(stored.n).toBe(10);
    const sync = db
      .prepare('SELECT qp, qp_max, fetched_at FROM player_profile_quest_syncs WHERE profile_name = ?')
      .get(res.body.profile.name);
    expect(sync.qp).toBe(471);
    expect(sync.qp_max).toBe(477);
    expect(typeof sync.fetched_at).toBe('string');
  });
});

describe('playerData.parsePlayerData: honest coercion of a well-formed body', () => {
  beforeEach(() => {
    require('axios').default.get.mockReset();
  });

  it('stores unknown optional fields as null, never guessed', () => {
    const parsed = playerData.parsePlayerData({
      name: 'Sparse',
      quests: {
        '7': { title: '   ', difficulty: 'novice', members: 'yes', qp: null, eligible: undefined, status: 'STARTED' }
      }
    });
    expect(parsed).toEqual({
      qp: null,
      qpMax: null,
      quests: [
        { questId: '7', title: null, difficulty: null, members: null, qp: null, eligible: null, status: 'STARTED' }
      ]
    });
  });

  it('keeps top-level quest points only when they are numbers', () => {
    expect(playerData.parsePlayerData({ quests: {}, qp: 12, qp_max: 13 }).qp).toBe(12);
    expect(playerData.parsePlayerData({ quests: {}, qp: 'many', qp_max: 13 }).qp).toBeNull();
  });
});
