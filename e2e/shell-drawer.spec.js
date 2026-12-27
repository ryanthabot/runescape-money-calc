const { test, expect } = require('./fixtures');

// The shell's off-canvas drawer: at tablet width the sidebar is hidden behind
// the menu toggle, so it must leave the tab order while closed, and the open
// drawer must hold the focus (dashboard shell, Dashboard.js/Dashboard.css).
test.use({ reducedMotion: 'reduce', viewport: { width: 800, height: 700 } });

const focusInSidebar = (page) =>
  page.evaluate(() => document.querySelector('#app-sidebar')?.contains(document.activeElement) ?? false);

const focusedText = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'body';
    return `${el.tagName.toLowerCase()}: ${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}`;
  });

test('the closed sidebar is not in the tab order', async ({ page }) => {
  await page.goto('/settings');
  // The first tab stop is the skip link, well before the drawer.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();

  const visited = [];
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    visited.push(await focusedText(page));
    expect(await focusInSidebar(page), `tab stop ${i + 2} entered the closed sidebar: ${visited.join(' -> ')}`).toBe(false);
  }
});

test('the closed drawer leaves no serious or critical axe violation at tablet width', async ({ page }) => {
  await page.goto('/settings');
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const results = await window.axe.run(document);
    return results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }));
  });
  expect(violations).toEqual([]);
});

test('at desktop width the sidebar is the permanent navigation: Tab reaches it and traps nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.goto('/settings');

  // The skip link first, then the sidebar; it is reachable, not inert.
  await page.keyboard.press('Tab');
  const visited = [];
  let reached = false;
  for (let i = 0; i < 8 && !reached; i += 1) {
    await page.keyboard.press('Tab');
    reached = await focusInSidebar(page);
    visited.push(await focusedText(page));
  }
  expect(reached, `never reached the permanent sidebar: ${visited.join(' -> ')}`).toBe(true);

  // Reachability is half the promise, the exit the other half: the permanent
  // navigation must not trap the focus either, so carrying on from where the
  // walk stopped has to leave the sidebar for the page content. The bound
  // clears the sidebar's every stop (about twenty at desktop width, the
  // drawer test below walks the same 30) — a stray Tab cycle (#1143's class)
  // never does.
  let left = false;
  for (let i = 0; i < 30 && !left; i += 1) {
    await page.keyboard.press('Tab');
    left = !(await focusInSidebar(page));
    visited.push(await focusedText(page));
  }
  expect(left, `Tab never left the permanent sidebar: ${visited.join(' -> ')}`).toBe(true);
});

test('the open drawer takes the focus, keeps Tab inside it and hands focus back on close', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await expect.poll(() => focusInSidebar(page), { message: 'focus never moved into the open drawer' }).toBe(true);

  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press('Tab');
    expect(await focusInSidebar(page), `Tab left the open drawer at stop ${i + 1}: ${await focusedText(page)}`).toBe(true);
  }

  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Open navigation menu' })).toBeFocused();
});

test('Escape over the Quick find palette closes the palette, not the drawer behind it', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await expect.poll(() => focusInSidebar(page), { message: 'focus never moved into the open drawer' }).toBe(true);

  await page.getByRole('button', { name: 'Quick find' }).click();
  const palette = page.getByRole('dialog', { name: 'Global search' });
  await expect(palette).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  // The drawer is still open and still holds the focus.
  expect(await focusInSidebar(page)).toBe(true);

  // With the palette gone, the next Escape dismisses the drawer itself.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Open navigation menu' })).toBeFocused();
});

test('a nav link closes the drawer and the focus follows into the page', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await expect.poll(() => focusInSidebar(page), { message: 'focus never moved into the open drawer' }).toBe(true);

  await page.getByRole('link', { name: 'Search' }).click();
  await expect(page).toHaveURL(/\/search$/);
  // A navigation close, not a dismiss: the focus lands on the page the user
  // followed, not back on the menu toggle.
  await expect(page.locator('#main-content')).toBeFocused();
});

test('Escape over a page modal closes the modal, not the drawer behind it', async ({ page }) => {
  await page.goto('/trades');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await expect.poll(() => focusInSidebar(page), { message: 'focus never moved into the open drawer' }).toBe(true);

  // The drawer's backdrop covers the page, so its "Add trade" button (the
  // shared Modal) is opened by script: a real click could not reach it.
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll('button'))
      .find((el) => el.textContent.trim() === 'Add trade');
    button.click();
  });
  const editor = page.getByRole('dialog', { name: 'Add trade' });
  await expect(editor).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  // The drawer is still open and still holds the focus: the modal handed it
  // back to its opener, which sat inside the drawer.
  await expect(page.locator('#app-sidebar')).not.toHaveAttribute('inert');
  expect(await focusInSidebar(page)).toBe(true);

  // The next Escape dismisses the drawer itself.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Open navigation menu' })).toBeFocused();
});

test('a backdrop click and a toggle click close the drawer to the toggle', async ({ page }) => {
  await page.goto('/settings');
  const toggle = page.locator('.menu-toggle');

  await toggle.click();
  await expect.poll(() => focusInSidebar(page), { message: 'focus never moved into the open drawer' }).toBe(true);

  // A real click on the backdrop, right of the drawer.
  await page.mouse.click(600, 350);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();

  // A click on the toggle itself closes it too, and keeps the focus there.
  await toggle.click();
  await expect.poll(() => focusInSidebar(page), { message: 'focus never moved into the open drawer' }).toBe(true);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
});
