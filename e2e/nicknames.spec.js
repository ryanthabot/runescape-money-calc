const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { scan } = require('./axe');

// Issue #533: the player's item nicknames end to end, through the UI alone —
// a nickname is added on the Settings page through the shared picker, found in
// Ctrl+K by it (badged), renamed in place, found by the new name, removed
// through the danger dialog, and no longer found. No raw API call: every step
// is the app's own interface, which is the point of the flow.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'nicknames');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function openPalette(page) {
  // The shortcut listener lives in a React effect: wait for the shell to mount
  // (the sidebar trigger is its visible sign) before pressing the keys.
  await expect(page.getByRole('button', { name: 'Quick find' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Global search' });
  await expect(dialog).toBeVisible();
  return dialog;
}

// axe over the open palette: the blocking violations only, as the palette's
// own spec pins them.
function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
}

test('a nickname is added on Settings, found in Ctrl+K, renamed, found by the new name, and removed', async ({
  page
}) => {
  await page.goto('/settings');
  const section = page.locator('.settings-nicknames');
  await expect(section).toBeVisible();

  // ---- Add, through the shared picker in the shared dialog -----------------
  await section.getByRole('button', { name: 'Add nickname' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a nickname' });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Find the item').fill('abyssal');
  await dialog.getByRole('button', { name: 'Search' }).click();
  const whipRow = dialog.getByRole('row', { name: /Abyssal whip/ });
  await expect(whipRow).toBeVisible();
  await whipRow.getByRole('button', { name: 'Choose this item' }).click();

  await expect(dialog.locator('.settings-nickname-pick-item')).toContainText('Abyssal whip');
  await dialog.getByLabel('Nickname', { exact: true }).fill('speed whip');
  await dialog.getByRole('button', { name: 'Save nickname' }).click();

  await expect(dialog).not.toBeVisible();
  await expect(section.locator('.success-message')).toHaveText('Saved speed whip.');
  const row = section.getByRole('row', { name: /speed whip/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText('Abyssal whip');

  // ---- Ctrl+K finds it, badged --------------------------------------------
  const palette = await openPalette(page);
  await palette.getByRole('combobox').fill('speed whip');
  const match = palette.getByRole('option', { name: /^Abyssal whip\s*Nickname$/ });
  await expect(match).toBeVisible();
  expect(
    blockingViolations(await scan(page, '.global-search', { threshold: 'all' })),
    JSON.stringify(await scan(page, '.global-search', { threshold: 'all' }), null, 2)
  ).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/search\?item=4151/);
  await expect(
    page.locator('.item-detail').getByRole('heading', { name: 'Abyssal whip' })
  ).toBeVisible();

  // ---- Rename in place ------------------------------------------------------
  await page.goto('/settings');
  await expect(section.getByRole('row', { name: /speed whip/ })).toBeVisible();
  await section.getByRole('button', { name: 'Rename speed whip' }).click();
  const renameField = page.getByLabel('Nickname', { exact: true });
  await expect(renameField).toHaveValue('speed whip');
  await renameField.fill('speed stick');
  await renameField.press('Enter');

  await expect(section.locator('.success-message')).toHaveText('Renamed to speed stick.');
  await expect(section.getByRole('row', { name: /speed stick/ })).toBeVisible();

  // The page with the renamed row, light and dark, the app's own default
  // theme (no stored key) restored afterwards.
  await page.evaluate((value) => {
    window.localStorage.setItem('runescape-calc-theme', value);
  }, 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(section.getByRole('row', { name: /speed stick/ })).toBeVisible();
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'nicknames-light.png'), fullPage: true });
  await page.evaluate((value) => {
    window.localStorage.setItem('runescape-calc-theme', value);
  }, 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(section.getByRole('row', { name: /speed stick/ })).toBeVisible();
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'nicknames-dark.png'), fullPage: true });
  await page.evaluate(() => {
    window.localStorage.removeItem('runescape-calc-theme');
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  // ---- Ctrl+K finds it by the new name, and no longer by the old -----------
  const palette2 = await openPalette(page);
  await palette2.getByRole('combobox').fill('speed stick');
  await expect(palette2.getByRole('option', { name: /^Abyssal whip\s*Nickname$/ })).toBeVisible();
  await page.keyboard.press('Escape');

  const palette3 = await openPalette(page);
  await palette3.getByRole('combobox').fill('speed whip');
  await expect(
    palette3.getByText('No items, methods or guides match “speed whip”.')
  ).toBeVisible();
  await page.keyboard.press('Escape');

  // ---- Remove, through the shared danger dialog ----------------------------
  await section.getByRole('button', { name: 'Remove speed stick' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Remove nickname?' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('Search will no longer match speed stick');
  await confirm.getByRole('button', { name: 'Remove' }).click();

  await expect(section.locator('.success-message')).toHaveText('Removed speed stick.');
  await expect(section.getByRole('row', { name: /speed stick/ })).toHaveCount(0);

  // ---- And it is gone from the palette -------------------------------------
  for (const gone of ['speed stick', 'speed whip']) {
    const palette4 = await openPalette(page);
    await palette4.getByRole('combobox').fill(gone);
    await expect(
      palette4.getByText(`No items, methods or guides match “${gone}”.`)
    ).toBeVisible();
    await page.keyboard.press('Escape');
  }
});
