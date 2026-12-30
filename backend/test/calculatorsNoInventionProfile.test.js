const { useThrowawayDataDir } = require('./setup');

// Throwaway database before the app is required (see setup.js).
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');
const weirdgloopMock = require('./weirdgloopMock');
const wikiHarvest = require('../src/services/wikiHarvest');
const machines = require('../src/data/invention-machines.json');

// A profile with no skill rows at all, so it carries no Invention row. The
// requirement answer must be an honest null for `have`, never a guessed level.
const NO_INV = 'No Invention';

beforeAll(() => {
  run('INSERT INTO player_profiles (name) VALUES (?)', [NO_INV]);
});

beforeEach(() => {
  jest.clearAllMocks();
});

describe('machine routes with a profile carrying no Invention row', () => {
  it('annotates every machine in the list with met false and have null', async () => {
    const res = await request(app)
      .get('/api/calculators/machines')
      .query({ profile: NO_INV })
      .expect(200);
    expect(res.body.machines).toHaveLength(Object.keys(machines).length);
    for (const row of res.body.machines) {
      expect(row.requirements).toEqual({
        met: false,
        missing: [
          { type: 'skill', skill: 'Invention', needed: machines[row.machine].inventionLevel, have: null }
        ]
      });
    }
  });

  it('annotates a single machine with met false and have null', async () => {
    const res = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: NO_INV })
      .expect(200);
    expect(res.body.requirements).toEqual({
      met: false,
      missing: [{ type: 'skill', skill: 'Invention', needed: 99, have: null }]
    });
  });

  it('annotates the alchemiser with met false and have null', async () => {
    const res = await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, profile: NO_INV })
      .expect(200);
    expect(res.body.requirements).toEqual({
      met: false,
      missing: [{ type: 'skill', skill: 'Invention', needed: 72, have: null }]
    });
  });

  it('can_do=1 yields an empty machine list', async () => {
    const res = await request(app)
      .get('/api/calculators/machines')
      .query({ profile: NO_INV, can_do: '1' })
      .expect(200);
    expect(res.body.machines).toEqual([]);
    expect(res.body.count).toBe(0);
  });

  it('can_do=1 hides a single machine (404)', async () => {
    const res = await request(app)
      .get('/api/calculators/machines/plank-maker')
      .query({ profile: NO_INV, can_do: '1' })
      .expect(404);
    expect(res.body.error).toEqual({ message: 'Machine not available to this profile', status: 404 });
  });

  it('can_do=1 hides the alchemiser (404)', async () => {
    await request(app)
      .get('/api/calculators/alchemiser')
      .query({ itemId: 1342, profile: NO_INV, can_do: '1' })
      .expect(404);
  });

  it('reads start no upstream work', async () => {
    const harvestSpy = jest.spyOn(wikiHarvest, 'runMethodsHarvest');
    try {
      await request(app).get('/api/calculators/machines').query({ profile: NO_INV }).expect(200);
      expect(weirdgloopMock.getItemMapping).not.toHaveBeenCalled();
      expect(harvestSpy).not.toHaveBeenCalled();
    } finally {
      harvestSpy.mockRestore();
    }
  });
});
