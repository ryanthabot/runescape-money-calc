const fs = require('fs');
const path = require('path');

const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();

// Issue #1308: the recorded source state a verified ledger entry is gated by
// must cover the row's reviewed content only. The wiki's stated profit and
// hourly rate are its live Grand Exchange snapshot — their price bot rewrites
// them on the money-making pages as prices move — so a refresh that moves only
// them must move no recorded state: the entry stays verified with its review
// date, and review-batch.js's changedSources stays empty. A change to a
// reviewed-content field (a name, a requirement, an input quantity) still
// returns the entry to unreviewed with 'source changed since review'.
//
// The ledger itself is a fixture file in the throwaway data directory: an
// empty one, so the harvest's and sync's own applies are silent no-ops and
// each test applies exactly the entries it names.
const LEDGER_PATH = path.join(dataDir, 'method-reviews.json');
fs.writeFileSync(LEDGER_PATH, JSON.stringify({ version: 1, entries: [] }, null, 2));
process.env.RS_CALC_REVIEW_LEDGER = LEDGER_PATH;

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn(),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
const mockFetchGuideIndex = jest.fn();
const mockFetchGuidePage = jest.fn();
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: mockFetchGuideIndex,
  fetchGuidePage: mockFetchGuidePage,
  // methodView links items through the wiki's page URL helper.
  pageUrl: (title) => `https://runescape.wiki/w/${encodeURIComponent(title)}`,
  MAX_CONCURRENT: 3
}));
// Harvests and syncs schedule a background pending-titles pass through the
// real wiki client: answer it from this stub instead of the network.
jest.mock('axios', () => {
  const get = jest.fn().mockResolvedValue({ data: { query: { pages: [] } } });
  const client = { get };
  return { __esModule: true, default: { get, create: () => client }, get, create: () => client };
});

const request = require('supertest');
const app = require('../src/index');
const { fetchAllRows } = require('../src/services/wikiBucket');
const { getDatabase } = require('../src/models/database');
const reviewLedger = require('../src/services/reviewLedger');
const wikiTitles = require('../src/services/wikiTitles');

afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// --- Harvest / sync fixtures -------------------------------------------------

const MMG_PAGE = 'Money making guide/Stringing bows';
const RECIPE_PAGE = 'Steel bar';
const GUIDE_PAGE = 'Money making guide/Buying feathers';
const REVID_GUIDE_PAGE = 'Money making guide/Buying scimitars from Daga';

let MMG_ROWS;
let RECIPE_ROWS;
let GUIDE_PAGES;

// One money-making row whose `prices.default_value` (the wiki's stated profit)
// the tests move; `revisionId` rides on the second guide page to pin that the
// fetched revision id no longer decides the recorded state.
function mmgData(prices) {
  return {
    activity: 'Stringing [[bow]]s',
    inputs: [{ name: 'Bowstring', qty: 1, isph: false, pricetype: 'gemw' }],
    outputs: [{ name: 'Maple longbow', qty: 1, isph: false, pricetype: 'gemw' }],
    members: false,
    prices: { default_kph: 100, default_value: prices },
    xp: [],
    category: 'Processing'
  };
}

// The same guide with one more input the wiki prices at render time: a
// `pricetype` other than gemw carries the wiki's own per-unit value, which the
// harvest stores as the entry's fixed_cost — the figure the wiki's price bot
// recomputes from the component GE prices on every render (issue #1493).
function mmgDataWithComputedCost(cost, prices) {
  const data = mmgData(prices);
  data.inputs = [...data.inputs, { name: 'Coins', qty: 1, isph: false, pricetype: 'calcvalue', value: cost }];
  return data;
}

function resetFixtures() {
  MMG_ROWS = [{ page_name: MMG_PAGE, json: JSON.stringify(mmgData(1500000)) }];
  RECIPE_ROWS = [
    {
      page_name: RECIPE_PAGE,
      production_json: JSON.stringify({
        skill: true,
        members: 'No',
        outputs: [{ name: 'Steel bar', quantity: '1' }],
        materials: [
          { name: 'Iron ore', quantity: '1' },
          { name: 'Coal', quantity: '2' }
        ],
        skills: [{ name: 'Smithing', level: '30', experience: '17.5' }]
      })
    }
  ];
  GUIDE_PAGES = {
    [GUIDE_PAGE]: {
      name: 'Buying feathers',
      category: 'Collecting',
      members: false,
      profitPerHourStated: 4204000,
      requirements: [],
      description: 'Feathers are always in demand.',
      wikiUrl: `https://runescape.wiki/w/${encodeURIComponent(GUIDE_PAGE)}`,
      rawWikitext: '{{Mmgtable recurring|Activity=Buying feathers}}'
    },
    [REVID_GUIDE_PAGE]: {
      name: 'Buying scimitars from Daga',
      category: 'Shopping',
      members: true,
      profitPerHourStated: 210000,
      requirements: [],
      description: null,
      wikiUrl: `https://runescape.wiki/w/${encodeURIComponent(REVID_GUIDE_PAGE)}`,
      rawWikitext: '{{Mmgtable recurring|Activity=Buying scimitars}}',
      revisionId: 777123
    }
  };
}

