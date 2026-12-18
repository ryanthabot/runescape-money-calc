const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// The dev-only shared-component showcase (/dev/components): renders in both
// themes with an axe scan, and the modal arrangement opens and closes. The
// screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'components-showcase');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Runs axe over the showcase content and returns a serializable summary.
async function scanShowcase(page, selector = '.dev-components') {
  // Axe measures rendered colours: a scan mid-fade reads every colour as
  // blended with the background and fails them all, so let animations finish.
  // The skeleton pulse loops forever — await only the finite ones.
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

test('the component showcase is accessible and renders in both themes', async ({ page }) => {
  await page.goto('/dev/components');
  await expect(page.locator('.dev-components')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Form controls' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Modal' })).toBeVisible();

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.reload();
    await expect(page.locator('.dev-components')).toBeVisible();

    const violations = await scanShowcase(page);
    expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `components-${theme}.png`),
      fullPage: true,
    });
  }

  // The modal arrangement: opens into a labelled dialog, closes on Escape.
  await page.getByRole('button', { name: 'Open modal' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a saved item' });
  await expect(dialog).toBeVisible();
  const modalViolations = await scanShowcase(page, '.modal-backdrop');
  expect(blockingViolations(modalViolations), JSON.stringify(modalViolations, null, 2)).toEqual([]);
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, 'components-modal-open.png'),
  });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
