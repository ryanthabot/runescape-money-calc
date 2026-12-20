const { test, expect } = require('./fixtures');

// My Methods: create -> listed -> edit -> duplicate -> delete one copy through
// the confirm dialog -> the other survives -> reload shows it all persisted.
// Duplication lives on the Methods page's detail pane, so the flow hops there
// and back.
//
// The flow ran as test.fixme while the editor's picker submitted the method
// form natively (issue #40). The editor is a dialog and the picker the shared
// table now: the picker submits nothing, so the whole flow runs again.
const NAME = 'E2E arrow making';
const RENAMED = 'E2E arrow making v2';
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const dialog = (page) => page.getByRole('dialog');
const listTab = (page, label) => dialog(page).getByRole('tab', { name: new RegExp(`^${label} \\(`) });

// A method in the list, by its exact name: "X" never picks up "X (copy)" or
// "X v2". It is a table row in Ledger and Panels, a card in Cards; the notice
// above the list is neither.
const entry = (page, name) =>
  page.locator('.data-table-card, tr.data-table-row').filter({ has: page.getByText(name, { exact: true }) });

test('create, edit, duplicate and delete a custom method', async ({ page }) => {
  // ---- Create -------------------------------------------------------------
  // One shared database: the share-link spec may have imported a method
  // already, so only this test's own method must be absent.
  await page.goto('/my-methods');
  await expect(page.locator('.data-table, .empty-state').first()).toBeVisible();
  await expect(page.locator('.my-methods-page', { hasText: 'E2E arrow' })).toHaveCount(0);
  await page.locator('.page-header').getByRole('button', { name: 'New Method' }).click();
  const editor = dialog(page);
  await expect(editor).toHaveAccessibleName('New Method');
  await editor.getByLabel(/^Name/).fill(NAME);

  // Inputs: pick from the fixture catalogue through the item picker.
  await listTab(page, 'Inputs').click();
  const inputs = editor.getByRole('tabpanel', { name: /^Inputs \(/ });
  await inputs.getByRole('button', { name: 'Add item' }).click();
  const picker = inputs.locator('.item-picker');
  await picker.getByPlaceholder('Search for an item…').fill('Headless shaft');
  await picker.getByRole('button', { name: 'Search' }).click();
  await picker.getByRole('row', { name: /Headless shaft/ }).click();
  await expect(inputs.getByRole('row', { name: /Headless shaft/ })).toBeVisible();

  // Outputs: "Iron arrow" also matches "Iron arrowheads", so match exactly.
  await listTab(page, 'Outputs').click();
  const outputs = editor.getByRole('tabpanel', { name: /^Outputs \(/ });
  await outputs.getByRole('button', { name: 'Add item' }).click();
  const outPicker = outputs.locator('.item-picker');
  await outPicker.getByPlaceholder('Search for an item…').fill('Iron arrow');
  await outPicker.getByRole('button', { name: 'Search' }).click();
  await outPicker
    .getByRole('row')
    .filter({ has: page.getByText('Iron arrow', { exact: true }) })
    .click();
  await expect(outputs.getByRole('row', { name: /Iron arrow/ })).toBeVisible();

  await editor.getByLabel('Iterations / hour').fill('500');
  await editor.getByRole('button', { name: 'Create Method' }).click();

  await expect(page.getByText(`Created "${NAME}".`)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const created = entry(page, NAME);
  await expect(created).toBeVisible();
  await expect(created).toContainText('500');

  // ---- Edit name and rate -------------------------------------------------
  await created.getByRole('button', { name: 'Edit' }).click();
  await expect(dialog(page)).toHaveAccessibleName(`Edit: ${NAME}`);
  await dialog(page).getByLabel(/^Name/).fill(RENAMED);
  await dialog(page).getByLabel('Iterations / hour').fill('750');
  await dialog(page).getByRole('button', { name: 'Save Changes' }).click();

  await expect(page.getByText(`Saved changes to "${RENAMED}".`)).toBeVisible();
  await expect(entry(page, NAME)).toHaveCount(0);
  const edited = entry(page, RENAMED);
  await expect(edited).toBeVisible();
  await expect(edited).toContainText('750');

  // ---- Duplicate ----------------------------------------------------------
  await page.goto('/methods');
  await page.getByLabel('Search methods').fill(RENAMED);
  // The list is the shared DataTable: its row button opens the method in the
  // compare panel.
  const row = page.locator('.data-table-card, .data-table-row', { hasText: RENAMED }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Open this method' }).click();

  const detail = page.locator('.method-detail');
  await expect(detail.getByRole('heading', { name: RENAMED })).toBeVisible();
  await detail.getByRole('button', { name: 'Duplicate to My Methods' }).click();
  await expect(
    page.getByText(new RegExp(`Duplicated "${escapeRegExp(RENAMED)}" as "${escapeRegExp(RENAMED)} \\(copy\\)"\\.`))
  ).toBeVisible();
  // ---- Delete one copy through the confirm dialog -------------------------
  await page.goto('/my-methods');
  const original = entry(page, RENAMED);
  const copy = entry(page, `${RENAMED} (copy)`);
  await expect(original).toHaveCount(1);
  await expect(copy).toHaveCount(1);

  await copy.getByRole('button', { name: `Delete method ${RENAMED} (copy)` }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText(`"${RENAMED} (copy)" will be permanently deleted.`);
  await confirm.getByRole('button', { name: 'Delete method' }).click();

  await expect(page.getByText(`Deleted "${RENAMED} (copy)".`)).toBeVisible();
  await expect(copy).toHaveCount(0);
  await expect(original).toHaveCount(1);

  // ---- Persisted across a reload -----------------------------------------
  await page.reload();
  await expect(original).toBeVisible();
  await expect(entry(page, `${RENAMED} (copy)`)).toHaveCount(0);
  await expect(original).toContainText('750');
});
