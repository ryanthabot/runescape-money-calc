const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// Screenshots land in the git-ignored test-results folder; they are attached to
// the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'shop-deals');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Routes mount with a short opacity rise (Dashboard.css `page-rise`); axe must
// read the settled colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
}

// Every shop API call the page makes, by exact path. The mocked backend serves
// an empty storeline bucket, so the page renders its empty state.
function countShopCalls(page) {
  const counts = { deals: 0, harvest: 0, status: 0 };
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/shops/deals') counts.deals += 1;
    else if (pathname === '/api/shops/harvest') counts.harvest += 1;
    else if (pathname === '/api/shops/harvest-status') counts.status += 1;
  });
  return counts;
}

test('shop deals serve the empty state from disk, poll nothing and harvest on demand', async ({ page }) => {
  test.setTimeout(90_000);
  const counts = countShopCalls(page);

  await page.goto('/shops');
  await expect(page.getByRole('heading', { name: 'Shop Deals' })).toBeVisible();

  // The read serves what is on disk: an empty table renders the empty state
  // with its harvest button instead of kicking a harvest of its own.
  const emptyTitle = page.getByRole('heading', { name: 'No shop prices yet' });
  await expect(emptyTitle).toBeVisible();
  const harvestButton = page.getByRole('button', { name: 'Harvest shop prices' });
  await expect(harvestButton).toBeVisible();
  expect(counts.harvest).toBe(0);

  // Let the mount burst finish (React StrictMode double-mounts in dev, so the
  // mount read may be issued twice), then prove the page stops reading.
  await expect.poll(() => counts.deals).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const idle = { ...counts };
  expect(counts).toEqual(idle);

  // Idle: no list re-read and none of the five-second status polling that
  // used to pair with the auto-harvesting read.
  await page.waitForTimeout(6500);
  expect(counts).toEqual(idle);

  // The button flow: one post, the progress line, then the status poll sees
  // the run done, reloads the list exactly once and brings the button back.
  const beforeFlow = { ...counts };
  await harvestButton.click();
  await expect(page.locator('.harvest-progress')).toBeVisible();
  await expect(page.locator('.harvest-progress')).toContainText('Harvesting shop prices');
  expect(counts.harvest - beforeFlow.harvest).toBe(1);

  await expect
    .poll(() => counts.deals, { timeout: 10_000 })
    .toBe(beforeFlow.deals + 1); // exactly one reload, not a loop
  await expect(page.locator('.harvest-progress')).toHaveCount(0);
  await expect(harvestButton).toBeEnabled();
  expect(counts.harvest - beforeFlow.harvest).toBe(1);

  // Idle again: the harvest ended, so the polling stopped with it.
  const afterFlow = { ...counts };
  await page.waitForTimeout(6500);
  expect(counts).toEqual(afterFlow);

  // Evidence: the empty state in both themes, axe-checked like the other specs.
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => window.localStorage.setItem('runescape-calc-theme', value), theme);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(emptyTitle).toBeVisible();
    await settle(page);
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('.shop-deals-page'));
      return results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary }))
      }));
    });
    const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking, `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `shop-deals-empty-${theme}.png`),
      fullPage: true
    });
  }
});
