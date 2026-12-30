// Issue #1443 regression: parseProfitFromHtml used to store a recurring
// guide's per-instance figure ("Profit per instance") as
// profit_per_hour_stated, so stored rows carried e.g. -62,226,840 where the
// wiki states -1,866,805,200 per hour. The parser now answers null for such
// a page, and the stored row must follow the page's answer - number or
// null - on the next sync and on POST /refresh (mergeNullFields keeps a
// stored figure only when the page carries no Mmgtable at all, the legacy
// case). After the heal, the Guides list's stated-profit sort
// (?sort=profit_hr_stated, the frontend's default) ranks by the true
// figures.
//
// The parser fix itself is pinned in guideProfitStated.test.js through the
// real wiki service; here the wiki service is mocked in-process to prove
// the stored-row heal through the real sync, refresh and list routes.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

const mockFetchGuideIndex = jest.fn();
const mockFetchGuidePage = jest.fn();
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: mockFetchGuideIndex,
  fetchGuidePage: mockFetchGuidePage,
  MAX_CONCURRENT: 3
}));

const request = require('supertest');
const app = require('../src/index');
const wikiTitles = require('../src/services/wikiTitles');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// The figures the two parser generations produce for the same recurring
// page: the buggy per-instance cell vs the fixed Effective-profit cell.
const PER_INSTANCE = -62226840;
const STATED_PER_HOUR = -1866805200;

// Each test owns its own keys so no test reads another's rows; names are
// chosen so alphabetical (name ASC) order is the REVERSE of the figure
// order (profit_hr_stated DESC) - the list assertions below cannot pass on
// the route's name default by coincidence.
function page(key, name, profitPerHourStated, rawWikitext) {
  return {
    name,
    category: 'Collecting',
    members: true,
    profitPerHourStated,
    pageId: 1,
    requirements: [],
    description: null,
    wikiUrl: `https://runescape.wiki/w/${encodeURIComponent(key)}`,
    rawWikitext: rawWikitext || '{{Mmgtable recurring|Activity=' + name + '}}'
  };
}

const AAA_KEY = 'Money making guide/Aaa recurring guide';
const ZZZ_KEY = 'Money making guide/Zzz recurring guide';
const LEGACY_KEY = 'Money making guide/Mmm legacy guide';

function serveStated(pagesByKey) {
  mockFetchGuidePage.mockImplementation((key) => {
    const pageMock = pagesByKey[key];
    if (!pageMock) return Promise.reject(new Error(`unexpected key ${key}`));
    return Promise.resolve(JSON.parse(JSON.stringify(pageMock)));
  });
}

async function syncAll(keys) {
  mockFetchGuideIndex.mockResolvedValue(
    keys.map((key) => ({ key, url: `https://runescape.wiki/w/${encodeURIComponent(key)}` }))
  );
  const res = await request(app).post('/api/guides/sync');
  expect(res.status).toBe(202);
  const start = Date.now();
  while (Date.now() - start < 5000) {
    const status = await request(app).get('/api/guides/sync-status');
    if (status.body.status !== 'syncing') {
      expect(status.body.status).toBe('done');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('sync did not finish in time');
}

// The stated-profit sort, the frontend's default (Guides.js sends
// ?sort=profit_hr_stated); the route's own default is name.
async function listByStatedProfit() {
  const res = await request(app).get('/api/guides?sort=profit_hr_stated');
  expect(res.status).toBe(200);
  return res.body.guides;
}

function profitOf(guides, key) {
  return guides.find((g) => g.wiki_key === key).profit_per_hour_stated;
}

describe('stored rows follow the page\'s stated answer (#1443)', () => {
  it('a sync whose parse is null replaces the stored per-instance figure', async () => {
    // Sync 1 lands what the buggy parser stored for the same page.
    serveStated({
      [AAA_KEY]: page(AAA_KEY, 'Aaa recurring guide', PER_INSTANCE)
    });
    await syncAll([AAA_KEY]);
    expect(profitOf(await listByStatedProfit(), AAA_KEY)).toBe(PER_INSTANCE);

    // Sync 2: the fixed parser's answer for a table stating only a
    // per-instance figure - null. The stored row must follow it.
    serveStated({
      [AAA_KEY]: page(AAA_KEY, 'Aaa recurring guide', null)
    });
    await syncAll([AAA_KEY]);
    expect(profitOf(await listByStatedProfit(), AAA_KEY)).toBeNull();
  });

  it('POST /refresh replaces the stored figure the same way', async () => {
    serveStated({
      [ZZZ_KEY]: page(ZZZ_KEY, 'Zzz recurring guide', 1576500)
    });
    await syncAll([ZZZ_KEY]);
    const listed = await listByStatedProfit();
    const id = listed.find((g) => g.wiki_key === ZZZ_KEY).id;

    serveStated({
      [ZZZ_KEY]: page(ZZZ_KEY, 'Zzz recurring guide', null)
    });
    const refreshed = await request(app).post(`/api/guides/${id}/refresh`);
    expect(refreshed.status).toBe(200);

    const after = await request(app).get(`/api/guides/${id}`);
    expect(after.body.profit_per_hour_stated).toBeNull();
  });

  it('a page that carries no Mmgtable still leaves a stored figure standing', async () => {
    // The legacy half of the merge rule, unchanged: a page that lost (or
    // never had) its table answers null about no table, so the stored
    // figure is not wiped by it.
    serveStated({
      [LEGACY_KEY]: page(LEGACY_KEY, 'Mmm legacy guide', 3852800)
    });
    await syncAll([LEGACY_KEY]);

    serveStated({
      [LEGACY_KEY]: page(LEGACY_KEY, 'Mmm legacy guide', null, 'some legacy wikitext')
    });
    await syncAll([LEGACY_KEY]);
    expect(profitOf(await listByStatedProfit(), LEGACY_KEY)).toBe(3852800);
  });

  it('the stated-profit sort ranks healed guides by their true per-hour figures', async () => {
    // Sync 1: per-instance figures under the per-hour column, the state
    // every install synced before the fix holds.
    serveStated({
      [AAA_KEY]: page(AAA_KEY, 'Aaa recurring guide', PER_INSTANCE),
      [ZZZ_KEY]: page(ZZZ_KEY, 'Zzz recurring guide', 1576500)
    });
    await syncAll([AAA_KEY, ZZZ_KEY]);

    // Sync 2: the fixed parser's Effective-profit answers. Alphabetically
    // Aaa sorts first; by stated figure Zzz (+7,882,500) must.
    serveStated({
      [AAA_KEY]: page(AAA_KEY, 'Aaa recurring guide', STATED_PER_HOUR),
      [ZZZ_KEY]: page(ZZZ_KEY, 'Zzz recurring guide', 7882500)
    });
    await syncAll([AAA_KEY, ZZZ_KEY]);

    const guides = await listByStatedProfit();
    const healed = guides.filter((g) => g.wiki_key === AAA_KEY || g.wiki_key === ZZZ_KEY);
    expect(healed.map((g) => g.name)).toEqual(['Zzz recurring guide', 'Aaa recurring guide']);
    expect(healed.map((g) => g.profit_per_hour_stated)).toEqual([7882500, STATED_PER_HOUR]);
    // No row keeps any per-instance figure.
    for (const guide of healed) {
      expect(guide.profit_per_hour_stated).not.toBe(PER_INSTANCE);
      expect(guide.profit_per_hour_stated).not.toBe(1576500);
    }
  });
});
