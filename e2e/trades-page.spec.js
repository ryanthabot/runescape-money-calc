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

// A legacy trade whose quantity × price each is past what a whole number holds
// exactly. The write paths refuse such a pair, so it is seeded through the
// app's own database layer, pointed at this run's throwaway directory and
// nowhere else. It carries the newest markup on the page (its exact total), so
// the accessibility test below scans it too, not only a page without it. Item
// 7001 sits outside the fixture catalogue, so its wiki link answers null and
// the name renders without one.
const FLAGGED_ITEM_ID = '7001';
const FLAGGED_NOTE = 'e2e flagged product row';

function flaggedTradeDb() {
  if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
    throw new Error(`Refusing to seed the flagged row: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`);
  }
  process.env.RS_CALC_DATA_DIR = dataDir;
  return require('../backend/src/models/database');
}

function seedFlaggedTrade() {
  const { run } = flaggedTradeDb();
  // A retried run must not find an earlier copy.
  run('DELETE FROM trades WHERE api_item_id = ?', [FLAGGED_ITEM_ID]);
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, note)
     VALUES ('Legacy haul', ?, 'buy', 999999999, 999999999, '2026-01-01T10:00:00', ?)`,
    [FLAGGED_ITEM_ID, FLAGGED_NOTE]
  );
}

function removeFlaggedTrade() {
  flaggedTradeDb().run('DELETE FROM trades WHERE api_item_id = ?', [FLAGGED_ITEM_ID]);
}

// The same flag with no exact product to serve: a stored field is not a whole
// number, so the API leaves quantity_times_price out and the page writes the
// unknown figure with its flag. The accessibility pass scans that flag too.
const NON_WHOLE_ITEM_ID = '7002';
const NON_WHOLE_NOTE = 'e2e non-whole product row';

function seedNonWholeTrade() {
  const { run } = flaggedTradeDb();
  run('DELETE FROM trades WHERE api_item_id = ?', [NON_WHOLE_ITEM_ID]);
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, note)
     VALUES ('Rounded haul', ?, 'buy', 1.5, 999999999, '2026-01-01T10:00:00', ?)`,
    [NON_WHOLE_ITEM_ID, NON_WHOLE_NOTE]
  );
}

function removeNonWholeTrade() {
  flaggedTradeDb().run('DELETE FROM trades WHERE api_item_id = ?', [NON_WHOLE_ITEM_ID]);
}

const NOTE = 'e2e trades page flow';
// An item of the fixture catalogue (e2e/fixtures/rs-mapping.json), matched by
// its exact name: "Iron arrow" also matches "Iron arrowheads".
const ITEM = 'Iron arrow';
// That catalogue entry's id, for the trades the accessibility pass seeds.
const ITEM_ID = require('./fixtures/rs-mapping.json').find((item) => item.name === ITEM).id;

// The trades the accessibility pass needs on the page: one in January and one
// in February, so a From/To filter shows a subset with its own summary strip.
// They are ordinary stored rows, written through the API, and removed
// afterwards. The February figures are deliberately not round: the summary
// strip is asserted by its exact text, so no other row's sub-figure can
// satisfy it by accident.
const AXE_NOTE = 'e2e trades axe states';
const AXE_TRADES = [
  {
    item_name: ITEM,
    api_item_id: ITEM_ID,
    direction: 'buy',
    quantity: 4,
    price_each: 2500,
    traded_at: '2026-01-15T09:30:00',
    note: AXE_NOTE
  },
  {
    item_name: ITEM,
    api_item_id: ITEM_ID,
    direction: 'sell',
    quantity: 7,
    price_each: 1111,
    traded_at: '2026-02-20T11:00:00',
    note: AXE_NOTE
  }
];

const CSV_HEADER =
  'id,api_item_id,item_name,direction,quantity,price_each,traded_at,note,created_at,updated_at,unsafe_product,quantity_times_price';

const entry = (page) => page.locator('tr.data-table-row, .data-table-card').filter({ hasText: NOTE });

// The page's one Add action: the header's while there are trades, the empty
// state's while there are none (offered once either way).
const addTrade = (page) => page.getByRole('button', { name: 'Add trade' }).first();

// Every trade this run may have left behind under a note (a run that failed
// after the add), removed through the API so the flow starts from a clean slate.
async function removeTrades(note) {
  const request = await apiRequest.newContext();
  try {
    const res = await request.get(`${API}/api/trades?limit=200`);
    const { trades } = await res.json();
    for (const trade of trades) {
      if (trade.note === note) await request.delete(`${API}/api/trades/${trade.id}`);
    }
  } finally {
    await request.dispose();
  }
}

