const { test, expect } = require('./fixtures');
const { resolvePorts } = require('./ports');

// The theme flip and the row hover animate colours; axe reads computed
// styles, so every scan must read settled values.
test.use({ reducedMotion: 'reduce' });

// The backend this run started, as the config pinned its port.
const API = resolvePorts().backendUrl;

const NAME = 'E2E collection';
const RENAMED = 'E2E collection, renamed';

// The e2e suite shares one database: start from an empty list of collections,
// so the empty state and the counts below are exact. Seeded and cleared
// through the app's own API.
async function clearCollections(request) {
  const listed = await (await request.get(`${API}/api/collections`)).json();
  for (const collection of listed.collections || []) {
    await request.delete(`${API}/api/collections/${collection.id}`);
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

// Adds one item through the shared picker in the dialog.
async function addItem(page, name, quantity) {
  await page.getByRole('button', { name: 'Add item' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add item' });
  await dialog.getByLabel('Search items').fill(name);
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await dialog.getByRole('button', { name: 'Choose this item' }).first().click();
  await dialog.getByLabel('Quantity').fill(String(quantity));
  await dialog.getByRole('button', { name: 'Add to collection' }).click();
  await expect(dialog).toHaveCount(0);
}

test('a collection: create it, add items, edit one, reorder, remove, note it, rename it, delete it', async ({
  page
}) => {
  await clearCollections(page.request);

  // With nothing yet the page teaches its one action, in its header's place.
  await page.goto('/collections');
  await expect(page.getByRole('heading', { level: 2, name: 'Collections' })).toBeVisible();
  await expect(page.getByText('No collections yet')).toBeVisible();
  await expect(page.locator('.page-actions')).toHaveCount(0);

  // Create it from the dialog.
  await page.getByRole('button', { name: 'New collection' }).click();
  const create = page.getByRole('dialog', { name: 'New collection' });
  await expect(create).toBeVisible();
  await create.getByLabel('Collection name').fill(NAME);
  await create.getByRole('button', { name: 'Create collection' }).click();
  await expect(page.getByText(`Created ${NAME}.`)).toBeVisible();
  await expect(page.locator('.page-actions')).toBeVisible();

  // Its row: no items yet, so no total.
  const row = page.locator('.data-table-card, .data-table-row', { hasText: NAME }).first();
  await expect(row).toBeVisible();
  await expect(row.getByText('No items')).toBeVisible();
  await row.getByRole('link', { name: NAME }).click();
  await expect(page.getByRole('heading', { level: 2, name: NAME })).toBeVisible();
  await expect(page.getByText('No items in this collection yet')).toBeVisible();

  // Add an item: the total is its line total at the guide price.
  await addItem(page, 'Abyssal whip', 2);
  await expect(page.locator('.collection-total-figure')).toContainText('3,200,000 gp');
  await expect(page.getByText('At guide prices, every item counted')).toBeVisible();

  // Edit its quantity in place: the total follows.
  await page.getByRole('button', { name: 'Edit quantity for Abyssal whip' }).click();
  const quantity = page.getByLabel('Quantity');
  await expect(quantity).toHaveValue('2');
  await quantity.fill('3');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Quantity saved for Abyssal whip.')).toBeVisible();
  await expect(page.locator('.collection-total-figure')).toContainText('4,800,000 gp');

  // A second item, then a move: the order is the player's.
  await addItem(page, 'Nature rune', 100);
  await expect(page.locator('.collection-total-figure')).toContainText('4,821,400 gp');
  await page.getByRole('button', { name: 'Move Nature rune up' }).click();
  await expect(page.getByText('Nature rune moved up.')).toBeVisible();
  await expect(page.locator('.collection-detail-page .data-table-card, .collection-detail-page .data-table-row').first()).toContainText('Nature rune');

  // Remove the second item, behind the question.
  await page.getByRole('button', { name: 'Remove Nature rune from the collection' }).click();
  const remove = page.getByRole('alertdialog');
  await expect(remove.getByText(/Nature rune leaves this collection/)).toBeVisible();
  await remove.getByRole('button', { name: 'Remove item' }).click();
  await expect(page.getByText('Removed Nature rune from the collection.')).toBeVisible();
  await expect(page.locator('.collection-total-figure')).toContainText('4,800,000 gp');

  // The notes, edited in place.
  await page.getByRole('button', { name: 'Add notes' }).click();
  await page.getByLabel('Notes').fill('Whip first, then the runes.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Notes saved.')).toBeVisible();
  await expect(page.getByText('Whip first, then the runes.')).toBeVisible();

  // The page is accessible in both themes, the whole document.
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await page.reload();
    await expect(page.locator('.collection-total-figure')).toContainText('4,800,000 gp');
    const violations = await scanDocument(page);
    expect(violations, `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
  }

  // Rename it from the list, then delete it behind the question.
  await page.goto('/collections');
  await page.getByRole('button', { name: `Rename ${NAME}` }).click();
  const rename = page.getByRole('dialog', { name: 'Rename collection' });
  await rename.getByLabel('Collection name').fill(RENAMED);
  await rename.getByRole('button', { name: 'Rename' }).click();
  await expect(page.getByText(`Renamed to ${RENAMED}.`)).toBeVisible();

  await page.getByRole('button', { name: `Delete ${RENAMED}` }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByText(new RegExp(`permanently deletes ${RENAMED}`))).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete collection' }).click();
  await expect(page.getByText(`Deleted ${RENAMED}.`)).toBeVisible();
  await expect(page.getByText('No collections yet')).toBeVisible();

  const violations = await scanDocument(page);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
});
