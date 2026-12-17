const { test, expect } = require('./fixtures');

// The create step of the My Methods flow: build a method through the editor's
// item picker — one input picked with a Search click, one output picked with
// Enter in the picker field — then save and find it listed with both.
//
// Regression test for issue #40: the picker used to be a <form> nested inside
// the method <form>, so Search (or Enter) submitted natively in Chromium —
// the page navigated to /my-methods? and everything typed was lost. The URL
// must never change while the picker is used. (e2e/mymethods-crud.spec.js in
// PR #37 carries the fuller create-edit-duplicate-delete flow as test.fixme
// until that pull request lands.)
const NAME = 'E2E picker arrows';

test('create a custom method through the item picker', async ({ page }) => {
  await page.goto('/my-methods');
  await expect(page.locator('.my-method-list, .empty-state').first()).toBeVisible();
  await expect(page.locator('.my-method-card', { hasText: NAME })).toHaveCount(0);

  await page.locator('.page-header').getByRole('button', { name: 'New Method' }).click();

  const form = page.locator('.method-form');
  await form.getByLabel('Name *').fill(NAME);

  // Input: pick through a Search click. "Headless shaft" matches one item.
  const inputs = form.locator('.io-editor').filter({ hasText: 'Inputs' });
  await inputs.getByRole('button', { name: '+ Add item' }).click();
  const inPicker = inputs.locator('.picker-panel');
  await inPicker.getByPlaceholder('Search for an item...').fill('Headless shaft');
  await expect(page).toHaveURL(/\/my-methods$/);
  await inPicker.getByRole('button', { name: 'Search' }).click();
  await expect(inPicker.locator('.picker-result', { hasText: 'Headless shaft' })).toBeVisible();
  await expect(page).toHaveURL(/\/my-methods$/);
  await inPicker.locator('.picker-result', { hasText: 'Headless shaft' }).click();
  await expect(inputs.locator('.io-row-name')).toHaveText('Headless shaft');
  await expect(page).toHaveURL(/\/my-methods$/);

  // Output: pick through Enter in the picker field. "Iron arrow" also matches
  // "Iron arrowheads", so match exactly.
  const outputs = form.locator('.io-editor').filter({ hasText: 'Outputs' });
  await outputs.getByRole('button', { name: '+ Add item' }).click();
  const outPicker = outputs.locator('.picker-panel');
  await outPicker.getByPlaceholder('Search for an item...').fill('Iron arrow');
  await outPicker.getByPlaceholder('Search for an item...').press('Enter');
  const exactResult = outPicker
    .locator('.picker-result')
    .filter({ has: page.getByText('Iron arrow', { exact: true }) });
  await expect(exactResult).toBeVisible();
  await exactResult.click();
  await expect(outputs.locator('.io-row-name')).toHaveText('Iron arrow');
  await expect(page).toHaveURL(/\/my-methods$/);

  await form.getByRole('button', { name: 'Create Method' }).click();
  await expect(page.getByText(`Created "${NAME}".`)).toBeVisible();
  const created = page
    .locator('.my-method-card')
    .filter({ has: page.locator('.method-name', { hasText: NAME }) });
  await expect(created).toBeVisible();

  // The saved method carries both items: reopen the editor to see the rows.
  await created.getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('.method-form h3')).toHaveText(`Edit: ${NAME}`);
  await expect(
    page.locator('.io-editor').filter({ hasText: 'Inputs' }).locator('.io-row-name')
  ).toHaveText('Headless shaft');
  await expect(
    page.locator('.io-editor').filter({ hasText: 'Outputs' }).locator('.io-row-name')
  ).toHaveText('Iron arrow');
});