// The accessibility pass's rows, written through the API: the edit dialog and
// the delete confirmation need a stored trade, and the filter a second one.
async function seedAxeTrades() {
  const request = await apiRequest.newContext();
  try {
    for (const trade of AXE_TRADES) {
      const created = await request.post(`${API}/api/trades`, { data: trade });
      if (created.status() !== 201) {
        throw new Error(`Seeding an axe trade answered ${created.status()}: ${await created.text()}`);
      }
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
  await removeTrades(NOTE);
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

test('a legacy trade whose product exceeds the safe integer is listed with its exact total', async ({ page }) => {
  seedFlaggedTrade();

  await setPreference(page, 'runescape-calc-layout', 'cards');
  try {
    await page.goto('/trades');
    const row = page
      .locator('tr.data-table-row, .data-table-card')
      .filter({ hasText: FLAGGED_NOTE });
    await expect(row).toHaveCount(1);
    // The product is past what a whole number holds exactly: the server's
    // exact digits through the shared figure, never the float's rounded ones.
    const total = row.locator('.data-table-card-emphasis .rs-money');
    await expect(total).toHaveText('999,999,998,000,000,001');
    await expect(total).not.toHaveClass(/rs-figure--unknown/);
    await expect(row).not.toContainText('Unsafe product');

  } finally {
    removeFlaggedTrade();
  }
});

test('the page, its rows, its filtered list, its dialogs and its load error have no serious or critical axe violation', async ({ page }) => {
  // The legacy row is seeded for the whole scan: its exact total and the
  // delete confirmation that repeats it are the newest markup on the page,
  // and a scan of a page without them proves nothing about them.
  seedFlaggedTrade();
  seedNonWholeTrade();
  await removeTrades(AXE_NOTE);
  await seedAxeTrades();
  await setPreference(page, 'runescape-calc-layout', 'cards');
  try {
    await page.goto('/trades');
    for (const theme of ['dark', 'light']) {
      await page.evaluate((value) => window.localStorage.setItem('runescape-calc-theme', value), theme);
      await page.goto('/trades');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('.trades-page')).toBeVisible();
      // The flagged row is inside the scanned root, with the figure and the
      // action the scan must see - not merely seeded in the database.
      const flagged = page
        .locator('tr.data-table-row, .data-table-card')
        .filter({ hasText: FLAGGED_NOTE });
      await expect(flagged).toHaveCount(1);
      await expect(flagged.locator('.data-table-card-emphasis .rs-money')).toHaveText(
        '999,999,998,000,000,001'
      );
      // The flag on a total that cannot be shown exactly: its description is
      // text on the page, and the scan below sees it.
      const rounded = page
        .locator('tr.data-table-row, .data-table-card')
        .filter({ hasText: NON_WHOLE_NOTE });
      await expect(rounded).toHaveCount(1);
      await expect(rounded.getByText('Too large to show')).toHaveAccessibleDescription(
        /cannot be shown exactly/
      );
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

      // The flagged row's delete confirmation, which repeats its total.
      await flagged.getByRole('button', { name: /^Delete the buy/ }).click();
      const flaggedConfirm = page.getByRole('alertdialog');
      await expect(flaggedConfirm).toBeVisible();
      await settle(page);
      await scan(page, '.modal-dialog');
      await flaggedConfirm.getByRole('button', { name: 'Cancel' }).click();

      // The list after a filter: a subset, with its own summary strip. The To
      // bound keeps every row another spec recorded on the shared database's
      // clock out of the subset (a date-only To is its whole day).
      await page.getByLabel('From', { exact: true }).fill('2026-02-01');
      await page.getByLabel('To', { exact: true }).fill('2026-02-20');
      const filtered = page
        .locator('tr.data-table-row, .data-table-card')
        .filter({ hasText: AXE_NOTE });
      await expect(filtered).toHaveCount(1);
      await expect(page.getByText(/trades? match(?:es)? the current filters/)).toBeVisible();
      // The strip sums the filtered subset, not the whole log: its exact text
      // is the February trade's own figures.
      await expect(page.locator('.trades-totals')).toHaveText(
        'Bought0 gp0 buysSold7,777 gp1 sell'
      );
      await settle(page);
      await scan(page, '.trades-page');

      // The edit dialog, opened from the row and prefilled from the stored trade.
      await filtered.getByRole('button', { name: /^Edit / }).click();
      const edit = page.getByRole('dialog', { name: 'Edit trade' });
      await expect(edit).toBeVisible();
      await expect(edit.getByLabel(/^Item/)).toHaveValue(ITEM);
      await expect(edit.getByLabel(/^Quantity/)).toHaveValue('7');
      await expect(edit.getByLabel(/^Price each/)).toHaveValue('1,111');
      await expect(edit.getByLabel(/^Traded on/)).toHaveValue('2026-02-20');
      await expect(edit.getByText('7,777 gp')).toBeVisible();
      await settle(page);
      await scan(page, '.modal-dialog');
      await edit.getByRole('button', { name: 'Cancel' }).click();

      // The delete confirmation behind ConfirmModal.
      await filtered.getByRole('button', { name: /^Delete / }).click();
      const confirm = page.getByRole('alertdialog', { name: 'Delete this trade?' });
      await expect(confirm).toContainText('Sell 7 × Iron arrow for 7,777 gp');
      await settle(page);
      await scan(page, '.modal-dialog');
      await confirm.getByRole('button', { name: 'Cancel' }).click();
    }

    // The load-error state, in the light theme: the error ink and the tint no
    // other scan reads. The list request is answered with a server error.
    await page.route('**/api/trades?*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { message: 'E2E forced load failure' } })
      })
    );
    await page.goto('/trades');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const errorState = page.locator('.trades-page').getByRole('alert');
    await expect(errorState).toContainText('E2E forced load failure');
    await expect(errorState.getByRole('button', { name: 'Retry' })).toBeVisible();
    await settle(page);
    await scan(page, '.trades-page');
    await page.unroute('**/api/trades?*');
  } finally {
    removeFlaggedTrade();
    removeNonWholeTrade();
    await removeTrades(AXE_NOTE);
  }
});
