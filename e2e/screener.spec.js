const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { setPreference, scan } = require('./axe');

// Screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'screener');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Every transition collapses to 0.01ms under reduced motion, so the scans
// below read settled colours (see table-row-links.spec.js).
test.use({ reducedMotion: 'reduce' });

// The page's endpoints are answered here with the routes' own response shapes,
// so the figures below can be asserted exactly. The prices are made up.
const WHIP_URL = 'https://runescape.wiki/w/Abyssal_whip';
const SHAFT_URL = 'https://runescape.wiki/w/Shaft';

const ITEMS = [
  {
    id: 4151,
    name: 'Abyssal whip',
    icon: null,
    wiki_url: WHIP_URL,
    price: 1523456,
    volume: 1234,
    highalch: 72000,
    limit: 4,
    members: true,
    avg7d: 1400000.5,
    avg30d: null,
    deviation7dPct: 8.82,
    deviation30dPct: null,
    alchSpread: -1452274
  },
  {
    id: 52,
    name: 'Shaft',
    icon: null,
    wiki_url: SHAFT_URL,
    price: 25,
    volume: 13205757,
    highalch: 0,
    limit: null,
    members: false,
    avg7d: null,
    avg30d: null,
    deviation7dPct: null,
    deviation30dPct: null,
    alchSpread: null
  },
  // The backend writes an item with no price as 0: an unknown price.
  {
    id: 995,
    name: 'Coins',
    icon: null,
    wiki_url: null,
    price: 0,
    volume: 0,
    highalch: 0,
    limit: null,
    members: false,
    avg7d: null,
    avg30d: null,
    deviation7dPct: null,
    deviation30dPct: null,
    alchSpread: null
  }
];

const MINUTE = 60 * 1000;

// The 100 most traded (Goal 5), a slice of the route's own-data ranking:
// the trailing mean daily volume of the stored history, with the window.
const storedVolume = (value) => ({
  value,
  kind: 'stored daily volume (mean over window)',
  age: { at: '2026-12-19', age_seconds: 50000 }
});
const storedTotal = (value) => ({
  value,
  kind: 'stored daily volume (sum over window)',
  age: { at: '2026-12-19', age_seconds: 50000 }
});
const MOST_TRADED = [
  {
    id: 52,
    name: 'Shaft',
    icon: null,
    wiki_url: SHAFT_URL,
    trailing_volume: storedVolume(13205757.25),
    total_volume: storedTotal(1188518152),
    window: { days: 90, from_day: '2026-09-21', to_day: '2026-12-19' }
  },
  {
    id: 4151,
    name: 'Abyssal whip',
    icon: null,
    wiki_url: WHIP_URL,
    trailing_volume: storedVolume(1234567),
    total_volume: storedTotal(150000000),
    window: { days: 90, from_day: '2026-09-21', to_day: '2026-12-19' }
  }
];

// The last snapshot four minutes ago: the chip in each list's head ages the
// stored lists by it, so it is recent, as STATUS's figures are.
const SUMMARY = {
  most_active: [{ ...ITEMS[1], volume: 13205757 }],
  potential_deals: [{ ...ITEMS[0], deviation30dPct: -12.34, avg30d: 1739241 }],
  most_traded: MOST_TRADED,
  refresh: new Date(Date.now() - 4 * MINUTE).toISOString(),
  backfill: { state: null, done: 0, total: 0 }
};

const INDEXES = { source: 'RuneScape Wiki: Grand Exchange Market Watch', kind: 'wiki index (daily guide prices)' };

const STATUS = {
  last_snapshot: new Date(Date.now() - 4 * MINUTE).toISOString(),
  last_live_prices: new Date(Date.now() - 70 * MINUTE).toISOString(),
  last_guide_prices: new Date(Date.now() - 9 * MINUTE).toISOString(),
  last_refresh_failed: false
};

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

