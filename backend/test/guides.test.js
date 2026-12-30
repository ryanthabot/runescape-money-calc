const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));

// In-process mock of the wiki service — no live network in tests.
const mockFetchGuideIndex = jest.fn();
const mockFetchGuidePage = jest.fn();
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: mockFetchGuideIndex,
  fetchGuidePage: mockFetchGuidePage,
  MAX_CONCURRENT: 3
}));

const request = require('supertest');
const app = require('../src/index');
// The same mock instance the app's services resolve through jest.mock.
const weirdgloop = require('./weirdgloopMock');
const wikiTitles = require('../src/services/wikiTitles');
const { NAME_MAX } = require('../src/middleware/validate');

// Guides syncs schedule the debounced pending-titles pass when they land rows;
// cancel it so no pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

const PAGES = {
  'Money making guide/Blessing extra fine sand': {
    name: 'Turning extra fine sand into blessed sand',
    category: 'Processing',
    members: true,
    profitPerHourStated: 3852800,
    pageId: 1001,
    requirements: [
      { type: 'skill', label: 'Prayer 20' },
      { type: 'other', label: 'First age outfit' }
    ],
    description: 'Blessed sand is extra fine sand that has been blessed.',
    wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Blessing_extra_fine_sand',
    rawWikitext: '{{Mmgtable|Activity=Turning extra fine sand into blessed sand}}'
  },
  'Money making guide/Buying feathers': {
    name: 'Buying feathers',
    category: 'Collecting',
    members: null,
    profitPerHourStated: 4204000,
    pageId: 1002,
    requirements: [{ type: 'skill', label: 'Fishing 68' }],
    description: 'Feathers are always in demand.',
    wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Buying_feathers',
    rawWikitext: '{{Mmgtable recurring|Activity=Buying feathers}}'
  },
  'Money making guide/Agility': {
    // Legacy page with no Mmgtable: parses to name + raw wikitext + nulls.
    name: 'Agility',
    category: null,
    members: null,
    profitPerHourStated: null,
    pageId: 1003,
    requirements: [],
    description: null,
    wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Agility',
    rawWikitext: 'some legacy wikitext'
  }
};

const KEYS = Object.keys(PAGES);

function defaultPageMock() {
  mockFetchGuidePage.mockImplementation((key) =>
    Promise.resolve(JSON.parse(JSON.stringify(PAGES[key])))
  );
}

// A single sync wait can take up to 5 s; under parallel load Jest's default
// 5 s test timeout can fire first and surface a bare timeout instead of this
// helper's message. Give the suite room for two stacked waits plus work.
const WAIT_TIMEOUT_MS = 5000;
jest.setTimeout(4 * WAIT_TIMEOUT_MS);

async function waitForSyncDone(appToUse = app, timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await request(appToUse).get('/api/guides/sync-status');
    if (res.body.status !== 'syncing') return res.body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('sync did not finish in time');
}

async function syncFixtures() {
  mockFetchGuideIndex.mockResolvedValue(
    KEYS.map((key) => ({ key, url: `https://runescape.wiki/w/${key}` }))
  );
  defaultPageMock();
  const res = await request(app).post('/api/guides/sync');
  expect(res.status).toBe(202);
  const done = await waitForSyncDone();
  expect(done.status).toBe('done');
}

// Stable ids resolved while names are still the original fixture values;
// later tests rename guides, so name lookups stop being reliable.
let feathersId;
let sandId;
let agilityId;

async function resolveFixtureIds() {
  const res = await request(app).get('/api/guides');
  feathersId = res.body.guides.find((g) => g.name === 'Buying feathers').id;
  sandId = res.body.guides.find((g) => g.name === 'Turning extra fine sand into blessed sand').id;
  agilityId = res.body.guides.find((g) => g.name === 'Agility').id;
}

