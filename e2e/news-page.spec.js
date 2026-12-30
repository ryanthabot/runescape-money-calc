const path = require('path');
const { test, expect } = require('./fixtures');
const { scan, setPreference, settle } = require('./axe');
const { dataDir } = require('./data-dir');
const { resolvePorts } = require('./ports');
const { deleteSeededTrades } = require('./tradesCleanup');
test.use({ reducedMotion: 'reduce' });

// The News & updates page end to end (issue #1470, Goal 9's done-when made
// visible): one test per tab, each over the real backend with upstream
// mocked. The Warnings tab replays the warnings scenario's seeds (a held
// godsword the joined Update page names, a held whip it does not); the
// Updates tab seeds an announcement whose whole measured window sits in the
// app's own archive; the Seasonal tab seeds archive rows around the shipped
// calendar's past Double XP and Christmas windows, one broken pattern and one
// holding, so the labels come from measured history rather than the fixture.
//
// Every seeded row is cleaned up in the test's own finally, and the cleanup
// is asserted: a failed cleanup fails the run instead of leaking into the
// later specs (e2e/tradesCleanup.js's rule, #945).

// The backend this run started. The config pins the probed ports into the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

// axe over the whole document (the page and the shell around it): the
// serious and critical violations, as the shared scan's nodes shape.
const scanDocument = (page) => scan(page, null, { assert: false, shape: 'nodes' });

// The spec writes rows: refuse to touch anything that is not this run's
// scratch directory (the config pins it in E2E_DATA_DIR), then point the
// app's own database layer at it — the same guard and pattern
// alerts.spec.js seeds its rows through.
if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
  throw new Error(`Refusing to seed rows: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`);
}
process.env.RS_CALC_DATA_DIR = dataDir;
const { run } = require('../backend/src/models/database');

const DAY_MS = 24 * 60 * 60 * 1000;
const WHIP = 4151;
const at = (ms) => new Date(ms).toISOString();

// The warnings scenario's held items: the joined Update page's text names the
// godsword, never the whip (e2e/newsWarningsScenario.js's seeds).
const TRADED_AT = new Date(Date.now() - 5 * DAY_MS).toISOString();
const MENTIONED = {
  item_name: 'Saradomin godsword',
  api_item_id: 11698,
  direction: 'buy',
  quantity: 1,
  price_each: 1000000,
  traded_at: TRADED_AT
};
const UNMENTIONED = {
  item_name: 'Abyssal whip',
  api_item_id: WHIP,
  direction: 'buy',
  quantity: 1,
  price_each: 1600000,
  traded_at: TRADED_AT
};

const FROST_LINK = 'https://secure.runescape.com/m=news/winter-update-frost-foundry';
const FROST_UPDATE_PAGE = 'https://runescape.wiki/w/Update:Winter%20Update:%20The%20Frost%20Foundry';

// The spec's own rows, remembered so the finally blocks delete exactly them.
const archiveStamps = [];

function seedArchiveRow(itemId, capturedAt, buy) {
  archiveStamps.push(capturedAt);
  run(
    "INSERT OR REPLACE INTO live_price_archive (item_id, captured_at, kind, buy, buy_time, sell, sell_time) VALUES (?, ?, 'latest', ?, NULL, NULL, NULL)",
    [itemId, capturedAt, buy]
  );
}

// Deletes every row this spec seeded; one failed delete throws with the
// detail, so a leak fails the run instead of hiding behind a green test.
function cleanupSeededRows({ newsGuids = [], seasonalKey = null } = {}) {
  const failures = [];
  if (archiveStamps.length > 0) {
    // One stamp can serve two windows (a Double XP post-window end lands on a
    // Christmas start), so the stamps dedupe before the delete is counted.
    const stamps = [...new Set(archiveStamps)];
    const info = run(
      `DELETE FROM live_price_archive WHERE item_id = ${WHIP} AND captured_at IN (${stamps
        .map(() => '?')
        .join(',')})`,
      stamps
    );
    if (info.changes !== stamps.length) {
      failures.push(`archive cleanup deleted ${info.changes} of ${stamps.length} rows`);
    }
    archiveStamps.length = 0;
  }
  for (const guid of newsGuids) {
    const info = run('DELETE FROM news_items WHERE guid = ?', [guid]);
    if (info.changes !== 1) failures.push(`news row ${guid} was not deleted`);
  }
  if (seasonalKey) {
    const info = run('DELETE FROM seasonal_occurrences WHERE event_type_id = ? AND start = ?', [
      seasonalKey.type,
      seasonalKey.start
    ]);
    if (info.changes !== 1) failures.push('seasonal occurrence was not deleted');
  }
  return failures.length > 0 ? failures.join('; ') : null;
}

