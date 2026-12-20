const { test, expect } = require('./fixtures');

// The vision's "Done overall" check: from a fresh install, a stranger can price
// an item and find a profitable method within three interactions, with no
// instructions. Each journey below counts its interactions in comments so a
// regression in step count is visible in review.

test('prices an item within three interactions from a fresh install', async ({ page }) => {
  // Landing page of a fresh install (redirects to /search).
  await page.goto('/');

  // Interaction 1: open the global search palette.
  await expect(page.getByRole('button', { name: 'Quick find' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Global search' });
  await expect(dialog).toBeVisible();

  // Interaction 2: type the item name.
  await dialog.getByRole('combobox').fill('Abyssal whip');
  await expect(dialog.getByRole('option', { name: 'Abyssal whip' })).toBeVisible();

  // Interaction 3: confirm and open the item page.
  await page.keyboard.press('Enter');

  // The price is shown with its kind (Instant buy / Instant sell / Guide price)
  // and its age (the fetched caption).
  await expect(page).toHaveURL(/\/search\?item=4151/);
  const detail = page.locator('.item-detail');
  await expect(detail.getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'Instant buy', exact: true })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'Instant sell', exact: true })).toBeVisible();
  await expect(detail.locator('.live-prices-value', { hasText: '69,841 gp' })).toBeVisible();
  await expect(detail.locator('.live-prices-caption')).toHaveText(
    /^Live prices — reported trades · fetched /
  );
  await expect(page.getByText('Guide price (daily)')).toBeVisible();
});

test('reaches a profitable method within three interactions from a fresh install', async ({ page }) => {
  // Landing page of a fresh install (redirects to /search).
  await page.goto('/');

  // Interaction 1: open the global search palette.
  await expect(page.getByRole('button', { name: 'Quick find' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Global search' });
  await expect(dialog).toBeVisible();

  // Interaction 2: type the method name.
  await dialog.getByRole('combobox').fill('Headless shafts');
  await expect(dialog.getByRole('option', { name: /Headless shafts/ })).toBeVisible();

  // Interaction 3: confirm and open the method detail.
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/methods\?method=\d+/);
  const detail = page.locator('.method-detail');
  await expect(detail.getByRole('heading', { name: 'Headless shafts' })).toBeVisible();
  // A positive profit per hour is shown (live-computed, after tax, in the
  // colour of a gain). The unit per hour is the tile's label; the figure
  // carries its sign.
  const afterTax = detail.locator('.stat', { hasText: 'Profit / hour after tax' });
  await expect(afterTax.locator('.trend-positive', { hasText: /\+[\d,]+ gp/ })).toBeVisible();
  await expect(afterTax.getByText('live-computed')).toBeVisible();
});