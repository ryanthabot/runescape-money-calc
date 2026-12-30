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
const wikiTitles = require('../src/services/wikiTitles');

// Guides syncs schedule the debounced pending-titles pass when they land rows;
// cancel it so no pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

// Direct reads/writes of the persisted sync state — the same rows a killed
// process leaves behind and a restarted one resumes from. The handle survives
// jest.resetModules() (it points at the same throwaway database file).
const { getOne: dbGetOne, run: dbRun } = require('../src/models/database');

function readSyncKey(key) {
  const row = dbGetOne('SELECT value FROM guides_sync WHERE key = ?', [key]);
  return row ? row.value : null;
}

// Each test can wait 5 s for the interrupted pass's cursor and another 5 s for
// the resumed sync to finish, on top of supertest calls and module-registry
// restarts, so Jest's 5 s default would time the test out under parallel load
// even when both waits succeed. Give the suite room for both waits plus that
// work; a genuinely stuck sync still fails with the wait's own message.
const WAIT_TIMEOUT_MS = 5000;
jest.setTimeout(4 * WAIT_TIMEOUT_MS);

async function waitForCursor(value, timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (readSyncKey('sync_cursor') === String(value)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`sync_cursor never reached ${value} (last: ${readSyncKey('sync_cursor')})`);
}

async function waitForSyncDone(appToUse, timeoutMs = WAIT_TIMEOUT_MS) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await request(appToUse).get('/api/guides/sync-status');
    if (res.body.status !== 'syncing') return res.body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('sync did not finish in time');
}

// Five pages in index (sorted) order — the shape wiki.fetchGuideIndex returns.
const KEYS = [
  'Money making guide/Agility',
  'Money making guide/Blessing extra fine sand',
  'Money making guide/Buying feathers',
  'Money making guide/Cleaning guam leaves',
  'Money making guide/Disassembling air orbs'
];
const fiveIndex = KEYS.map((key) => ({ key, url: `https://runescape.wiki/w/${key}` }));

function pageFor(key) {
  return {
    name: key.slice(key.indexOf('/') + 1),
    category: null,
    members: null,
    profitPerHourStated: null,
    requirements: [],
    description: null,
    wikiUrl: `https://runescape.wiki/w/${key}`,
    rawWikitext: 'x'
  };
}

// Interrupt a pass `done` pages in — the first `done` fetches resolve, the
// rest never settle, so the persisted cursor stops exactly at `done` — then
// restart into a fresh module registry sharing the same database. Each call
// uses a throwaway registry for the interrupted pass: a pass with hung
// fetches pins that registry's in-process sync guard forever.
async function interruptedPassAt(done) {
  jest.resetModules();
  const dying = require('../src/index');
  mockFetchGuideIndex.mockResolvedValue(fiveIndex);
  mockFetchGuidePage.mockImplementation((key) => {
    const position = KEYS.indexOf(key);
    return position < done
      ? Promise.resolve(pageFor(key))
      : new Promise(() => {});
  });
  const start = await request(dying).post('/api/guides/sync');
  expect(start.status).toBe(202);
  await waitForCursor(done);
  mockFetchGuidePage.mockClear();
  jest.resetModules();
  return require('../src/index');
}