// Answers the four endpoints the page reads and returns the query of every
// screener request. `screener` may answer one request differently (or with
// `{ error }`) and hand the rest back with null. `chunk` pages the answer:
// the first request gets that many rows with the whole count, and a request
// at an offset gets the next ones — the two chunks a sentinel's follow-up
// fetch asks for. `append.failing` decides how such a request is answered:
// the next rows, or a 502 — so a test can fail the next chunk and let its
// Retry through.
async function answerScreener(page, { screener, delay, chunk = null, append = { failing: false } } = {}) {
  const requests = [];
  await page.route('**/api/market/screener**', async (route) => {
    const params = Object.fromEntries(new URL(route.request().url()).searchParams);
    requests.push(params);
    const offset = Number(params.offset || 0);
    if (chunk !== null && offset > 0 && append.failing) {
      return route.fulfill(json(502, { error: { message: 'Upstream unavailable' } }));
    }
    const body = (screener ? screener(requests.length) : null) ?? {
      items: chunk === null ? ITEMS : ITEMS.slice(offset, offset + chunk),
      total: ITEMS.length,
      limit: 200,
      offset,
      history_coverage: 12
    };
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    return route.fulfill(json(body.error ? 502 : 200, body));
  });
  await page.route('**/api/market/summary**', (route) => route.fulfill(json(200, SUMMARY)));
  await page.route('**/api/market/indexes**', (route) =>
    route.fulfill(
      json(200, {
        ...INDEXES,
        indexes: [
          ['Common Trade Index', 1234.56, 12.27, 1.2],
          ['Food Index', 98.3, -0.4, -0.4],
          ['Herb Index', 80.12, 0, 0],
          ['Log Index', 120, 5, 4.35],
          ['Metal Index', 298, 5, 1.71],
          ['Rune Index', 42.5, null, null]
        ].map(([name, price, change, change_pct], index) => ({
          id: `index-${index}`,
          name,
          price,
          previous: null,
          change,
          change_pct,
          updated_at: new Date(Date.now() - 3 * 60 * MINUTE).toISOString(),
          wiki_url: `https://runescape.wiki/w/RuneScape:Grand_Exchange_Market_Watch/${name.replace(/ /g, '_')}`
        }))
      })
    )
  );
  await page.route('**/api/market/status', (route) => route.fulfill(json(200, STATUS)));
  return requests;
}

const rows = (page) => page.locator('.data-table-table tbody tr');
const cards = (page) => page.locator('.data-table-card');
const view = (page) => page.getByRole('group', { name: 'View' });
const lastRequest = (requests) => requests[requests.length - 1];

// A column's header button, scoped to the table head: once a column is
// sorted, the chips above the table repeat its name.
const headerButton = (page, label) =>
  page.locator('.data-table thead').getByRole('button', { name: new RegExp(`^${label}`) });

async function showArrangement(page, arrangement) {
  const radio = view(page).getByRole('radio', { name: arrangement === 'cards' ? 'Cards' : 'Table' });
  if (!(await radio.isChecked())) await radio.check();
  await expect(arrangement === 'cards' ? cards(page).first() : rows(page).first()).toBeVisible();
}

async function openLedger(page) {
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/screener');
  await expect(rows(page)).toHaveCount(ITEMS.length);
}

