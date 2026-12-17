const { test, expect } = require('./fixtures');

// Methods list -> method detail -> share -> /share#RS3M1... -> preview ->
// import -> My Methods.
test('share a method, preview the link and import it into My Methods', async ({ page }) => {
  await page.goto('/methods');

  await page.getByLabel('Search methods').fill('Iron arrows');
  const row = page.getByRole('button', { name: /Iron arrows/ });
  await expect(row).toBeVisible();
  await row.click();

  const detail = page.locator('.method-detail');
  await expect(detail.getByRole('heading', { name: 'Iron arrows' })).toBeVisible();

  await detail.getByRole('button', { name: 'Share' }).click();
  const shareUrl = await detail.locator('.share-box input').inputValue();
  expect(shareUrl).toMatch(/\/share#RS3M1\./);

  await page.goto(shareUrl);
  const preview = page.locator('.share-preview');
  await expect(preview.locator('.preview-name')).toHaveText('Iron arrows');
  // The whole method travels in the link: its items show in the preview.
  await expect(preview).toContainText('Headless shaft');
  await expect(preview).toContainText('Iron arrow');

  await page.getByRole('button', { name: 'Save to My Methods' }).click();
  await expect(page.getByText('"Iron arrows" is now in My Methods.')).toBeVisible();

  await page.getByRole('link', { name: 'View in My Methods' }).click();
  await expect(page.locator('.my-method-list')).toContainText('Iron arrows');
});
