const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { settle, scan } = require('./axe');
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

// axe over the collection detail page: every violation, with each node's axe
// check data (the measured colours of a contrast failure), once the animations
// have finished.
const scanPage = async (page) => {
  await settle(page);
  return scan(page, '.collection-detail-page', { threshold: 'all', shape: 'nodes', checks: true });
};

function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
}

test('collection detail prices every row once and names each figure’s kind, with no row age of its own', async ({ page, request }) => {
  // Seed through the app's own API: the whip is priced from the reported-trade
  // feed (e2e/server.js answers a fresh per-item timestamp) and the nature
  // rune from the catalogue's value alone (not in latest-prices.json), so the
  // two kind paths both render.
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
  const whip = page
    .locator('.collection-detail-page .data-table-card, .collection-detail-page .data-table-row', { hasText: 'Abyssal whip' })
    .first();
  const rune = page
    .locator('.collection-detail-page .data-table-card, .collection-detail-page .data-table-row', { hasText: 'Nature rune' })
    .first();

  // The whip: feed-priced (1,600,000 × 2), named by its kind. The rune:
  // catalogue-priced from the bulk module (214 × 100), its own kind word.
  // The total sums both (3,200,000 + 21,400).
  await expect(whip).toContainText('1,600,000');
  await expect(whip).toContainText('3,200,000');
  await expect(whip).toContainText('Guide price (latest)');
  await expect(rune).toContainText('214');
  await expect(rune).toContainText('21,400');
  await expect(rune).toContainText('Guide price (daily)');
  await expect(page.locator('.collection-total-figure')).toHaveText('3,221,400 gp');

  // No row claims an age of its own: the age words belong to the page's
  // guide-prices chip, so nothing in the items region or the hero renders
  // the shared chip or a guessed age — whatever instants the answer carried.
  for (const scope of ['.collection-items', '.collection-summary']) {
    const region = page.locator(scope);
    await expect(region.locator('.rs-data-status')).toHaveCount(0);
    await expect(region).not.toContainText('Live · updated');
    await expect(region).not.toContainText('Stale ·');
  }

  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await expect(page.locator('.collection-total-figure')).toHaveText('3,221,400 gp');

    const violations = await scanPage(page);
    expect(blockingViolations(violations), `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `collection-detail-prices-${theme}.png`) });
  }

  // Clean up: the suite shares one database.
  const removed = await request.delete(`${API}/api/collections/${collection.id}`);
  expect(removed.status()).toBe(200);
});