test('the page is composed from the shared parts, with the shared figures', async ({ page }) => {
  await answerScreener(page);
  await openLedger(page);

  // The page header: the title, the attribution, a one-line subtitle, and the
  // page's own data-status chip naming its figures — no action.
  const header = page.locator('.page-header');
  await expect(header.getByRole('heading', { level: 2, name: 'Market Screener' })).toBeVisible();
  await expect(header.getByText('Data from the RuneScape Wiki')).toBeVisible();
  await expect(header.locator('.page-subtitle')).toHaveText(/What is moving, what is trading/);
  await expect(header.locator('.rs-data-status')).toContainText('Guide prices');
  // The chip names the day when the fetch was not today, and the e2e clock is
  // real: accept either form, but keep the time asserted.
  await expect(header.locator('.rs-data-status')).toHaveText(
    /Live · updated (\d{2}:\d{2}|\d{1,2} \w{3}, \d{2}:\d{2})$/
  );
  await expect(header.getByRole('button')).toHaveCount(0);

  // The market indexes: a strip of six stats, each with a Change.
  const strip = page.locator('.market-indexes');
  await expect(strip.locator('ul.stat-strip > li .stat')).toHaveCount(6);
  const metal = strip.locator('.market-index-tile', { hasText: 'Metal Index' });
  await expect(metal.locator('.stat-value')).toHaveText('298');
  await expect(metal.locator('.rs-change')).toHaveText('+5 (+1.7%)');

  // Most traded and Potential deals: two panels of pills, each aged by the
  // chip in its head.
  const most = page.locator('.screener-panel-most');
  const deals = page.locator('.screener-panel-deals');
  await expect(most).toHaveClass(/panel/);
  await expect(deals).toHaveClass(/panel/);
  await expect(most.locator('.panel-head .rs-data-status')).toContainText('Live · updated');
  await expect(most.locator('.pulse-chip')).toHaveCount(1);
  await expect(most.locator('.pulse-chip').first()).toContainText('13.2m vol');
  await expect(most.locator('.pulse-chip').first().getByRole('link', { name: 'Shaft' })).toHaveAttribute(
    'href',
    SHAFT_URL
  );
  // A deal's deviation is a Change: a sign and a percent, in the colour of the sign.
  const deal = deals.locator('.pulse-chip').first();
  await expect(deal.locator('.rs-change')).toHaveText('-12.3%');
  await expect(deal.locator('.rs-change')).toHaveClass(/trend-negative/);

  // The filters: labelled fields on the shared toolbar, every control small.
  const toolbar = page.getByRole('region', { name: 'Filters' });
  for (const label of ['Search items', 'Min volume', 'Max price', 'Members']) {
    await expect(toolbar.getByLabel(label)).toHaveClass(/ds-sm/);
  }
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);

  // The results: the shared DataTable, its figures in the shared faces.
  const table = page.locator('.data-table');
  await expect(table.getByRole('columnheader', { name: /Price \(gp\)/i })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /7d deviation/i })).toBeVisible();
  await expect(table.locator('.data-table-summary')).toContainText('Every tradeable RS3 item — 3 items');

  const whip = rows(page).filter({ hasText: 'Abyssal whip' });
  // The unit is in the column header; the cell carries the compact figure in mono.
  await expect(whip.locator('.rs-money').first()).toHaveText('1.52m');
  await expect(whip.locator('.rs-money').first()).toHaveCSS('font-family', /Cascadia Mono/);
  await expect(whip.locator('.rs-change').first()).toHaveText('+8.8%');
  await expect(whip.locator('.rs-change').first()).toHaveClass(/trend-positive/);
  // An unknown is an em dash in the muted ink — never 0.
  const coins = rows(page).filter({ hasText: 'Coins' });
  await expect(coins.locator('.rs-figure--unknown').first()).toHaveText('—');
  await expect(coins).not.toContainText('0 gp');
  await expect(coins.locator('.rs-change').first()).toHaveText('—');
});

test('the 100 most traded render as ranked rows from the summary, each opening its item page', async ({ page }) => {
  await answerScreener(page);
  await openLedger(page);

  const most = page.locator('.screener-most-traded');
  await expect(most.getByRole('heading', { level: 3, name: '100 most traded' })).toBeVisible();
  // The caption says what a row's two figures are.
  await expect(most.locator('.panel-caption')).toHaveText("Mean daily volume, and the window's total");
  // The whole served list: every row a link to the item's page.
  await expect(most.locator('.rs-ranked-row')).toHaveCount(MOST_TRADED.length);
  const shaft = most.locator('.rs-ranked-row', { hasText: 'Shaft' }).first();
  await expect(shaft).toHaveAttribute('href', '/search?item=52');
  // The figure the list ranks by, then the one that explains it.
  await expect(shaft.locator('.rs-ranked-leading')).toHaveText('13.2m');
  await expect(shaft.locator('.rs-ranked-support')).toHaveText('1.19b');
  await expect(shaft).toHaveAttribute(
    'title',
    'Shaft: 13,205,757.25 a day on average, 1,188,518,152 in all over 90 stored days to 19 Dec. Stored daily volume (mean and sum over window).'
  );
  // The stored data's age is the chip in the head, like every list's.
  await expect(most.locator('.panel-head .rs-data-status')).toContainText('Live · updated');

  // After the movers band, before the filters: the goal's own order.
  const order = await page.evaluate(() => {
    const band = document.querySelector('.market-movers');
    const traded = document.querySelector('.screener-most-traded');
    const filters = [...document.querySelectorAll('.panel')].find(
      (panel) => panel.getAttribute('aria-label') === 'Filters'
    );
    return Boolean(
      band &&
        traded &&
        filters &&
        band.compareDocumentPosition(traded) & Node.DOCUMENT_POSITION_FOLLOWING &&
        traded.compareDocumentPosition(filters) & Node.DOCUMENT_POSITION_FOLLOWING
    );
  });
  expect(order).toBe(true);
});

