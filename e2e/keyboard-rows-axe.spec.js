const { test, expect } = require('./fixtures');
const path = require('path');
const fs = require('fs');

test.use({ reducedMotion: 'reduce' });

async function scan(page, selector) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async (rootSelector) => {
    const root = rootSelector ? document.querySelector(rootSelector) : document;
    const results = await window.axe.run(root);
    return results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ id: v.id, impact: v.impact, help: v.help }));
  }, selector);
}

test('changed pages are accessible in default layout', async ({ page }) => {
  // Search
  await page.goto('/search');
  await page.getByLabel('Search items').fill('Abyssal whip');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.locator('.result-item').first().waitFor();
  expect(await scan(page, '.search-page')).toEqual([]);

  // Guides
  await page.goto('/guides');
  await page.locator('.guides-page').waitFor();
  expect(await scan(page, '.guides-page')).toEqual([]);

  // CollectionDetail
  await page.goto('/collections/4');
  await page.locator('.collection-detail-page').waitFor();
  expect(await scan(page, '.collection-detail-page')).toEqual([]);

  // MyMethods
  await page.goto('/my-methods');
  await page.locator('.my-methods-page').waitFor();
  expect(await scan(page, '.my-methods-page')).toEqual([]);
});