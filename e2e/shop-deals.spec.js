const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { dataDir } = require('./data-dir');

// Screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'shop-deals');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Every transition collapses to 0.01ms under reduced motion, so the scans
// below read settled colours (see table-row-links.spec.js).
test.use({ reducedMotion: 'reduce' });

// The harness seeds no shop lines (the wiki bucket answers empty), so the
// page's endpoint is answered here with the route's own response shape. The
// prices are made up; the currency is the one the harvest stores for coins.
// The after-tax oracle is the exception: it seeds its lines into the e2e
// database and reads the real backend's answer (see SEEDED_DEALS below).
const ITEM_URL = 'https://runescape.wiki/w/Snape_grass';
const SHOP_URL = 'https://runescape.wiki/w/Nardah_Herbologist';

// The four figures after the price columns are that shape's after-tax
// contract (#912), hand-computed as literals so this file stays an
// independent oracle of the rule — never a require of services/geTax.js:
// the GE sale pays 2% of its price rounded down per item, exempt under
// 50 gp and for Bonds; profit_per_unit is ge - tax - shop, and the margin
// and profit_per_stock sit on the taxed profit (null for infinite stock).
// An infinite-stock line serves stock: null, like the route does.
const DEALS = [
  // name, item_id, shop_price, ge_price, shop_page, stock, stock_infinite, currency,
  // tax_per_unit, profit_per_unit, margin_pct, profit_per_stock
  ['Snape grass', 231, 2, 330, 'Nardah Herbologist', 10, false, 'coins', 6, 322, 97.6, 3220],
  ['Eye of newt', 221, 3, 74, "Betty's Magic Emporium", 50, false, 'coins', 1, 70, 94.6, 3500],
  ['Battlestaff', 1391, 700, 8120, "Zaff's Superior Staves", 5, false, 'coins', 162, 7258, 89.4, 36290],
  ['Vial of water', 227, 6, 88, "Barker's Herbore", null, true, 'coins', 1, 81, 92.0, null],
  // 31 and 24 gp are under the 50 gp tax floor: no tax, the whole spread.
  ['Feather', 10088, 2, 31, "Gerrant's Fishy Business", null, true, 'coins', 0, 29, 93.5, null],
  ['Air rune', 556, 17, 24, "Lundail's Arcane Rune Shop", null, true, 'coins', 0, 7, 29.2, null],
  ['Pink dye', 1773, 5, 9012, 'Aggie the witch', 10, false, 'coins', 180, 8827, 97.9, 88270],
  ['Caviar', 11319, 42, 59, 'The Grand Tree grocer', 40, false, 'coins', 1, 16, 27.1, 640],
  // Exempt by name, not price: a Bond well over the floor still pays no tax
  // (the id is synthetic, as in the backend's own shops tax fixture).
  ['Bond', 90004, 1500000, 2000000, 'Nardah Herbologist', 1, false, 'coins', 0, 500000, 25.0, 500000]
].map(
  ([
    name,
    item_id,
    shop_price,
    ge_price,
    shop_page,
    stock,
    stock_infinite,
    currency,
    tax_per_unit,
    profit_per_unit,
    margin_pct,
    profit_per_stock
  ]) => ({
    item_id,
    name,
    shop_price,
    ge_price,
    shop_page,
    stock,
    stock_infinite,
    currency,
    icon: null,
    tax_per_unit,
    profit_per_unit,
    margin_pct,
    profit_per_stock,
    wiki_url: `https://runescape.wiki/w/${name.replace(/ /g, '_')}`,
    shop_wiki_url: `https://runescape.wiki/w/${shop_page.replace(/ /g, '_')}`
  })
);

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

// Answers the two shop endpoints and returns the query of every deals request.
// The callback may answer one request differently and hand the rest back with
// null.
async function answerShops(
  page,
  {
    deals,
    status = {
      status: 'idle',
      failed_at: null,
      last_success: { status: 'done', harvested_at: '2026-12-18T09:41:26Z', imported: 8, skipped: 0 }
    }
  } = {}
) {
  const requests = [];
  await page.route('**/api/shops/harvest-status**', (route) => route.fulfill(json(200, status)));
  await page.route('**/api/shops/deals**', (route) => {
    requests.push(Object.fromEntries(new URL(route.request().url()).searchParams));
    const body = (deals ? deals(requests.length) : null) ?? { items: DEALS, total: DEALS.length };
    return route.fulfill(json(body.error ? 502 : 200, body));
  });
  return requests;
}

