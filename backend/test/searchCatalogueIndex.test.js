const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');

// An Array that counts how often the catalogue is walked end to end. The
// palette's keystroke path (GET /api/search/all -> findItemsByQuery) must not
// re-index the whole catalogue per matcher: on the real 40k-entry catalogue
// each pass is a full Map rebuild. The shared index is built once with the
// catalogue, so a request may do at most one walk (the name filter).
class CountingCatalogue extends Array {
  static of(items) {
    const catalogue = new CountingCatalogue(...items);
    catalogue.passes = 0;
    return catalogue;
  }

  filter(...args) {
    this.passes += 1;
    return super.filter(...args);
  }
}

describe('the palette reuses the catalogue index', () => {
  it('walks the catalogue at most once per request instead of once per matcher', async () => {
    const catalogue = CountingCatalogue.of(weirdgloop.FIXTURE_ITEMS);
    weirdgloop.getItemMapping.mockResolvedValue(catalogue);

    const res = await request(app).get('/api/search/all').query({ query: 'sgs' });

    expect(res.status).toBe(200);
    // Nickname resolution walks the catalogue for its id -> item Map today;
    // the name filter walks it too. One pass is the budget.
    expect(catalogue.passes).toBeLessThanOrEqual(1);
  });
});

// An Array whose linear scans are forbidden: a route that resolves one id
// must read the shared index, never walk the whole mapping again. Every
// whole-array walk is listed, not just find(): filter (or some, indexOf,
// reduce, ...) is the same O(n) scan and must trip the guard just as loudly.
const FORBIDDEN_SCAN_METHODS = [
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'filter',
  'some',
  'every',
  'forEach',
  'map',
  'flatMap',
  'reduce',
  'reduceRight',
  'indexOf',
  'lastIndexOf',
  'includes'
];

class ScanForbiddenCatalogue extends Array {}

for (const method of FORBIDDEN_SCAN_METHODS) {
  ScanForbiddenCatalogue.prototype[method] = function () {
    throw new Error(`the catalogue was scanned for one id (${method})`);
  };
}

function scanForbiddenCatalogue() {
  return new ScanForbiddenCatalogue(...weirdgloop.FIXTURE_ITEMS);
}

// The guard itself: every listed walk throws, so a typo or a narrowed list
// fails here instead of silently letting a scan back in.
describe('the catalogue scan guard', () => {
  it('forbids every whole-array walk, not only find', () => {
    const catalogue = scanForbiddenCatalogue();
    for (const method of FORBIDDEN_SCAN_METHODS) {
      expect(() => catalogue[method](() => true)).toThrow(
        'the catalogue was scanned for one id'
      );
    }
  });
});

describe('the item routes resolve an id through the catalogue index', () => {
  beforeEach(() => {
    weirdgloop.getItemMapping.mockResolvedValue(scanForbiddenCatalogue());
  });

  it('GET /api/search/:itemId never scans the mapping', async () => {
    const found = await request(app).get('/api/search/4151');
    expect(found.status).toBe(200);
    expect(found.body.id).toBe(4151);
    // The route's other catalogue work still runs: the /latest price and the
    // 90-day history both decorate the answer.
    expect(found.body.current.price).toBe(1600000);
    expect(found.body.priceHistory).toHaveLength(3);

    const missing = await request(app).get('/api/search/999999');
    expect(missing.status).toBe(404);
  });

  it('POST /api/item_nicknames never scans the mapping', async () => {
    const saved = await request(app)
      .post('/api/item_nicknames')
      .send({ api_item_id: 4151, nickname: 'whip' });
    expect(saved.status).toBe(201);

    const missing = await request(app)
      .post('/api/item_nicknames')
      .send({ api_item_id: 999999999, nickname: 'nothing' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.message).toBe('Item not found');
  });
});