test('the table re-queries the server from the first chunk on every sort change', async ({ page }) => {
  const requests = await answerScreener(page);
  await openLedger(page);
  expect(lastRequest(requests)).toMatchObject({ limit: '200', offset: '0', sort: 'volume', direction: 'desc' });

  await headerButton(page, 'Price \\(gp\\)').click();
  await expect
    .poll(() => lastRequest(requests))
    .toMatchObject({ offset: '0', sort: 'price', direction: 'desc' });
  await expect(page.getByRole('columnheader', { name: /Price \(gp\)/i })).toHaveAttribute(
    'aria-sort',
    'descending'
  );

  // A second click on the sorted header flips it.
  await headerButton(page, 'Price \\(gp\\)').click();
  await expect.poll(() => lastRequest(requests)).toMatchObject({ sort: 'price', direction: 'asc' });
});

test('the filters reach the API as the server spells them, and Clear filters empties every field', async ({ page }) => {
  const requests = await answerScreener(page);
  await openLedger(page);

  await page.getByLabel('Min volume').fill('500');
  await expect.poll(() => lastRequest(requests)).toMatchObject({ min_volume: '500', offset: '0' });
  await page.getByLabel('Max price').fill('2.5m');
  await expect.poll(() => lastRequest(requests)).toMatchObject({ max_price: '2500000' });
  await page.getByLabel('Members').selectOption('f2p');
  await expect.poll(() => lastRequest(requests)).toMatchObject({ members: 'f2p' });
  await page.getByLabel('Search items').fill('whip');
  await expect.poll(() => lastRequest(requests)).toMatchObject({
    search: 'whip',
    min_volume: '500',
    max_price: '2500000',
    members: 'f2p',
    offset: '0'
  });
  await expect(page.locator('.data-table-summary')).toContainText('3 items match the current filters');

  // One way out, in the toolbar while there are rows.
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByLabel('Max price')).toHaveValue('');
  await expect(page.getByLabel('Search items')).toHaveValue('');
  await expect(page.getByLabel('Members')).toHaveValue('all');
  await expect
    .poll(() => {
      const { search, max_price, members, ...rest } = lastRequest(requests);
      return { search, max_price, members, min_volume: rest.min_volume };
    })
    .toEqual({ search: undefined, max_price: undefined, members: undefined, min_volume: '0' });
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
});

test('loading is the shape of the table, and the rows replace it', async ({ page }) => {
  await answerScreener(page, { delay: 1200 });
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/screener');

  const skeleton = page.getByLabel('Loading screener results');
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveClass(/data-table-skeleton/);
  // No count is said before there is anything to count.
  await expect(page.locator('.data-table-summary')).toHaveCount(0);

  await expect(rows(page)).toHaveCount(ITEMS.length);
  await expect(skeleton).toHaveCount(0);
});

test('a failed load is an error with a Retry, never "no matches"', async ({ page }) => {
  const state = { down: true };
  await answerScreener(page, {
    screener: () => (state.down ? { error: { message: 'Upstream unavailable' } } : null)
  });
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/screener');

  const alert = page.locator('.screener-results').getByRole('alert');
  await expect(alert).toContainText('Upstream unavailable');
  await expect(page.getByText('No items match these filters')).toHaveCount(0);
  await expect(page.getByText('Nothing to screen yet')).toHaveCount(0);
  await expect(page.getByText('Sorted by')).toHaveCount(0);

  state.down = false;
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(rows(page)).toHaveCount(ITEMS.length);
  await expect(page.locator('.screener-results').getByRole('alert')).toHaveCount(0);
});

