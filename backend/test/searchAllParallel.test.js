const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

// The methods seed is replaced by a gate this test opens by hand, so the
// palette's ordering of the catalogue read and the seed is observable.
const mockEnsureSeeded = jest.fn();
jest.mock('../src/services/methodsSeed', () => ({
  ensureSeeded: (...args) => mockEnsureSeeded(...args),
  seedMethods: jest.fn(),
  ensureMethodColumns: jest.fn(),
  ensureIntensityColumn: jest.fn()
}));

// Side-effectful upstream work must never start from the palette endpoint.
const mockRunMethodsHarvest = jest.fn();
jest.mock('../src/services/wikiHarvest', () => ({
  runMethodsHarvest: mockRunMethodsHarvest,
  isRunning: jest.fn(() => false),
  getMethodsHarvestStatus: jest.fn(() => ({}))
}));

const mockStartSync = jest.fn(() => false);
jest.mock('../src/services/guideSync', () => ({
  startSync: mockStartSync,
  getSyncStatus: jest.fn(() => ({ status: 'idle' })),
  normalizeMembers: jest.fn((value) => value),
  snapshotOf: jest.fn(() => '{}'),
  safeParseRequirements: jest.fn(() => [])
}));

jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run } = require('../src/models/database');
const wikiTitles = require('../src/services/wikiTitles');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

function deferred() {
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

// Let the route's pending continuations run up to their next await.
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function until(predicate, label) {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe('GET /api/search/all runs the catalogue read and the methods seed together', () => {
  it('starts the seed without waiting for the catalogue, and reads methods only after it settles', async () => {
    const mappingGate = deferred();
    const seedGate = deferred();

    let seedsStartedWhenMappingResolved;
    weirdgloop.getItemMapping.mockReturnValueOnce(
      mappingGate.promise.then((mapping) => {
        seedsStartedWhenMappingResolved = mockEnsureSeeded.mock.calls.length;
        return mapping;
      })
    );

    mockEnsureSeeded.mockImplementationOnce(() =>
      seedGate.promise.then(() => {
        run(
          "INSERT INTO methods (slug, name, source, is_seed_visible) VALUES ('late-seed', 'Late seeded method', 'seed', 1)"
        );
      })
    );

    const pending = request(app).get('/api/search/all').query({ query: 'late seeded' }).then((res) => res);
    try {
      // Wait until the palette has begun its catalogue read, which is gated.
      await until(() => weirdgloop.getItemMapping.mock.calls.length > 0, 'the catalogue read');

      // Both start at once: the seed is requested before the catalogue answers.
      // With a sequential await this is still 0 at this point.
      expect(mockEnsureSeeded).toHaveBeenCalledTimes(1);

      mappingGate.resolve(weirdgloop.FIXTURE_ITEMS);
      await until(() => seedsStartedWhenMappingResolved !== undefined, 'the catalogue answer');
      expect(seedsStartedWhenMappingResolved).toBe(1);

      // The response waits for the seed before querying the methods table.
      let settled = false;
      pending.then(() => {
        settled = true;
      });
      await flush();
      await flush();
      expect(settled).toBe(false);

      seedGate.resolve();
      const res = await pending;
      expect(res.status).toBe(200);
      expect(res.body.methods).toEqual([
        expect.objectContaining({ name: 'Late seeded method', source: 'seed' })
      ]);
    } finally {
      // Never leave the request open, even when an assertion above failed.
      mappingGate.resolve(weirdgloop.FIXTURE_ITEMS);
      seedGate.resolve();
      await pending.catch(() => {});
    }
  });
});
