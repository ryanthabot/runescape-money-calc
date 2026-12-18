const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'price-chart');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

test('screener whip drawer shows chart overlays', async ({ page }) => {
  await page.goto('/screener');
  await page.locator('tbody tr', { hasText: 'Abyssal whip' }).click();
  const drawer = page.locator('.detail-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Price history (last 90 days)')).toBeVisible();

  // 200-day MA disabled with reason
  await page.waitForSelector('button:has-text("30-day MA")', { timeout: 15000 });
  await expect(page.getByText(/Needs 200 days of history/i)).toBeVisible({ timeout: 15000 });

  // Press 30-day MA and 90-day median
  await page.getByRole('button', { name: '30-day MA' }).click();
  await page.getByRole('button', { name: '90-day median' }).click();

  // legend entries
  await expect(drawer.locator('.legend-item', { hasText: '30-day MA' })).toBeVisible();
  await expect(drawer.locator('.legend-item', { hasText: '90-day median' })).toBeVisible();
});

test('chart renders in both themes with axe scan', async ({ page }) => {
  for (const theme of ['light', 'dark']) {
    await page.goto('/');
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.goto('/screener');
    await page.waitForSelector('tbody tr', { timeout: 15000 });
    await page.locator('tbody tr', { hasText: 'Abyssal whip' }).click({ timeout: 15000 });
    await page.getByRole('button', { name: '30-day MA' }).click();
    await page.getByRole('button', { name: '90-day MA' }).click();
    await page.getByRole('button', { name: '90-day median' }).click();

    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('.detail-drawer'));
      return results.violations.map((v) => ({ id: v.id, impact: v.impact }));
    });
    const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking, JSON.stringify(violations, null, 2)).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `price-chart-${theme}.png`),
      fullPage: true
    });
  }
});