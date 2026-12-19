const { test, expect } = require('./fixtures');

// The create step of the My Methods flow: build a method through the editor's
// item picker — one input picked with a Search click, one output picked with
// Enter in the picker field — then save and find it listed with both.
//
// Regression test for issue #40: the picker used to be a <form> nested inside
// the method <form>, so Search (or Enter) submitted natively in Chromium —
// the page navigated to /my-methods? and everything typed was lost. The URL
// must never change while the picker is used. The editor is a dialog now and
// the picker the shared table; the picker's field still submits nothing.
const NAME = 'E2E picker arrows';

// The editor dialog and, inside it, one of the form's list tabs.
const dialog = (page) => page.getByRole('dialog');
const listTab = (page, label) => dialog(page).getByRole('tab', { name: new RegExp(`^${label} \\(`) });

// A method in the list by its name: a table row in Ledger and Panels, a card
// in Cards; the notice above the list is neither.
const entry = (page, name) =>
  page.locator('.data-table-card, tr.data-table-row').filter({ has: page.getByText(name, { exact: true }) });

async function pickThrough(page, label, term, { exact, enter } = {}) {
  await listTab(page, label).click();
  const panel = dialog(page).getByRole('tabpanel', { name: new RegExp(`^${label} \\(`) });
  await panel.getByRole('button', { name: 'Add item' }).click();
  const picker = panel.locator('.item-picker');
  await picker.getByPlaceholder('Search for an item…').fill(term);
  await expect(page).toHaveURL(/\/my-methods$/);
  if (enter) {
    await picker.getByPlaceholder('Search for an item…').press('Enter');
  } else {
    await picker.getByRole('button', { name: 'Search' }).click();
  }
  await expect(page).toHaveURL(/\/my-methods$/);
  // A row of the shared table picks the item ("Iron arrow" also matches
  // "Iron arrowheads", so an exact pick names the row by its own text).
  const row = exact
    ? picker.getByRole('row').filter({ has: page.getByText(term, { exact: true }) })
    : picker.getByRole('row', { name: new RegExp(term, 'i') });
  await expect(row).toBeVisible();
  await row.click();
  await expect(picker).toHaveCount(0);
  await expect(dialog(page).getByRole('tab', { name: new RegExp(`^${label} \\(1\\)`) })).toBeVisible();
}

test('create a custom method through the item picker', async ({ page }) => {
  await page.goto('/my-methods');
  await expect(page.locator('.data-table, .empty-state').first()).toBeVisible();
  await expect(page.locator('.my-methods-page', { hasText: NAME })).toHaveCount(0);

  await page.locator('.page-header').getByRole('button', { name: 'New Method' }).click();
  const editor = dialog(page);
  await expect(editor).toHaveAccessibleName('New Method');
  await editor.getByLabel(/^Name/).fill(NAME);

  // Input: pick through a Search click. "Headless shaft" matches one item.
  await pickThrough(page, 'Inputs', 'Headless shaft');

  // Output: pick through Enter in the picker field.
  await pickThrough(page, 'Outputs', 'Iron arrow', { exact: true, enter: true });

  await editor.getByRole('button', { name: 'Create Method' }).click();
  await expect(page.getByText(`Created "${NAME}".`)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const created = entry(page, NAME);
  await expect(created).toBeVisible();

  // The saved method carries both items: reopen the editor to see the rows.
  await created.getByRole('button', { name: 'Edit' }).click();
  await expect(dialog(page)).toHaveAccessibleName(`Edit: ${NAME}`);
  await listTab(page, 'Inputs').click();
  await expect(dialog(page).getByRole('row', { name: /Headless shaft/ })).toBeVisible();
  await listTab(page, 'Outputs').click();
  await expect(dialog(page).getByRole('row', { name: /Iron arrow/ })).toBeVisible();
});
