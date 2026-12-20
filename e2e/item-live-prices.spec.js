const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'item-live-prices');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// The item page starts its regions' reads at mount now, so an answer can land
// while the page is still rising in (a 280ms opacity animation). Every
// transition collapses to 0.01ms under reduced motion, so the scans below read
// settled colours (see table-row-links.spec.js).
test.use({ reducedMotion: 'reduce' });

test('item page shows both sides of the live market', async ({ page }) => {
  await page.goto('/search?item=4151');

  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();

  // The two sides of the market lead the page as hero tiles.
  await expect(detail.getByRole('heading', { name: 'Instant buy', exact: true })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'Instant sell', exact: true })).toBeVisible();
  await expect(detail.locator('.live-prices-value', { hasText: '69,841 gp' })).toBeVisible();
  await expect(detail.locator('.live-prices-value', { hasText: '75,000 gp' })).toBeVisible();
  await expect(page.getByText('Guide price (daily)')).toBeVisible();

  // The caption carries the snapshot's age ("fetched just now" right after a
  // refresh, "… ago" shortly after); the block lines render the fixed clock
  // (HH:MM for a block today, "D Mon, HH:MM" otherwise — the fixtures carry
  // fixed block times, so either form may appear). One block line per
  // average tile: each window's buy and sell tile.
  const caption = detail.locator('.live-prices-caption');
  await expect(caption).toHaveText(/^Live prices — reported trades · fetched /);
  const blocks = detail.locator('time.live-prices-block');
  await expect(blocks).toHaveCount(4);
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
    // A stale snapshot is the warning badge beside the caption, with its Refresh.
    await expect(panel.locator('.live-prices-stale')).toHaveText('May be out of date');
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

test('a Refresh keeps the figures on screen while it waits, asks once, and hands focus back to the panel', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.localStorage.setItem('runescape-calc-theme', 'light');
  });
  // The snapshot on screen is stale.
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
  await page.goto('/search?item=4151');

  const panel = page.locator('.live-prices-panel');
  const refresh = panel.getByRole('button', { name: 'Refresh' });
  await expect(refresh).toBeVisible();

  // The next answer is held, then comes back fresh.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let asked = 0;
  await page.route('**/api/prices/live*', async (route) => {
    asked += 1;
    await held;
    const response = await route.fetch();
    const body = await response.json();
    body.stale = false;
    body.fetchedAt = new Date().toISOString();
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(body)
    });
  });

  await refresh.focus();
  await page.keyboard.press('Enter');

  // In flight: the figures on screen are still the snapshot's, the control
  // says so, and exactly one request was made for the click.
  await expect(panel.getByRole('button', { name: 'Refreshing…' })).toBeVisible();
  await expect(panel.locator('.live-prices-value', { hasText: '69,841 gp' })).toBeVisible();
  await expect(panel.locator('.live-prices-body')).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => asked).toBe(1);
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.live-prices-panel'));
    return results.violations.map((v) => ({ id: v.id, impact: v.impact }));
  });
  const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(blocking, JSON.stringify(violations, null, 2)).toEqual([]);
  await panel.screenshot({
    path: path.join(SCREENSHOT_DIR, 'item-live-prices-refreshing-light.png')
  });

  // A fresh answer takes the notice and the control away; keyboard focus
  // stays in the panel instead of falling to the page.
  release();
  await expect(panel.locator('.live-prices-stale')).toHaveCount(0);
  await expect(panel.locator('.live-prices-value', { hasText: '69,841 gp' })).toBeVisible();
  await expect(panel).toBeFocused();
  expect(asked).toBe(1);
  await expect(panel.locator('.live-prices-caption')).toHaveText(/^Live prices — reported trades · fetched /);
  await expect(panel.locator('.live-prices-body')).not.toHaveAttribute('aria-busy', 'true');
});