// The seasonal test's own cleanup: the synthetic windows' archive rows and
// every seeded occurrence row, counted against what the test planted.
function cleanupSeasonalSeeds(expectedWindows) {
  const failures = [];
  const stamps = [...new Set(archiveStamps)];
  if (stamps.length > 0) {
    const info = run(
      `DELETE FROM live_price_archive WHERE item_id = ${WHIP} AND captured_at IN (${stamps
        .map(() => '?')
        .join(',')})`,
      stamps
    );
    if (info.changes !== stamps.length) {
      failures.push(`archive cleanup deleted ${info.changes} of ${stamps.length} rows`);
    }
    archiveStamps.length = 0;
  }
  const info = run("DELETE FROM seasonal_occurrences WHERE notes = 'Seeded by the News page spec'");
  if (info.changes !== expectedWindows) {
    failures.push(`seasonal cleanup deleted ${info.changes} of ${expectedWindows} windows`);
  }
  return failures.length > 0 ? failures.join('; ') : null;
}

// Waits until the startup harvests have settled and one join has run over the
// stored announcements, the way news-warnings.spec.js does (#929's poll).
async function waitForJoinedAnnouncements(request) {
  await expect
    .poll(async () => (await (await request.get(`${API}/api/news/harvest-status`)).json()).status, {
      timeout: 30_000
    })
    .toMatch(/^(done|error)$/);
  await expect
    .poll(
      async () => {
        const status = await (await request.get(`${API}/api/news/updates/harvest-status`)).json();
        return { harvest: status.status, join: status.join.status };
      },
      { timeout: 30_000 }
    )
    .toEqual({
      harvest: expect.stringMatching(/^(done|error)$/),
      join: expect.stringMatching(/^(done|error)$/)
    });
  const before = (await (await request.get(`${API}/api/news/updates/harvest-status`)).json()).join
    .last_run;
  const started = await request.post(`${API}/api/news/updates/harvest`);
  expect(started.status()).toBe(202);
  await expect
    .poll(
      async () => {
        const { join } = await (await request.get(`${API}/api/news/updates/harvest-status`)).json();
        return join.status === 'done' && join.last_run !== before;
      },
      { timeout: 30_000 }
    )
    .toBe(true);
}

// The row a data table shows for one item, in either arrangement: the spec
// never pins the layout, so both shapes answer the same filter.
const rowFor = (page, text) =>
  page.locator('.data-table-table tbody tr, .data-table-card').filter({ hasText: text });

