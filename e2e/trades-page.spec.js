const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { request: apiRequest } = require('@playwright/test');
const { resolvePorts } = require('./ports');
const { dataDir } = require('./data-dir');

// The Trades page (/trades) over the real backend: open the page, record a
// trade through its dialog (the item picked from the fixture catalogue), see
// it listed with its figures, take the CSV, then delete it through the
// confirm dialog. The harness shares one database across the suite, so the
// flow finds its own trade by a note no other spec writes and clears any a
// failed run left behind. The figures are the ones this flow enters: nothing
// here is a live price.

// The backend this run started; the config pins the probed ports into the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

const NOTE = 'e2e trades page flow';
// An item of the fixture catalogue (e2e/fixtures/rs-mapping.json), matched by
// its exact name: "Iron arrow" also matches "Iron arrowheads".
const ITEM = 'Iron arrow';
const CSV_HEADER =
  'id,api_item_id,item_name,direction,quantity,price_each,traded_at,note,created_at,updated_at,unsafe_product,quantity_times_price';

const entry = (page) => page.locator('tr.data-table-row, .data-table-card').filter({ hasText: NOTE });

// The page's one Add action: the header's while there are trades, the empty
// state's while there are none (offered once either way).
const addTrade = (page) => page.getByRole('button', { name: 'Add trade' }).first();

