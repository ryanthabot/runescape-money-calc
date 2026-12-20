const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'item-sources');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const LAYOUTS = ['cards', 'ledger', 'panels'];

// The item page starts its regions' reads at mount now, so an answer can land
// while the page is still rising in (a 280ms opacity animation). Every
// transition collapses to 0.01ms under reduced motion, so the scans below read
// settled colours (see table-row-links.spec.js).
test.use({ reducedMotion: 'reduce' });

// The panel's content arrives with a short rise; axe must read the settled
// colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(
      document.getAnimations()
        .filter((animation) => animation.effect && animation.effect.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {}))
    )
  );
}

// axe over the panel alone: returns its serious and critical violations with
// the elements that caused them.
async function blockingViolations(page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.item-sources-panel'));
    return results.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      targets: v.nodes.map((node) => node.target)
    }));
  });
  return violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

async function savePreferences(page, theme, layout) {
  await page.evaluate(
    ([themeValue, layoutValue]) => {
      window.localStorage.setItem('runescape-calc-theme', themeValue);
      window.localStorage.setItem('runescape-calc-layout', layoutValue);
    },
    [theme, layout]
  );
}

test('item page lists the method that makes it and deep-links into the method', async ({ page }) => {
  await page.goto('/search?item=53');

  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Headless shaft' })).toBeVisible();

  const panel = page.locator('.item-sources-panel');
  await expect(panel.getByRole('heading', { name: 'Where it comes from' })).toBeVisible();

  const madeBy = page.locator('.item-sources-made');
  await expect(madeBy.getByRole('heading', { name: 'Made by' })).toBeVisible();
  await expect(madeBy.getByText('Headless shafts')).toBeVisible();
  // The method's row says how much one iteration makes.
  await expect(madeBy.getByText('per iteration')).toBeVisible();

  // Following the row opens that method's detail (/methods?method=<id>).
  await madeBy.locator('.item-sources-method-link', { hasText: 'Headless shafts' }).click();
  await expect(page).toHaveURL(/\/methods\?method=\d+/);
  await expect(page.locator('.detail-title')).toHaveText('Headless shafts');
});

test('item the data does not mention shows the empty state', async ({ page }) => {
  await page.goto('/search?item=4151');

  const panel = page.locator('.item-sources-panel');
  await expect(
    panel.getByText("No shop or method in the app's data mentions this item yet")
  ).toBeVisible();
  // Neither group renders when both are empty.
  await expect(page.locator('.item-sources-sold')).toHaveCount(0);
  await expect(page.locator('.item-sources-made')).toHaveCount(0);
});

test('panel is accessible and renders in both themes and every layout', async ({ page }) => {
  await page.goto('/');

  for (const layout of LAYOUTS) {
    for (const theme of ['light', 'dark']) {
      await savePreferences(page, theme, layout);

      // With a source, and empty.
      const views = [
        { item: 53, ready: 'Made by' },
        { item: 4151, ready: "No shop or method in the app's data mentions this item yet" }
      ];
      for (const [index, view] of views.entries()) {
        await page.goto(`/search?item=${view.item}`);
        await expect(page.locator('html')).toHaveAttribute('data-layout', layout);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

        const panel = page.locator('.item-sources-panel');
        await expect(panel.getByText(view.ready)).toBeVisible();
        await settle(page);

        expect(
          await blockingViolations(page),
          `${layout} (${theme}) item ${view.item}`
        ).toEqual([]);

        if (index === 0) {
          await panel.screenshot({
            path: path.join(SCREENSHOT_DIR, `item-sources-${layout}-${theme}.png`)
          });
        }
      }
    }
  }
});

test('loading and error states are accessible in both themes', async ({ page }) => {
  await page.goto('/');

  for (const theme of ['light', 'dark']) {
    await savePreferences(page, theme, 'cards');

    // Loading: the request is held, so the skeleton stays.
    let held = null;
    await page.route('**/api/items/*/sources', (route) => {
      held = route;
    });
    await page.goto('/search?item=53');
    await expect(page.locator('.item-sources-loading')).toBeVisible();
    expect(await blockingViolations(page), `${theme} loading`).toEqual([]);
    await page.unroute('**/api/items/*/sources');
    if (held) await held.abort().catch(() => {});

    // Error: the catalogue cannot be reached.
    await page.route('**/api/items/*/sources', (route) =>
      route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { message: 'The item catalogue could not be reached.', status: 502 }
        })
      })
    );
    await page.goto('/search?item=53');
    await expect(page.locator('.item-sources-panel').getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(await blockingViolations(page), `${theme} error`).toEqual([]);
    await page.unroute('**/api/items/*/sources');
  }
});
