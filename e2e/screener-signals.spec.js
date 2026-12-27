const path = require('path');
const { test, expect } = require('./fixtures');
const { request: apiRequest } = require('@playwright/test');
const { dataDir } = require('./data-dir');
const { resolvePorts } = require('./ports');

test.use({ reducedMotion: 'reduce' });

// The Screener's market layers (docs/design/direction.md, section 6.18), on
// the real backend: the summary's movers and anomalies as panels of rows
// that open the item page, every row's signals as badges, and the Signal
// chips asking the route for them. The figures are not mocked here — the
// routes compute them from stored history this file seeds and from the
// suite's recorded upstream fixtures.

// The backend this run started. The config pins the probed ports into the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

// Every item of the e2e catalogue (e2e/fixtures/rs-mapping.json) is one
// Screener row.
const CATALOGUE_SIZE = 11;

// A signal needs stored history, which a fresh database lacks (only today's
// snapshot is there). Seed a few days through the app's own database layer,
// shaped exactly as the poller stores them, as e2e/keyboard-rows-axe.spec.js
// seeds its rows. The config pins this run's throwaway directory in
// E2E_DATA_DIR: refuse to seed anywhere that is not that scratch directory,
// then point the app's database layer at it.
if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
  throw new Error(`Refusing to seed price history: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`);
}
process.env.RS_CALC_DATA_DIR = dataDir;
const { run } = require('../backend/src/models/database');

const dayAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

// The five days before today's snapshot, per item: [price, volume]. Today's
// row is the backend's own first snapshot (the catalogue's price and
// volume), so with these days each signal the recorded catalogue can produce
// appears, computed by the route:
//   53 Headless shaft    60 against 100      -> dump, a guide-price mover
//   40 Iron arrowheads   8 against 6         -> surge and overpriced, a mover
//   884 Iron arrow       volume 2.5x         -> accumulation
//   314, 52, 562, 554    barely traded       -> thin
//   11698 Saradomin godsword has no guide price in the catalogue: thin, and a
//   mover over its stored window. The whip (4151) is left to the backfill:
//   its recorded 90-day series is the suite's own.
const EARLIER_DAYS = {
  53: [100, 12000000],
  40: [6, 600000],
  884: [44, 50000],
  314: [2, 20],
  52: [25, 30],
  562: [214, 40],
  554: [4, 60]
};
const SEEDED_IDS = [53, 40, 884, 314, 52, 562, 554, 11698];

const INSERT = 'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)';

function seedHistory() {
  for (const [id, [price, volume]] of Object.entries(EARLIER_DAYS)) {
    for (let n = 1; n <= 5; n += 1) {
      run(INSERT, [Number(id), dayAgo(n), price, volume]);
    }
  }
  // Never snapshotted today (no guide price, no volume): five days ending
  // yesterday, the last 15% lower.
  [100000, 100000, 100000, 100000, 85000].forEach((price, index) => {
    run(INSERT, [11698, dayAgo(5 - index), price, 5]);
  });
}

// One shared database: leave it as the specs after this file found it.
// Today's snapshot rows are the backend's own and stay.
function unseedHistory() {
  const today = new Date().toISOString().slice(0, 10);
  run(
    `DELETE FROM price_history WHERE item_id IN (${SEEDED_IDS.map(() => '?').join(', ')}) AND day < ?`,
    [...SEEDED_IDS, today]
  );
}

// The backend's first snapshot writes today's row for every priced item; the
// seeded days are what its figures move against, so seed only once it is
// stored. The summary then serves the whip as a mover and as an anomaly only
// once its recorded series is stored too: the history route pulls it when
// the item has fewer than five stored days (as the bootstrap backfill does),
// so one read of it makes that true whatever the backfill has reached.
async function waitForSnapshotAndWhipHistory() {
  const context = await apiRequest.newContext();
  try {
    const summary = async () => (await context.get(`${API}/api/market/summary`)).json();
    await expect.poll(async () => Boolean((await summary()).refresh), { timeout: 60_000 }).toBe(true);
    seedHistory();
    await context.get(`${API}/api/market/history/4151`);
    await expect
      .poll(
        async () => {
          const body = await summary();
          return (
            body.movers_guide.some((mover) => mover.id === 4151) &&
            body.volume_anomalies.some((anomaly) => anomaly.id === 4151)
          );
        },
        { timeout: 30_000 }
      )
      .toBe(true);
  } finally {
    await context.dispose();
  }
}

