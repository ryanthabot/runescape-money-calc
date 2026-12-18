const { test, expect } = require('./fixtures');

// Runs axe over the Calculators page and returns a serializable summary of
// its violations (the same shape the global-search spec uses).
async function scanPage(page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.calculators-page'));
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

// The Calculators page reaches the alchemiser from the nav, prices a chosen
// item with its charges and runes, and follows the editable assumption.
test('the alchemiser calculator prices an item and follows the charge assumption', async ({ page }) => {
  await page.goto('/search');
  await page.getByRole('link', { name: 'Calculators' }).click();
  await expect(page).toHaveURL(/\/calculators$/);
  await expect(page.getByRole('heading', { name: 'Calculators' })).toBeVisible();

  await page.getByLabel('Search items').fill('Abyssal whip');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.locator('.calc-picker-result', { hasText: 'Abyssal whip' }).click();

  // Figures carry their kind and age, not a bare number.
  await expect(page.getByText('Profit per hour')).toBeVisible();
  await expect(page.getByText('wiki-stated', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/guide price \(daily\)/).first()).toBeVisible();
  await expect(page.getByText('live-computed').first()).toBeVisible();

  // Over the machine's GE cap: warned, not silently priced.
  await expect(page.getByRole('alert')).toContainText('500000 gp');

  // The editable assumption: the result follows it, Reset restores the wiki default.
  const chargeInput = page.getByLabel('Machine charge cost (gp per charge)');
  await chargeInput.fill('0');
  await expect(page.getByText(/Using your assumption/)).toBeVisible();
  await page.getByRole('button', { name: 'Reset to wiki default' }).click();
  await expect(page.getByText(/Using the wiki-stated estimate/)).toBeVisible();

  // Attributed and linked back to the wiki page it documents.
  await expect(page.getByRole('link', { name: /The Alchemiser on the RuneScape Wiki/ })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/Alchemiser'
  );
  await expect(page.getByText('Data from the RuneScape Wiki')).toBeVisible();
  await expect(page.getByText('What this does not cover')).toBeVisible();

  // Accessible: no serious or critical axe violations on the screen.
  const violations = await scanPage(page);
  expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);
});
