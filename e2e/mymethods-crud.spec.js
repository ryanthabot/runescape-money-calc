const { test, expect } = require('./fixtures');

// My Methods: create -> listed -> edit -> duplicate -> delete one copy through
// the confirm dialog -> the other survives -> reload shows it all persisted.
// Duplication lives on the Methods page's detail pane, so the flow hops there
// and back.
const NAME = 'E2E arrow making';
const RENAMED = 'E2E arrow making v2';

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Exact name match: "X" must not also pick up "X (copy)" or "X v2".
const card = (page, name) =>
  page
    .locator('.my-method-card')
    .filter({ has: page.locator('.method-name', { hasText: new RegExp(`^${escapeRegExp(name)}$`) }) });

// BLOCKED by a UI defect (reported to the owner, app code untouched): in the
// My Methods editor the item picker's <form> is rendered inside the method
// <form>, so pressing its Search button (or Enter) submits the outer form
// natively — the page reloads to /my-methods? and everything typed is lost;
// no search request is ever sent. Every step from "Edit" onwards was verified
// against the real UI with the method seeded through the API. Drop `fixme`
// once the picker no longer submits the method form.
test.fixme('create, edit, duplicate and delete a custom method', async ({ page }) => {
  // ---- Create -------------------------------------------------------------
  // One shared database: the share-link spec may have imported a method
  // already, so only this test's own method must be absent.
  await page.goto('/my-methods');
  await expect(page.locator('.my-method-list, .empty-state').first()).toBeVisible();
  await expect(page.locator('.my-method-card', { hasText: 'E2E arrow' })).toHaveCount(0);
  await page.locator('.page-header').getByRole('button', { name: 'New Method' }).click();

  const form = page.locator('.method-form');
  await form.getByLabel('Name *').fill(NAME);

  // Inputs: pick from the fixture catalogue through the item picker.
  const inputs = form.locator('.io-editor').filter({ hasText: 'Inputs' });
  await inputs.getByRole('button', { name: '+ Add item' }).click();
  const picker = inputs.locator('.picker-panel');
  await picker.getByPlaceholder('Search for an item...').fill('Headless shaft');
  await picker.getByRole('button', { name: 'Search' }).click();
  await picker.locator('.picker-result', { hasText: 'Headless shaft' }).click();
  await expect(inputs.locator('.io-row-name')).toHaveText('Headless shaft');

  // Outputs: "Iron arrow" also matches "Iron arrowheads", so match exactly.
  const outputs = form.locator('.io-editor').filter({ hasText: 'Outputs' });
  await outputs.getByRole('button', { name: '+ Add item' }).click();
  const outPicker = outputs.locator('.picker-panel');
  await outPicker.getByPlaceholder('Search for an item...').fill('Iron arrow');
  await outPicker.getByRole('button', { name: 'Search' }).click();
  await outPicker
    .locator('.picker-result')
    .filter({ has: page.getByText('Iron arrow', { exact: true }) })
    .click();
  await expect(outputs.locator('.io-row-name')).toHaveText('Iron arrow');

  await form.getByLabel('Iterations / hour').fill('500');
  await form.getByRole('button', { name: 'Create Method' }).click();

  await expect(page.getByText(`Created "${NAME}".`)).toBeVisible();
  const created = card(page, NAME);
  await expect(created).toBeVisible();
  await expect(created).toContainText('500 iter/hr');

  // ---- Edit name and rate -------------------------------------------------
  await created.getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('.method-form h3')).toHaveText(`Edit: ${NAME}`);
  await page.locator('.method-form').getByLabel('Name *').fill(RENAMED);
  await page.locator('.method-form').getByLabel('Iterations / hour').fill('750');
  await page.locator('.method-form').getByRole('button', { name: 'Save Changes' }).click();

  await expect(page.getByText(`Saved changes to "${RENAMED}".`)).toBeVisible();
  await expect(card(page, NAME)).toHaveCount(0);
  const edited = card(page, RENAMED);
  await expect(edited).toBeVisible();
  await expect(edited).toContainText('750 iter/hr');

  // ---- Duplicate ----------------------------------------------------------
  await page.goto('/methods');
  await page.getByLabel('Search methods').fill(RENAMED);
  const row = page.getByRole('button', { name: new RegExp(RENAMED) });
  await expect(row).toBeVisible();
  await row.click();

  const detail = page.locator('.method-detail');
  await expect(detail.getByRole('heading', { name: RENAMED })).toBeVisible();
  await detail.getByRole('button', { name: 'Duplicate to My Methods' }).click();
  await expect(page.getByText(`Duplicated "${RENAMED}" as "${RENAMED} (copy)".`)).toBeVisible();

  // ---- Delete one copy through the confirm dialog -------------------------
  await page.goto('/my-methods');
  const original = card(page, RENAMED);
  const copy = card(page, `${RENAMED} (copy)`);
  await expect(original).toHaveCount(1);
  await expect(copy).toHaveCount(1);

  await copy.getByRole('button', { name: `Delete method ${RENAMED} (copy)` }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(`"${RENAMED} (copy)" will be permanently deleted.`);
  await dialog.getByRole('button', { name: 'Delete method' }).click();

  await expect(page.getByText(`Deleted "${RENAMED} (copy)".`)).toBeVisible();
  await expect(copy).toHaveCount(0);
  await expect(original).toHaveCount(1);

  // ---- Persisted across a reload -----------------------------------------
  await page.reload();
  await expect(page.locator('.my-method-list .my-method-card')).toHaveCount(1);
  await expect(original).toBeVisible();
  await expect(original).toContainText('750 iter/hr');
});
