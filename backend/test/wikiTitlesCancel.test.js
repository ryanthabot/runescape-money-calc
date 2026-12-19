const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

// The debounce is asserted with real timers (sleeps past the 1000 ms window);
// give slow CI runners headroom over Jest's 5 s default.
jest.setTimeout(15000);

// Upstream mocks — no live network in tests.
jest.mock('../src/services/weirdgloop', () => {
  const base = require('./weirdgloopMock');
  return {
    ...base,
    getItemMapping: jest.fn().mockResolvedValue([...base.FIXTURE_ITEMS])
  };
});
const mockResolveTitles = jest.fn();
jest.mock('../src/services/wiki', () => ({
  resolveTitles: mockResolveTitles,
  pageUrl: (title) =>
    'https://runescape.wiki/w/' +
    String(title || '')
      .split('/')
      .map((p) => encodeURIComponent(p))
      .join('/')
      .replace(/%3A/g, ':')
}));

const { run } = require('../src/models/database');
const wikiTitles = require('../src/services/wikiTitles');

// The debounced pending-titles pass scheduled by schedulePendingTitlesResolution
// is fire-and-forget: callers never await it, so a test suite that triggers a
// write (a custom-method save, a harvest, a guides sync) leaves the 1000 ms
// timer pending at file end. Before cancelPendingTitlesResolution existed there
// was no way to stop it, and the pass fired after Jest tore the environment
// down ("after the Jest environment has been torn down" noise — and in suites
// without a wiki stub, an attempt at a live upstream call). These tests pin the
// cancel: it stops a scheduled pass, stays safe when idle, keeps the scheduler
// usable, and stops a rerun queued behind a pass already in flight.

// Poll until the wiki client was asked for titles (the pass runs on real
// timers, a beat after the schedule call).
async function waitFor(fn, timeoutMs = 4000, message = 'condition not met in time') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
}

// Sleep past the 1000 ms debounce to prove a pass did (or did not) fire.
const PAST_DEBOUNCE_MS = 1300;

function insertMethodWithRequirement(label) {
  run("INSERT INTO methods (name, requirements, source) VALUES (?, ?, 'custom')", [
    `Cancel test ${label}`,
    JSON.stringify([{ type: 'skill', label }])
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockResolveTitles.mockImplementation(async (titles) =>
    new Map(titles.map((t) => [t, { title: t, page_id: 123, missing: false }]))
  );
  run('DELETE FROM wiki_titles');
  run('DELETE FROM methods');
});

describe('cancelPendingTitlesResolution', () => {
  test('clears a scheduled pass so it never fires', async () => {
    insertMethodWithRequirement('Divination 11');

    wikiTitles.schedulePendingTitlesResolution();
    wikiTitles.cancelPendingTitlesResolution();

    await new Promise((resolve) => setTimeout(resolve, PAST_DEBOUNCE_MS));
    expect(mockResolveTitles).not.toHaveBeenCalled();
    expect(wikiTitles.getCached('Divination')).toBeFalsy();
  });

  test('scheduling still works after a cancel', async () => {
    insertMethodWithRequirement('Herblore 22');

    wikiTitles.schedulePendingTitlesResolution();
    wikiTitles.cancelPendingTitlesResolution();
    await new Promise((resolve) => setTimeout(resolve, PAST_DEBOUNCE_MS));
    expect(mockResolveTitles).not.toHaveBeenCalled();

    wikiTitles.schedulePendingTitlesResolution();
    await waitFor(() => wikiTitles.getCached('Herblore'));
    expect(mockResolveTitles).toHaveBeenCalledTimes(1);
  });

  test('drops a rerun queued behind a pass already in flight', async () => {
    insertMethodWithRequirement('Agility 33');

    // Gate the pass mid-flight so we can queue a rerun behind it: the second
    // trigger's debounce timer fires while the first pass is still running.
    let releasePass = null;
    mockResolveTitles.mockImplementation(async (titles) => {
      await new Promise((resolve) => {
        releasePass = resolve;
      });
      return new Map(titles.map((t) => [t, { title: t, page_id: 123, missing: false }]));
    });

    wikiTitles.schedulePendingTitlesResolution();
    await waitFor(() => releasePass !== null);

    wikiTitles.schedulePendingTitlesResolution();
    await new Promise((resolve) => setTimeout(resolve, 1100)); // the rerun queues now

    wikiTitles.cancelPendingTitlesResolution();
    releasePass(); // the in-flight pass finishes and caches its titles

    await new Promise((resolve) => setTimeout(resolve, PAST_DEBOUNCE_MS));
    // The in-flight pass completed exactly once; the queued rerun never ran.
    expect(mockResolveTitles).toHaveBeenCalledTimes(1);
    expect(wikiTitles.getCached('Agility')).toBeTruthy();
  });

  test('is a safe no-op when nothing is pending', () => {
    expect(() => wikiTitles.cancelPendingTitlesResolution()).not.toThrow();
    expect(() => wikiTitles.cancelPendingTitlesResolution()).not.toThrow();
  });
});
