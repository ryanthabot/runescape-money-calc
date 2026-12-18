const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'item-sources');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

test('item page lists the method that makes it and deep-links into the method', async ({ page }) => {
  await page.goto('/search?item=53');

  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Headless shaft' })).toBeVisible();

  const panel = page.locator('.item-sources-panel');
  await expect(panel.getByText('Where it comes from')).toBeVisible();

  const madeBy = page.locator('.item-sources-made');
  await expect(madeBy.getByText('Made by')).toBeVisible();
  await expect(madeBy.getByText('Headless shafts')).toBeVisible();

  // Following the row opens that method's detail (/methods?method=<id>).
  await madeBy.locator('.item-sources-method-link', { hasText: 'Headless shafts' }).click();
  await expect(page).toHaveURL(/\/methods\?method=\d+/);
  await expect(page.locator('.detail-title')).toHaveText('Headless shafts');
});

test('item the data does not mention shows the empty state', async ({ page }) => {
  await page.goto('/search?item=4151');

  const panel = page.locator('.item-sources-panel');
  await expect(
    panel.getByText("No shop or method in the app's data mentions this item yet")
  ).toBeVisible();
  // Neither group renders when both are empty.
  await expect(page.locator('.item-sources-sold')).toHaveCount(0);
  await expect(page.locator('.item-sources-made')).toHaveCount(0);
});

test('panel is accessible and renders in both themes', async ({ page }) => {
  await page.goto('/');

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.goto('/search?item=53');

    const panel = page.locator('.item-sources-panel');
    await expect(panel.getByText('Made by')).toBeVisible();

    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('.item-sources-panel'));
      return results.violations.map((v) => ({ id: v.id, impact: v.impact }));
    });
    const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking, JSON.stringify(violations, null, 2)).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `item-sources-${theme}.png`),
      fullPage: true
    });
  }
});