// A backend that is down until `recover()` is called: every request fails
// meanwhile, whichever of the page's first requests it is.
function failingBackend() {
  const state = { down: true };
  return {
    recover: () => { state.down = false; },
    deals: () => (state.down ? { error: { message: 'Upstream unavailable' } } : null)
  };
}

async function setPreference(page, key, value) {
  await page.addInitScript(
    ({ key, value }) => window.localStorage.setItem(key, value),
    { key, value }
  );
}

const rows = (page) => page.locator('.data-table-table tbody tr');
const cards = (page) => page.locator('.data-table-card');
const view = (page) => page.getByRole('group', { name: 'View' });

// Every arrangement opens on the same deal: the table's first details button
// or the first card's.
const firstDeal = (page, arrangement) =>
  arrangement === 'cards' ? cards(page).first() : rows(page).first();

async function showArrangement(page, arrangement) {
  const radio = view(page).getByRole('radio', { name: arrangement === 'cards' ? 'Cards' : 'Table' });
  if (!(await radio.isChecked())) await radio.check();
  await expect(firstDeal(page, arrangement)).toBeVisible();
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
        targets: violation.nodes.map((node) => node.target),
        summaries: violation.nodes.map((node) => node.failureSummary)
      }));
  }, selector);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

// --- The on-demand harvest flow -----------------------------------------------
// The harness seeds no shop lines, so the page opens on its empty state; this
// flow drives the real backend's harvest endpoints, not a mocked answer.

// Routes mount with a short opacity rise (Dashboard.css `page-rise`); axe must
// read the settled colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
}

// Every shop API call the page makes, by exact path. The mocked backend serves
// an empty storeline bucket, so the page renders its empty state.
function countShopCalls(page) {
  const counts = { deals: 0, harvest: 0, status: 0 };
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/shops/deals') counts.deals += 1;
    else if (pathname === '/api/shops/harvest') counts.harvest += 1;
    else if (pathname === '/api/shops/harvest-status') counts.status += 1;
  });
  return counts;
}

test('the table re-queries the server from the first chunk on every sort change', async ({ page }) => {
  const requests = await answerShops(page);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/shops');
  await expect(rows(page)).toHaveCount(DEALS.length);
  expect(requests.at(-1)).toMatchObject({
    limit: '200',
    offset: '0',
    sort: 'profit_per_unit',
    direction: 'desc'
  });

  // The header button: before it is sorted no chip repeats its name.
  await page.getByRole('button', { name: 'GE price (gp)', exact: true }).click();
  await expect
    .poll(() => requests.at(-1))
    .toMatchObject({ offset: '0', sort: 'ge_price', direction: 'desc' });
  await expect(page.getByRole('columnheader', { name: /GE price \(gp\)/ })).toHaveAttribute(
    'aria-sort',
    'descending'
  );
  await expect(page.getByRole('columnheader', { name: /Profit per unit \(gp\)/ })).toHaveAttribute(
    'aria-sort',
    'descending'
  );
});

// Seeds shop lines through the app's own database layer (as
// screener-signals.spec.js seeds history), pointed at this run's throwaway
// directory and nowhere else: the config pins E2E_DATA_DIR for the workers,
// so refuse to seed anywhere that is not the e2e scratch directory. Returns
// the function that removes the rows again.
function seedShopLines(deals) {
  if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
    throw new Error(`Refusing to seed shop lines: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`);
  }
  process.env.RS_CALC_DATA_DIR = dataDir;
  const { run } = require('../backend/src/models/database');
  const insert = `INSERT OR REPLACE INTO shop_lines
    (item_id, item_name, shop_page, store_sell_price, store_stock, stock_infinite, currency)
    VALUES (?, ?, ?, ?, ?, ?, ?)`;
  for (const deal of deals) {
    run(insert, [
      deal.item_id,
      deal.name,
      deal.shop_page,
      deal.shop_price,
      deal.stock,
      deal.stock_infinite ? 1 : 0,
      deal.currency
    ]);
  }
  return () => {
    for (const deal of deals) {
      run('DELETE FROM shop_lines WHERE item_name = ? AND shop_page = ?', [deal.name, deal.shop_page]);
    }
  };
}