// Issue #228: the resume cursor is a bare position into a re-sorted live
// index. A page added or removed between passes shifts every position at and
// after the cursor, so an unvalidated resume syncs the wrong suffix — pages
// are silently skipped while the sync reports 'done'. The stored position may
// only be trusted when the refetched index still agrees with it.
describe('resuming an interrupted guides sync (issue #228)', () => {
  it('an unchanged index still resumes at the suffix, not from scratch', async () => {
    const restarted = await interruptedPassAt(3);
    mockFetchGuideIndex.mockResolvedValue(fiveIndex);
    mockFetchGuidePage.mockImplementation((key) => Promise.resolve(pageFor(key)));

    const resumed = await request(restarted).post('/api/guides/sync');
    expect(resumed.status).toBe(202);
    const done = await waitForSyncDone(restarted);
    expect(done.status).toBe('done');
    expect(done.synced).toBe(5);
    // Finished pages stay finished; only the suffix runs again.
    for (let i = 0; i < 3; i++) {
      expect(mockFetchGuidePage).not.toHaveBeenCalledWith(KEYS[i]);
    }
    expect(mockFetchGuidePage).toHaveBeenCalledWith(KEYS[3]);
    expect(mockFetchGuidePage).toHaveBeenCalledWith(KEYS[4]);
    expect(readSyncKey('sync_cursor')).toBe('0');
  });

  it('a page added before the cursor is not skipped by the resumed pass', async () => {
    const restarted = await interruptedPassAt(3);
    // The wiki changed while the pass was down: a new guide sorts before the
    // stored cursor position, shifting every later entry up one.
    const addedKey = 'Money making guide/Bending bars';
    const changedIndex = [addedKey, ...KEYS]
      .sort()
      .map((key) => ({ key, url: `https://runescape.wiki/w/${key}` }));
    mockFetchGuideIndex.mockResolvedValue(changedIndex);
    mockFetchGuidePage.mockImplementation((key) => Promise.resolve(pageFor(key)));

    const resumed = await request(restarted).post('/api/guides/sync');
    expect(resumed.status).toBe(202);
    const done = await waitForSyncDone(restarted);
    expect(done.status).toBe('done');
    // The new page sits before the stored cursor, so a bare-position resume
    // never reaches it — it must have been fetched and stored anyway.
    expect(mockFetchGuidePage).toHaveBeenCalledWith(addedKey);
    const row = dbGetOne('SELECT id FROM guides WHERE wiki_key = ?', [addedKey]);
    expect(row).toBeTruthy();
  });

  it('a page removed before the cursor is not skipped by the resumed pass', async () => {
    const restarted = await interruptedPassAt(3);
    // 'Blessing extra fine sand' (old position 1) is gone; every later entry
    // shifts down one, so the stored cursor now overshoots unprocessed pages.
    const removedKey = KEYS[1];
    const changedIndex = fiveIndex.filter((entry) => entry.key !== removedKey);
    mockFetchGuideIndex.mockResolvedValue(changedIndex);
    mockFetchGuidePage.mockImplementation((key) => Promise.resolve(pageFor(key)));

    const resumed = await request(restarted).post('/api/guides/sync');
    expect(resumed.status).toBe(202);
    const done = await waitForSyncDone(restarted);
    expect(done.status).toBe('done');
    // 'Cleaning guam leaves' never completed pass one (its fetch hung) and a
    // bare-position resume now jumps past it — it must have been fetched.
    expect(mockFetchGuidePage).toHaveBeenCalledWith('Money making guide/Cleaning guam leaves');
    const row = dbGetOne('SELECT id FROM guides WHERE wiki_key = ?', [
      'Money making guide/Cleaning guam leaves'
    ]);
    expect(row).toBeTruthy();
  });

  it('a stored cursor without a resume anchor starts a fresh full pass', async () => {
    const restarted = await interruptedPassAt(3);
    // A cursor written by code that stored no anchor beside it (e.g. the
    // previous release) cannot be validated against the fresh index: it must
    // not be trusted.
    dbRun('DELETE FROM guides_sync WHERE key = ?', ['sync_cursor_anchor']);
    mockFetchGuideIndex.mockResolvedValue(fiveIndex);
    mockFetchGuidePage.mockImplementation((key) => Promise.resolve(pageFor(key)));

    const resumed = await request(restarted).post('/api/guides/sync');
    expect(resumed.status).toBe(202);
    const done = await waitForSyncDone(restarted);
    expect(done.status).toBe('done');
    // Without an anchor the position is unverifiable, so every page of the
    // index is fetched again.
    for (const key of KEYS) {
      expect(mockFetchGuidePage).toHaveBeenCalledWith(key);
    }
    expect(readSyncKey('sync_cursor')).toBe('0');
  });
});
