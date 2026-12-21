const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const weirdgloopMock = require('./weirdgloopMock');
const wikiHarvest = require('../src/services/wikiHarvest');
const machines = require('../src/data/invention-machines.json');

// Deterministic clock: the catalogue mock was fetched at 00:00, the request
// runs five minutes later.
const NOW = Date.parse('2026-12-18T00:05:00Z');

function seedProfile(name, inventionLevel) {
  run('INSERT INTO player_profiles (name) VALUES (?)', [name]);
  run(
    `INSERT INTO player_profile_skills (profile_name, skill, level, xp, rank)
     VALUES (?, 'Invention', ?, 0, 0)`,
    [name, inventionLevel]
  );
}

// One below / at / above profile per machine, so every level gate is pinned
// on all three sides.
const LEVELS = {};
for (const [key, machine] of Object.entries(machines)) {
  const level = machine.inventionLevel;
  LEVELS[key] = {
    below: `Below ${key} ${level - 1}`,
    at: `At ${key} ${level}`,
    above: `Above ${key} ${level + 1}`
  };
}

beforeAll(() => {
  for (const [key, machine] of Object.entries(machines)) {
    const level = machine.inventionLevel;
    seedProfile(LEVELS[key].below, level - 1);
    seedProfile(LEVELS[key].at, level);
    seedProfile(LEVELS[key].above, level + 1);
  }
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => jest.restoreAllMocks());

function machineByName(res, key) {
  return res.body.machines.find((machine) => machine.machine === key);
}

describe('the machine calculators without a profile', () => {
  it('lists every machine with no profile fields', async () => {
    const res = await request(app).get('/api/calculators/machines').expect(200);
    expect(res.body.count).toBe(Object.keys(machines).length);
    expect(res.body.machines.map((machine) => machine.machine).sort()).toEqual(
      Object.keys(machines).sort()
    );
    expect(res.body).not.toHaveProperty('profile');
    for (const machine of res.body.machines) {
      expect(machine).not.toHaveProperty('requirements');
      expect(machine.invention_level).toBe(machines[machine.machine].inventionLevel);
    }
  });

  it('keeps the single-machine answer exactly as before', async () => {
    const res = await request(app).get('/api/calculators/machines/plank-maker').expect(200);
    expect(res.body.invention_level).toBe(99);
    expect(res.body).not.toHaveProperty('profile');
    expect(res.body).not.toHaveProperty('requirements');
  });

  it('keeps the alchemiser answer exactly as before (no requirement fields)', async () => {
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342 })
      .expect(200);
    expect(res.body).not.toHaveProperty('profile');
    expect(res.body).not.toHaveProperty('requirements');
    expect(res.body).not.toHaveProperty('invention_level');
  });
});

describe('?profile= annotates the machines', () => {
  it('pins below, at and above each machine level', async () => {
    for (const [key, machine] of Object.entries(machines)) {
      const level = machine.inventionLevel;

      const below = await request(app)
        .get('/api/calculators/machines')
        .query({ profile: LEVELS[key].below })
        .expect(200);
      expect(machineByName(below, key).requirements).toEqual({
        met: false,
        missing: [{ type: 'skill', skill: 'Invention', needed: level, have: level - 1 }]
      });

      for (const which of ['at', 'above']) {
        const res = await request(app)
          .get('/api/calculators/machines')
          .query({ profile: LEVELS[key][which] })
          .expect(200);
        expect(machineByName(res, key).requirements).toEqual({ met: true, missing: [] });
      }
    }
  });

  it('matches the profile name case-insensitively and serves its stored spelling', async () => {
    const res = await request(app)
      .get('/api/calculators/machines')
      .query({ profile: LEVELS.alchemiser.at.toLowerCase() })
      .expect(200);
    expect(res.body.profile).toEqual({ name: LEVELS.alchemiser.at });
  });

  it('annotates a single machine and the alchemiser', async () => {
    const res = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: LEVELS['plank-maker'].below })
      .expect(200);
    expect(res.body.profile).toEqual({ name: LEVELS['plank-maker'].below });
    expect(res.body.requirements).toEqual({
      met: false,
      missing: [{ type: 'skill', skill: 'Invention', needed: 99, have: 98 }]
    });

    const alchemiser = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, profile: LEVELS.alchemiser.below })
      .expect(200);
    expect(alchemiser.body.invention_level).toBe(72);
    expect(alchemiser.body.requirements).toEqual({
      met: false,
      missing: [{ type: 'skill', skill: 'Invention', needed: 72, have: 71 }]
    });
  });
});