// The rows the after-tax oracle reads from the real backend: the two DEALS
// rows whose items the e2e catalogue carries, plus the under-floor Fire rune
// it already carries (4 gp, so no tax). The seeded line is only the shop
// side; the catalogue (e2e/fixtures/rs-mapping.json and
// e2e/fixtures/ge-prices-by-ids.json) carries the name and GE price, so a
// drift on either side fails on the served figures.
const SEEDED_DEALS = [
  ...DEALS.filter((deal) => ['Snape grass', 'Bond'].includes(deal.name)),
  {
    name: 'Fire rune',
    item_id: 554,
    shop_page: "Lundail's Arcane Rune Shop",
    shop_price: 1,
    stock: null,
    stock_infinite: true,
    currency: 'coins'
  }
];

// The served contract after the Grand Exchange sale tax (#912), read from
// the real backend: the lines are seeded into the e2e database and
// /api/shops/deals computes the rows itself, so a revert of the tax math in
// routes/shops.js fails here instead of sailing through (the earlier version
// answered the route itself and could only assert its own stub back). The
// expected figures stay hand-written literals, never a require of
// services/geTax.js: the GE sale pays 2% of its price rounded down per item,
// exempt under 50 gp and for Bonds; profit_per_unit is ge - tax - shop, and
// the margin and profit_per_stock sit on the taxed profit (null for infinite
// stock).
test('served deals carry the after-tax contract figures', async ({ page }) => {
  const served = [];
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname === '/api/shops/deals') {
      served.push(await response.json());
    }
  });

  const unseed = seedShopLines(SEEDED_DEALS);
  try {
    await setPreference(page, 'runescape-calc-layout', 'ledger');
    await page.goto('/shops');
    await expect(rows(page)).toHaveCount(SEEDED_DEALS.length);
    await expect.poll(() => served.length).toBeGreaterThan(0);

    const byName = new Map(served.at(-1).items.map((item) => [item.name, item]));

    // Taxed: Snape grass sells for 330, so the sale pays floor(330 * 0.02) = 6
    // and the profit is 330 - 6 - 2 = 322 — not the untaxed 328 spread — with
    // the margin and the full stock computed on the same taxed profit.
    expect(byName.get('Snape grass')).toMatchObject({
      tax_per_unit: 6,
      profit_per_unit: 322,
      margin_pct: 97.6,
      profit_per_stock: 3220
    });

    // Exempt under 50 gp: a 4 gp Fire rune pays no tax and keeps the spread,
    // and an infinite-stock line serves no per-stock figure.
    expect(byName.get('Fire rune')).toMatchObject({
      tax_per_unit: 0,
      profit_per_unit: 3,
      profit_per_stock: null
    });

    // Exempt by name: a Bond priced well over the 50 gp floor still pays no
    // tax (the id is synthetic, as in the backend's own shops tax fixture).
    expect(byName.get('Bond')).toMatchObject({
      tax_per_unit: 0,
      profit_per_unit: 500000,
      margin_pct: 25.0,
      profit_per_stock: 500000
    });

    // And the page shows the taxed figures: the row reads the after-tax
    // profit, not the spread the raw prices would suggest.
    const snapeRow = rows(page).filter({ hasText: 'Snape grass' });
    await expect(snapeRow).toContainText('+322');
    await expect(snapeRow).toContainText('+97.6%');
  } finally {
    unseed();
  }
});

