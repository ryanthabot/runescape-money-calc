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
