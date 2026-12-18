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

  // The caption carries the snapshot's age ("fetched just now" right after a
  // refresh, "… ago" shortly after); the two block lines render the fixed
  // clock (HH:MM for a block today, "D Mon, HH:MM" otherwise — the fixtures
  // carry fixed block times, so either form may appear).
  const caption = detail.locator('.live-prices-caption');
  await expect(caption).toHaveText(/^Live prices — reported trades · fetched /);
  const blocks = detail.locator('time.live-prices-block');
  await expect(blocks).toHaveCount(2);
  await expect(blocks.first()).toHaveText(/^Block started (\d{2}:\d{2}|[1-3]?\d [A-Za-z]{3}, \d{2}:\d{2})$/);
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

    await page.locator('.live-prices-panel').screenshot({
      path: path.join(SCREENSHOT_DIR, `item-live-prices-fresh-${theme}.png`)
    });
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `item-live-prices-${theme}.png`),
      fullPage: true
    });
  }
});

test('a stale snapshot says so and offers Refresh, in both themes', async ({ page }) => {
  await page.goto('/');
  // Backdate the backend's answer: the same panel serving a snapshot that has
  // passed the refresh interval, as after a failed refresh.
  await page.route('**/api/prices/live*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.stale = true;
    body.fetchedAt = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(body)
    });
  });

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.goto('/search?item=4151');

    const panel = page.locator('.live-prices-panel');
    await expect(panel.locator('.live-prices-stale')).toHaveText(' — may be out of date');
    await expect(panel.getByRole('button', { name: 'Refresh' })).toBeVisible();

    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('.item-detail'));
      return results.violations.map((v) => ({ id: v.id, impact: v.impact }));
    });
    const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking, JSON.stringify(violations, null, 2)).toEqual([]);

    await panel.screenshot({
      path: path.join(SCREENSHOT_DIR, `item-live-prices-stale-${theme}.png`)
    });
  }
});
