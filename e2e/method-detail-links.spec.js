const { test, expect } = require('./fixtures');

const NAME = 'E2E detail links';

test('method detail names are wiki links', async ({ page }) => {
  // Create a custom method from Headless shaft to Iron arrow, through the
  // editor dialog and its item picker.
  await page.goto('/my-methods');
  await page.locator('.page-header').getByRole('button', { name: 'New Method' }).click();
  const form = page.getByRole('dialog');
  await expect(form).toHaveAccessibleName('New Method');
  await form.getByLabel(/^Name/).fill(NAME);

  const listTab = (label) => form.getByRole('tab', { name: new RegExp(`^${label} \\(`) });
  const pickerOf = (label) =>
    form.getByRole('tabpanel', { name: new RegExp(`^${label} \\(`) }).locator('.item-picker');

  await listTab('Inputs').click();
  await form.getByRole('tabpanel', { name: /^Inputs \(/ }).getByRole('button', { name: 'Add item' }).click();
  const inPicker = pickerOf('Inputs');
  await inPicker.getByPlaceholder('Search for an item…').fill('Headless shaft');
  await inPicker.getByRole('button', { name: 'Search' }).click();
  await inPicker.getByRole('row', { name: /Headless shaft/ }).click();

  await listTab('Outputs').click();
  await form.getByRole('tabpanel', { name: /^Outputs \(/ }).getByRole('button', { name: 'Add item' }).click();
  const outPicker = pickerOf('Outputs');
  await outPicker.getByPlaceholder('Search for an item…').fill('Iron arrow');
  await outPicker.getByPlaceholder('Search for an item…').press('Enter');
  const exactResult = outPicker
    .getByRole('row')
    .filter({ has: page.getByText('Iron arrow', { exact: true }) });
  await expect(exactResult).toBeVisible();
  await exactResult.click();

  await form.getByRole('button', { name: 'Create Method' }).click();
  await expect(page.getByText(`Created "${NAME}".`)).toBeVisible();

  // Open its detail on Methods. The list is the shared DataTable: its row
  // button opens the method in the compare panel.
  await page.goto('/methods');
  await page.getByLabel('Search methods').fill(NAME);
  const row = page.locator('.data-table-card, .data-table-row', { hasText: NAME }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Open this method' }).click();

  const detail = page.locator('.method-detail');
  await expect(detail.getByRole('link', { name: 'Headless shaft' })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/Headless%20shaft'
  );
  await expect(detail.getByRole('link', { name: 'Iron arrow' })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/Iron%20arrow'
  );
  for (const name of ['Headless shaft', 'Iron arrow']) {
    const link = detail.getByRole('link', { name });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }

  // Criterion 4: every wiki href rendered in the detail is canonical.
  const hrefs = await detail.locator('a[href]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('href'))
  );
  for (const href of hrefs) {
    if (!href.includes('runescape.wiki')) continue;
    expect(href).toMatch(/^https:\/\/runescape\.wiki\/w\//);
    expect(href).not.toMatch(/[ ()]/);
  }
});