test('rows link the item and the shop to the wiki, and the links open no drawer', async ({ page }) => {
  await answerShops(page);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/shops');
  const first = rows(page).first();
  await expect(first).toBeVisible();

  const item = first.getByRole('link', { name: 'Snape grass' });
  const shop = first.getByRole('link', { name: 'Nardah Herbologist' });
  await expect(item).toHaveAttribute('href', ITEM_URL);
  await expect(shop).toHaveAttribute('href', SHOP_URL);
  await expect(first.getByRole('link')).toHaveCount(2);
  for (const link of [item, shop]) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }

  const popupPromise = page.waitForEvent('popup', { timeout: 5000 }).catch(() => null);
  await shop.click();
  const popup = await popupPromise;
  if (popup) await popup.close();
  await expect(page.locator('.detail-drawer')).toHaveCount(0);
});

test('the details button opens the deal, Escape closes it and focus comes back', async ({ page }) => {
  await answerShops(page);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/shops');
  const details = rows(page).first().getByRole('button', { name: 'View details' });
  await expect(details).toHaveAccessibleDescription('Snape grass');

  await details.focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: 'Snape grass shop deal' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Close details' })).toBeFocused();
  await expect(drawer.getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', ITEM_URL);
  await expect(drawer.getByRole('link', { name: 'View this shop on wiki' })).toHaveAttribute(
    'href',
    SHOP_URL
  );
  // The attribution the wiki's licence requires stays on the page.
  await expect(page.getByText('Data from the RuneScape Wiki')).toBeVisible();
  await scan(page, '.detail-drawer');

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(details).toBeFocused();
});

test('every layout opens on its own arrangement and the view switch flips it', async ({ page }) => {
  await answerShops(page);
  for (const layout of ['cards', 'ledger', 'panels']) {
    await setPreference(page, 'runescape-calc-layout', layout);
    await page.goto('/shops');
    await expect(page.locator('html')).toHaveAttribute('data-layout', layout);

    const opening = layout === 'cards' ? 'cards' : 'table';
    await expect(view(page).getByRole('radio', { name: opening === 'cards' ? 'Cards' : 'Table' })).toBeChecked();
    await expect(firstDeal(page, opening)).toBeVisible();

    const other = opening === 'cards' ? 'table' : 'cards';
    await showArrangement(page, other);
    await expect(firstDeal(page, other)).toBeVisible();
    // The same deal leads either way, and the sort survives the switch.
    await expect(firstDeal(page, other)).toContainText('Snape grass');
    await expect(view(page).getByRole('radio', { name: other === 'cards' ? 'Cards' : 'Table' })).toBeChecked();
  }
});

test('the header ages the shop prices, counts the deals and offers the harvest once', async ({ page }) => {
  await answerShops(page);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/shops');
  await expect(rows(page)).toHaveCount(DEALS.length);

  // The stamp of the last harvest ages the shop prices in the one age chip
  // (the fixture's stamp is two days old or more whenever this runs).
  const chip = page.locator('.page-meta .rs-data-status');
  await expect(chip).toContainText('Shop prices');
  await expect(chip).toHaveAttribute('data-state', 'stale');
  await expect(page.locator('.deals-count')).toHaveText(`${DEALS.length} profitable shop deals`);
  await expect(page.locator('.deals-count')).toHaveAttribute('aria-live', 'polite');

  // One way to harvest on a screen with deals: the header's action.
  await expect(page.getByRole('button', { name: 'Harvest shop prices' })).toHaveCount(1);
  await expect(page.locator('.page-actions').getByRole('button', { name: 'Harvest shop prices' })).toBeVisible();
  await expect(page.getByText(/^Last harvested:/)).toHaveCount(0);
});

test('a failed load is an error with a Retry, never "no matches"', async ({ page }) => {
  const backend = failingBackend();
  await answerShops(page, backend);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/shops');
  await expect(page.getByRole('alert')).toContainText('Upstream unavailable');
  await expect(page.getByText('No shop deals match these filters')).toHaveCount(0);
  await expect(page.getByText('Sorted by')).toHaveCount(0);

  backend.recover();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(rows(page)).toHaveCount(DEALS.length);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Shop deals is accessible in both themes, in every layout and both arrangements', async ({ page }) => {
  await answerShops(page);
  expect(
    await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ).toBe(true);

  for (const layout of ['cards', 'ledger', 'panels']) {
    await setPreference(page, 'runescape-calc-layout', layout);
    for (const arrangement of ['table', 'cards']) {
      for (const theme of ['light', 'dark']) {
        await setPreference(page, 'runescape-calc-theme', theme);
        await page.goto('/shops');
        await expect(page.locator('.data-table')).toBeVisible();
        await showArrangement(page, arrangement);
        await scan(page, '.shop-deals-page');
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `shop-deals-${layout}-${arrangement}-${theme}.png`),
          fullPage: true
        });
      }
    }
  }

  // The states without rows, once each. A read never starts the harvest, so
  // an unfiltered empty list is the on-demand plate; the flow at the end of
  // this file drives its button.
  await setPreference(page, 'runescape-calc-theme', 'light');
  await answerShops(page, { deals: () => ({ items: [], total: 0 }) });
  await page.goto('/shops');
  await expect(page.getByText('No shop prices yet')).toBeVisible();
  await scan(page, '.shop-deals-page');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'shop-deals-no-prices.png'), fullPage: true });

  // A filter that matches nothing says so.
  await page.getByRole('textbox', { name: 'Search items or shops' }).fill('whip');
  await expect(page.getByText('No shop deals match these filters')).toBeVisible();
  await scan(page, '.shop-deals-page');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'shop-deals-empty.png'), fullPage: true });

  await answerShops(page, failingBackend());
  await page.goto('/shops');
  await expect(page.getByRole('alert')).toBeVisible();
  await scan(page, '.shop-deals-page');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'shop-deals-error.png'), fullPage: true });
});