test('the Warnings tab warns about a held item an update names', async ({ page, request }) => {
  test.setTimeout(180_000);
  const seededIds = [];
  try {
    for (const trade of [MENTIONED, UNMENTIONED]) {
      const created = await request.post(`${API}/api/trades`, { data: trade });
      expect(created.status()).toBe(201);
      seededIds.push((await created.json()).trade.id);
    }

    await waitForJoinedAnnouncements(request);

    await page.goto('/news');
    await expect(page.getByRole('tab', { name: 'Warnings' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    const row = rowFor(page, 'Saradomin godsword');
    await expect(row).toBeVisible();
    // The held item's name opens the item page; the kinds and the assertion
    // label are badges beside it.
    // The kinds and the assertion label are badges (the card arrangement's
    // own labels read the same words, so the badges are matched by class).
    await expect(row.locator('.rs-badge').filter({ hasText: /^Held$/ })).toBeVisible();
    await expect(row.locator('.rs-badge').filter({ hasText: /^Match$/ })).toBeVisible();
    // The announcement links to Jagex's post, the wiki page to the Update
    // page, and both ages are said.
    const announcement = row.locator('a.news-wrap').filter({ hasText: 'Winter Update: The Frost Foundry' });
    await expect(announcement).toHaveAttribute('href', FROST_LINK);
    await expect(announcement).toHaveAttribute('target', '_blank');
    const wiki = row.locator('a.wiki-link');
    await expect(wiki).toHaveAttribute('href', FROST_UPDATE_PAGE);
    await expect(wiki).toHaveAttribute('target', '_blank');
    await expect(row.getByText(/days ago/).first()).toBeVisible();
    // The held item the page never mentions produced no warning.
    await expect(rowFor(page, 'Abyssal whip')).toHaveCount(0);

    await settle(page);
    expect(await scanDocument(page)).toEqual([]);
  } finally {
    await deleteSeededTrades({ request, ids: seededIds, baseUrl: API, label: 'news-page warnings' });
  }
});

test('the Feed tab lists the Jagex announcements with their links', async ({ page }) => {
  await page.goto('/news');
  await page.getByRole('tab', { name: 'Feed' }).click();

  const frost = page.getByRole('link', { name: 'Winter Update: The Frost Foundry' });
  await expect(frost).toBeVisible();
  expect(await frost.getAttribute('href')).toBe(FROST_LINK);
  await expect(page.getByRole('link', { name: 'Double XP Weekend Returns' })).toBeVisible();
  await expect(page.getByText('Game Updates')).toBeVisible();
  // The tab's chip ages the feed by the last successful harvest.
  await expect(page.locator('.rs-data-status--labelled').filter({ hasText: 'Feed' })).toBeVisible();

  await settle(page);
  expect(await scanDocument(page)).toEqual([]);
});

test('the Updates tab ranks how a past announcement moved prices', async ({ page }) => {
  test.setTimeout(120_000);
  // An announcement 100 days back: inside no live window, fully measured. Its
  // post-window move is the whip's +20% (1000 to 1200), the run-up +1%.
  const pubMs = Date.now() - 100 * DAY_MS;
  const GUID = 'e2e-news-page-impact';
  run(
    'INSERT OR REPLACE INTO news_items (guid, title, description, category, link, pub_date) VALUES (?, ?, ?, ?, ?, ?)',
    [GUID, 'Grand Party Weekend', 'A celebration across Gielinor.', 'Game Updates', 'https://secure.runescape.com/m=news/grand-party-weekend', at(pubMs)]
  );
  seedArchiveRow(WHIP, at(pubMs - 8 * DAY_MS), 980);
  seedArchiveRow(WHIP, at(pubMs - 7 * DAY_MS), 990);
  seedArchiveRow(WHIP, at(pubMs), 1000);
  seedArchiveRow(WHIP, at(pubMs + 7 * DAY_MS), 1200);

  try {
    await page.goto('/news');
    await page.getByRole('tab', { name: 'Updates' }).click();

    // The newest announcement is picked for the player; its post window has
    // not elapsed, and the page says so instead of an empty table.
    await expect(page.getByText('Too soon')).toBeVisible();

    // Picking the seeded announcement measures it over the app's own archive.
    await page.getByRole('combobox').selectOption({ label: 'Grand Party Weekend' });
    const movers = page.locator('.rs-ranked');
    await expect(movers).toBeVisible();
    const whipRow = movers.locator('.rs-ranked-item').filter({ hasText: 'Abyssal whip' });
    await expect(whipRow).toHaveCount(1);
    await expect(whipRow).toContainText('+20.0%');
    await expect(whipRow).toContainText('+1.0%');
    await expect(page.getByText(/items moving 5% or more after publication/)).toBeVisible();

    await settle(page);
    expect(await scanDocument(page)).toEqual([]);
  } finally {
    cleanupSeededRows({ newsGuids: [GUID] });
  }
});

test('the Seasonal tab labels a broken pattern and never recommends it', async ({ page }) => {
  test.setTimeout(120_000);
  // The windows are seeded, not the shipped calendar's fixed past years: the
  // archive prunes rows older than its 400-day retention on every capture, so
  // a 2023 window's rows would vanish under the test, and a yearly event can
  // never keep three observed windows inside any fixed retention. Seven
  // synthetic windows relative to today go through the same stored-occurrences
  // merge the harvest writes (schema 025): four Double XP windows whose prices
  // fall through the event (0 of 4 held — broken) and three Christmas windows
  // whose prices rise (3 of 3 — holding), every one of them observed because
  // the archive rows span each window's whole measured range. A far-future
  // Christmas window keeps the calendar's upcoming case deterministic too.
  const day = 86400000;
  const now = Date.now();
  const dayString = (ms) => new Date(ms).toISOString().slice(0, 10);
  const synthetic = [];
  const seedWindow = (typeId, startMs, endMs, buyAtStart, buyAtEnd) => {
    const start = dayString(startMs);
    const end = dayString(endMs);
    synthetic.push({ typeId, start, end });
    run(
      "INSERT OR REPLACE INTO seasonal_occurrences (event_type_id, start, end, announcement, notes, wiki_url, harvested_at) VALUES (?, ?, ?, NULL, 'Seeded by the News page spec', ?, ?)",
      [typeId, start, end, typeId === 'christmas-event' ? 'https://runescape.wiki/w/Christmas_event' : 'https://runescape.wiki/w/Double_XP', at(now)]
    );
    // The four boundary prices the track record reads: 7 days before the
    // window, at its start, at its end and 7 days after it.
    seedArchiveRow(WHIP, at(startMs - 7 * day), 1000);
    seedArchiveRow(WHIP, at(startMs), buyAtStart);
    seedArchiveRow(WHIP, at(endMs), buyAtEnd);
    seedArchiveRow(WHIP, at(endMs + 7 * day + day), buyAtEnd);
  };
  for (let k = 0; k < 4; k += 1) {
    const start = now - (40 + k * 90) * day;
    seedWindow('double-xp', start, start + 10 * day, 1000, 900);
  }
  for (let k = 0; k < 3; k += 1) {
    const start = now - (35 + k * 90) * day;
    seedWindow('christmas-event', start, start + 20 * day, 1000, 1200);
  }
  run(
    "INSERT OR REPLACE INTO seasonal_occurrences (event_type_id, start, end, announcement, notes, wiki_url, harvested_at) VALUES ('christmas-event', '2099-01-01', '2099-01-05', NULL, 'Seeded by the News page spec', 'https://runescape.wiki/w/Christmas_event', ?)",
    [at(now)]
  );
  let cleanupFailures = null;

  try {
    await page.goto('/news');
    await page.getByRole('tab', { name: 'Seasonal' }).click();

    // The calendar shows the seeded upcoming window, linked to its wiki page.
    const upcoming = rowFor(page, 'Jan 1, 2099');
    await expect(upcoming).toBeVisible();
    await expect(upcoming.getByText('Upcoming')).toBeVisible();
    await expect(
      upcoming.getByRole('link', { name: 'Christmas event on the RuneScape Wiki' })
    ).toHaveAttribute('href', 'https://runescape.wiki/w/Christmas_event');

    // Pick the whip and read its track record over the seeded history.
    const field = page.getByLabel('Pick an item');
    await field.fill('whip');
    await field.press('Enter');
    await page.getByRole('button', { name: 'Pick this item' }).click();

    // The Double XP type is Broken and never recommended; the Christmas type
    // holds 3 of 3 of its windows and is recommended. The exact hold rate of
    // the broken type drifts with whether the shipped calendar's newest real
    // Double XP window also falls inside the seeded span (its label does not:
    // a type holding under 0.6 of its windows is broken whatever the count).
    const broken = rowFor(page, 'Broken');
    await expect(broken).toBeVisible();
    await expect(broken).toContainText('Double XP');
    await expect(broken).toContainText('Not recommended');
    const holding = rowFor(page, 'Holding');
    await expect(holding).toBeVisible();
    await expect(holding).toContainText('Christmas event');
    await expect(holding).toContainText('Recommended');
    await expect(holding).toContainText('3 of 3 observed');
    await expect(holding).toContainText('100%');
    await expect(holding).toContainText('+20.0%');

    await settle(page);
    expect(await scanDocument(page)).toEqual([]);
  } finally {
    cleanupFailures = cleanupSeasonalSeeds(synthetic.length + 1);
  }
  if (cleanupFailures !== null) {
    throw new Error(`news-page cleanup: ${cleanupFailures}`);
  }
});

test('the News page is axe-clean in the dark theme too', async ({ page }) => {
  test.setTimeout(120_000);
  // The theme is a preference set before the page's scripts run, so the first
  // paint already carries it (e2e/axe.js setPreference).
  setPreference(page, 'runescape-calc-theme', 'dark');
  await page.goto('/news');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('tab', { name: 'Warnings' })).toHaveAttribute('aria-selected', 'true');

  for (const tab of ['Warnings', 'Feed', 'Updates', 'Seasonal']) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('status')).toHaveCount(0);
    await settle(page);
    expect(await scanDocument(page), `the ${tab} tab in the dark theme`).toEqual([]);
  }
});
