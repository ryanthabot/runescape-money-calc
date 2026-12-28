// Issue #1443 regression: parseProfitFromHtml used to store a recurring
// guide's per-instance figure ("Profit per instance") as
// profit_per_hour_stated, so stored rows carried e.g. -62,226,840 where the
// wiki states -1,866,805,200 per hour. guideSync upserts the parsed figure
// on every sync, so one re-sync must re-stamp the stored rows with the
// true stated per-hour figure, and the Guides list's default sort
// (profit_hr_stated, Profit high to low) must order by it afterwards.
//
// The parser fix itself is pinned in guideProfitStated.test.js through the
// real wiki service; here the wiki service is mocked in-process to prove
// the stored-row heal through the real sync and list routes.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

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

const TANNER_KEY = 'Money making guide/Operating optimised hide tanner';
const FEATHERS_KEY = 'Money making guide/Buying feathers';

// The figures as the parsers produce them for the two syncs:
// - buggyStated: what the old parser stored (the per-instance cell).
// - fixedStated: what the fixed parser stores (the Effective profit cell).
const TANNER_BUGGY = -62226840;
const TANNER_FIXED = -1866805200;
const FEATHERS_BUGGY = 1576500;
const FEATHERS_FIXED = 7882500;

function page(key, name, profitPerHourStated) {
  return {
    name,
    category: 'Collecting',
    members: true,
    profitPerHourStated,
    pageId: 1,
    requirements: [],
    description: null,
    wikiUrl: `https://runescape.wiki/w/${encodeURIComponent(key)}`,
    rawWikitext: '{{Mmgtable recurring|Activity=' + name + '}}'
  };
}

function statedPages(tannerProfit, feathersProfit) {
  mockFetchGuidePage.mockImplementation((key) => {
    if (key === TANNER_KEY) return Promise.resolve(page(TANNER_KEY, 'Operating optimised hide tanner', tannerProfit));
    if (key === FEATHERS_KEY) return Promise.resolve(page(FEATHERS_KEY, 'Buying feathers', feathersProfit));
    return Promise.reject(new Error(`unexpected key ${key}`));
  });
}

async function syncOnce() {
  mockFetchGuideIndex.mockResolvedValue([
    { key: TANNER_KEY, url: 'https://runescape.wiki/w/Money_making_guide/Operating_optimised_hide_tanner' },
    { key: FEATHERS_KEY, url: 'https://runescape.wiki/w/Money_making_guide/Buying_feathers' }
  ]);
  const res = await request(app).post('/api/guides/sync');
  expect(res.status).toBe(202);
  const start = Date.now();
  while (Date.now() - start < 5000) {
    const status = await request(app).get('/api/guides/sync-status');
    if (status.body.status !== 'syncing') return status.body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('sync did not finish in time');
}

async function listGuides() {
  const res = await request(app).get('/api/guides');
  expect(res.status).toBe(200);
  return res.body.guides;
}

describe('a re-sync re-stamps rows the per-instance bug misfigured (#1443)', () => {
  it('stores the stated per-hour figure over the stored per-instance one', async () => {
    // First sync lands what the buggy parser stored: per-instance figures
    // under the per-hour column.
    statedPages(TANNER_BUGGY, FEATHERS_BUGGY);
    expect(await syncOnce()).toMatchObject({ status: 'done' });

    let guides = await listGuides();
    const byKey = Object.fromEntries(guides.map((g) => [g.wiki_key, g]));
    expect(byKey[TANNER_KEY].profit_per_hour_stated).toBe(TANNER_BUGGY);
    expect(byKey[FEATHERS_KEY].profit_per_hour_stated).toBe(FEATHERS_BUGGY);

    // Second sync: the fixed parser's figures (the Effective profit rows).
    statedPages(TANNER_FIXED, FEATHERS_FIXED);
    expect(await syncOnce()).toMatchObject({ status: 'done' });

    guides = await listGuides();
    const healed = Object.fromEntries(guides.map((g) => [g.wiki_key, g]));
    expect(healed[TANNER_KEY].profit_per_hour_stated).toBe(TANNER_FIXED);
    expect(healed[FEATHERS_KEY].profit_per_hour_stated).toBe(FEATHERS_FIXED);
    // No row keeps any per-instance figure.
    for (const guide of guides) {
      expect([TANNER_BUGGY, FEATHERS_BUGGY]).not.toContain(guide.profit_per_hour_stated);
    }
  });

  it('the default list order follows the healed stated per-hour figures', async () => {
    // The state the previous test left: 7,882,500 and -1,866,805,200 stated.
    const guides = await listGuides();
    const profits = guides.map((g) => g.profit_per_hour_stated);
    expect(profits).toEqual([...profits].sort((a, b) => b - a));
    expect(profits[0]).toBe(FEATHERS_FIXED);
    expect(profits[profits.length - 1]).toBe(TANNER_FIXED);
  });
});