// If the setup fails after the rows are in, they must not outlive this file.
test.beforeAll(async () => {
  try {
    await waitForSnapshotAndWhipHistory();
  } catch (error) {
    unseedHistory();
    throw error;
  }
});

test.afterAll(() => {
  unseedHistory();
});

async function setPreference(page, key, value) {
  await page.addInitScript(
    ([preferenceKey, preferenceValue]) => window.localStorage.setItem(preferenceKey, preferenceValue),
    [key, value]
  );
}

async function scan(page, selector) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async (rootSelector) => {
    const results = await window.axe.run(document.querySelector(rootSelector));
    return results.violations
      .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        targets: violation.nodes.map((node) => node.target)
      }));
  }, selector);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

test("the summary's movers and anomalies are panels of rows that open the item page", async ({ page }) => {
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/screener');
  await expect(page.locator('.data-table-table tbody tr')).toHaveCount(CATALOGUE_SIZE);

  // Three panels after the pulse row, on the shared Panel.
  const band = page.locator('.market-movers');
  await expect(band.locator('.panel')).toHaveCount(3);
  for (const title of ['Guide price movers', 'Live trade movers', 'Volume anomalies']) {
    await expect(band.getByRole('heading', { level: 3, name: title })).toBeVisible();
  }

  // A guide-price mover: the move as a Change, the two prices it was taken
  // from through Money, and the row is a link to the item's own page.
  const guide = page.locator('.market-movers-guide');
  await expect(guide.locator('.rs-ranked-row')).toHaveCount(5);
  const shaft = guide.getByRole('link', { name: /^Headless shaft -40\.0% 100 to 60 gp$/ });
  await expect(shaft).toHaveAttribute('href', '/search?item=53');
  await expect(shaft.locator('.rs-change')).toHaveText('-40.0%');
  await expect(shaft.locator('.rs-ranked-support .rs-money')).toHaveText(['100', '60 gp']);
  await expect(shaft).toHaveAttribute(
    'title',
    /^Headless shaft: 100 gp on .+ to 60 gp on .+ — -40\.0% over 6 stored days\. Guide price \(daily, stored\)\.$/
  );
  await expect(guide.locator('.rs-ranked-row', { hasText: 'Saradomin godsword' }).locator('.rs-change')).toHaveText(
    '-15.0%'
  );
  // The stored list is aged by the chip in its head.
  await expect(guide.locator('.panel-head .rs-data-status')).toHaveAttribute('data-state', 'live');

  // A volume anomaly: the hour's trades against the usual hour, as a link
  // to the item's page.
  const spike = page.locator('.market-movers-anomalies').getByRole('link', {
    name: /^Abyssal whip [\d.]+× 47 vs [\d.]+ an hour$/
  });
  await expect(spike).toHaveAttribute('href', '/search?item=4151');
  await expect(spike.locator('.rs-ranked-leading')).toHaveText(/^[\d.]+×$/);
  await expect(spike.locator('.rs-ranked-support')).toHaveText(/^47 vs [\d.]+ an hour$/);

  // The recorded feed holds no catalogue item with both 5-minute sides, so
  // the live list teaches what it is waiting for.
  await expect(page.locator('.market-movers-live').getByText('No live movers yet')).toBeVisible();

  await scan(page, '.screener-page');

  // The row opens the item page (the address names it), never the wiki.
  await shaft.click();
  await expect(page).toHaveURL(/\/search\?item=53$/);
  await expect(page.locator('.item-detail').getByRole('heading', { name: 'Headless shaft' })).toBeVisible();
});

