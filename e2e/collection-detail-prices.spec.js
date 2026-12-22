const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { resolvePorts } = require('./ports');

// Screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'collection-detail-prices');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// The backend this run started (ports.js pins them per run).
const API = resolvePorts().backendUrl;

const COLLECTION_NAME = 'E2E collection prices set';

async function setTheme(page, theme) {
  await page.evaluate((value) => window.localStorage.setItem('runescape-calc-theme', value), theme);
  await page.reload();
}

// Runs axe over the collection detail page and returns its violations.
async function scanPage(page) {
  // Axe measures rendered colours: a scan mid-fade reads every colour as
  // blended with the background and fails them all, so let animations finish.
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.collection-detail-page'));
    return results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({
        target: node.target,
        summary: node.failureSummary,
        checks: node.any.map((check) => check.data).filter(Boolean)
      }))
    }));
  });
}

function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
}

test('collection detail ages its guide prices: each row and the total', async ({ page, request }) => {
  // Seed through the app's own API: the whip is priced from the reported-trade
  // feed (e2e/server.js answers a fresh per-item timestamp) and the nature
  // rune from the catalogue's value alone (not in latest-prices.json), so the
  // two age paths both render.
  const created = await request.post(`${API}/api/collections`, {
    data: { collection_name: COLLECTION_NAME, notes: 'Seeded by collection-detail-prices.spec.js.' }
  });
  expect(created.status()).toBe(201);
  const { collection } = await created.json();
  for (const item of [
    { item_name: 'Abyssal whip', api_item_id: 4151, quantity: 2 },
    { item_name: 'Nature rune', api_item_id: 562, quantity: 100 }
  ]) {
    const added = await request.post(`${API}/api/collections/${collection.id}/items`, { data: item });
    expect(added.status()).toBe(201);
  }

  await page.goto(`/collections/${collection.id}`);
  const rows = page.locator('.collection-item');
  await expect(rows).toHaveCount(2);

  const whip = rows.filter({ hasText: 'Abyssal whip' });
  const rune = rows.filter({ hasText: 'Nature rune' });

  // The whip: feed-priced (1,600,000 × 2). The rune: catalogue-priced from
  // the bulk module (214 × 100). The total sums both (3,200,000 + 21,400).
  await expect(whip.locator('.item-unit-price')).toHaveText('1.6m gp ea');
  await expect(whip.locator('.item-subtotal')).toHaveText('3.2m gp');
  await expect(rune.locator('.item-unit-price')).toHaveText('214 gp ea');
  await expect(rune.locator('.item-subtotal')).toHaveText('21.4k gp');
  await expect(page.locator('.grand-total-value')).toHaveText('3,221,400 gp');

  // Every priced figure carries its age as the shared chip: the whip by the
  // feed's own instant, the rune by the catalogue fetch the response named,
  // and the total by the stalest of them.
  await expect(whip.locator('.rs-data-status-text')).toHaveText(/^Live · updated /);
  await expect(rune.locator('.rs-data-status-text')).toHaveText(/^Live · updated /);
  await expect(page.locator('.total-label .rs-data-status-text')).toHaveText(/^Live · updated /);

  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await expect(whip.locator('.item-unit-price')).toHaveText('1.6m gp ea');

    const violations = await scanPage(page);
    expect(blockingViolations(violations), `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `collection-detail-prices-${theme}.png`) });
  }

  // Clean up: the suite shares one database.
  const removed = await request.delete(`${API}/api/collections/${collection.id}`);
  expect(removed.status()).toBe(200);
});
