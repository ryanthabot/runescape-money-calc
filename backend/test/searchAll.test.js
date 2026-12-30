const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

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

// Creating a method here triggers a background pending-titles pass through
// the real wiki client — answer it from this stub instead of the network.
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

// Creating a method schedules the debounced pending-titles pass; cancel it so
// no pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const searchAll = (query) => request(app).get('/api/search/all').query(query === undefined ? {} : { query });

describe('GET /api/search/all', () => {
  beforeAll(() => {
    // Guides only enter through a wiki sync in the real app; here they are
    // written straight into the throwaway database.
    run("INSERT INTO guides (name, origin) VALUES ('Cleaning guam leaves', 'wiki')");
    run("INSERT INTO guides (name, origin) VALUES ('Turning sand into glass', 'wiki')");
  });

  it('returns 400 for a missing, blank or repeated query, exactly like item search', async () => {
    for (const res of [
      await request(app).get('/api/search/all'),
      await searchAll('   '),
      await request(app).get('/api/search/all?query=whip&query=coal')
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.error.status).toBe(400);
      expect(res.body.error.message).toBe('Search query is required');
    }
  });

  it('is not swallowed by /:itemId', async () => {
    const res = await searchAll('whip');
    expect(res.status).toBe(200);
    expect(res.body.error).toBeUndefined();
    expect(res.body).toEqual(
      expect.objectContaining({
        query: 'whip',
        items: expect.any(Array),
        methods: expect.any(Array),
        guides: expect.any(Array)
      })
    );
  });

  it('returns the three groups with the fields the palette labels them with', async () => {
    const created = await request(app).post('/api/methods').send({
      name: 'Guam potion run',
      skill: 'Herblore',
      inputs: [{ id: 249, quantity: 1 }],
      outputs: [{ id: 91, quantity: 1 }]
    });
    expect(created.status).toBe(201);

    const res = await searchAll('guam');
    expect(res.status).toBe(200);

    expect(res.body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 249, name: 'Clean guam' })])
    );
    expect(res.body.methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: created.body.method.id,
          name: 'Guam potion run',
          skill: 'Herblore',
          source: 'custom'
        })
      ])
    );
    expect(res.body.guides).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Cleaning guam leaves' })])
    );
  });

  it('matches case-insensitively', async () => {
    const res = await searchAll('WHIP');
    expect(res.status).toBe(200);
    expect(res.body.items.map((item) => item.name)).toContain('Abyssal whip');
  });

  it('lists the same method rows as GET /api/methods: visible seeds and wiki methods, never hidden seeds', async () => {
    run("INSERT INTO methods (slug, name, source, is_seed_visible) VALUES ('hidden-seed', 'Hidden searchable seed', 'seed', 0)");
    run("INSERT INTO methods (slug, name, source) VALUES ('wiki-searchable', 'Wiki searchable method', 'wiki-mmg')");

    const hidden = await searchAll('hidden searchable');
    expect(hidden.body.methods).toEqual([]);

    const wiki = await searchAll('wiki searchable');
    expect(wiki.body.methods).toEqual([
      expect.objectContaining({ name: 'Wiki searchable method', source: 'wiki-mmg' })
    ]);

    // Seeds are inserted locally on first use, so a fresh install can find one
    // without ever visiting /methods.
    const seed = await searchAll('Smelting steel bars');
    expect(seed.body.methods).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Smelting steel bars', source: 'seed' })])
    );
  });

  it('caps every group at 8', async () => {
    weirdgloop.getItemMapping.mockResolvedValueOnce(
      Array.from({ length: 10 }, (_, i) => ({
        id: 900000 + i,
        name: `Capstack item ${i}`,
        examine: 'fixture',
        members: false,
        highalch: 0,
        lowalch: 0,
        value: 1,
        price: 1
      }))
    );
    for (let i = 0; i < 10; i += 1) {
      run("INSERT INTO methods (slug, name, source) VALUES (?, ?, 'custom')", [
        `capstack-method-${i}`,
        `Capstack method ${i}`
      ]);
      run("INSERT INTO guides (name, origin) VALUES (?, 'wiki')", [`Capstack guide ${i}`]);
    }

    const res = await searchAll('capstack');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(8);
    expect(res.body.methods).toHaveLength(8);
    expect(res.body.guides).toHaveLength(8);
  });

  it('starts no wiki harvest and no guide sync', async () => {
    await searchAll('Smelting steel bars');
    await searchAll('guam');
    expect(mockRunMethodsHarvest).not.toHaveBeenCalled();
    expect(mockStartSync).not.toHaveBeenCalled();
  });

  it('item previews stay {id, name, matched_by} — the exchange labelling lives on the full item views', async () => {
    const res = await searchAll('whip');
    expect(res.status).toBe(200);
    expect(res.body.items.find((item) => item.id === 4151)).toEqual({
      id: 4151,
      name: 'Abyssal whip',
      matched_by: 'name'
    });
  });
});