// The regression pin for #796: the sentinel's request for chunk 2 fails (a
// 502 here; a dropped connection reads the same). The rows already on screen
// stay, the failure sits under them with a Retry for that chunk, and the
// Retry asks for the same offset — never from the first chunk. It runs in
// the default layout (Cards), the screen the evidence is taken on.
test('a failed next chunk keeps the loaded rows and offers a Retry for that chunk', async ({ page }) => {
  const append = { failing: true };
  const requests = await answerScreener(page, { chunk: 2, append });
  await page.goto('/screener');

  // The first chunk's two cards; the sentinel is in view, so chunk 2 is asked
  // for at once — and that one request fails.
  const table = page.locator('.screener-results');
  const failure = table.getByRole('alert');
  await expect(cards(page)).toHaveCount(2);
  await expect(failure).toContainText('The rest of this list did not load.');
  await expect(failure).toContainText('Upstream unavailable');
  expect(lastRequest(requests)).toMatchObject({ offset: '2' });

  // The rows, the count and the loaded count stay. The failure sits under the
  // rows, inside the table's own scroll frame, as the shared error plate with
  // the shared small Retry — never the page's error.
  await expect(table.locator('.data-table-scroll .error-state .ds-btn--sm')).toHaveText('Retry');
  await expect(table.locator('.data-table-summary')).toHaveText('Every tradeable RS3 item — 3 items');
  await expect(page.locator('.list-progress')).toHaveText('Showing 2 of 3 items');

  // The sentinel is still in view and stays so: nothing is asked again until
  // Retry — no retry storm. (The dev server double-mounts the page, so the
  // first chunk is read twice; only the chunk requests are counted here.)
  const chunkRequests = () => requests.filter((request) => request.offset !== '0');
  await page.waitForTimeout(500);
  expect(chunkRequests()).toHaveLength(1);

  // Evidence: the failed-append state in both themes, in the default layout,
  // each axe-scanned (screenshots stay in the git-ignored test-results
  // folder; the figures are these fixtures, not live prices).
  for (const theme of ['light', 'dark']) {
    await setPreference(page, 'runescape-calc-theme', theme);
    await page.goto('/screener');
    await expect(failure).toContainText('Upstream unavailable');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator('.list-progress')).toHaveText('Showing 2 of 3 items');
    await scan(page, '.screener-page');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `screener-chunk-failed-${theme}.png`),
      fullPage: true
    });
  }

  // Retry asks for the same chunk — never from the first — and a success
  // appends its rows and clears the failure.
  const before = chunkRequests().length;
  append.failing = false;
  await failure.getByRole('button', { name: 'Retry' }).click();
  await expect(cards(page)).toHaveCount(ITEMS.length);
  await expect(failure).toHaveCount(0);
  expect(chunkRequests()).toHaveLength(before + 1);
  expect(lastRequest(requests)).toMatchObject({ offset: '2' });
  await expect(page.locator('.list-progress')).toHaveCount(0);
});

test('an empty screen teaches the way out: with filters, one Clear filters; without, a Retry', async ({ page }) => {
  let empty = true;
  await answerScreener(page, {
    screener: () => (empty ? { items: [], total: 0, limit: 200, offset: 0, history_coverage: 5 } : null)
  });
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/screener');
  await expect(page.getByRole('heading', { name: 'Nothing to screen yet' })).toBeVisible();
  await expect(page.getByText(/catalogue is read when the app starts/)).toBeVisible();

  // With no filter there is nothing to clear: the Retry is the way out.
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(1);

  await page.getByLabel('Search items').fill('zzz');
  await expect(page.getByText('No items match these filters')).toBeVisible();
  await expect(page.getByText(/Loosen the volume or price limits/)).toBeVisible();
  // Exactly one way out, where the eye is: on the empty state, not twice.
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(1);

  empty = false;
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows(page)).toHaveCount(ITEMS.length);
});

