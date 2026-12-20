const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// Screenshots land in the git-ignored test-results folder; they are attached to
// the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'table-row-links');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const WHIP_URL = 'https://runescape.wiki/w/Abyssal%20whip';

// The theme flip (and the row-hover fade) animate colours over 150ms; axe
// reads computed styles, so a scan landing mid-animation gets unjudged or
// blended colours — the existing 250ms wait only ever covered the row hover,
// not the theme flip. The app's own prefers-reduced-motion rule collapses
// every transition to 0.01ms, which makes each axe run below read settled
// values.
test.use({ reducedMotion: 'reduce' });

// Runs axe over one screen region and returns a serializable summary of its
// violations. With an index it scans that one element of the selector.
async function scanPage(page, selector, index = 0) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async ({ rootSelector, rootIndex }) => {
    const root = rootSelector ? document.querySelectorAll(rootSelector)[rootIndex] : document;
    const results = await window.axe.run(root);
    return results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target),
      summaries: violation.nodes.map((node) => node.failureSummary)
    }));
  }, { rootSelector: selector, rootIndex: index });
}

function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
}

async function setTheme(page, theme) {
  await page.evaluate((value) => {
    window.localStorage.setItem('runescape-calc-theme', value);
  }, theme);
}

// A preference set before the page's scripts run, so the first paint already
// has it (the layout is read once, at mount).
async function setPreference(page, key, value) {
  await page.addInitScript(
    ([preferenceKey, preferenceValue]) => window.localStorage.setItem(preferenceKey, preferenceValue),
    [key, value]
  );
}

// Search the whip and save it, so Saved items has a row whatever ran before.
async function saveWhip(page) {
  await page.goto('/search');
  await page.getByLabel('Search items').fill('Abyssal whip');
  await page.getByRole('button', { name: 'Search' }).click();
  // The results are the shared DataTable (a card in the Cards layout, a row
  // in the others); a row opens the item's own page.
  await page.locator('.data-table-card, .data-table-row', { hasText: 'Abyssal whip' }).first().click();
  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();
  await detail.getByRole('button', { name: 'Save Item' }).click();
  await expect(detail.getByText('Item saved successfully!')).toBeVisible();
}

test('the Screener row links the item name and the link does not open the drawer', async ({ page }) => {
  // The Screener's list is the shared DataTable: Ledger reads it as a table.
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/screener');

  const row = page.locator('.data-table-table tbody tr', { hasText: 'Abyssal whip' }).first();
  await expect(row).toBeVisible();
  const link = row.getByRole('link', { name: 'Abyssal whip' });
  await expect(row.getByRole('link')).toHaveCount(1);
  await expect(link).toHaveAttribute('href', WHIP_URL);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  const popupPromise = page.waitForEvent('popup', { timeout: 5000 }).catch(() => null);
  await link.click();
  const popup = await popupPromise;
  if (popup) await popup.close();

  await expect(page.locator('.detail-drawer')).toHaveCount(0);
});

test('the Screener and Saved items are accessible and render in both themes', async ({ page }) => {
  await saveWhip(page);

  // The scans below are only honest because reduced motion is emulated for
  // this spec; fail loudly if that ever stops being true.
  expect(
    await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ).toBe(true);

  // The Screener goes last: it sets the Ledger preference, which an init
  // script would carry into any view scanned after it.
  const views = [
    // Row actions stay at full opacity even while idle: dimming them while
    // idle pushes their text below the WCAG AA contrast floor (see
    // SavedItems.css). Hover still strengthens their colour, border and
    // background, so each row is scanned in its hovered state too. Reduced
    // motion collapses that 0.15s fade to 0.01ms, so the hover state is
    // already settled when axe reads it.
    { name: 'saved', route: '/saved', ready: '.saved-item', each: '.saved-item' },
    // Scan the changed regions (the page and the list), not the whole shell:
    // pre-existing contrast issues elsewhere on these pages are their own work.
    // The Screener's list is the shared DataTable: Ledger reads it as a table.
    {
      name: 'screener',
      route: '/screener',
      layout: 'ledger',
      ready: '.data-table-table tbody tr',
      scope: '.screener-page'
    }
  ];

  for (const view of views) {
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme);
      if (view.layout) await setPreference(page, 'runescape-calc-layout', view.layout);
      await page.goto(view.route);
      await expect(page.locator(view.ready).first()).toBeVisible();

      let violations = [];
      if (view.each) {
        const count = await page.locator(view.each).count();
        for (let index = 0; index < count; index++) {
          await page.locator(view.each).nth(index).hover();
          violations = violations.concat(await scanPage(page, view.each, index));
        }
      } else {
        violations = await scanPage(page, view.scope);
      }
      expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `${view.name}-${theme}.png`)
      });
    }
  }
});
