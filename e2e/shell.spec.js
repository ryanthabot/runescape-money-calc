const { test, expect } = require('./fixtures');

const root = (page) => page.locator('html');

// Routes mount with a short rise (Dashboard.css `page-rise`); axe must read
// the settled colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
}

// Every other spec scans one page root. The shell is on every page, so a fault
// in it is a fault everywhere and none of those scans would ever see it: this
// one scans the whole document, navigation and footer included.
async function scanDocument(page) {
  return page.evaluate(async () => {
    const results = await window.axe.run(document);
    return results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })),
      }));
  });
}

test('the shell, navigation included, has no serious or critical axe violation in either theme', async ({ page }) => {
  for (const theme of ['dark', 'light']) {
    await page.goto('/');
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.goto('/settings');
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    await expect(root(page)).toHaveAttribute('data-theme', theme);
    await settle(page);
    expect(await scanDocument(page), `${theme} axe violations`).toEqual([]);
  }
});

test('the first tab stop is a skip link that hands the focus to the page content', async ({ page }) => {
  await page.goto('/settings');
  await settle(page);

  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
  expect(new URL(page.url()).hash).toBe('#main-content');
});