function setBuckets() {
  fetchAllRows.mockImplementation((bucket) =>
    Promise.resolve(bucket === 'recipe' ? RECIPE_ROWS : bucket === 'money_making_guide' ? MMG_ROWS : [])
  );
}

function setGuidePages() {
  mockFetchGuideIndex.mockResolvedValue(
    Object.keys(GUIDE_PAGES).map((key) => ({ key, url: `https://runescape.wiki/w/${key}` }))
  );
  mockFetchGuidePage.mockImplementation((key) =>
    Promise.resolve(JSON.parse(JSON.stringify(GUIDE_PAGES[key])))
  );
}

async function harvest() {
  setBuckets();
  const before = (await request(app).get('/api/methods/harvest-status')).body.last_success?.harvested_at;
  const res = await request(app).post('/api/methods/harvest');
  expect(res.status).toBe(202);
  const deadline = Date.now() + 10000;
  for (;;) {
    const body = (await request(app).get('/api/methods/harvest-status')).body;
    if (body.status === 'done' && body.last_success?.harvested_at !== before) return body;
    if (Date.now() > deadline) throw new Error(`harvest did not finish: ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function syncGuides() {
  setGuidePages();
  const res = await request(app).post('/api/guides/sync');
  expect(res.status).toBe(202);
  const deadline = Date.now() + 10000;
  for (;;) {
    const body = (await request(app).get('/api/guides/sync-status')).body;
    if (body.status !== 'syncing') {
      expect(body.status).toBe('done');
      return body;
    }
    if (Date.now() > deadline) throw new Error(`sync did not finish: ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const guideRow = (page) =>
  getDatabase().prepare('SELECT * FROM guides WHERE wiki_key = ?').get(page);
const methodRow = (page) =>
  getDatabase().prepare('SELECT * FROM methods WHERE wiki_page = ? AND source = ?').get(page, 'wiki-mmg');
const recipeRow = (page) =>
  getDatabase().prepare('SELECT * FROM methods WHERE wiki_page = ? AND source = ?').get(page, 'wiki-recipe');

// A verified entry recorded against the source state the row carries now,
// exactly what review-batch.js's worksheet has a reviewer copy.
function verifiedEntry(kind, page, wikiRevisionId) {
  return {
    kind,
    identity: { game: 'rs3', page, version: null },
    status: 'verified',
    reviewer: 'factory-audit',
    reviewedAt: '2026-12-28',
    wikiRevisionId,
    reason: null,
    duplicateOf: null,
    history: [{ status: 'verified', at: '2026-12-28', by: 'factory-audit', note: 'checked' }]
  };
}

beforeEach(() => resetFixtures());

// --- Guides ------------------------------------------------------------------

describe('the guide source state (issue #1308)', () => {
  it('records a fingerprint over reviewed content, not the fetched revision', async () => {
    await syncGuides();
    const first = guideRow(GUIDE_PAGE).wiki_revision_id;
    expect(first).toBeGreaterThan(0);

    // A price refresh: the wiki's price bot rewrites the stated profit and the
    // page gains a new revision id. Neither is reviewed content.
    GUIDE_PAGES[GUIDE_PAGE].profitPerHourStated = 9876543;
    GUIDE_PAGES[GUIDE_PAGE].revisionId = 888456;
    await syncGuides();

    const after = guideRow(GUIDE_PAGE);
    expect(after.wiki_revision_id).toBe(first); // the recorded state did not move
    expect(after.profit_per_hour_stated).toBe(9876543); // the stated figure did
  });

  it('records one value per page whatever the row held before', async () => {
    // A fresh row records the live page's fingerprint...
    await syncGuides();
    const fresh = guideRow(GUIDE_PAGE).wiki_revision_id;
    expect(fresh).toBeGreaterThan(0);

    // ...and so does a row that synced before #1308 and still holds the
    // earlier revid rule's value: the next sync rewrites it from the live
    // page — a price-only refresh included — so one page records one value on
    // every install and a new-convention entry verifies on both.
    const db = getDatabase();
    db.prepare('UPDATE guides SET wiki_revision_id = ? WHERE wiki_key = ?').run(3485127135, GUIDE_PAGE);

    GUIDE_PAGES[GUIDE_PAGE].profitPerHourStated = 111;
    GUIDE_PAGES[GUIDE_PAGE].revisionId = 777999;
    await syncGuides();
    expect(guideRow(GUIDE_PAGE).wiki_revision_id).toBe(fresh);

    reviewLedger.applyReviewLedger({
      ledger: { version: 1, entries: [verifiedEntry('guide', GUIDE_PAGE, fresh)] }
    });
    expect(guideRow(GUIDE_PAGE)).toMatchObject({ review_status: 'verified', review_reason: null });

    // The old convention's entry no longer matches any synced row: the value
    // it recorded is stale, so its batch is re-recorded against the live one.
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      reviewLedger.applyReviewLedger({
        ledger: { version: 1, entries: [verifiedEntry('guide', GUIDE_PAGE, 3485127135)] }
      });
    } finally {
      error.mockRestore();
    }
    expect(guideRow(GUIDE_PAGE)).toMatchObject({
      review_status: 'unreviewed',
      review_reason: 'source changed since review'
    });
  });

  it('ignores the page revision id even when nothing else is available', async () => {
    await syncGuides();
    const first = guideRow(REVID_GUIDE_PAGE).wiki_revision_id;
    GUIDE_PAGES[REVID_GUIDE_PAGE].revisionId = 777999;
    GUIDE_PAGES[REVID_GUIDE_PAGE].profitPerHourStated = 220000;
    await syncGuides();
    expect(guideRow(REVID_GUIDE_PAGE).wiki_revision_id).toBe(first);
  });

  it('moves when the reviewed content changes', async () => {
    await syncGuides();
    const first = guideRow(GUIDE_PAGE).wiki_revision_id;
    GUIDE_PAGES[GUIDE_PAGE].requirements = [{ type: 'quest', label: 'The Feather offeas' }];
    await syncGuides();
    const second = guideRow(GUIDE_PAGE).wiki_revision_id;
    expect(second).toBeGreaterThan(0);
    expect(second).not.toBe(first);
    // A later price-only refresh keeps the value the content change recorded.
    GUIDE_PAGES[GUIDE_PAGE].profitPerHourStated = 1;
    await syncGuides();
    expect(guideRow(GUIDE_PAGE).wiki_revision_id).toBe(second);
  });

  it('keeps a verified entry verified through a price-only refresh', async () => {
    await syncGuides();
    const recorded = guideRow(GUIDE_PAGE).wiki_revision_id;
    const entry = verifiedEntry('guide', GUIDE_PAGE, recorded);
    expect(reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } }).applied).toBe(true);
    expect(guideRow(GUIDE_PAGE)).toMatchObject({ review_status: 'verified', reviewed_at: '2026-12-28' });

    GUIDE_PAGES[GUIDE_PAGE].profitPerHourStated = 1337;
    await syncGuides(); // the sync's own ledger apply is the empty fixture
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });

    // Still verified with its review date, review_reason null — and so not in
    // review-batch.js's changedSources, which reads 'source changed since
    // review' rows.
    expect(guideRow(GUIDE_PAGE)).toMatchObject({
      review_status: 'verified',
      reviewed_at: '2026-12-28',
      review_reason: null,
      duplicate_of: null
    });
  });

  it('returns a verified entry to unreviewed when the content changes', async () => {
    await syncGuides();
    const entry = verifiedEntry('guide', GUIDE_PAGE, guideRow(GUIDE_PAGE).wiki_revision_id);
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
    expect(guideRow(GUIDE_PAGE).review_status).toBe('verified');

    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      GUIDE_PAGES[GUIDE_PAGE].name = 'Buying feathers (renamed)';
      await syncGuides();
      reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
    } finally {
      error.mockRestore();
    }
    expect(guideRow(GUIDE_PAGE)).toMatchObject({
      review_status: 'unreviewed',
      review_reason: 'source changed since review'
    });
  });
});

