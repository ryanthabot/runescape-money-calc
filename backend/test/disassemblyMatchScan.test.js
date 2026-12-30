const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The calculators price their figures on the live feed (issue #1514): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');

const CATALOGUE = [
  { id: 1217, name: 'Black dagger', price: 240, value: 240, members: false, limit: 100 }
];

// Filler profiles that do NOT give the requested component ('Sharp parts'
// strips to 'sharp', the query 'Base parts' to 'base'). The match scan over
// them is the per-request cost this pins.
const ROW_COUNT = 3000;

const INSERT_MATCHING = `INSERT INTO disassembly_items
  (name, level, category, normal_materials, special_materials, augmented,
   required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
  VALUES ('Black dagger', 25, 'dagger', '["Base parts", "Blade parts"]', NULL, 0,
   1, 8, 1217, '{"mat_quantity": 8}', 'black-dagger')`;

const INSERT_FILLER = `INSERT INTO disassembly_items
  (name, level, category, normal_materials, special_materials, augmented,
   required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
  VALUES (?, 10, 'default', '["Sharp parts"]', NULL, 0, 1, 4, NULL, NULL, ?)`;

// Over-matches the LIKE pre-filter (contains 'base') but not the exact
// stripped comparison ('baseball' != 'base'): the exact check must keep it
// out of the results.
const INSERT_SUBSTRING = `INSERT INTO disassembly_items
  (name, level, category, normal_materials, special_materials, augmented,
   required_quantity, normal_material_quantity, item_id, raw_json, profile_key)
  VALUES ('Baseball bat', 10, 'default', '["Baseball parts"]', NULL, 0,
   1, 4, NULL, NULL, 'baseball-bat')`;

describe('GET /api/calculators/disassembly match scan', () => {
  beforeEach(() => {
    weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
    // The route joins through the shared catalogue index; keep the index
    // stub in step with the catalogue this suite answers.
    weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(CATALOGUE));
    const db = getDatabase();
    db.exec('DELETE FROM disassembly_items');
    db.transaction(() => {
      db.exec(INSERT_MATCHING);
      db.exec(INSERT_SUBSTRING);
      const filler = db.prepare(INSERT_FILLER);
      for (let i = 0; i < ROW_COUNT; i += 1) filler.run(`Filler blade ${i}`, `filler-${i}`);
    })();
  });

  it('answers the one matching profile without JSON-parsing the whole table', async () => {
    const realParse = JSON.parse;
    let parses = 0;
    JSON.parse = (...args) => {
      parses += 1;
      return realParse(...args);
    };
    let res;
    try {
      res = await request(app)
        .get('/api/calculators/disassembly')
        .query({ component: 'Base parts' })
        .expect(200);
    } finally {
      JSON.parse = realParse;
    }

    // The answer itself is unaffected: exactly the matching profile ranks.
    expect(res.body.count).toBe(1);
    expect(res.body.results[0].item.name).toBe('Black dagger');
    expect(res.body.prices_known).toBe(true);

    // The match decision must not sit on a per-row JSON.parse path: a
    // candidate's material arrays (two parses) plus its raw_json and the
    // response body are a handful of parses — not two per stored row
    // (~2 * 3001 on the whole-table scan this replaced).
    expect(parses).toBeLessThan(50);
  });

  it('still answers 400 when no stored profile gives the component', async () => {
    const res = await request(app)
      .get('/api/calculators/disassembly')
      .query({ component: 'Not a component' })
      .expect(400);
    expect(res.body.error.message).toMatch(/Not a component/);
  });
});
