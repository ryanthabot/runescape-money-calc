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