// Every trade this flow may have left behind (a run that failed after the
// add), removed through the API so the flow starts from a clean slate.
async function removeFlowTrades() {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades?limit=200`);
    const { trades } = await res.json();
    for (const trade of trades) {
      if (trade.note === NOTE) await request.delete(`${API}/api/trades/${trade.id}`);
    }
  } finally {
    await request.dispose();
  }
}

async function setPreference(page, key, value) {
  await page.addInitScript(
    ({ key, value }) => window.localStorage.setItem(key, value),
    { key, value }
  );
}

test.use({ reducedMotion: 'reduce' });

// Routes mount with a short opacity rise (Dashboard.css `page-rise`); axe must
// read the settled colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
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
        targets: violation.nodes.map((node) => node.target),
        summaries: violation.nodes.map((node) => node.failureSummary)
      }));
  }, selector);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

test('record a trade, see it listed, export the CSV and delete it', async ({ page }) => {
  await removeFlowTrades();
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/trades');
  await expect(page.locator('.trades-page')).toBeVisible();
  // The page sits in Yours, the player's own lists, as its current item.
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link', { name: 'Trades' })).toHaveClass(/active/);
  await expect(nav.getByText('Yours', { exact: true })).toBeVisible();

  // ---- Record the trade ----------------------------------------------------
  await addTrade(page).click();
  const editor = page.getByRole('dialog');
  await expect(editor).toHaveAccessibleName('Add trade');

  // The item comes from the catalogue through the picker, never typed.
  await editor.getByRole('button', { name: 'Choose…' }).click();
  const picker = editor.locator('.item-picker');
  await picker.getByPlaceholder('Search for an item…').fill(ITEM);
  await picker.getByRole('button', { name: 'Search' }).click();
  await picker
    .getByRole('row')
    .filter({ has: page.getByText(ITEM, { exact: true }) })
    .click();
  await expect(editor.getByLabel(/^Item/)).toHaveValue(ITEM);

  await editor.getByLabel(/^Quantity/).fill('4');
  await editor.getByLabel(/^Price each/).fill('2500');
  await editor.getByLabel(/^Traded on/).fill('2026-01-15');
  await editor.getByLabel(/^Time/).fill('09:30');
  await editor.getByLabel(/^Note/).fill(NOTE);
  // The total follows the quantity and the price as they are typed.
  await expect(editor.getByText('10,000 gp')).toBeVisible();
  await editor.getByRole('button', { name: 'Add trade' }).click();

  // ---- Listed ----------------------------------------------------------------
  await expect(page.getByText('Recorded the buy of 4 × Iron arrow on Jan 15, 2026, 9:30 AM.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const row = entry(page);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Buy');
  // Each gp column's header carries the unit; the cell carries the bare
  // compact figure.
  await expect(row).toContainText('2.5k');
  await expect(row).toContainText('10k');
  await expect(row).toContainText('Jan 15, 2026, 9:30 AM');
  await expect(row).toContainText(NOTE);
  // The item links to its wiki page, from the catalogue's name for its id.
  await expect(row.getByRole('link', { name: ITEM })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/Iron%20arrow'
  );

  // ---- Export ------------------------------------------------------------------
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('trades.csv');
  const csv = fs.readFileSync(await download.path(), 'utf8');
  expect(csv.split('\r\n')[0]).toBe(CSV_HEADER);
  const line = csv.split('\r\n').find((text) => text.includes(NOTE));
  expect(line).toMatch(/Iron arrow,buy,4,2500,2026-01-15T09:30:00,e2e trades page flow/);
  await expect(page.getByText('Exported your trades to trades.csv.')).toBeVisible();

  // ---- Delete -------------------------------------------------------------------
  await row.getByRole('button', { name: /^Delete the buy of 4 × Iron arrow/ }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('Buy 4 × Iron arrow for 10,000 gp on Jan 15, 2026, 9:30 AM.');
  await confirm.getByRole('button', { name: 'Delete trade' }).click();
  await expect(page.getByText('Deleted the buy of 4 × Iron arrow on Jan 15, 2026, 9:30 AM.')).toBeVisible();
  await expect(entry(page)).toHaveCount(0);

  // ---- Gone for good ----------------------------------------------------------
  await page.reload();
  await expect(page.locator('.trades-page')).toBeVisible();
  await expect(entry(page)).toHaveCount(0);
});

test('a legacy trade whose product exceeds the safe integer is listed with an unknown total', async ({ page }) => {
  // The write paths refuse such a pair (#836), so the row is seeded the way
  // screener-signals.spec.js seeds its history: through the app's own
  // database layer, pointed at this run's throwaway directory and nowhere
  // else. Item 7001 sits outside the fixture catalogue, so its wiki link
  // answers null and the name renders without one.
  if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
    throw new Error(`Refusing to seed the flagged row: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`);
  }
  process.env.RS_CALC_DATA_DIR = dataDir;
  const { run } = require('../backend/src/models/database');

  run('DELETE FROM trades WHERE api_item_id = ?', ['7001']);
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, note)
     VALUES ('Legacy haul', '7001', 'buy', 999999999, 999999999, '2026-01-01T10:00:00', ?)`,
    ['e2e flagged product row']
  );

  await setPreference(page, 'runescape-calc-layout', 'cards');
  try {
    await page.goto('/trades');
    const row = page
      .locator('tr.data-table-row, .data-table-card')
      .filter({ hasText: 'e2e flagged product row' });
    await expect(row).toHaveCount(1);
    // The product is past what a whole number holds exactly: the total is
    // the unknown figure, as the strip writes an unsafe sum, never the
    // float's rounded digits presented as the trade's cost.
    const total = row.locator('.data-table-card-emphasis .rs-money');
    await expect(total).toHaveText('—');
    await expect(total).toHaveClass(/rs-figure--unknown/);
    await expect(row).not.toContainText('Unsafe product');
    await expect(row).not.toContainText('999,999,998');
  } finally {
    run('DELETE FROM trades WHERE api_item_id = ?', ['7001']);
  }
});

test('the page, its item picker and its dialog have no serious or critical axe violation in either theme', async ({ page }) => {
  await setPreference(page, 'runescape-calc-layout', 'cards');
  await page.goto('/trades');
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => window.localStorage.setItem('runescape-calc-theme', value), theme);
    await page.goto('/trades');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator('.trades-page')).toBeVisible();
    await settle(page);
    await scan(page, '.trades-page');
    await scan(page, '.sidebar');

    // The filter's item picker, in its dialog.
    await page.getByRole('button', { name: 'Choose…' }).click();
    await expect(page.getByRole('dialog', { name: 'Show one item’s trades' })).toBeVisible();
    await settle(page);
    await scan(page, '.modal-dialog');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

    // The add dialog, with its fields and a refused save.
    await addTrade(page).click();
    const editor = page.getByRole('dialog', { name: 'Add trade' });
    await expect(editor).toBeVisible();
    await editor.getByLabel(/^Quantity/).fill('');
    await editor.getByRole('button', { name: 'Add trade' }).click();
    await expect(editor.getByText('Choose an item from the catalogue.')).toBeVisible();
    await settle(page);
    await scan(page, '.modal-dialog');
    await editor.getByRole('button', { name: 'Cancel' }).click();
  }
});