// Extra pages for the full-index/cursor tests below. The main fixture set
// stays at 3 pages so earlier tests' list totals are unaffected.
const EXTRA_PAGES = {
  'Money making guide/Cleaning guam leaves': {
    name: 'Cleaning guam leaves',
    category: 'Processing',
    members: false,
    profitPerHourStated: 123456,
    requirements: [],
    description: 'Clean grimy guam herbs.',
    wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Cleaning_guam_leaves',
    rawWikitext: '{{Mmgtable|Activity=Cleaning guam leaves}}'
  },
  'Money making guide/Disassembling air orbs': {
    name: 'Disassembling air orbs',
    category: 'Combat',
    members: true,
    profitPerHourStated: 222333,
    requirements: [{ type: 'skill', label: 'Invention 1' }],
    description: 'Disassemble air orbs for components.',
    wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Disassembling_air_orbs',
    rawWikitext: '{{Mmgtable|Activity=Disassembling air orbs}}'
  }
};
const ALL_PAGES = { ...PAGES, ...EXTRA_PAGES };
const FIVE_KEYS = Object.keys(ALL_PAGES).sort();
const fiveIndex = FIVE_KEYS.map((key) => ({ key, url: `https://runescape.wiki/w/${key}` }));

function mockAllPages() {
  mockFetchGuideIndex.mockResolvedValue(fiveIndex);
  mockFetchGuidePage.mockImplementation((key) =>
    Promise.resolve(JSON.parse(JSON.stringify(ALL_PAGES[key])))
  );
}

// Direct reads of the persisted sync state — the same rows a killed process
// leaves behind and a restarted one resumes from.
const { getOne: dbGetOne, run: dbRun } = require('../src/models/database');

function readSyncKey(key) {
  const row = dbGetOne('SELECT value FROM guides_sync WHERE key = ?', [key]);
  return row ? row.value : null;
}

async function waitForCursor(value, timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (readSyncKey('sync_cursor') === String(value)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`sync_cursor never reached ${value} (last: ${readSyncKey('sync_cursor')})`);
}

beforeAll(() => {
  mockFetchGuideIndex.mockResolvedValue([]);
  defaultPageMock();
});

describe('guides sync and listing', () => {
  it('GET / on an empty DB serves the empty list and starts no sync', async () => {
    mockFetchGuideIndex.mockClear();
    const res = await request(app).get('/api/guides');
    expect(res.status).toBe(200);
    expect(res.body.guides).toEqual([]);
    expect(res.body.total).toBe(0);
    // A read never starts wiki work and never reports it: syncing happens on
    // POST /sync and in the startup refresh, never on GET.
    expect(res.body.syncing).toBeUndefined();
    expect(mockFetchGuideIndex).not.toHaveBeenCalled();

    // Let any wrongly kicked pass settle before reading the state.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const status = await request(app).get('/api/guides/sync-status');
    expect(status.body.status).toBe('idle');
    expect(status.body.last_sync).toBeNull();
  });

  it('sync-status is idle before any sync and reports progress after one', async () => {
    // No sync has run yet — reads never start one. POST /sync does.
    const res = await request(app).get('/api/guides/sync-status');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('idle');

    await syncFixtures();
    const done = await request(app).get('/api/guides/sync-status');
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('done');
    expect(typeof done.body.synced).toBe('number');
    expect(typeof done.body.total).toBe('number');
    expect(done.body.last_sync).toBeTruthy();
  });

  it('POST /sync populates guides from the wiki service', async () => {
    await syncFixtures();

    const res = await request(app).get('/api/guides');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.limit).toBe(50);
    expect(res.body.offset).toBe(0);
    // Sorted by name by default
    expect(res.body.guides.map((g) => g.name)).toEqual([
      'Agility',
      'Buying feathers',
      'Turning extra fine sand into blessed sand'
    ]);
    // raw wikitext never appears in list responses
    expect(res.body.guides.every((g) => g.raw_wikitext === undefined)).toBe(true);

    // The stable wiki page id is stored beside the title (issue #753).
    for (const key of KEYS) {
      expect(dbGetOne('SELECT wiki_page_id FROM guides WHERE wiki_key = ?', [key]).wiki_page_id).toBe(
        PAGES[key].pageId
      );
    }

    await resolveFixtureIds();
  });

  it('a page that fails to fetch is skipped and reported, not fatal', async () => {
    mockFetchGuideIndex.mockResolvedValue(
      KEYS.map((key) => ({ key, url: `https://runescape.wiki/w/${key}` }))
    );
    mockFetchGuidePage.mockImplementation((key) =>
      key === 'Money making guide/Agility'
        ? Promise.reject(new Error('Wiki API error: missingtitle'))
        : Promise.resolve(JSON.parse(JSON.stringify(PAGES[key])))
    );
    const start = await request(app).post('/api/guides/sync');
    expect(start.status).toBe(202);
    const done = await waitForSyncDone();
    expect(done.status).toBe('done');
    // synced is the cursor position (entries processed, stored or errored),
    // so the pass still reaches the full index length alongside the error.
    expect(done.synced).toBe(3);
    expect(done.total).toBe(3);
    expect(done.errors).toBe(1);

    const list = await request(app).get('/api/guides');
    expect(list.body.total).toBe(3); // existing rows untouched

    defaultPageMock();
  });

  it('supports search, category filter, profit sort, and pagination', async () => {
    const search = await request(app).get('/api/guides?search=feathers');
    expect(search.body.total).toBe(1);
    expect(search.body.guides[0].name).toBe('Buying feathers');

    const category = await request(app).get('/api/guides?category=Collecting');
    expect(category.body.total).toBe(1);
    expect(category.body.guides[0].name).toBe('Buying feathers');

    const byProfit = await request(app).get('/api/guides?sort=profit_hr_stated');
    expect(byProfit.body.guides.map((g) => g.name)).toEqual([
      'Buying feathers',
      'Turning extra fine sand into blessed sand',
      'Agility' // null profit sorts last
    ]);

    const page = await request(app).get('/api/guides?limit=1&offset=1');
    expect(page.body.total).toBe(3);
    expect(page.body.limit).toBe(1);
    expect(page.body.offset).toBe(1);
    expect(page.body.guides).toHaveLength(1);
    expect(page.body.guides[0].name).toBe('Buying feathers');
  });

  it('rejects invalid list params with 422', async () => {
    expect((await request(app).get('/api/guides?sort=bogus')).status).toBe(422);
    expect((await request(app).get('/api/guides?limit=0')).status).toBe(422);
    expect((await request(app).get('/api/guides?limit=9999')).status).toBe(422);
    expect((await request(app).get('/api/guides?limit=1.5')).status).toBe(422);
    expect((await request(app).get('/api/guides?offset=-1')).status).toBe(422);
  });
});

