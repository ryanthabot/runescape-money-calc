const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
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

const Database = require('better-sqlite3');
const request = require('supertest');
const app = require('../src/index');
const wikiTitles = require('../src/services/wikiTitles');

// --- Instrumentation --------------------------------------------------------
// Count the wiki_titles statements the app actually prepares, without touching
// the protected models/database.js: the prototype patch sees every prepare()
// call the route handlers make.
//
//   point queries: SELECT ... FROM wiki_titles WHERE input_title = ?
//     (the per-requirement decoration query — the cost this suite pins to zero)
//   bulk reads:    any other SELECT ... FROM wiki_titles
//     (the one-per-request read the decoration is supposed to use instead)
const originalPrepare = Database.prototype.prepare;
let pointQueries = 0;
let bulkReads = 0;
function resetTitleQueryCounters() {
  pointQueries = 0;
  bulkReads = 0;
}
Database.prototype.prepare = function (sql, ...rest) {
  if (typeof sql === 'string' && sql.includes('FROM wiki_titles')) {
    if (/input_title\s*=\s*\?/.test(sql)) pointQueries += 1;
    else bulkReads += 1;
  }
  return originalPrepare.call(this, sql, ...rest);
};
afterAll(() => {
  Database.prototype.prepare = originalPrepare;
  wikiTitles.cancelPendingTitlesResolution();
});

// --- Fixture ----------------------------------------------------------------
// 150 custom methods with five requirements each — four of them resolvable to
// a cached wiki_titles row (skill, quest, other, item) and one with no
// canonical page (level). At list scale that is 600 cached-title lookups per
// unfiltered request if decoration still runs a point query per requirement.
const BULK_METHODS = 150;
const NEEDLE_SLUG = 'bulk-needle';
const NEEDLE_INDEX = 0;

const INSERT_METHOD = `INSERT INTO methods (
    slug, name, skill, category, members, description, requirements,
    inputs, outputs, base_xp, iterations_per_hour, wiki_url, intensity, source
  ) VALUES (?, ?, 'Fishing', 'gathering', 1, NULL, ?, ?, ?, 10, 100, NULL, 'Low', 'custom')`;

function requirementsFor(i) {
  return [
    { type: 'skill', label: 'Fishing 68' },
    { type: 'quest', label: `Quest ${i}` },
    { type: 'other', label: `Note ${i}` },
    { type: 'level', label: 'Some level' },
    { type: 'item', label: 'Iron ore' }
  ];
}

function seedBulkMethods() {
  const db = require('../src/models/database').getDatabase();
  const insertTitles = db.prepare(
    'INSERT INTO wiki_titles (input_title, title, page_id, missing, checked_at) VALUES (?, ?, ?, 0, ?)'
  );
  const now = new Date().toISOString();
  const insert = db.prepare(INSERT_METHOD);
  db.transaction(() => {
    insertTitles.run('Fishing', 'Fishing', 42, now);
    insertTitles.run('Iron ore', 'Iron ore', 440, now);
    for (let i = 0; i < BULK_METHODS; i++) {
      insertTitles.run(`Quest ${i}`, `Quest ${i} page`, 1000 + i, now);
      insertTitles.run(`Note ${i}`, `Note ${i} page`, 2000 + i, now);
      const slug = i === NEEDLE_INDEX ? NEEDLE_SLUG : `bulk-method-${i}`;
      const name = i === NEEDLE_INDEX ? 'Bulk needle method' : `Bulk method ${i}`;
      insert.run(
        slug,
        name,
        JSON.stringify(requirementsFor(i)),
        JSON.stringify([{ id: 440, name: 'Iron ore', quantity: 1 }]),
        JSON.stringify([{ id: 2353, name: 'Steel bar', quantity: 1 }])
      );
    }
  })();
}

const NEEDLE_REQUIREMENTS = [
  {
    type: 'skill',
    label: 'Fishing 68',
    wiki: { title: 'Fishing', page_id: 42, url: 'https://runescape.wiki/w/Fishing' }
  },
  {
    type: 'quest',
    label: `Quest ${NEEDLE_INDEX}`,
    wiki: {
      title: `Quest ${NEEDLE_INDEX} page`,
      page_id: 1000 + NEEDLE_INDEX,
      url: 'https://runescape.wiki/w/Quest%200%20page'
    }
  },
  {
    type: 'other',
    label: `Note ${NEEDLE_INDEX}`,
    wiki: {
      title: `Note ${NEEDLE_INDEX} page`,
      page_id: 2000 + NEEDLE_INDEX,
      url: 'https://runescape.wiki/w/Note%200%20page'
    }
  },
  { type: 'level', label: 'Some level', wiki: null },
  {
    type: 'item',
    label: 'Iron ore',
    wiki: { title: 'Iron ore', page_id: 440, url: 'https://runescape.wiki/w/Iron%20ore' }
  }
];

let needleFromFullList;

beforeAll(async () => {
  seedBulkMethods();
  // Warm-up request: runs the seed upserts so the measured requests below see
  // the steady state a repeat visit sees.
  const warmup = await request(app).get('/api/methods?limit=1');
  expect(warmup.status).toBe(200);

  const full = await request(app).get('/api/methods?limit=200');
  expect(full.status).toBe(200);
  needleFromFullList = full.body.methods.find((m) => m.slug === NEEDLE_SLUG);
  expect(needleFromFullList).toBeDefined();
});

describe('GET /api/methods reads wiki_titles once per request', () => {
  it('serves the list with one bulk read instead of a point query per requirement', async () => {
    resetTitleQueryCounters();
    const res = await request(app).get('/api/methods?limit=200');
    expect(res.status).toBe(200);

    // The bug this pins: decoration ran one fresh prepare+point query per
    // requirement title of every stored method (600+ here), on every request.
    expect(pointQueries).toBe(0);
    expect(bulkReads).toBeGreaterThanOrEqual(1);
  });

  it('answers a filtered search with the same per-request cost and the same body', async () => {
    resetTitleQueryCounters();
    const res = await request(app).get(`/api/methods?search=${encodeURIComponent('Bulk needle')}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.methods).toHaveLength(1);

    expect(pointQueries).toBe(0);
    expect(bulkReads).toBeGreaterThanOrEqual(1);

    // Field-for-field identical to the same method on the unfiltered list.
    expect(res.body.methods[0]).toEqual(needleFromFullList);
  });

  it('still attaches the cached wiki page to every requirement', () => {
    expect(needleFromFullList.requirements).toEqual(NEEDLE_REQUIREMENTS);
  });
});

describe('GET /api/calculators/xp reads wiki_titles once per request', () => {
  it('ranks the skill plan with one bulk read instead of a point query per requirement', async () => {
    resetTitleQueryCounters();
    const res = await request(app).get('/api/calculators/xp?skill=Fishing&from=1&to=99');
    expect(res.status).toBe(200);
    const rankedIds = res.body.methods.map((m) => m.id);
    expect(rankedIds).toContain(needleFromFullList.id);

    expect(pointQueries).toBe(0);
    expect(bulkReads).toBeGreaterThanOrEqual(1);
  });
});
