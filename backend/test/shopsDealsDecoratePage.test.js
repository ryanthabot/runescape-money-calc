const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({ fetchAllRows: jest.fn() }));
// Wrap the real wiki module so the route keeps its behaviour while pageUrl
// (the per-row decoration work: one item page URL + one shop page URL per
// decorated line) is counted.
jest.mock('../src/services/wiki', () => {
  const actual = jest.requireActual('../src/services/wiki');
  const mocked = { ...actual };
  mocked.pageUrl = (title) => {
    mocked.pageUrl.calls += 1;
    return actual.pageUrl(title);
  };
  mocked.pageUrl.calls = 0;
  return mocked;
});

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { getDatabase } = require('../src/models/database');
const wiki = require('../src/services/wiki');

// One priced catalogue item; every stored line is profitable (GE 14 - shop
// 3 = 11 >= the default min_profit of 1), so the default request filters
// nothing away: whatever the route decorates is visible in the pageUrl count.
const CATALOGUE = [
  { id: 221, name: 'Eye of newt', examine: 'fixture', members: false, icon: null, highalch: 1, lowalch: 0, limit: 25000, value: 3, price: 14, volume: 10 }
];

const LINE_COUNT = 3000;
const PAGE_LIMIT = 50; // parsePagination's default

describe('GET /api/shops/deals decorates only the returned page', () => {
  beforeAll(() => {
    weirdgloop.getItemMapping.mockResolvedValue(CATALOGUE);
    // The deals route joins through the shared catalogue index; keep the
    // index stub in step with the catalogue this suite answers.
    weirdgloop.getItemIndexCached.mockImplementation(() => weirdgloop.buildIndex(CATALOGUE));
    const db = getDatabase();
    const insert = db.prepare(`INSERT INTO shop_lines
      (item_id, item_name, shop_page, store_sell_price, store_stock, stock_infinite, currency)
      VALUES (221, 'Eye of newt', ?, 3, 30, 0, 'coins')`);
    db.transaction(() => {
      for (let i = 0; i < LINE_COUNT; i += 1) insert.run(`Fixture shop ${i}`);
    })();
  });

  it('builds wiki URLs for the page only, not for every stored line', async () => {
    const before = wiki.pageUrl.calls;
    const res = await request(app).get('/api/shops/deals').expect(200);
    const decorated = wiki.pageUrl.calls - before;

    // The response is the full screener page over the 3000-line store.
    expect(res.body.total).toBe(LINE_COUNT);
    expect(res.body.items).toHaveLength(PAGE_LIMIT);
    expect(res.body.items[0]).toMatchObject({
      item_id: 221,
      wiki_url: 'https://runescape.wiki/w/Eye%20of%20newt',
      shop_wiki_url: 'https://runescape.wiki/w/Fixture%20shop%200'
    });

    // Two wiki URLs per RETURNED row (item page + shop page): page-sized
    // decoration work, not 2 * total over every stored line.
    expect(decorated).toBeLessThanOrEqual(2 * PAGE_LIMIT);
  });
});
