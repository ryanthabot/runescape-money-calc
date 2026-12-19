const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'data-table-showcase');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function scan(page, selector) {
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter(
      (animation) => animation.effect?.getTiming?.().iterations !== Infinity
    );
    await Promise.all(finite.map((animation) => animation.finished.catch(() => {})));
  });
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async (root) => {
    const results = await window.axe.run(document.querySelector(root));
    return results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target),
    }));
  }, selector);
}

function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
}

async function openShowcase(page, { theme }) {
  await page.goto('/components/data-table');
  await page.evaluate((nextTheme) => {
    window.localStorage.setItem('runescape-calc-theme', nextTheme);
  }, theme);
  await page.reload();
  await expect(page.locator('.dev-components')).toBeVisible();
}

test('the data-table showcase is accessible in both themes', async ({ page }) => {
  await page.goto('/components/data-table');
  await expect(page.locator('.dev-components')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Shared data table' })).toBeVisible();

  for (const theme of ['light', 'dark']) {
    await openShowcase(page, { theme });
    const violations = await scan(page, '.dev-components');
    expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `data-table-${theme}.png`),
      fullPage: true,
    });
  }
});