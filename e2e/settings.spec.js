const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// Screenshots land in the git-ignored test-results folder; they are attached to
// the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'settings');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const root = (page) => page.locator('html');
const optionList = (page) => page.locator('.settings-layout-options');

function optionDisplay(page) {
  return optionList(page).evaluate((el) => getComputedStyle(el).display);
}

function optionColumns(page) {
  return optionList(page).evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
}

function styleCount(page) {
  return page.evaluate(
    () => document.querySelectorAll('style, link[rel="stylesheet"]').length
  );
}

// Routes mount with a short opacity rise (Dashboard.css `page-rise`); axe must
// read the settled colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
}

test('the layout applies at once, loads on demand and persists across a reload', async ({ page }) => {
  await page.goto('/settings');
  await expect(root(page)).toHaveAttribute('data-layout', 'cards');
  expect(await optionDisplay(page)).toBe('grid');

  // Ledger: its stylesheet is fetched on first use and the options become a
  // dense list.
  await page.getByRole('radio', { name: /Ledger/ }).check();
  await expect(root(page)).toHaveAttribute('data-layout', 'ledger');
  await expect.poll(() => optionDisplay(page)).toBe('block');
  await expect(page.getByRole('radio', { name: /Ledger/ })).toBeChecked();

  // The choice survives a restart: the inline script restores it before the
  // first paint and the provider fetches the arrangement again.
  await page.reload();
  await expect(root(page)).toHaveAttribute('data-layout', 'ledger');
  await expect(page.getByRole('radio', { name: /Ledger/ })).toBeChecked();
  await expect.poll(() => optionDisplay(page)).toBe('block');

  // Panels: choosing it fetches its stylesheets (a layout owns one per page
  // and shared component it arranges) and stacks the options in one column.
  const before = await styleCount(page);
  await page.getByRole('radio', { name: /Panels/ }).check();
  await expect(root(page)).toHaveAttribute('data-layout', 'panels');
  await expect.poll(() => styleCount(page)).toBeGreaterThan(before);
  await expect.poll(() => optionColumns(page)).toBe(1);

  // Back to the default.
  await page.getByRole('radio', { name: /Cards/ }).check();
  await expect(root(page)).toHaveAttribute('data-layout', 'cards');
  expect(await optionDisplay(page)).toBe('grid');
});

test('the Settings page is accessible in every layout', async ({ page }) => {
  await page.goto('/settings');

  async function scan() {
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document.querySelector('.settings-page'));
      return results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })),
      }));
    });
    return violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  }

  // Cards, the default layout, in both themes.
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.reload();
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    await expect(root(page)).toHaveAttribute('data-layout', 'cards');
    await settle(page);
    expect(await scan(), `Cards (${theme}) axe violations`).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `settings-cards-${theme}.png`),
      fullPage: true,
    });
  }

  // One screenshot and one scan per other layout.
  for (const layout of ['ledger', 'panels']) {
    await page.getByRole('radio', { name: new RegExp(layout, 'i') }).check();
    await expect(root(page)).toHaveAttribute('data-layout', layout);
    await settle(page);
    expect(await scan(), `${layout} axe violations`).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `settings-${layout}.png`),
      fullPage: true,
    });
  }
});