test('the details button opens the drawer with the shared figures; Escape closes it and focus comes back', async ({ page }) => {
  await answerScreener(page);
  await page.route('**/api/market/history/**', (route) =>
    route.fulfill(json(200, { itemId: 4151, name: 'Abyssal whip', days: 0, days_stored: 0, points: [], overlays: {} }))
  );
  await openLedger(page);
  const details = rows(page).filter({ hasText: 'Abyssal whip' }).getByRole('button', { name: 'View details' });
  await expect(details).toHaveAccessibleDescription('Abyssal whip');

  await details.focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: 'Abyssal whip details' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Close details' })).toBeFocused();
  await expect(drawer.getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', WHIP_URL);
  // The attribution the wiki's licence requires stays on the page.
  await expect(page.getByText('Data from the RuneScape Wiki')).toBeVisible();
  // The figures in the drawer are the shared ones, in full with their unit.
  const price = drawer.locator('.stat-row', { hasText: 'GE price' }).locator('dd .rs-money');
  await expect(price).toHaveText('1,523,456 gp');
  await expect(price).toHaveCSS('font-family', /Cascadia Mono/);
  await expect(drawer.locator('.stat-row', { hasText: 'Deviation (7d)' }).locator('dd .rs-change')).toHaveText(
    '+8.8%'
  );
  // An unknown average is an em dash, never 0.
  await expect(drawer.locator('.stat-row', { hasText: 'Avg price (30d)' }).locator('dd .rs-money')).toHaveText('—');
  await scan(page, '.detail-drawer');

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(details).toBeFocused();
});

test('every layout opens on its own arrangement and the view switch flips it', async ({ page }) => {
  await answerScreener(page);
  for (const layout of ['cards', 'ledger', 'panels']) {
    await setPreference(page, 'runescape-calc-layout', layout);
    await page.goto('/screener');
    await expect(page.locator('html')).toHaveAttribute('data-layout', layout);

    const opening = layout === 'cards' ? 'cards' : 'table';
    await expect(view(page).getByRole('radio', { name: opening === 'cards' ? 'Cards' : 'Table' })).toBeChecked();
    const first = opening === 'cards' ? cards(page).first() : rows(page).first();
    await expect(first).toBeVisible();
    // The mock answers in its own order, the whip first, whatever the sort.
    await expect(first).toContainText('Abyssal whip');

    const other = opening === 'cards' ? 'table' : 'cards';
    await showArrangement(page, other);
    // Wording and figures survive the switch: the price leads either way.
    const priceFirst = other === 'cards' ? cards(page).filter({ hasText: 'Abyssal whip' }) : rows(page).filter({ hasText: 'Abyssal whip' });
    await expect(priceFirst.locator('.rs-money').first()).toHaveText('1.52m');
    await expect(view(page).getByRole('radio', { name: other === 'cards' ? 'Cards' : 'Table' })).toBeChecked();
  }
});

test('the Screener is accessible in both themes, in every layout and both arrangements', async ({ page }) => {
  await answerScreener(page);
  expect(
    await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ).toBe(true);

  for (const layout of ['cards', 'ledger', 'panels']) {
    await setPreference(page, 'runescape-calc-layout', layout);
    for (const arrangement of ['table', 'cards']) {
      for (const theme of ['light', 'dark']) {
        await setPreference(page, 'runescape-calc-theme', theme);
        await page.goto('/screener');
        await expect(page.locator('.data-table')).toBeVisible();
        await showArrangement(page, arrangement);
        await scan(page, '.screener-page');
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `screener-${layout}-${arrangement}-${theme}.png`),
          fullPage: true
        });
      }
    }
  }

  // The states without rows, once each.
  await setPreference(page, 'runescape-calc-theme', 'light');
  await page.route('**/api/market/screener**', (route) =>
    route.fulfill(json(200, { items: [], total: 0, limit: 200, offset: 0, history_coverage: 5 }))
  );
  await page.goto('/screener');
  await expect(page.getByText('Nothing to screen yet')).toBeVisible();
  await scan(page, '.screener-page');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'screener-empty.png'), fullPage: true });

  await page.route('**/api/market/screener**', (route) =>
    route.fulfill(json(502, { error: { message: 'Upstream unavailable', status: 502 } }))
  );
  await page.goto('/screener');
  await expect(page.locator('.screener-results').getByRole('alert')).toBeVisible();
  await scan(page, '.screener-page');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'screener-error.png'), fullPage: true });
});
