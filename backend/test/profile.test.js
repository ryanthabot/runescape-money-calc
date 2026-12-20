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

const SKILL_COUNT = 30;

function makeCsv(levels) {
  return Array.from({ length: SKILL_COUNT }, (_, i) => {
    const lvl = (levels && levels[i] != null) ? levels[i] : 1 + i;
    const xp = lvl * 1000;
    return `${i + 1},${lvl},${xp}`;
  }).join('\n');
}

function axiosMock() {
  return require('axios').default;
}

describe('POST /api/profile', () => {
  it('imports a character by name and stores skills (201)', async () => {
    axiosMock().get.mockResolvedValueOnce({ status: 200, data: makeCsv() });
    const res = await request(app).post('/api/profile').send({ name: 'TestChar' });
    expect(res.status).toBe(201);
    expect(res.body.profile.name).toBe('TestChar');
    expect(Array.isArray(res.body.profile.skills)).toBe(true);
    expect(res.body.profile.skills.length).toBe(SKILL_COUNT);
    const overall = res.body.profile.skills.find((s) => s.skill === 'Overall');
    expect(overall).toBeDefined();
    expect(overall.level).toBe(1);
    // The lite-ws protocol order, pinned through the real store-and-serve path.
    // On the old website display order this fails: it lists Strength before
    // Defence, so Defence would get level 4 and Strength level 3.
    const levelsByName = Object.fromEntries(
      res.body.profile.skills.map((s) => [s.skill, s.level])
    );
    expect(levelsByName.Defence).toBe(3);
    expect(levelsByName.Strength).toBe(4);
    expect(levelsByName.Hitpoints).toBe(5);
    expect(levelsByName.Cooking).toBe(9);
    expect(levelsByName.Runecrafting).toBe(22);
    expect(levelsByName.Hunter).toBe(23);
    expect(levelsByName.Construction).toBe(24);
  });

  it('rejects missing name with 422', async () => {
    const res = await request(app).post('/api/profile').send({});
    expect(res.status).toBe(422);
  });

  it('returns 404 when the character is not found upstream', async () => {
    axiosMock().get.mockRejectedValueOnce(Object.assign(new Error('not found'), {
      response: { status: 404, headers: {} }
    }));
    const res = await request(app).post('/api/profile').send({ name: 'GhostChar' });
    expect(res.status).toBe(404);
  });
});

describe('GET /api/profile', () => {
  it('serves stored profiles without calling upstream', async () => {
    const before = axiosMock().get.mock.calls.length;
    const res = await request(app).get('/api/profile');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.profiles)).toBe(true);
    expect(res.body.profiles.length).toBeGreaterThanOrEqual(1);
    expect(axiosMock().get.mock.calls.length).toBe(before);
  });
});

describe('GET /api/profile/:name', () => {
  it('serves a stored profile by name', async () => {
    const res = await request(app).get('/api/profile/TestChar');
    expect(res.status).toBe(200);
    expect(res.body.profile.name).toBe('TestChar');
    // This route orders rows by skill name, so compare per-skill values, never
    // array positions. Same pin as the import above: the old display order
    // would give Defence level 4 and Strength level 3.
    const levelsByName = Object.fromEntries(
      res.body.profile.skills.map((s) => [s.skill, s.level])
    );
    expect(levelsByName.Defence).toBe(3);
    expect(levelsByName.Strength).toBe(4);
    expect(levelsByName.Hitpoints).toBe(5);
    expect(levelsByName.Cooking).toBe(9);
    expect(levelsByName.Runecrafting).toBe(22);
    expect(levelsByName.Hunter).toBe(23);
    expect(levelsByName.Construction).toBe(24);
  });

  it('returns 404 for an unknown profile', async () => {
    const res = await request(app).get('/api/profile/NoSuchChar');
    expect(res.status).toBe(404);
  });
});

describe('case-insensitive de-duplication', () => {
  it('does not create a duplicate profile for a case-variant name', async () => {
    axiosMock().get.mockResolvedValueOnce({ status: 200, data: makeCsv() });
    const res = await request(app).post('/api/profile').send({ name: 'testchar' });
    expect(res.status).toBe(201);

    const list = await request(app).get('/api/profile');
    const names = list.body.profiles.map((p) => p.name.toLowerCase());
    const count = names.filter((n) => n === 'testchar').length;
    expect(count).toBe(1);
  });
});