describe('guide detail', () => {
  it('returns the full guide without raw wikitext unless ?raw=1', async () => {
    const id = feathersId;
    const res = await request(app).get(`/api/guides/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);
    expect(res.body.origin).toBe('wiki');
    expect(res.body.members).toBeNull();
    expect(res.body.requirements).toEqual([{ type: 'skill', label: 'Fishing 68', wiki: null }]);
    expect(res.body.description).toBe('Feathers are always in demand.');
    expect(res.body.profit_per_hour_stated).toBe(4204000);
    expect(res.body.wiki_fetched_at).toBeTruthy();
    expect(res.body.is_modified).toBe(false);
    expect(res.body.raw_wikitext).toBeUndefined();

    const raw = await request(app).get(`/api/guides/${id}?raw=1`);
    expect(raw.body.raw_wikitext).toBe('{{Mmgtable recurring|Activity=Buying feathers}}');
  });

  it('returns 404 for unknown or non-numeric ids', async () => {
    expect((await request(app).get('/api/guides/999999')).status).toBe(404);
    expect((await request(app).get('/api/guides/not-an-id')).status).toBe(404);
  });
});

describe('guide modification (PUT)', () => {
  const guideId = () => sandId;

  it('marks a wiki guide modified and snapshots the original before the first edit', async () => {
    const res = await request(app).put(`/api/guides/${guideId()}`).send({ name: 'My sand method' });
    expect(res.status).toBe(200);
    expect(res.body.guide.name).toBe('My sand method');
    expect(res.body.guide.is_modified).toBe(true);
  });

  it('does not re-snapshot on later edits (reset restores the true original)', async () => {
    const second = await request(app)
      .put(`/api/guides/${guideId()}`)
      .send({ name: 'My sand method v2', profit_per_hour_stated: 111222 });
    expect(second.status).toBe(200);
    expect(second.body.guide.profit_per_hour_stated).toBe(111222);

    // The snapshot must still hold the values from BEFORE the first edit.
    const reset = await request(app).post(`/api/guides/${guideId()}/reset`);
    expect(reset.status).toBe(200);
    expect(reset.body.guide.name).toBe('Turning extra fine sand into blessed sand');
    expect(reset.body.guide.profit_per_hour_stated).toBe(3852800);
    expect(reset.body.guide.is_modified).toBe(false);
  });

  it('updates every editable field', async () => {
    const res = await request(app).put(`/api/guides/${guideId()}`).send({
      name: 'Edited name',
      category: 'Custom',
      members: false,
      description: 'My own notes',
      requirements: [{ type: 'item', label: 'Bucket of sand' }],
      profit_per_hour_stated: 500
    });
    expect(res.status).toBe(200);
    expect(res.body.guide).toMatchObject({
      name: 'Edited name',
      category: 'Custom',
      members: false,
      description: 'My own notes',
      requirements: [{ type: 'item', label: 'Bucket of sand' }],
      profit_per_hour_stated: 500,
      is_modified: true
    });
  });

  it('clears nullable fields with null', async () => {
    const res = await request(app)
      .put(`/api/guides/${guideId()}`)
      .send({ category: null, profit_per_hour_stated: null, members: null });
    expect(res.status).toBe(200);
    expect(res.body.guide.category).toBeNull();
    expect(res.body.guide.profit_per_hour_stated).toBeNull();
    expect(res.body.guide.members).toBeNull();
  });

  it('rejects invalid payloads with 422', async () => {
    const cases = [
      { name: '' },
      { name: 'x'.repeat(201) },
      { name: 42 },
      { description: 'x'.repeat(10001) },
      { members: 'yes' },
      { profit_per_hour_stated: 'lots' },
      { requirements: 'nope' },
      { requirements: [{ type: '', label: 'x' }] },
      { requirements: [{ type: 'skill' }] },
      { requirements: [{ type: 'skill', label: '' }] }
    ];
    for (const payload of cases) {
      const res = await request(app).put(`/api/guides/${guideId()}`).send(payload);
      expect(res.status).toBe(422);
      expect(res.body.error.status).toBe(422);
    }
  });

  it('returns 400 when no editable field is provided and 404 for unknown ids', async () => {
    expect((await request(app).put(`/api/guides/${guideId()}`).send({})).status).toBe(400);
    expect(
      (await request(app).put('/api/guides/999999').send({ name: 'x' })).status
    ).toBe(404);
  });
});

describe('refresh from the wiki', () => {
  it('replaces all fields on an unmodified wiki guide', async () => {
    const id = feathersId;
    mockFetchGuidePage.mockImplementation((key) =>
      Promise.resolve(
        key === 'Money making guide/Buying feathers'
          ? {
              ...JSON.parse(JSON.stringify(PAGES[key])),
              name: 'Buying feathers (updated)',
              profitPerHourStated: 999999,
              pageId: 3002,
              rawWikitext: '{{Mmgtable recurring|Activity=NEW}}'
            }
          : JSON.parse(JSON.stringify(PAGES[key]))
      )
    );

    const res = await request(app).post(`/api/guides/${id}/refresh`);
    expect(res.status).toBe(200);
    expect(res.body.guide.name).toBe('Buying feathers (updated)');
    expect(res.body.guide.profit_per_hour_stated).toBe(999999);
    expect(res.body.guide.is_modified).toBe(false);
    // The page id is identity, not content: a refresh always updates it.
    expect(dbGetOne('SELECT wiki_page_id FROM guides WHERE id = ?', [id]).wiki_page_id).toBe(3002);

    const raw = await request(app).get(`/api/guides/${id}?raw=1`);
    expect(raw.body.raw_wikitext).toBe('{{Mmgtable recurring|Activity=NEW}}');
    defaultPageMock();
  });

  it('keeps user edits on a modified guide but refreshes the stored original and wikitext', async () => {
    const id = agilityId;
    const edit = await request(app).put(`/api/guides/${id}`).send({ name: 'My agility route' });
    expect(edit.body.guide.is_modified).toBe(true);

    mockFetchGuidePage.mockImplementation((key) =>
      Promise.resolve(
        key === 'Money making guide/Agility'
          ? {
              name: 'Agility (2026 rewrite)',
              category: 'Skilling',
              members: true,
              profitPerHourStated: 777,
              requirements: [{ type: 'skill', label: 'Agility 90' }],
              description: 'New wiki text',
              wikiUrl: PAGES[key].wikiUrl,
              rawWikitext: 'FRESH WIKITEXT'
            }
          : JSON.parse(JSON.stringify(PAGES[key]))
      )
    );

    const res = await request(app).post(`/api/guides/${id}/refresh`);
    expect(res.status).toBe(200);
    // User's edit survives
    expect(res.body.guide.name).toBe('My agility route');
    expect(res.body.guide.is_modified).toBe(true);
    // The wikitext anchor is refreshed
    const raw = await request(app).get(`/api/guides/${id}?raw=1`);
    expect(raw.body.raw_wikitext).toBe('FRESH WIKITEXT');
    // A page answer without an id never erases the stored one.
    expect(dbGetOne('SELECT wiki_page_id FROM guides WHERE id = ?', [id]).wiki_page_id).toBe(1003);
    // The stored original now holds the fresh wiki values, so reset lands there
    const reset = await request(app).post(`/api/guides/${id}/reset`);
    expect(reset.status).toBe(200);
    expect(reset.body.guide.name).toBe('Agility (2026 rewrite)');
    expect(reset.body.guide.profit_per_hour_stated).toBe(777);
    expect(reset.body.guide.requirements).toEqual([{ type: 'skill', label: 'Agility 90', wiki: null }]);
    defaultPageMock();
  });

  it('maps a wiki fetch failure to 502', async () => {
    const id = feathersId;
    mockFetchGuidePage.mockRejectedValueOnce(
      Object.assign(new Error('Wiki API error: timeout'), { status: 502 })
    );
    const res = await request(app).post(`/api/guides/${id}/refresh`);
    expect(res.status).toBe(502);
    expect(res.body.error.status).toBe(502);
  });

  it('returns 404 refreshing an unknown guide', async () => {
    expect((await request(app).post('/api/guides/999999/refresh')).status).toBe(404);
  });
});

describe('duplicating and deleting', () => {
  let copyId;

  it('duplicates a guide into an independent editable copy (201)', async () => {
    const source = await request(app).get(`/api/guides/${feathersId}`);
    const res = await request(app).post(`/api/guides/${feathersId}/duplicate`);
    expect(res.status).toBe(201);
    expect(res.body.guide.origin).toBe('copy');
    expect(res.body.guide.parent_id).toBe(feathersId);
    expect(res.body.guide.wiki_key).toBeNull();
    expect(res.body.guide.name).toBe(`${source.body.name} (copy)`);
    expect(res.body.guide.requirements).toEqual(source.body.requirements);
    copyId = res.body.guide.id;
  });

  it('edits a copy without snapshotting (is_modified stays false)', async () => {
    const res = await request(app)
      .put(`/api/guides/${copyId}`)
      .send({ name: 'Feathers but better' });
    expect(res.status).toBe(200);
    expect(res.body.guide.name).toBe('Feathers but better');
    expect(res.body.guide.is_modified).toBe(false);

    const detail = await request(app).get(`/api/guides/${copyId}`);
    expect(detail.body.is_modified).toBe(false);
  });

  it('refuses to refresh a copy with 403', async () => {
    const res = await request(app).post(`/api/guides/${copyId}/refresh`);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toContain('Copies are independent');
  });

  it('refuses to reset a copy with 409', async () => {
    const res = await request(app).post(`/api/guides/${copyId}/reset`);
    expect(res.status).toBe(409);
  });

  it('refuses to reset an unmodified wiki guide with 409', async () => {
    const res = await request(app).post(`/api/guides/${feathersId}/reset`);
    expect(res.status).toBe(409);
  });

  it('refuses to delete a wiki guide with 403', async () => {
    const res = await request(app).delete(`/api/guides/${feathersId}`);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toContain('cannot be deleted');
  });

  it('deletes a copy (200) and it disappears from listings', async () => {
    const res = await request(app).delete(`/api/guides/${copyId}`);
    expect(res.status).toBe(200);
    expect((await request(app).get(`/api/guides/${copyId}`)).status).toBe(404);
  });

  // Regression: the suffix must be reserved before truncating to the column
  // limit (as methods' copyName does), or a title at the limit truncates
  // " (copy)" away and the copy is named exactly like its original.
  it('duplicating a guide named at the 200-char limit keeps the (copy) suffix', async () => {
    const longName = 'Collecting blue feathers from a very tall bird'.padEnd(NAME_MAX, 'x');
    expect(longName).toHaveLength(NAME_MAX);

    // Build the at-the-limit source through the API: duplicate, then rename
    // the copy to exactly NAME_MAX characters (parseName's ceiling).
    const first = await request(app).post(`/api/guides/${feathersId}/duplicate`);
    expect(first.status).toBe(201);
    const renamed = await request(app)
      .put(`/api/guides/${first.body.guide.id}`)
      .send({ name: longName });
    expect(renamed.status).toBe(200);
    expect(renamed.body.guide.name).toBe(longName);

    const res = await request(app).post(`/api/guides/${first.body.guide.id}/duplicate`);
    expect(res.status).toBe(201);
    expect(res.body.guide.name).not.toBe(longName);
    expect(res.body.guide.name.endsWith(' (copy)')).toBe(true);
    expect(res.body.guide.name).toHaveLength(NAME_MAX);
    expect(res.body.guide.name.startsWith(longName.slice(0, NAME_MAX - 7))).toBe(true);
  });

  // Regression (issue #1185): that cut is by UTF-16 code units, so a
  // surrogate pair straddling it used to be split — the stored copy name
  // carried a lone surrogate and rendered as mojibake. The copy must stay
  // well-formed text that passes the name ceiling.
  it('duplicating a guide whose astral character straddles the truncation cut keeps the name well-formed', async () => {
    // Exactly NAME_MAX code units, the astral character (2 code units)
    // sitting across the cut at NAME_MAX - 7.
    const longName = 'a'.repeat(NAME_MAX - 8) + '\uD83D\uDD25' + 'b'.repeat(6);
    expect(longName).toHaveLength(NAME_MAX);

    const first = await request(app).post(`/api/guides/${feathersId}/duplicate`);
    expect(first.status).toBe(201);
    const renamed = await request(app)
      .put(`/api/guides/${first.body.guide.id}`)
      .send({ name: longName });
    expect(renamed.status).toBe(200);
    expect(renamed.body.guide.name).toBe(longName);

    const res = await request(app).post(`/api/guides/${first.body.guide.id}/duplicate`);
    expect(res.status).toBe(201);
    const copy = res.body.guide.name;
    expect(copy.endsWith(' (copy)')).toBe(true);
    expect(copy).toHaveLength(NAME_MAX - 1); // the pair backed off, suffix kept
    // Well-formed text: code-point iteration finds no half of a pair alone.
    const loneSurrogates = Array.from(copy).filter(
      (ch) => ch.length === 1 && ch.codePointAt(0) >= 0xd800 && ch.codePointAt(0) <= 0xdfff
    );
    expect(loneSurrogates).toEqual([]);
  });
});

describe('sync concurrency guard', () => {
  it('returns 409 while a sync is already running', async () => {
    let release;
    mockFetchGuideIndex.mockImplementation(
      () => new Promise((resolve) => { release = () => resolve([]); })
    );

    const first = await request(app).post('/api/guides/sync');
    expect(first.status).toBe(202);

    const second = await request(app).post('/api/guides/sync');
    expect(second.status).toBe(409);
    expect(second.body.error.message).toContain('already in progress');

    const status = await request(app).get('/api/guides/sync-status');
    expect(status.body.status).toBe('syncing');

    release();
    const done = await waitForSyncDone();
    expect(done.status).toBe('done');
  });
});

describe('full-index sync with cursor resumability', () => {
  const CAP_BUSTER_COUNT = 65; // past the old 60-pages-per-sync politeness cap

  function mockCapBusterPages() {
    const index = Array.from({ length: CAP_BUSTER_COUNT }, (_, i) => {
      const key = `Money making guide/Cap buster ${String(i).padStart(3, '0')}`;
      return { key, url: `https://runescape.wiki/w/${key}` };
    });
    mockFetchGuideIndex.mockResolvedValue(index);
    mockFetchGuidePage.mockImplementation((key) => {
      const num = key.slice(key.lastIndexOf(' ') + 1);
      return Promise.resolve({
        name: `Cap buster ${num}`,
        category: null,
        members: null,
        profitPerHourStated: null,
        requirements: [],
        description: null,
        wikiUrl: `https://runescape.wiki/w/${key}`,
        rawWikitext: 'x'
      });
    });
  }

  it('processes an index larger than the old 60-page cap in a single pass', async () => {
    mockCapBusterPages();
    const start = await request(app).post('/api/guides/sync');
    expect(start.status).toBe(202);
    const done = await waitForSyncDone();
    expect(done.status).toBe('done');
    expect(done.synced).toBe(CAP_BUSTER_COUNT);
    expect(done.total).toBe(CAP_BUSTER_COUNT);
    expect(done.errors).toBe(0);

    const list = await request(app).get('/api/guides').query({ search: 'Cap buster', limit: 200 });
    expect(list.body.total).toBe(CAP_BUSTER_COUNT);
  });

  it('syncs every page of the index in one pass and resets the cursor', async () => {
    mockAllPages();
    const start = await request(app).post('/api/guides/sync');
    expect(start.status).toBe(202);
    const done = await waitForSyncDone();
    expect(done.status).toBe('done');
    expect(done.synced).toBe(5);
    expect(done.total).toBe(5);
    expect(done.errors).toBe(0);
    expect(done.last_sync).toBeTruthy();
    expect(readSyncKey('sync_cursor')).toBe('0');

    const list = await request(app).get('/api/guides').query({ limit: 200 });
    const storedKeys = list.body.guides.map((g) => g.wiki_key);
    expect(storedKeys).toEqual(expect.arrayContaining(FIVE_KEYS));
  });

  it('persists the cursor as pages complete and resets it when the pass finishes', async () => {
    mockFetchGuideIndex.mockResolvedValue(fiveIndex);
    let releaseLastPage;
    mockFetchGuidePage.mockImplementation((key) => {
      if (key !== FIVE_KEYS[4]) {
        return Promise.resolve(JSON.parse(JSON.stringify(ALL_PAGES[key])));
      }
      return new Promise((resolve) => {
        releaseLastPage = () => resolve(JSON.parse(JSON.stringify(ALL_PAGES[key])));
      });
    });

    const start = await request(app).post('/api/guides/sync');
    expect(start.status).toBe(202);

    // Pages 0-3 are stored, the fifth is still in flight.
    await waitForCursor(4);
    const mid = await request(app).get('/api/guides/sync-status');
    expect(mid.body.status).toBe('syncing');
    expect(mid.body.synced).toBe(4);
    expect(mid.body.total).toBe(5);

    releaseLastPage();
    const done = await waitForSyncDone();
    expect(done.status).toBe('done');
    expect(done.synced).toBe(5);
    expect(readSyncKey('sync_cursor')).toBe('0');
  });

  it('resumes from the persisted cursor after an interrupted sync', async () => {
    // Interrupt after 3 pages: the first three complete, every later fetch
    // never settles — the persisted state a killed process leaves behind.
    mockFetchGuideIndex.mockResolvedValue(fiveIndex);
    mockFetchGuidePage.mockImplementation((key) => {
      const position = FIVE_KEYS.indexOf(key);
      return position < 3
        ? Promise.resolve(JSON.parse(JSON.stringify(ALL_PAGES[key])))
        : new Promise(() => {});
    });
    const start = await request(app).post('/api/guides/sync');
    expect(start.status).toBe(202);
    await waitForCursor(3);

    // Simulate a restart: a fresh module registry clears the in-process
    // syncRunning guard while the database (and its cursor) persist.
    jest.resetModules();
    const restarted = require('../src/index');
    mockFetchGuidePage.mockClear();
    mockFetchGuidePage.mockImplementation((key) =>
      Promise.resolve(JSON.parse(JSON.stringify(ALL_PAGES[key])))
    );

    const resumed = await request(restarted).post('/api/guides/sync');
    expect(resumed.status).toBe(202);
    const done = await waitForSyncDone(restarted);
    expect(done.status).toBe('done');
    expect(done.synced).toBe(5);
    expect(done.total).toBe(5);
    // Pages completed before the interruption are not fetched again.
    for (let i = 0; i < 3; i++) {
      expect(mockFetchGuidePage).not.toHaveBeenCalledWith(FIVE_KEYS[i]);
    }
    expect(mockFetchGuidePage).toHaveBeenCalledWith(FIVE_KEYS[3]);
    expect(mockFetchGuidePage).toHaveBeenCalledWith(FIVE_KEYS[4]);
    expect(readSyncKey('sync_cursor')).toBe('0');
  });
});