test('shop deals serve the empty state from disk, poll nothing and harvest on demand', async ({ page }) => {
  test.setTimeout(90_000);
  const counts = countShopCalls(page);

  await page.goto('/shops');
  await expect(page.getByRole('heading', { name: 'Shop Deals' })).toBeVisible();

  // The read serves what is on disk: an empty table renders the empty state
  // with its harvest button instead of kicking a harvest of its own.
  const emptyTitle = page.getByRole('heading', { name: 'No shop prices yet' });
  await expect(emptyTitle).toBeVisible();
  const harvestButton = page.getByRole('button', { name: 'Harvest shop prices' });
  await expect(harvestButton).toBeVisible();
  expect(counts.harvest).toBe(0);

  // Let the mount burst finish (React StrictMode double-mounts in dev, so the
  // mount read may be issued twice), then prove the page stops reading.
  await expect.poll(() => counts.deals).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const idle = { ...counts };
  expect(counts).toEqual(idle);

  // Idle: no list re-read and none of the five-second status polling that
  // used to pair with the auto-harvesting read.
  await page.waitForTimeout(6500);
  expect(counts).toEqual(idle);

  // The button flow: one post, the progress line, then the status poll sees
  // the run done, reloads the list exactly once and brings the button back.
  const beforeFlow = { ...counts };
  const progress = page.getByRole('status').filter({ hasText: 'Harvesting shop prices' });
  await harvestButton.click();
  await expect(progress).toBeVisible();
  await expect(progress).toContainText('shop rows read');
  expect(counts.harvest - beforeFlow.harvest).toBe(1);

  await expect
    .poll(() => counts.deals, { timeout: 10_000 })
    .toBe(beforeFlow.deals + 1); // exactly one reload, not a loop
  await expect(progress).toHaveCount(0);
  await expect(harvestButton).toBeEnabled();
  expect(counts.harvest - beforeFlow.harvest).toBe(1);

  // Idle again: the harvest ended, so the polling stopped with it.
  const afterFlow = { ...counts };
  await page.waitForTimeout(6500);
  expect(counts).toEqual(afterFlow);

  // Evidence: the empty state in both themes, axe-checked like the other specs.
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => window.localStorage.setItem('runescape-calc-theme', value), theme);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(emptyTitle).toBeVisible();
    await settle(page);
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('.shop-deals-page'));
      return results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary }))
      }));
    });
    const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking, `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `shop-deals-empty-${theme}.png`),
      fullPage: true
    });
  }
});
