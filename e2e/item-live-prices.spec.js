const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'item-live-prices');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

test('item page shows both sides of the live market', async ({ page }) => {
  await page.goto('/search?item=4151');

  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();

  await expect(page.getByText('Instant buy')).toBeVisible();
  await expect(page.getByText('Instant sell')).toBeVisible();
  await expect(detail.locator('.live-prices-value', { hasText: '69,841 gp' })).toBeVisible();
  await expect(detail.locator('.live-prices-value', { hasText: '75,000 gp' })).toBeVisible();
  await expect(page.getByText('Guide price (daily)')).toBeVisible();
  await expect(page.getByText('Live prices — reported trades')).toBeVisible();
});

test('item detail is accessible and renders in both themes', async ({ page }) => {
  await page.goto('/');

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.goto('/search?item=4151');

    const detail = page.locator('.item-detail');
    await expect(detail.getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();

    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('.item-detail'));
      return results.violations.map((v) => ({ id: v.id, impact: v.impact }));
    });
    const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking, JSON.stringify(violations, null, 2)).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `item-live-prices-${theme}.png`),
      fullPage: true
    });
  }
});