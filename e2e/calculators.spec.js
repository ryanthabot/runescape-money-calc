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

// Routes mount with a short opacity rise (Dashboard.css `page-rise`); axe must
// read the settled colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
}

// The machine's result strip: the region named for its answer.
const answer = (page) => page.getByRole('region', { name: 'Result' });

async function pickAbyssalWhip(page) {
  await page.getByRole('textbox', { name: 'Search items' }).fill('Abyssal whip');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  // The picker is the shared table: its row picks the item.
  await page.getByRole('row', { name: /Abyssal whip/ }).click();
  await expect(answer(page).getByText('Profit per hour')).toBeVisible();
  await settle(page);
}

// The Calculators page reaches the alchemiser from the nav, prices a chosen
// item with its charges and runes, and follows the editable assumption.
test('the alchemiser calculator prices an item and follows the charge assumption', async ({ page }) => {
  await page.goto('/search');
  await page.getByRole('link', { name: 'Calculators' }).click();
  await expect(page).toHaveURL(/\/calculators$/);
  await expect(page.getByRole('heading', { name: 'Calculators' })).toBeVisible();

  // Before anything is picked the page says what it will do and asks for the item.
  await expect(page.getByText('Pick an item to alchemise')).toBeVisible();

  await pickAbyssalWhip(page);

  // The answer is the item's: its name heads the result and links to its wiki page.
  await expect(answer(page).getByRole('heading', { name: 'Abyssal whip' })).toBeVisible();
  await expect(answer(page).getByRole('link', { name: 'Abyssal whip' })).toHaveAttribute(
    'href',
    /^https:\/\/runescape\.wiki\/w\/Abyssal(%20|_)whip$/
  );

  // The result is a strip of two figures, each with its kind.
  await expect(answer(page).getByText('Profit per item')).toBeVisible();
  await expect(answer(page).getByText('live-computed', { exact: true })).toBeVisible();

  // Figures carry their kind and age, not a bare number: on the per-item
  // table's every line.
  const working = page.getByRole('table', { name: /How the alchemiser/ });
  await expect(working.getByRole('row')).toHaveCount(9);
  await expect(page.getByText('wiki-stated', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/guide price \(daily\)/).first()).toBeVisible();

  // Over the machine's GE cap: warned, not silently priced, in the app's number format.
  await expect(page.getByRole('alert')).toContainText('500,000 gp');

  // The editable assumption starts empty on the wiki's default: the figure is
  // the field's ghost text, the hint states it, and the chip beside the label
  // names its kind.
  const chargeInput = page.getByLabel('Machine charge cost (gp per charge)');
  const kindChip = page.locator('.ds-field', { has: chargeInput }).locator('.ds-field-meta');
  await expect(chargeInput).toHaveValue('');
  await expect(chargeInput).toHaveAttribute('placeholder', '20 (wiki default)');
  await expect(page.getByText(/Using the wiki-stated estimate/)).toBeVisible();
  await expect(kindChip).toHaveText('wiki-stated');
  await expect(page.getByRole('group', { name: 'Assumptions' })).toBeVisible();

  // A short money form applies like anywhere else, and the kind follows it.
  await chargeInput.fill('500k');
  await expect(page.getByText('Using your assumption of 500,000 gp per charge')).toBeVisible();
  await expect(kindChip).toHaveText('user-entered');
  await page.getByRole('button', { name: 'Reset to wiki default' }).click();
  await expect(page.getByText(/Using the wiki-stated estimate/)).toBeVisible();
  await expect(chargeInput).toHaveValue('');
  await expect(chargeInput).toHaveAttribute('placeholder', '20 (wiki default)');
  // Reset leaves with the edit, so the focus returns to the field.
  await expect(chargeInput).toBeFocused();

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

test('a failed recalculation offers a retry and keeps the last answer', async ({ page }) => {
  await page.goto('/calculators');
  await pickAbyssalWhip(page);

  // The catalogue cannot be reached for the next answer.
  await page.route('**/api/calculators/alchemiser*', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: { message: 'The item catalogue could not be reached.', status: 502 } })
    })
  );
  await page.getByLabel('Machine charge cost (gp per charge)').fill('0');
  await expect(page.getByText('The item catalogue could not be reached.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  // The last answer stays under the error and says which charge cost it used.
  await expect(page.getByText(/These figures use 20 gp per charge/)).toBeVisible();

  // Retry asks again with what the field holds now.
  await page.unroute('**/api/calculators/alchemiser*');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await expect(page.getByText(/Using your assumption of 0 gp per charge/)).toBeVisible();
});

// The Smithing screen: a metal is chosen from the combobox, the bar heading
// names it, the ranked rows render and the route's not-covered list follows.
test('the Smithing calculator ranks a metal and lists what it does not cover', async ({ page }) => {
  await page.goto('/calculators');

  // The screen opens on bronze, the first metal.
  await expect(page.getByRole('heading', { name: /Bronze bar/ })).toBeVisible();

  // Choosing another metal fetches its own answer and renames the heading.
  await page.getByRole('combobox', { name: 'Metal' }).selectOption('iron');
  await expect(page.getByRole('heading', { name: /Iron bar/ })).toBeVisible();

  // The rows are the shared table, in the backend's best-first order.
  const ranked = page.getByRole('table', { name: 'Smithing profit ranked by profit per XP' });
  await expect(ranked.getByRole('row', { name: /Iron full helm/ }).first()).toBeVisible();

  // What the calculator does not cover is listed under its own heading.
  await expect(
    page.getByRole('heading', { name: 'What the Smithing calculator does not cover' })
  ).toBeVisible();
  await expect(page.getByText(/Smelting from ore is not covered/)).toBeVisible();
});

test('the Calculators page is accessible in both themes and every layout', async ({ page }) => {
  await page.goto('/calculators');

  for (const layout of ['cards', 'ledger', 'panels']) {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        ({ themeKey, themeValue, layoutKey, layoutValue }) => {
          window.localStorage.setItem(themeKey, themeValue);
          window.localStorage.setItem(layoutKey, layoutValue);
        },
        {
          themeKey: 'runescape-calc-theme',
          themeValue: theme,
          layoutKey: 'runescape-calc-layout',
          layoutValue: layout
        }
      );
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-layout', layout);
      await pickAbyssalWhip(page);

      await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
      const violations = await page.evaluate(async () => {
        const results = await window.axe.run(document.querySelector('.calculators-page'));
        return results.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          targets: v.nodes.map((n) => n.target)
        }));
      });
      expect(blockingViolations(violations), `${layout} (${theme}): ${JSON.stringify(violations, null, 2)}`).toEqual([]);

      // The same page with a figure the backend would refuse: the control's
      // message in place of the hint, the action beside the field, and the
      // last answer kept with its note.
      await page.getByLabel('Machine charge cost (gp per charge)').fill('2b');
      await expect(page.locator('.money-input-error')).toHaveText(
        'Enter a charge cost from 0 to 1b gp, like 20 or 19.5'
      );
      await settle(page);
      const refused = await page.evaluate(async () => {
        const results = await window.axe.run(document.querySelector('.calculators-page'));
        return results.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          targets: v.nodes.map((n) => n.target)
        }));
      });
      expect(
        blockingViolations(refused),
        `${layout} (${theme}), refused entry: ${JSON.stringify(refused, null, 2)}`
      ).toEqual([]);
    }
  }
});
