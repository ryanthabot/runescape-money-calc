const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// Screenshots land in the git-ignored test-results folder; they are attached to
// the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'saved-items-prices');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function setTheme(page, theme) {
  await page.evaluate((value) => window.localStorage.setItem('runescape-calc-theme', value), theme);
  await page.reload();
}

// Runs axe over the whole document (the page and the shell around it) and
// returns its violations.
async function scanPage(page) {
  // Axe measures rendered colours: a scan mid-fade reads every colour as
  // blended with the background and fails them all, so let animations finish.
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const results = await window.axe.run(document);
    return results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({
        target: node.target,
        summary: node.failureSummary,
        checks: node.any.map((check) => check.data).filter(Boolean)
      }))
    }));
  });
}

function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
}

const MINUTE = 60 * 1000;

// The shell's status, answered fixed: the guide prices the saved list shows
// are the app's oldest fetch (9 minutes), its newest (the snapshot) newer,
// so the page header names their age (components/DataStatus.js). The chip's
// wording in each of its states is shell.spec.js's pin; here only this
// page's own chip is.
const STATUS = {
  last_snapshot: new Date(Date.now() - 4 * MINUTE).toISOString(),
  last_live_prices: new Date(Date.now() - 70 * MINUTE).toISOString(),
  last_guide_prices: new Date(Date.now() - 9 * MINUTE).toISOString(),
  last_refresh_failed: false
};

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

// The e2e suite shares one database: clear the saved items so this spec's
// totals are exactly the rows it creates itself.
async function clearSavedItems(page) {
  await page.goto('/saved');
  // Wait for the list to load: while it is the table's skeleton there are no
  // rows yet.
  await expect(page.locator('.saved-page .data-table-skeleton')).toHaveCount(0);
  await expect(
    page.locator('.saved-page .data-table-row, .saved-page .data-table-card, .saved-page .empty-state').first()
  ).toBeVisible();
  const deleteButtons = page
    .locator('.saved-page')
    .getByRole('button', { name: /^Delete / });
  let remaining = await deleteButtons.count();
  while (remaining > 0) {
    await deleteButtons.first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete item' }).click();
    await expect(deleteButtons).toHaveCount(remaining - 1);
    remaining -= 1;
  }
}

test('saved items show guide prices, line totals and the filtered total', async ({ page }) => {
  // The list is the shared DataTable: Ledger reads it as a table, so a row's
  // cells can each be read.
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    ['runescape-calc-layout', 'ledger']
  );
  // The shell reads the status on every page: answer it fixed, so the saved
  // list's figures are the older side and its header chip is deterministic.
  await page.route('**/api/market/status', (route) => route.fulfill(json(200, STATUS)));
  await clearSavedItems(page);

  // Save the Abyssal whip with quantity 2 from its deep link.
  await page.goto('/search?item=4151');
  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();
  await detail.getByLabel('Quantity', { exact: true }).fill('2');
  await detail.getByRole('button', { name: 'Save Item' }).click();
  await expect(detail.getByText('Item saved successfully!')).toBeVisible();

  // Open the saved list from the navigation.
  await page.getByRole('link', { name: 'Saved' }).click();
  await expect(page).toHaveURL(/\/saved$/);

  // latest-prices.json holds 4151: 1600000, so 2 x 1,600,000 is 3,200,000.
  // The unit is in each gp column's header, so a cell carries the bare figure.
  const row = page.locator('.saved-page .data-table-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Abyssal whip');
  await expect(row.getByRole('cell', { name: '1,600,000', exact: true })).toBeVisible();
  await expect(row.getByRole('cell', { name: '3,200,000', exact: true })).toBeVisible();
  await expect(row).toContainText('Guide price (latest)');
  const total = page.locator('.saved-page .rs-money--emphasis');
  await expect(total).toHaveText('3,200,000 gp');

  // The header ages the figures the page shows (vision #51): the routed
  // status's guide prices are the oldest fetch, so the chip names them. The
  // chip names the day when the fetch was not today, and the e2e clock is
  // real: accept either form, but keep the time asserted.
  const header = page.locator('.saved-page .page-header');
  await expect(header.locator('.rs-data-status')).toContainText('Guide prices');
  await expect(header.locator('.rs-data-status')).toHaveText(
    /^Guide pricesLive · updated (\d{2}:\d{2}|\d{1,2} \w{3}, \d{2}:\d{2})$/
  );

  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await expect(row.getByRole('cell', { name: '1,600,000', exact: true })).toBeVisible();

    const violations = await scanPage(page);
    expect(blockingViolations(violations), `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `saved-items-prices-${theme}.png`) });
  }

  // A blocked price request: the list stays and one inline error offers Retry.
  const pricesRoute = /\/api\/prices\?/;
  await page.route(pricesRoute, (route) => route.abort());
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(row).toContainText('Abyssal whip');
    // The figures it could not read are unknown — the price, its kind and the
    // line total — never 0, and never "not in the catalogue".
    await expect(row.getByRole('cell', { name: '—', exact: true })).toHaveCount(3);
    await expect(row).not.toContainText('Not in the catalogue');

    const violations = await scanPage(page);
    expect(blockingViolations(violations), `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `saved-items-prices-error-${theme}.png`)
    });
  }

  // Retry asks again and the prices come back.
  await page.unroute(pricesRoute);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(row.getByRole('cell', { name: '1,600,000', exact: true })).toHaveText('1,600,000');
});
