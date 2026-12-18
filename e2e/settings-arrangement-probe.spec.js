const { test, expect } = require('./fixtures');
const {
  SETTINGS_VIEWPORT,
  LAYOUT_ARRANGEMENTS,
  normaliseTracks,
} = require('./layout-arrangements');

// Regression for issue #124: the arrangement assertions pin the exact track
// list each layout owns, so a broken arrangement is rejected even when its
// display keyword or track count is unchanged.
const root = (page) => page.locator('html');
const optionList = (page) => page.locator('.settings-layout-options');

function optionTracks(page) {
  return optionList(page)
    .evaluate((el) => getComputedStyle(el).gridTemplateColumns)
    .then(normaliseTracks);
}

const brokenArrangement = {
  cards: 'grid-template-columns: 1fr;',
  ledger: 'display: grid; grid-template-columns: 1fr;',
  panels: 'grid-template-columns: 123px;',
};

test('a broken arrangement no longer matches the pinned track list', async ({ page }) => {
  await page.setViewportSize(SETTINGS_VIEWPORT);
  await page.goto('/settings');

  for (const layout of ['cards', 'ledger', 'panels']) {
    await page.getByRole('radio', { name: new RegExp(layout, 'i') }).check();
    await expect(root(page)).toHaveAttribute('data-layout', layout);
    await expect.poll(() => optionTracks(page)).toBe(LAYOUT_ARRANGEMENTS[layout]);

    // Simulate a regression in that layout's stylesheet.
    await page.addStyleTag({
      content: `html[data-layout='${layout}'] .settings-layout-options { ${brokenArrangement[layout]} }`,
    });

    expect(await optionTracks(page), `${layout} broken arrangement`).not.toBe(
      LAYOUT_ARRANGEMENTS[layout]
    );
  }
});