// Acceptance criterion 4 of issue #133 (fu-56cc98a5-1): a guides read right
// after a sync that ended in error. The catalogue is cold in the mock
// (getItemMappingCached returns null), so the read must serve from the
// database alone and never start the upstream full-catalogue fetch.
describe('regression fu-56cc98a5-1: guides read after a sync that ended in error', () => {
  it('serves the empty list, keeps the error status, and starts no catalogue fetch', async () => {
    // Earlier tests stored guides; a failed first sync leaves none, so the
    // read below must see only the failed-sync state.
    dbRun('DELETE FROM guides');

    // The interrupted-sync test above leaves this process's in-memory sync
    // guard stuck "running" (its last page fetches never settle), so do what
    // a restarted process does: a fresh module registry against the same
    // throwaway database.
    jest.resetModules();
    const restartedApp = require('../src/index');
    const restartedWeirdgloop = require('./weirdgloopMock');

    // The sync fails outright: the wiki index fetch rejects.
    mockFetchGuideIndex.mockRejectedValueOnce(new Error('upstream down'));
    const start = await request(restartedApp).post('/api/guides/sync');
    expect(start.status).toBe(202);
    const done = await waitForSyncDone(restartedApp);
    expect(done.status).toBe('error');

    // The catalogue is cold; the read must not fetch it.
    restartedWeirdgloop.getItemMapping.mockClear();
    const list = await request(restartedApp).get('/api/guides');
    expect(list.status).toBe(200);
    expect(list.body.guides).toEqual([]);
    expect(list.body.total).toBe(0);
    expect(restartedWeirdgloop.getItemMapping).not.toHaveBeenCalled();

    // The read reports nothing and restarts nothing: the stored status stays
    // 'error' (reads never start or re-run wiki work).
    const after = await request(restartedApp).get('/api/guides/sync-status');
    expect(after.body.status).toBe('error');
  });
});