describe('?profile=&can_do=1', () => {
  it('keeps only the machines a level 90 profile can build', async () => {
    const res = await request(app)
      .get('/api/calculators/machines')
      .query({ profile: LEVELS['partial-potion-producer'].at, can_do: '1' })
      .expect(200);
    expect(res.body.machines.map((machine) => machine.machine).sort()).toEqual([
      'alchemiser',
      'partial-potion-producer'
    ]);
    expect(res.body.machines.every((machine) => machine.requirements.met)).toBe(true);
  });

  it('can_do=0 keeps every machine (annotation only)', async () => {
    const res = await request(app)
      .get('/api/calculators/machines')
      .query({ profile: LEVELS.alchemiser.below, can_do: '0' })
      .expect(200);
    expect(res.body.count).toBe(Object.keys(machines).length);
  });

  it('hides a single machine the profile cannot build', async () => {
    const res = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: LEVELS['plank-maker'].below, can_do: '1' })
      .expect(404);
    expect(res.body.error).toEqual({ message: 'Machine not available to this profile', status: 404 });

    await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: LEVELS['plank-maker'].at, can_do: '1' })
      .expect(200);
  });

  it('hides the alchemiser below level 72 and serves it at 72', async () => {
    await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, profile: LEVELS.alchemiser.below, can_do: '1' })
      .expect(404);
    await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, profile: LEVELS.alchemiser.at, can_do: '1' })
      .expect(200);
  });
});

describe('profile errors', () => {
  it('answers 404 for an unknown profile on every machine endpoint', async () => {
    const cases = [
      ['/api/calculators/machines', {}],
      ['/api/calculators/machines/plank-maker', {}],
      ['/api/calculators/alchemiser', { itemId: 1342 }]
    ];
    for (const [path, query] of cases) {
      const res = await request(app)
        .get(path)
        .query({ ...query, profile: 'Nobody Here' })
        .expect(404);
      expect(res.body.error).toEqual({ message: 'Profile not found', status: 404 });
    }
  });

  it('answers 422 for malformed profile/can_do params', async () => {
    const cases = [
      { can_do: '1' },
      { profile: '' },
      { profile: 'x'.repeat(201) },
      { profile: LEVELS.alchemiser.at, can_do: 'maybe' },
      { profile: ['a', 'b'] }
    ];
    for (const path of ['/api/calculators/machines', '/api/calculators/machines/plank-maker']) {
      for (const query of cases) {
        const res = await request(app).get(path).query(query).expect(422);
        expect(res.body.error.status).toBe(422);
        expect(typeof res.body.error.message).toBe('string');
      }
    }
    const alchemiser = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, can_do: '1' })
      .expect(422);
    expect(alchemiser.body.error.status).toBe(422);
  });
});

describe('the reads start no upstream work', () => {
  it('lists machines and rejects profiles without touching the catalogue', async () => {
    const harvestSpy = jest.spyOn(wikiHarvest, 'runMethodsHarvest');
    try {
      await request(app)
        .get('/api/calculators/machines')
        .query({ profile: LEVELS.alchemiser.at })
        .expect(200);
      await request(app).get('/api/calculators/machines').query({ profile: 'Nobody Here' }).expect(404);
      await request(app)
        .get('/api/calculators/machines/plank-maker')
        .query({ profile: LEVELS['plank-maker'].below, can_do: '1' })
        .expect(404);
      expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();
      expect(harvestSpy).not.toHaveBeenCalled();
    } finally {
      harvestSpy.mockRestore();
    }
  });

  it('a priced request uses only the normal catalogue path', async () => {
    await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: LEVELS['plank-maker'].at })
      .expect(200);
    expect(weirdgloopMock.getItemMapping).toHaveBeenCalledTimes(1);
  });
});
