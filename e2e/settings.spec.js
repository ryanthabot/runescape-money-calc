const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const {
  SETTINGS_VIEWPORT,
  LAYOUT_ARRANGEMENTS,
  normaliseTracks,
} = require('./layout-arrangements');

// Screenshots land in the git-ignored test-results folder; they are attached to
// the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'settings');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const root = (page) => page.locator('html');
const optionList = (page) => page.locator('.settings-layout-options');

// The exact track list is the arrangement the layout stylesheet owns: a wrong
// arrangement changes the list, not just how many tracks it has.
function optionTracks(page) {
  return optionList(page)
    .evaluate((el) => getComputedStyle(el).gridTemplateColumns)
    .then(normaliseTracks);
}

async function expectArrangement(page, layout) {
  await expect(root(page)).toHaveAttribute('data-layout', layout);
  await expect.poll(() => optionTracks(page)).toBe(LAYOUT_ARRANGEMENTS[layout]);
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
  await page.setViewportSize(SETTINGS_VIEWPORT);
  await page.goto('/settings');
  await expectArrangement(page, 'cards');

  // Ledger: its stylesheet is fetched on first use and the options become a
  // dense list.
  await page.getByRole('radio', { name: /Ledger/ }).check();
  await expectArrangement(page, 'ledger');
  await expect(page.getByRole('radio', { name: /Ledger/ })).toBeChecked();

  // The choice survives a restart: the inline script restores it before the
  // first paint and the provider fetches the arrangement again.
  await page.reload();
  await expectArrangement(page, 'ledger');
  await expect(page.getByRole('radio', { name: /Ledger/ })).toBeChecked();

  // Panels: choosing it adds its arrangement stylesheet(s) to the document and
  // stacks the options in one column. A layout may ship more than one
  // stylesheet (each page's arrangement loads with it), so the count only has
  // to grow; the computed style proves the Panels rules actually applied.
  const before = await styleCount(page);
  await page.getByRole('radio', { name: /Panels/ }).check();
  await expect.poll(() => styleCount(page)).toBeGreaterThan(before);
  await expectArrangement(page, 'panels');

  // Back to the default.
  await page.getByRole('radio', { name: /Cards/ }).check();
  await expectArrangement(page, 'cards');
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
