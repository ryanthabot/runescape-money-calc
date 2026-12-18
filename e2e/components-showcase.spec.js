const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// The dev-only shared-component showcase (/dev/components): renders in both
// themes and all three layouts with an axe scan, and both dialogs open and
// close. The screenshots land in the git-ignored test-results folder; they are
// attached to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'components-showcase');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Runs axe over a part of the page and returns a serializable summary.
async function scan(page, selector) {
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

async function openShowcase(page, { theme, layout }) {
  await page.goto('/dev/components');
  await page.evaluate(
    ([nextTheme, nextLayout]) => {
      window.localStorage.setItem('runescape-calc-theme', nextTheme);
      window.localStorage.setItem('runescape-calc-layout', nextLayout);
    },
    [theme, layout]
  );
  await page.reload();
  await expect(page.locator('.dev-showcase')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-layout', layout);
}

test('the component showcase is accessible in both themes and all three layouts', async ({ page }) => {
  await page.goto('/dev/components');
  await expect(page.locator('.dev-showcase')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Form controls' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Modal' })).toBeVisible();

  // Cards, the default layout, in both themes.
  for (const theme of ['light', 'dark']) {
    await openShowcase(page, { theme, layout: 'cards' });
    const violations = await scan(page, '.dev-showcase');
    expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `components-cards-${theme}.png`),
      fullPage: true,
    });
  }

  // The form sections take part in the other two layouts: one scan and one
  // screenshot each.
  for (const layout of ['ledger', 'panels']) {
    await openShowcase(page, { theme: 'light', layout });
    const violations = await scan(page, '.dev-showcase');
    expect(blockingViolations(violations), `${layout}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `components-${layout}-light.png`),
      fullPage: true,
    });
  }
});

test('the dialogs open over the whole window, are accessible, and close on Escape', async ({ page }) => {
  await openShowcase(page, { theme: 'light', layout: 'cards' });

  // The form: a labelled dialog over the sidebar too, focus on its first action.
  await page.getByRole('button', { name: 'Open modal' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a saved item' });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  const backdrop = await page.locator('.modal-backdrop').boundingBox();
  expect(backdrop).toEqual({ x: 0, y: 0, width: page.viewportSize().width, height: page.viewportSize().height });
  let violations = await scan(page, '.modal-backdrop');
  expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'components-modal-open.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The confirm: an alert dialog that hands focus back to its opener.
  const opener = page.getByRole('button', { name: 'Open confirm' });
  await opener.click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete collection?' });
  await expect(confirm).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  violations = await scan(page, '.modal-backdrop');
  expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(opener).toBeFocused();
});
