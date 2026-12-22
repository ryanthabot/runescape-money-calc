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

// Runs axe over the Saved items page and returns its violations.
async function scanPage(page) {
  // Axe measures rendered colours: a scan mid-fade reads every colour as
  // blended with the background and fails them all, so let animations finish.
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.saved-items-page'));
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

// The e2e suite shares one database: clear the watchlist so this spec's totals
// are exactly the rows it creates itself.
async function clearSavedItems(page) {
  await page.goto('/saved');
  // Wait for the list to load: while it is a skeleton there are no rows yet.
  await expect(page.locator('.skeleton-list')).toHaveCount(0);
  const deleteButtons = page
    .locator('.saved-items-list')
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
  await clearSavedItems(page);

  // Save the Abyssal whip with quantity 2 from its deep link.
  await page.goto('/search?item=4151');
  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();
  await detail.getByLabel('Quantity', { exact: true }).fill('2');
  await detail.getByRole('button', { name: 'Save Item' }).click();
  await expect(detail.getByText('Item saved successfully!')).toBeVisible();

  // Open the watchlist from the navigation.
  await page.getByRole('link', { name: 'Saved' }).click();
  await expect(page).toHaveURL(/\/saved$/);

  // latest-prices.json holds 4151: 1600000, so 2 x 1,600,000 is 3,200,000.
  const row = page.locator('.saved-item');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Abyssal whip');
  await expect(row.locator('.item-price')).toHaveText('1,600,000 gp');
  await expect(row.locator('.item-line-total')).toHaveText('3,200,000 gp');
  await expect(page.locator('.saved-total-value')).toHaveText('3,200,000 gp');
  // The answer carries the feed's own instant for the whip, so the row and
  // the total age their figures with the shared chip (e2e/server.js answers
  // a fresh timestamp per item).
  await expect(row.locator('.rs-data-status-text')).toHaveText(/^Live · updated /);
  await expect(page.locator('.saved-total .rs-data-status-text')).toHaveText(/^Live · updated /);

  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await expect(page.locator('.item-price')).toHaveText('1,600,000 gp');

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
    await expect(page.locator('.saved-item')).toContainText('Abyssal whip');

    const violations = await scanPage(page);
    expect(blockingViolations(violations), `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `saved-items-prices-error-${theme}.png`)
    });
  }

  // Retry asks again and the prices come back.
  await page.unroute(pricesRoute);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.item-price')).toHaveText('1,600,000 gp');
});
