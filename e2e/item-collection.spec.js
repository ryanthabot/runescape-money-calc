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

  // Group it in a new collection.
  await page.goto('/collections');
  await page.locator('.page-header').getByRole('button', { name: 'Create Collection' }).click();
  await page.getByPlaceholder('Collection name').fill('E2E gear set');
  await page.getByRole('button', { name: 'Create', exact: true }).click();

  await page.getByRole('link', { name: 'E2E gear set' }).click();
  await expect(page.getByRole('heading', { name: 'E2E gear set' })).toBeVisible();

  await page.locator('.items-header').getByRole('button', { name: 'Add Item' }).click();
  const addForm = page.locator('.add-item-form');
  await addForm.getByPlaceholder('Search for items...').fill('Abyssal whip');
  await addForm.getByRole('button', { name: 'Search' }).click();
  await addForm.locator('.search-result', { hasText: 'Abyssal whip' }).click();
  await addForm.getByRole('button', { name: 'Add to Collection' }).click();

  await expect(page.locator('.items-list')).toContainText('Abyssal whip');
  await expect(page.locator('.items-header')).toContainText('Items (1)');
});
