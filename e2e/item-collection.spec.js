const { test, expect } = require('./fixtures');

// Search -> item page -> save item -> create a collection -> add the item.
test('search an item, save it and add it to a collection', async ({ page }) => {
  await page.goto('/search');

  await page.getByLabel('Search items').fill('Abyssal whip');
  await page.getByRole('button', { name: 'Search' }).click();

  // The results are the shared DataTable: a card grid in the Cards layout, a
  // table in Ledger and Panels. A row (or its details button) opens the
  // item's own page, and the address names it.
  const result = page.locator('.data-table-card, .data-table-row', { hasText: 'Abyssal whip' }).first();
  await expect(result).toBeVisible();
  await result.click();
  await expect(page).toHaveURL(/\/search\?item=4151/);

  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();

  // The item drawer carries the canonical wiki link, opened externally.
  const wikiLink = detail.getByRole('link', { name: 'View on wiki' });
  await expect(wikiLink).toBeVisible();
  await expect(wikiLink).toHaveAttribute('href', /^https:\/\/runescape\.wiki\//);
  await expect(wikiLink).toHaveAttribute('target', '_blank');

  await detail.getByRole('button', { name: 'Save Item' }).click();
  await expect(detail.getByText('Item saved successfully!')).toBeVisible();

  // Group it in a new collection, from the list's one primary action.
  await page.goto('/collections');
  await page.getByRole('button', { name: 'New collection' }).first().click();
  const create = page.getByRole('dialog', { name: 'New collection' });
  await create.getByLabel('Collection name').fill('E2E gear set');
  await create.getByRole('button', { name: 'Create collection' }).click();

  // The collection is a row of the shared table; its name opens its page.
  const row = page.locator('.data-table-card, .data-table-row', { hasText: 'E2E gear set' }).first();
  await expect(row).toBeVisible();
  await row.getByRole('link', { name: 'E2E gear set' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'E2E gear set' })).toBeVisible();

  // Add the item through the shared picker in the dialog.
  await page.getByRole('button', { name: 'Add item' }).first().click();
  const add = page.getByRole('dialog', { name: 'Add item' });
  await add.getByLabel('Search items').fill('Abyssal whip');
  await add.getByRole('button', { name: 'Search', exact: true }).click();
  await add.getByRole('button', { name: 'Choose this item' }).first().click();
  await add.getByLabel('Quantity').fill('2');
  await add.getByRole('button', { name: 'Add to collection' }).click();

  const items = page.locator('.collection-detail-page');
  await expect(items).toContainText('Abyssal whip');
  // One row (its quantity is two units), counted by the Items region.
  await expect(items.getByText('1 item', { exact: true })).toBeVisible();
});