// Criteria 2 and 3 of issue #133: with a warm catalogue, item-type
// requirements carry their wiki object on list/detail reads AND on the four
// mutation responses — with no upstream catalogue fetch anywhere.
describe('warm catalogue: item-requirement wiki objects on reads and mutations', () => {
  it('attaches on reads and on update, duplicate, reset and refresh responses without fetching the catalogue', async () => {
    // Warm the catalogue cache and seed the wiki title for an item.
    weirdgloop.getItemMappingCached.mockReturnValue(weirdgloop.FIXTURE_ITEMS);
    dbRun(
      'INSERT INTO wiki_titles (input_title, title, page_id, missing, checked_at) VALUES (?, ?, ?, ?, ?)',
      ['Abyssal whip', 'Abyssal whip', 4151, 0, new Date().toISOString()]
    );
    dbRun(
      "INSERT INTO guides (wiki_key, origin, name, requirements) VALUES (?, 'wiki', ?, ?)",
      ['Money making guide/Whip test', 'Whip test', JSON.stringify([{ type: 'item', label: 'Abyssal whip' }])]
    );
    const row = dbGetOne('SELECT id FROM guides WHERE name = ?', ['Whip test']);
    const expectedWiki = {
      title: 'Abyssal whip',
      page_id: 4151,
      url: 'https://runescape.wiki/w/Abyssal%20whip'
    };

    // Reads: the warm catalogue maps the item label to its canonical title.
    weirdgloop.getItemMapping.mockClear();
    const detail = await request(app).get(`/api/guides/${row.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.requirements).toEqual([
      { type: 'item', label: 'Abyssal whip', wiki: expectedWiki }
    ]);
    const list = await request(app).get('/api/guides');
    expect(list.body.guides.find((g) => g.id === row.id).requirements[0].wiki).toEqual(expectedWiki);

    // Update.
    const put = await request(app).put(`/api/guides/${row.id}`).send({ name: 'Whip test edited' });
    expect(put.status).toBe(200);
    expect(put.body.guide.requirements[0].wiki).toEqual(expectedWiki);

    // Duplicate.
    const dup = await request(app).post(`/api/guides/${row.id}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body.guide.requirements[0].wiki).toEqual(expectedWiki);

    // Reset — the update above marked the wiki row modified.
    const reset = await request(app).post(`/api/guides/${row.id}/reset`);
    expect(reset.status).toBe(200);
    expect(reset.body.guide.requirements[0].wiki).toEqual(expectedWiki);

    // Refresh.
    mockFetchGuidePage.mockResolvedValue({
      name: 'Whip test',
      category: null,
      members: null,
      profitPerHourStated: null,
      requirements: [{ type: 'item', label: 'Abyssal whip' }],
      description: null,
      wikiUrl: 'https://runescape.wiki/w/Money_making_guide/Whip_test',
      rawWikitext: 'x'
    });
    const refreshed = await request(app).post(`/api/guides/${row.id}/refresh`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.guide.requirements[0].wiki).toEqual(expectedWiki);

    // Nothing above may fetch the catalogue.
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();

    // Leave the mock cold for any later work in this file.
    weirdgloop.getItemMappingCached.mockReturnValue(null);
    defaultPageMock();
  });
});