test('every row carries its signals as badges, and the Signal chips ask the route for them', async ({ page }) => {
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  const requests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/market/screener') requests.push(new URL(request.url()));
  });
  const lastSignal = () => (requests.length ? requests[requests.length - 1].searchParams.get('signal') : undefined);

  await page.goto('/screener');
  const rows = page.locator('.data-table-table tbody tr');
  await expect(rows).toHaveCount(CATALOGUE_SIZE);
  // The Signals column closes a row's columns.
  const signalsOf = (name) =>
    rows.filter({ has: page.locator('.item-name', { hasText: new RegExp(`^${name}$`) }) }).locator('td:nth-last-of-type(2)');

  // Computed by the route from the seeded history and the catalogue.
  await expect(signalsOf('Headless shaft').locator('.rs-badge')).toHaveText(['Dump']);
  await expect(signalsOf('Iron arrowheads').locator('.rs-badge')).toHaveText(['Surge', 'Overpriced']);
  await expect(signalsOf('Iron arrow').locator('.rs-badge')).toHaveText(['Accumulation']);
  await expect(signalsOf('Shaft').locator('.rs-badge')).toHaveText(['Thin']);
  await expect(signalsOf('Headless shaft').locator('.rs-signals li')).toHaveAttribute(
    'title',
    /^Dump — -35\.7% against the 7-day average, flagged from 10%\. Stored daily history, as of \d{1,2} \w{3}\.$/
  );

  // The chips are the labels the route names, in its order.
  const group = page.getByRole('group', { name: 'Signals (any chosen)' });
  await expect(group.getByRole('button')).toHaveText([
    'Surge',
    'Dump',
    'Accumulation',
    'Wide spread',
    'Thin',
    'Alch',
    'Overpriced'
  ]);

  // One chip: the rows that carry the signal, each saying why it is here.
  await group.getByRole('button', { name: 'Dump', exact: true }).click();
  await expect.poll(() => lastSignal()).toBe('dump');
  await expect(rows).toHaveCount(1);
  await expect(signalsOf('Headless shaft').locator('.rs-badge--gold')).toHaveText('Dump');
  await expect(page.locator('.data-table-summary')).toContainText('1 item matches the current filters');

  // Two chips: the comma-separated parameter, in the server's order however
  // they were pressed; every row carries at least one of the chosen signals.
  await group.getByRole('button', { name: 'Surge', exact: true }).click();
  await expect.poll(() => lastSignal()).toBe('surge,dump');
  await expect(rows).toHaveCount(3);
  await expect(signalsOf('Iron arrowheads').locator('.rs-signals li .rs-badge')).toHaveText(['Surge', 'Overpriced']);
  await expect(signalsOf('Iron arrowheads').locator('.rs-badge--gold')).toHaveText('Surge');
  await expect(signalsOf('Abyssal whip').locator('.rs-badge--gold')).toHaveText('Surge');
  await expect(page.locator('.rs-signals .rs-badge--gold')).toHaveCount(3);

  // Clearing it restores the unfiltered list, and the badges their neutral ink.
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect.poll(() => requests[requests.length - 1].searchParams.has('signal')).toBe(false);
  await expect(rows).toHaveCount(CATALOGUE_SIZE);
  await expect(page.locator('.rs-signals .rs-badge--gold')).toHaveCount(0);
  await expect(group.getByRole('button', { name: 'Surge', exact: true })).toHaveAttribute('aria-pressed', 'false');

  // A signal nothing carries teaches the way out: one Clear filters.
  await group.getByRole('button', { name: 'Alch', exact: true }).click();
  await expect.poll(() => lastSignal()).toBe('alch');
  await expect(page.getByRole('heading', { name: 'No items carry these signals' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows).toHaveCount(CATALOGUE_SIZE);
  await expect(page.getByRole('columnheader', { name: 'Signals', exact: true })).toBeVisible();

  await scan(page, '.screener-page');
});

test('the cards arrangement closes each card with its signals, and the chips are there too', async ({ page }) => {
  await page.goto('/screener');
  const cards = page.locator('.data-table-card');
  await expect(cards).toHaveCount(CATALOGUE_SIZE);
  const card = cards.filter({ has: page.locator('.item-name', { hasText: /^Iron arrowheads$/ }) });
  await expect(card.locator('.data-table-card-line', { hasText: 'Signals' }).locator('.rs-badge')).toHaveText([
    'Surge',
    'Overpriced'
  ]);
  const group = page.getByRole('group', { name: 'Signals (any chosen)' });
  await expect(group.getByRole('button', { name: 'Surge', exact: true })).toBeVisible();
  await group.getByRole('button', { name: 'Surge', exact: true }).click();
  await expect(cards).toHaveCount(2);
  await expect(page.locator('.data-table-card .rs-badge--gold')).toHaveText(['Surge', 'Surge']);
  await expect(page.locator('.market-movers .panel')).toHaveCount(3);
  await scan(page, '.screener-page');
});
