const { test, expect } = require('./fixtures');
const { resolvePorts } = require('./ports');

// The theme flip and the row hover animate colours; axe reads computed
// styles, so every scan must read settled values.
test.use({ reducedMotion: 'reduce' });

// The backend this run started, as the config pinned its port.
const API = resolvePorts().backendUrl;

// The e2e suite shares one database: start from an empty watchlist, so the
// row this spec adds is the only one and its figures are exact. Seeded and
// cleared through the app's own API.
async function clearWatchlist(request) {
  const listed = await (await request.get(`${API}/api/watchlist`)).json();
  for (const item of (listed && listed.items) || []) {
    await request.delete(`${API}/api/watchlist/${item.id}`);
  }
}

// Runs axe over the whole document and returns its serious or critical
// violations.
async function scanDocument(page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const results = await window.axe.run(document);
    return results.violations
      .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.map((node) => ({ target: node.target, summary: node.failureSummary }))
      }));
  });
}

async function setTheme(page, theme) {
  await page.evaluate((value) => window.localStorage.setItem('runescape-calc-theme', value), theme);
}

test('the Watchlist: add an item, see it with its price, remove it', async ({ page }) => {
  await clearWatchlist(page.request);

  // With nothing watched the page teaches its one action.
  await page.goto('/watchlist');
  await expect(page.getByRole('heading', { name: 'Watchlist', level: 2 })).toBeVisible();
  await expect(page.getByText('Nothing watched yet')).toBeVisible();
  await expect(page.getByText('Data from the RuneScape Wiki')).toBeVisible();

  // Add through the shared picker, inside its dialog.
  await page.getByRole('button', { name: 'Add item' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add to watchlist' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Search items').fill('whip');
  await dialog.getByRole('button', { name: 'Search' }).click();
  await dialog.getByRole('button', { name: 'Watch this item' }).click();
  await expect(dialog).toHaveCount(0);

  // The row appears with its price (latest-prices.json holds 4151: 1600000),
  // saying its kind, with its note empty and its wiki page reachable.
  await expect(page.getByRole('status')).toHaveText('Added Abyssal whip to your watchlist.');
  const pageRoot = page.locator('.watchlist-page');
  await expect(pageRoot).toContainText('Abyssal whip');
  await expect(pageRoot.getByText('1,600,000', { exact: true })).toBeVisible();
  await expect(pageRoot.getByText(/Guide price \(latest\) · /)).toBeVisible();
  await expect(pageRoot.getByText('No note')).toBeVisible();
  const wiki = pageRoot.getByRole('link', { name: 'Abyssal whip on the RuneScape Wiki' });
  await expect(wiki).toHaveAttribute('href', 'https://runescape.wiki/w/Abyssal%20whip');
  await expect(wiki).toHaveAttribute('target', '_blank');
  await expect(pageRoot.getByRole('link', { name: 'Abyssal whip', exact: true })).toHaveAttribute(
    'href',
    '/search?item=4151'
  );

  // The page is accessible in both themes, the whole document.
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await page.reload();
    await expect(pageRoot.getByText('1,600,000', { exact: true })).toBeVisible();
    const violations = await scanDocument(page);
    expect(violations, `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
  }

  // Remove asks first, and the row goes.
  await page.getByRole('button', { name: 'Remove Abyssal whip from the watchlist' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByText(/Abyssal whip and its note leave your watchlist/)).toBeVisible();
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('status')).toHaveText('Removed Abyssal whip from your watchlist.');
  await expect(page.getByText('Nothing watched yet')).toBeVisible();
  // The row is gone (the status line still names it).
  await expect(pageRoot.getByRole('link', { name: 'Abyssal whip', exact: true })).toHaveCount(0);
  await expect(pageRoot.locator('.data-table-card, .data-table-row')).toHaveCount(0);
});
