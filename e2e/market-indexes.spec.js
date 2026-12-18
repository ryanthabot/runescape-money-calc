const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// Screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'market-indexes');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Runs axe over the indexes strip and returns a serializable summary.
async function scanStrip(page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.market-indexes'));
    return results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target)
    }));
  });
}

function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
}

test('the indexes strip shows the six indexes with value, change, age and wiki links', async ({ page }) => {
  await page.goto('/screener');
  const strip = page.locator('.market-indexes');
  await expect(strip).toBeVisible();

  const tiles = strip.locator('.market-index-tile');
  await expect(tiles).toHaveCount(6);

  const metal = tiles.filter({ hasText: 'Metal Index' });
  await expect(metal.locator('.market-index-value')).toHaveText('298');
  await expect(metal.locator('.market-index-change')).toHaveText('+5 (+1.7%)');
  await expect(metal.locator('.market-index-change')).toHaveClass(/trend-positive/);
  await expect(metal.locator('.market-index-age')).toHaveText(/^updated (just now|.+ ago)$/);
  await expect(metal.getByRole('link', { name: 'Wiki' })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/RuneScape:Grand%20Exchange%20Market%20Watch/Metal%20Index'
  );

  const food = tiles.filter({ hasText: 'Food Index' });
  await expect(food.locator('.market-index-change')).toHaveClass(/trend-negative/);
});

test('the indexes strip is accessible and renders in both themes', async ({ page }) => {
  await page.goto('/screener');
  await expect(page.locator('.market-index-tile')).toHaveCount(6);

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.reload();
    await expect(page.locator('.market-index-tile')).toHaveCount(6);

    const violations = await scanStrip(page);
    expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `market-indexes-${theme}.png`)
    });
  }
});
