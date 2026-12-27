const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { setPreference, settle, scan } = require('./axe');

const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'item-live-prices-panels');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Issue #898: in the Panels layout the live-prices body is a three-column
// grid (styles/layouts/panels/search.css), which the loaded path fills — the
// quotes span 2, the trade averages 1. The no-data state renders the
// EmptyState as the body's only child, so it auto-places into the first
// column alone, a third of the panel's width; the issue also reports the
// loading skeleton leaving a column empty. These specs pin the row for every
// state the body can hold: loading, no data, and loaded. (The Cards and
// Ledger layouts' body is a flex column, where a squeezed row cannot arise.)

test.use({ reducedMotion: 'reduce' });

const NO_DATA_RESPONSE = () => ({
  status: 200,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify({ fetchedAt: new Date().toISOString(), stale: false, prices: {} })
});

// Preferences travel as the init script's payload (e2e/axe.js), one call per
// key — never a literal inside the script. addInitScript runs on every
// navigation AND reload, so the old usePanelsLayout pinning the theme to
// 'light' reset the theme loop's persisted 'dark' before the app remounted,
// and both no-data screenshots read light (#944). Only the layout is pinned
// here; the theme loop below persists its theme through page.evaluate, which
// a reload keeps now that nothing re-pins it — asserted, so a future pin
// fails loudly.
const usePanelsLayout = (page) => setPreference(page, 'runescape-calc-layout', 'panels');

// The body's box, its state's content box, and the grid's column gap, read
// from the live page (jsdom cannot place grid items; the geometry is the
// bug).
async function rowBoxes(page) {
  return page.evaluate(() => {
    const body = document.querySelector('.live-prices-body');
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, width: r.width };
    };
    return {
      body: rect(body),
      children: [...body.children].map((child) => ({
        tag: child.tagName.toLowerCase(),
        className: child.className,
        ...rect(child)
      })),
      gap: parseFloat(getComputedStyle(body).columnGap) || 0
    };
  });
}

test('panels: the no-data state spans the live-prices row', async ({ page }) => {
  usePanelsLayout(page);
  await page.route('**/api/prices/live*', async (route) => {
    await route.fulfill(NO_DATA_RESPONSE());
  });
  await page.goto('/search?item=4151');

  const body = page.locator('.live-prices-body');
  const empty = body.locator('.empty-state');
  await expect(empty).toBeVisible();
  await expect(empty.getByRole('heading')).toHaveText('No live trades known for this item');

  const { body: bodyBox, children } = await rowBoxes(page);
  // The EmptyState is the body's only child: it spans the row, edge to edge.
  expect(children).toHaveLength(1);
  const [emptyBox] = children;
  expect(Math.abs(emptyBox.x - bodyBox.x)).toBeLessThan(1);
  expect(Math.abs(emptyBox.width - bodyBox.width)).toBeLessThan(1);

  // The state itself, in both themes. The persisted theme must survive the
  // reload — asserted, because an init script used to reset it silently and
  // both screenshots read light (#944) — and each theme's screen must
  // axe-scan clean.
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const panel = page.locator('.live-prices-panel');
    await expect(panel.locator('.empty-state')).toBeVisible();
    await settle(page);
    await scan(page, '.item-detail');
    await panel.screenshot({
      path: path.join(SCREENSHOT_DIR, `panels-no-data-${theme}.png`)
    });
  }
});

test('panels: the loading skeleton fills the live-prices row', async ({ page }) => {
  usePanelsLayout(page);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/prices/live*', async (route) => {
    await held;
    await route.fulfill(NO_DATA_RESPONSE());
  });
  await page.goto('/search?item=4151');

  const body = page.locator('.live-prices-body');
  await expect(body.locator('ul.live-prices-quotes')).toBeVisible();
  await settle(page);
  await scan(page, '.live-prices-panel');

  await page.locator('.live-prices-panel').screenshot({
    path: path.join(SCREENSHOT_DIR, 'panels-loading.png')
  });

  const { body: bodyBox, children, gap } = await rowBoxes(page);
  // Two children, no empty column: the quotes end a gap before the averages
  // begin, and the averages end at the body's right edge.
  expect(children).toHaveLength(2);
  const [quotes, averages] = children;
  expect(quotes.x).toBeCloseTo(bodyBox.x, 0);
  expect(averages.x - (quotes.x + quotes.width)).toBeCloseTo(gap, 1);
  expect(averages.x + averages.width).toBeCloseTo(bodyBox.x + bodyBox.width, 0);

  release();
});

test('panels: the loaded path fills the live-prices row', async ({ page }) => {
  usePanelsLayout(page);
  await page.goto('/search?item=4151');

  const body = page.locator('.live-prices-body');
  await expect(body.locator('.live-prices-value', { hasText: '69,841 gp' })).toBeVisible();

  // The loaded state — real figures and links — scans clean like its
  // siblings: the one state a markup regression would break, and the one
  // this file's states never scanned (#944).
  await settle(page);
  await scan(page, '.live-prices-panel');

  const { body: bodyBox, children, gap } = await rowBoxes(page);
  // The quotes span 2 and the trade averages 1: again, no empty column.
  expect(children).toHaveLength(2);
  const [quotes, averages] = children;
  expect(quotes.x).toBeCloseTo(bodyBox.x, 0);
  expect(averages.x - (quotes.x + quotes.width)).toBeCloseTo(gap, 1);
  expect(averages.x + averages.width).toBeCloseTo(bodyBox.x + bodyBox.width, 0);
});
