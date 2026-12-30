const { test, expect } = require('./fixtures');
const { settle, scan } = require('./axe');
const path = require('path');
const { dataDir } = require('./data-dir');

// The from-scratch smithing view reads the harvested recipes out of the
// methods table; this spec seeds one row through the app's own database layer
// (the guides specs' pattern) in this run's throwaway directory only, and
// deletes it after itself — the shared database must not leak it into the
// methods specs that follow.
if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
  throw new Error(
    `Refusing to seed a recipe row: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`
  );
}
process.env.RS_CALC_DATA_DIR = dataDir;
const { run } = require('../backend/src/models/database');

function blockingViolations(violations) {
  return violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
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
  // table's every line. The recorded feed's trades are older than the basis's
  // 15-minute window, so every price here is the guide price's, worded
  // through the shared price kinds.
  const working = page.getByRole('table', { name: /How the alchemiser/ });
  await expect(working.getByRole('row')).toHaveCount(9);
  await expect(page.getByText('wiki-stated', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Guide price \(daily\) · /).first()).toBeVisible();

  // The price basis (issue #1514) in the page header: the Guide prices badge
  // and the one-sentence note under it, as Methods carries — and the Sources
  // and limits state the rule in the API's own sentence.
  const header = page.locator('.page-header');
  await expect(header.locator('.rs-badge', { hasText: 'Guide prices' })).toHaveAttribute(
    'data-basis',
    'guide'
  );
  await expect(
    page.locator('.rs-note', { hasText: 'Guide prices: no item had a trade in the last 15 minutes' })
  ).toBeVisible();
  await expect(page.getByText(/Inputs are priced at the instant-buy price \(what a buyer paid\)/).first()).toBeVisible();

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
  const violations = await scan(page, '.calculators-page', { threshold: 'all' });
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
// The from-scratch view reads the harvested ore → bar recipes out of the
// methods table, and no harvest runs in the mocked e2e backend — so this test
// seeds one recorded recipe row through the app's own database layer (the
// guides specs' pattern) and deletes it after, in this run's throwaway
// directory only. The run's catalogue fixture prices no steel items, so the
// row renders the honest unpriced shape: its ores and stated XP in place, an
// em dash for every figure the catalogue cannot price — the wiring is what
// the screen pins here; the arithmetic is Jest's (smithingFromScratch.test.js).
const testSlug = 'wr-e2e-steel-bar';
function seedSteelRecipe() {
  run(
    `INSERT INTO methods (slug, name, skill, category, members, requirements, inputs, outputs,
       base_xp, wiki_url, source, wiki_page, wiki_page_id, variant_key)
     VALUES (?, 'Steel bar', 'Smithing', 'production', 0, ?, ?, ?, 17.5,
       'https://runescape.wiki/w/Steel_bar', 'wiki-recipe', 'Steel bar', NULL, 'e2e-steel')`,
    [
      testSlug,
      JSON.stringify([{ type: 'skill', label: 'Smithing 30' }]),
      JSON.stringify([
        { id: 440, name: 'Iron ore', quantity: 1 },
        { id: 453, name: 'Coal', quantity: 2 }
      ]),
      JSON.stringify([{ id: 2353, name: 'Steel bar', quantity: 1 }])
    ]
  );
}

function deleteSeededSteelRecipe() {
  run('DELETE FROM methods WHERE slug = ?', [testSlug]);
}

test('the Smithing calculator ranks a metal, serves the smelting step and lists what it does not cover', async ({ page }) => {
  seedSteelRecipe();
  try {
    await page.goto('/calculators');

    // The screen opens on bronze, the first metal.
    await expect(page.getByRole('heading', { name: /Bronze bar/ })).toBeVisible();

    // Choosing another metal fetches its own answer and renames the heading.
    await page.getByRole('combobox', { name: 'Metal' }).selectOption('steel');
    await expect(page.getByRole('heading', { name: /Steel bar/ })).toBeVisible();

    // The rows are the shared table, in the backend's best-first order, each
    // row carrying what it is priced on and how old (the Kind · age column:
    // the em dash here, the run's catalogue pricing no steel item).
    const ranked = page.getByRole('table', { name: 'Smithing profit ranked by profit per XP' });
    await expect(ranked.getByRole('row', { name: /Steel sword/ }).first()).toBeVisible();
    await expect(ranked.getByRole('columnheader', { name: /Kind · age/ })).toBeVisible();

    // The caption says what every figure is priced on: the answer's own basis.
    const caption = page.locator('.calc-smithing .calc-caption').first();
    await expect(caption).toContainText(/Guide prices: .*every figure uses the daily guide price\./);
    await expect(caption).toContainText('Profit figures: live-computed.');

    // Beside buying bars, the from-scratch view prices the stored ore → bar
    // recipe: the ores name their quantities even where this run's catalogue
    // prices none of them.
    const smelting = page.getByRole('table', { name: 'Smelting from ore ranked by profit per XP' });
    const barRow = smelting.getByRole('row', { name: /Steel bar/ });
    await expect(barRow).toBeVisible();
    await expect(barRow.getByText('1 × Iron ore, 2 × Coal')).toBeVisible();

    // The route states the furnace's failure-free assumption beside the table.
    await expect(page.getByText(/never fails/i)).toBeVisible();

    // What the calculator does not cover is listed under its own heading —
    // smelting is priced now, so the list no longer declares it uncovered.
    await expect(
      page.getByRole('heading', { name: 'What the Smithing calculator does not cover' })
    ).toBeVisible();
    await expect(page.getByText(/Smelting from ore is not covered/)).toHaveCount(0);
  } finally {
    deleteSeededSteelRecipe();
  }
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

      const violations = await scan(page, '.calculators-page', { threshold: 'all' });
      expect(blockingViolations(violations), `${layout} (${theme}): ${JSON.stringify(violations, null, 2)}`).toEqual([]);

      // The same page with a figure the backend would refuse: the control's
      // message in place of the hint, the action beside the field, and the
      // last answer kept with its note.
      await page.getByLabel('Machine charge cost (gp per charge)').fill('2b');
      await expect(page.locator('.money-input-error')).toHaveText(
        'Enter a charge cost from 0 to 1b gp, like 20 or 19.5'
      );
      await settle(page);
      const refused = await scan(page, '.calculators-page', { threshold: 'all' });
      expect(
        blockingViolations(refused),
        `${layout} (${theme}), refused entry: ${JSON.stringify(refused, null, 2)}`
      ).toEqual([]);
    }
  }
});
