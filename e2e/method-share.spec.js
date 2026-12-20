const { test, expect } = require('./fixtures');

// Methods list -> the compare panel -> share -> /share#RS3M1... -> the same
// form, read-only -> import -> My Methods.
test('share a method, preview the link and import it into My Methods', async ({ page }) => {
  await page.goto('/methods');

  await page.getByLabel('Search methods').fill('Iron arrows');
  // The list is the shared DataTable (a card in the Cards layout, a row in
  // the others); its row button opens the method in the compare panel.
  const row = page.locator('.data-table-card, .data-table-row', { hasText: 'Iron arrows' }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Open this method' }).click();

  const detail = page.locator('.method-detail');
  await expect(detail.getByRole('heading', { name: 'Iron arrows' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Iron arrows' })).toHaveAttribute('aria-selected', 'true');

  await detail.getByRole('button', { name: 'Share' }).click();
  // The link is the shared share dialog, named for the method, in a field.
  const share = page.getByRole('dialog', { name: 'Share "Iron arrows"' });
  await expect(share).toBeVisible();
  const shareUrl = await share.getByLabel('Share link').inputValue();
  expect(shareUrl).toMatch(/\/share#RS3M1\./);

  // The link opens the import page: the method's own form, read-only, with
  // the whole method inside the link.
  await page.goto(shareUrl);
  await expect(page).toHaveTitle(/RuneScape Money Calc/);
  const nameField = page.getByLabel(/^Name/);
  await expect(nameField).toBeVisible();
  await expect(nameField).toHaveValue('Iron arrows');
  await expect(nameField).toBeDisabled();
  // The one primary action is the save; nothing in the form can be edited.
  await expect(page.getByRole('button', { name: 'Save to My Methods' })).toBeVisible();
  await expect(page.locator('.ds-btn--primary')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Add item/ })).toHaveCount(0);

  // Its items show in the form's lists.
  const inputs = page.getByRole('tab', { name: /^Inputs \(/ });
  await inputs.click();
  await expect(page.getByRole('tabpanel', { name: /^Inputs \(/ })).toContainText('Headless shaft');
  const outputs = page.getByRole('tab', { name: /^Outputs \(/ });
  await outputs.click();
  await expect(page.getByRole('tabpanel', { name: /^Outputs \(/ })).toContainText('Iron arrow');

  await page.getByRole('button', { name: 'Save to My Methods' }).click();
  await expect(page.getByText('"Iron arrows" is now in My Methods.')).toBeVisible();

  await page.getByRole('link', { name: 'View in My Methods' }).click();
  const list = page.locator('.my-methods-list');
  await expect(list).toContainText('Iron arrows');
});