// --- Methods and recipes -----------------------------------------------------

describe('the method and recipe source state (issue #1308)', () => {
  it('keeps a page fingerprint across a harvest that only moves the stated profit', async () => {
    await harvest();
    const row = methodRow(MMG_PAGE);
    const first = row.wiki_revision_id;
    expect(first).toBeGreaterThan(0);
    expect(row.stated_profit).toBe(1500000);

    MMG_ROWS = [{ page_name: MMG_PAGE, json: JSON.stringify(mmgData(987654)) }];
    await harvest();

    const after = methodRow(MMG_PAGE);
    expect(after.wiki_revision_id).toBe(first); // the fingerprint did not move
    expect(after.stated_profit).toBe(987654); // the stated profit did
  });

  // Issue #1493: the wiki computes an entry's fixed_cost from its components'
  // GE prices when it renders the page (a pricetype=calcvalue input), so a
  // price re-render rewrites those stored figures with no edit to the page.
  // The reviewed content is the entry's {id, name, quantity} shape — the
  // render-time price rides beside it, never in it — so two harvests that
  // differ only in the computed costs must leave the fingerprint (and every
  // reviewed row's status) unchanged.
  it('keeps the fingerprint and status across a harvest that only moves the render-time computed costs', async () => {
    MMG_ROWS = [{ page_name: MMG_PAGE, json: JSON.stringify(mmgDataWithComputedCost(252291.80357143)) }];
    await harvest();
    const row = methodRow(MMG_PAGE);
    const first = row.wiki_revision_id;
    expect(first).toBeGreaterThan(0);
    // The render-time figure itself does store, beside the reviewed shape.
    expect(JSON.parse(row.inputs)).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Coins', fixed_cost: 252291.80357143 })])
    );

    const entry = verifiedEntry('method', MMG_PAGE, first);
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
    expect(methodRow(MMG_PAGE)).toMatchObject({
      review_status: 'verified',
      reviewed_at: '2026-12-28',
      review_reason: null
    });

    // The wiki re-renders: its computed component price moves, nothing else.
    MMG_ROWS = [{ page_name: MMG_PAGE, json: JSON.stringify(mmgDataWithComputedCost(254184.60119048)) }];
    await harvest(); // the harvest's own ledger apply is the empty fixture
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });

    const after = methodRow(MMG_PAGE);
    expect(after.wiki_revision_id).toBe(first); // the fingerprint did not move
    expect(JSON.parse(after.inputs)).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Coins', fixed_cost: 254184.60119048 })])
    ); // the render-time figure did
    // The reviewed row keeps its verified status with its review date.
    expect(after).toMatchObject({
      review_status: 'verified',
      reviewed_at: '2026-12-28',
      review_reason: null,
      duplicate_of: null
    });
  });

  it('keeps a verified method entry verified through a price-only harvest', async () => {
    await harvest();
    const entry = verifiedEntry('method', MMG_PAGE, methodRow(MMG_PAGE).wiki_revision_id);
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
    expect(methodRow(MMG_PAGE)).toMatchObject({ review_status: 'verified', reviewed_at: '2026-12-28' });

    MMG_ROWS = [{ page_name: MMG_PAGE, json: JSON.stringify(mmgData(42)) }];
    await harvest();
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });

    expect(methodRow(MMG_PAGE)).toMatchObject({
      review_status: 'verified',
      reviewed_at: '2026-12-28',
      review_reason: null
    });
  });

  it('returns a verified method entry to unreviewed when the content changes', async () => {
    await harvest();
    const entry = verifiedEntry('method', MMG_PAGE, methodRow(MMG_PAGE).wiki_revision_id);
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });

    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const data = mmgData(1500000);
      data.inputs = [{ name: 'Bowstring', qty: 2, isph: false, pricetype: 'gemw' }];
      MMG_ROWS = [{ page_name: MMG_PAGE, json: JSON.stringify(data) }];
      await harvest();
      reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
    } finally {
      error.mockRestore();
    }
    expect(methodRow(MMG_PAGE)).toMatchObject({
      review_status: 'unreviewed',
      review_reason: 'source changed since review'
    });
  });

  it('keeps a recipe entry verified across an identical re-harvest and lapses it on a materials change', async () => {
    await harvest();
    const before = recipeRow(RECIPE_PAGE).wiki_revision_id;
    expect(before).toBeGreaterThan(0);
    const entry = verifiedEntry('recipe', RECIPE_PAGE, before);
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
    expect(recipeRow(RECIPE_PAGE)).toMatchObject({ review_status: 'verified' });

    // Recipes carry no price-derived figure at all; an identical re-harvest
    // must leave the recorded state (and the entry) alone.
    await harvest();
    expect(recipeRow(RECIPE_PAGE).wiki_revision_id).toBe(before);
    reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
    expect(recipeRow(RECIPE_PAGE)).toMatchObject({ review_status: 'verified', review_reason: null });

    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const production = JSON.parse(RECIPE_ROWS[0].production_json);
      production.materials[1].quantity = '3'; // one more coal
      RECIPE_ROWS = [{ page_name: RECIPE_PAGE, production_json: JSON.stringify(production) }];
      await harvest();
      reviewLedger.applyReviewLedger({ ledger: { version: 1, entries: [entry] } });
    } finally {
      error.mockRestore();
    }
    expect(recipeRow(RECIPE_PAGE)).toMatchObject({
      review_status: 'unreviewed',
      review_reason: 'source changed since review'
    });
  });
});
