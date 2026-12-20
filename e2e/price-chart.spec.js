const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'price-chart');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Opens the whip's drawer from the Screener's list. The list is the shared
// DataTable: a card grid in the Cards layout, a table in Ledger and Panels.
// The details button is the one control every arrangement has.
async function openWhipDrawer(page) {
  await page.goto('/screener');
  const whip = page
    .locator('.data-table-card, .data-table-row', { hasText: 'Abyssal whip' })
    .first();
  await expect(whip).toBeVisible({ timeout: 15000 });
  await whip.locator('.data-table-details').click({ timeout: 15000 });
  const drawer = page.locator('.detail-drawer');
  await expect(drawer).toBeVisible();
  return drawer;
}

test('screener whip drawer shows chart overlays', async ({ page }) => {
  const drawer = await openWhipDrawer(page);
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
    const drawer = await openWhipDrawer(page);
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

test('the chart reads a day under the pointer and under the arrow keys', async ({ page }) => {
  await openWhipDrawer(page);
  await page.getByRole('button', { name: '30-day MA' }).click();

  const chart = page.locator('.history-chart-svg');
  const legend = page.locator('.history-chart-legend');
  const tag = page.locator('.chart-date-text');
  const crosshair = page.locator('.chart-crosshair');
  const announced = page.locator('.history-chart [role="status"]');
  // The legend reads the latest day at rest; nothing is probed.
  const atRest = await legend.textContent();
  const latestDay = await chart.locator('text.chart-text[text-anchor="end"]').last().textContent();
  await expect(crosshair).toHaveCount(0);
  await expect(tag).toHaveCount(0);

  // Most of the way along: the crosshair, a date tag on the axis, a marker on
  // the average, and the legend reading that day instead.
  const box = await chart.boundingBox();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4);
  await expect(crosshair).toHaveCount(1);
  await expect(tag).toHaveText(/^[A-Z][a-z]{2,3} \d{1,2}$/);
  expect(await tag.textContent()).not.toBe(latestDay);
  await expect(legend).not.toHaveText(atRest);
  await expect(page.locator('.chart-probe-dot')).toHaveCount(1);

  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.detail-drawer'));
    return results.violations.map((v) => ({ id: v.id, impact: v.impact }));
  });
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await page.locator('.detail-drawer').screenshot({
    path: path.join(SCREENSHOT_DIR, 'price-chart-hover.png')
  });

  // Leaving the chart puts the latest day back.
  await page.mouse.move(box.x + box.width / 2, box.y - 24);
  await expect(crosshair).toHaveCount(0);
  await expect(legend).toHaveText(atRest);

  // Keyboard: focus lands on the latest day, an arrow key steps back a day and
  // the screen-reader readout names it.
  await chart.focus();
  await expect(crosshair).toHaveCount(1);
  await expect(tag).toHaveText(latestDay);
  await page.keyboard.press('ArrowLeft');
  await expect(tag).not.toHaveText(latestDay);
  await expect(announced).toContainText('price');

  // Leaving the chart puts the latest day back.
  await page.getByRole('button', { name: '30-day MA' }).focus();
  await expect(crosshair).toHaveCount(0);
  await expect(legend).toHaveText(atRest);
});