const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { request: apiRequest } = require('@playwright/test');
const { resolvePorts } = require('./ports');

// Player nicknames are set through the backend API, exactly as the (future)
// UI would; the palette must find the item by it.
const API = resolvePorts().backendUrl;

// Screenshots land in the git-ignored test-results folder; they are attached to
// the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'global-search');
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

// Runs axe over the open palette in the page and returns a serializable
// summary of its violations.
async function scanPalette(page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.global-search'));
    return results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target)
    }));
  });
}

function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
}

test('Ctrl+K opens a seed method and an item from a fresh install', async ({ page }) => {
  await page.goto('/');

  // A seed method is found before /methods has ever been visited: the palette
  // seeds the shipped methods locally.
  let dialog = await openPalette(page);
  await dialog.getByRole('combobox').fill('Smelting steel bars');
  await expect(dialog.getByRole('option', { name: /Smelting steel bars/ })).toBeVisible();
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/methods\?method=\d+/);
  await expect(
    page.locator('.method-detail').getByRole('heading', { name: 'Smelting steel bars' })
  ).toBeVisible();

  // An item from the catalogue opens the item page selected.
  dialog = await openPalette(page);
  await dialog.getByRole('combobox').fill('Abyssal whip');
  await expect(dialog.getByRole('option', { name: 'Abyssal whip' })).toBeVisible();
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/search\?item=4151/);
  await expect(
    page.locator('.item-detail').getByRole('heading', { name: 'Abyssal whip' })
  ).toBeVisible();
});

test('Ctrl+K finds an item by its community nickname', async ({ page }) => {
  await page.goto('/');

  // 'sgs' ships in the repository's community nickname file; the catalogue
  // answer is the Saradomin godsword item page.
  const dialog = await openPalette(page);
  await dialog.getByRole('combobox').fill('sgs');
  await expect(dialog.getByRole('option', { name: 'Saradomin godsword' })).toBeVisible();
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/search\?item=11698/);
  await expect(
    page.locator('.item-detail').getByRole('heading', { name: 'Saradomin godsword' })
  ).toBeVisible();
});

test('Ctrl+K finds an item by a nickname the player added', async ({ page }) => {
  const request = await apiRequest.newContext();
  const created = await request.post(`${API}/api/item_nicknames`, {
    data: { api_item_id: 4151, nickname: 'my whip' }
  });
  expect(created.status()).toBe(201);

  await page.goto('/');

  const dialog = await openPalette(page);
  await dialog.getByRole('combobox').fill('my whip');
  await expect(dialog.getByRole('option', { name: 'Abyssal whip' })).toBeVisible();
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/search\?item=4151/);
  await expect(
    page.locator('.item-detail').getByRole('heading', { name: 'Abyssal whip' })
  ).toBeVisible();
});

test('the open palette is accessible and renders in both themes', async ({ page }) => {
  await page.goto('/');

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.reload();

    await page.getByRole('button', { name: 'Quick find' }).click();
    // Scoped to the palette: the market home it opens over has a select of
    // its own (Jagex's categories), which is a combobox too.
    await page.getByRole('dialog', { name: 'Global search' }).getByRole('combobox').fill('whip');
    await expect(page.getByRole('dialog', { name: 'Global search' }).getByRole('option').first()).toBeVisible();

    const violations = await scanPalette(page);
    expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `global-search-${theme}.png`)
    });
  }
});
