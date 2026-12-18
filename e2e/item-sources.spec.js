const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'item-sources');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// The e2e backend's port (3103 unless a local config overrides it).
const BACKEND_URL = process.env.E2E_BACKEND_URL || 'http://127.0.0.1:3103';

// Runs the app's own storeline harvest against the mocked wiki (which serves
// two Headless shaft shop lines) so the panel has a Sold by group, the same
// way the app fills the table in real use.
async function harvestShopLines(request) {
  const start = await request.post(`${BACKEND_URL}/api/shops/harvest`);
  expect([202, 409]).toContain(start.status()); // 409: a cold start already kicked one
  for (let i = 0; i < 100; i++) {
    const status = await request.get(`${BACKEND_URL}/api/shops/harvest-status`);
    const body = await status.json();
    if (body.status === 'done') return body;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('shop harvest never finished');
}

test('the item page lists the method that makes the item and follows its deep link', async ({ page }) => {
  await page.goto('/search?item=53');

  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Headless shaft' })).toBeVisible();

  const panel = detail.locator('.item-sources-panel');
  await expect(panel.getByText('Made by')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Headless shafts' })).toBeVisible();

  await panel.getByRole('link', { name: 'Headless shafts' }).click();
  await expect(page).toHaveURL(/\/methods\?method=\d+/);
  await expect(page.getByRole('heading', { name: 'Headless shafts' })).toBeVisible();
});

test('the item page shows the empty state when no shop or method mentions the item', async ({ page }) => {
  await page.goto('/search?item=4151'); // no storeline row and no method makes a whip

  const panel = page.locator('.item-sources-panel');
  await expect(panel.getByText("No shop or method in the app's data mentions this item yet")).toBeVisible();
  await expect(panel.getByText('Sold by')).toHaveCount(0);
  await expect(panel.getByText('Made by')).toHaveCount(0);
});

test('the panel renders in both themes and is free of serious or critical axe violations', async ({ page, request }) => {
  const harvest = await harvestShopLines(request);
  expect(harvest.imported).toBe(2); // both Headless shaft shop lines

  for (const theme of ['light', 'dark']) {
    await page.goto('/');
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);

    await page.goto('/search?item=53');
    const panel = page.locator('.item-sources-panel');
    await expect(panel.getByText('Sold by')).toBeVisible();
    await expect(panel.getByText('Made by')).toBeVisible();
    await expect(panel.getByText("Bob's Brilliant Arrows")).toBeVisible();
    await expect(panel.getByText('1000 in stock')).toBeVisible();
    await expect(panel.getByText('infinite stock')).toBeVisible();
    await expect(panel.getByText(/harvested .* ago/)).toBeVisible();

    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('.item-sources-panel'));
      return results.violations.map((v) => ({ id: v.id, impact: v.impact }));
    });
    const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking, JSON.stringify(violations, null, 2)).toEqual([]);

    await panel.screenshot({ path: path.join(SCREENSHOT_DIR, `item-sources-${theme}.png`) });

    await page.goto('/search?item=4151');
    const emptyPanel = page.locator('.item-sources-panel');
    await expect(
      emptyPanel.getByText("No shop or method in the app's data mentions this item yet")
    ).toBeVisible();
    await emptyPanel.screenshot({ path: path.join(SCREENSHOT_DIR, `item-sources-empty-${theme}.png`) });
  }
});
