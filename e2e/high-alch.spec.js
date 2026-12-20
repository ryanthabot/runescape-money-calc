const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// Screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'high-alch');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Every transition collapses to 0.01ms under reduced motion, so the scans
// below read settled colours (see table-row-links.spec.js).
test.use({ reducedMotion: 'reduce' });

// The page's endpoints are answered here with the route's own response shapes,
// so the figures below can be asserted exactly. The prices are made up.
const NATURE = 184;
const FIRE = 21;
const ITEM_URL = 'https://runescape.wiki/w/Rune_kiteshield';

// [name, id, GE price (null: unknown), High Alch value, volume, buy limit, members]
const ROWS = [
  ['Rune kiteshield', 1201, 31900, 38400, 4211, 70, true],
  ['Rune med helm', 1147, 12800, 19200, 9120, 140, true],
  ['Adamant platebody', 1123, 14000, 19200, 88342, 70, true],
  ['Battlestaff', 1391, 8120, 11520, 25410, 18000, true],
  ['Yew longbow', 855, 704, 768, 125000, 14000, false],
  ['Magic longbow', 861, 1728, 1536, 20480, 14000, true],
  ['Uncut diamond', 1617, null, 1920, 6012, 11000, true]
].map(([name, id, price, highalch, volume, limit, members]) => ({
  id,
  name,
  icon: null,
  wiki_url: `https://runescape.wiki/w/${name.replace(/ /g, '_')}`,
  price,
  highalch,
  volume,
  limit,
  members
}));

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

// Answers the alch route (its rune cost follows the fire-rune count the page
// sends) and the drawer's history, and returns the query of every list request.
async function answerAlch(page, { fail = false } = {}) {
  const requests = [];
  await page.route('**/api/market/alch**', (route) => {
    const url = new URL(route.request().url());
    requests.push(Object.fromEntries(url.searchParams));
    if (fail) return route.fulfill(json(502, { error: { message: 'Upstream unavailable' } }));
    const fireRunes = Number(url.searchParams.get('fire_runes') || 0);
    const search = (url.searchParams.get('search') || '').toLowerCase();
    const runeCost = NATURE + FIRE * fireRunes;
    const items = ROWS.filter((row) => !search || row.name.toLowerCase().includes(search))
      .map((row) => {
        const known = row.price !== null;
        const profit = known ? row.highalch - row.price - runeCost : null;
        return {
          ...row,
          runeCost,
          profit,
          profitPct: known && row.price > 0 ? Math.round((profit / row.price) * 10000) / 100 : null
        };
      })
      .sort((a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity));
    return route.fulfill(
      json(200, {
        items,
        total: items.length,
        natureRunePrice: NATURE,
        fireRunePrice: FIRE,
        fireRunes,
        sort: 'profit',
        direction: 'desc',
        limit: 200,
        offset: 0
      })
    );
  });
  // Sixty days of a series, so the drawer's chart has something to draw.
  await page.route('**/api/market/history/**', (route) => {
    const id = Number(new URL(route.request().url()).pathname.split('/').pop());
    const row = ROWS.find((candidate) => candidate.id === id);
    const base = row && row.price !== null ? row.price : 1000;
    const points = Array.from({ length: 60 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 9, 22));
      date.setUTCDate(date.getUTCDate() + index);
      return {
        day: date.toISOString().slice(0, 10),
        price: Math.round(base + Math.sin(index / 6) * base * 0.06),
        volume: 5000 + ((index * 977) % 4000)
      };
    });
    return route.fulfill(
      json(200, {
        itemId: id,
        name: row ? row.name : 'Item',
        days: points.length,
        points,
        days_stored: points.length,
        overlays: { ma30: points.map(() => null), ma90: points.map(() => null), ma200: points.map(() => null), median90: points.map(() => null) }
      })
    );
  });
  return requests;
}

async function setPreference(page, key, value) {
  await page.addInitScript(
    ({ key, value }) => window.localStorage.setItem(key, value),
    { key, value }
  );
}

const rows = (page) => page.locator('.data-table-table tbody tr');
const cards = (page) => page.locator('.data-table-card');
const view = (page) => page.getByRole('group', { name: 'View' });

const firstItem = (page, arrangement) =>
  arrangement === 'cards' ? cards(page).first() : rows(page).first();

async function showArrangement(page, arrangement) {
  const radio = view(page).getByRole('radio', { name: arrangement === 'cards' ? 'Cards' : 'Table' });
  if (!(await radio.isChecked())) await radio.check();
  await expect(firstItem(page, arrangement)).toBeVisible();
}

async function scan(page, selector) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async (rootSelector) => {
    const results = await window.axe.run(document.querySelector(rootSelector));
    return results.violations
      .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        targets: violation.nodes.map((node) => node.target),
        summaries: violation.nodes.map((node) => node.failureSummary)
      }));
  }, selector);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

test('the table re-queries the server from the first chunk on every sort change', async ({ page }) => {
  const requests = await answerAlch(page);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/alch');
  await expect(rows(page)).toHaveCount(ROWS.length);
  expect(requests.at(-1)).toMatchObject({ limit: '200', offset: '0', fire_runes: '0', sort: 'profit' });

  // A header click adds its key ahead of the page's own, as the server spells it.
  await page.getByRole('button', { name: 'Volume', exact: true }).click();
  await expect.poll(() => requests.at(-1)).toMatchObject({ offset: '0', sort: 'volume,profit' });
  await expect(page.getByRole('columnheader', { name: /^Volume/ })).toHaveAttribute('aria-sort', 'descending');
  await expect(page.getByRole('columnheader', { name: /Profit \(gp\)/ })).toHaveAttribute(
    'aria-sort',
    'descending'
  );
});

test('the fire-rune stepper sends its count, and the strip follows it', async ({ page }) => {
  const requests = await answerAlch(page);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/alch');
  await expect(rows(page)).toHaveCount(ROWS.length);

  // The strip: the two rune prices, and the assumption between a step down
  // and a step up.
  const strip = page.getByRole('list', { name: 'Rune prices and cost settings' });
  await expect(strip).toContainText('184 gp');
  await expect(strip).toContainText('21 gp');
  await expect(strip).toContainText('Not used: a fire staff supplies it');
  await expect(strip.getByLabel('Fire runes per cast')).toHaveValue('0');

  await page.getByRole('button', { name: 'Increase fire runes' }).click();
  await expect.poll(() => requests.at(-1)).toMatchObject({ fire_runes: '1', offset: '0' });
  await expect(strip).toContainText('1 per cast');
  await expect(strip).toContainText('Adds 21 gp to each cast');
  // The first row's profit is one fire rune lower, as the server worked it out.
  await expect(rows(page).first().locator('td').nth(4)).toHaveText('+6.3k');
  await page.getByRole('button', { name: 'Decrease fire runes' }).click();
  await expect.poll(() => requests.at(-1)).toMatchObject({ fire_runes: '0' });
  await page.getByRole('button', { name: 'Decrease fire runes' }).click();
  // Never below zero: the same count is asked for again, nothing lower.
  await expect.poll(() => requests.at(-1)).toMatchObject({ fire_runes: '0' });
  await expect(strip.getByLabel('Fire runes per cast')).toHaveValue('0');
});

test('rows link the item to the wiki, and the link opens no drawer; an unknown price is a dash', async ({ page }) => {
  await answerAlch(page);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/alch');
  const first = rows(page).first();
  await expect(first).toBeVisible();

  const link = first.getByRole('link', { name: 'Rune kiteshield' });
  await expect(link).toHaveAttribute('href', ITEM_URL);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(first.getByRole('link')).toHaveCount(1);

  const popupPromise = page.waitForEvent('popup', { timeout: 5000 }).catch(() => null);
  await link.click();
  const popup = await popupPromise;
  if (popup) await popup.close();
  await expect(page.locator('.detail-drawer')).toHaveCount(0);

  // Each gp column's header carries the unit, so the cells carry bare figures;
  // the item with no Grand Exchange price shows dashes, never a zero.
  await expect(page.getByRole('columnheader', { name: 'GE Price (gp)' })).toBeVisible();
  await expect(first.locator('td').nth(1)).toHaveText('31.9k');
  const unpriced = rows(page).filter({ hasText: 'Uncut diamond' });
  await expect(unpriced.locator('td').nth(1)).toHaveText('—');
  await expect(unpriced.locator('td').nth(4)).toHaveText('—');
  await expect(unpriced.locator('td').nth(5)).toHaveText('—');
  // Its High Alch value is known and still shows.
  await expect(unpriced.locator('td').nth(2)).toHaveText('1.92k');
});

test('the details button opens the drawer, Escape closes it and focus comes back', async ({ page }) => {
  await answerAlch(page);
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/alch');
  const details = rows(page).first().getByRole('button', { name: 'View details' });
  await expect(details).toHaveAccessibleDescription('Rune kiteshield');

  await details.focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: 'Rune kiteshield details' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Close details' })).toBeFocused();
  await expect(drawer.getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', ITEM_URL);
  await expect(drawer.locator('.stat-row', { hasText: 'Profit per cast' }).locator('dd')).toHaveText('+6,316 gp');
  // The chart stays in the drawer, and the licence line on the page.
  await expect(drawer.getByText('Price history (last 90 days)')).toBeVisible();
  await expect(drawer.locator('.history-chart')).toBeVisible();
  await expect(page.getByText('Data from the RuneScape Wiki')).toBeVisible();
  await scan(page, '.detail-drawer');

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(details).toBeFocused();
});

test('every layout opens on its own arrangement and the view switch flips it', async ({ page }) => {
  await answerAlch(page);
  for (const layout of ['cards', 'ledger', 'panels']) {
    await setPreference(page, 'runescape-calc-layout', layout);
    await page.goto('/alch');
    await expect(page.locator('html')).toHaveAttribute('data-layout', layout);

    const opening = layout === 'cards' ? 'cards' : 'table';
    await expect(view(page).getByRole('radio', { name: opening === 'cards' ? 'Cards' : 'Table' })).toBeChecked();
    await expect(firstItem(page, opening)).toBeVisible();

    const other = opening === 'cards' ? 'table' : 'cards';
    await showArrangement(page, other);
    await expect(firstItem(page, other)).toBeVisible();
    // The same item leads either way, and the sort survives the switch.
    await expect(firstItem(page, other)).toContainText('Rune kiteshield');
    await expect(view(page).getByRole('radio', { name: other === 'cards' ? 'Cards' : 'Table' })).toBeChecked();
  }
});

test('a failed load is an error with a Retry, never "no matches"', async ({ page }) => {
  await answerAlch(page, { fail: true });
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/alch');
  await expect(page.getByRole('alert')).toContainText('Upstream unavailable');
  await expect(page.getByText('No items match these filters')).toHaveCount(0);
  await expect(page.getByText('Sorted by')).toHaveCount(0);
  // The rune prices are unknown, not still loading.
  const strip = page.getByRole('list', { name: 'Rune prices and cost settings' });
  await expect(strip).toBeVisible();
  await expect(strip).toContainText('No Grand Exchange price yet');

  await page.unroute('**/api/market/alch**');
  const requests = await answerAlch(page);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(rows(page)).toHaveCount(ROWS.length);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(requests).toHaveLength(1);
});

test('High Alch is accessible in both themes, in every layout and both arrangements', async ({ page }) => {
  await answerAlch(page);
  expect(
    await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ).toBe(true);

  for (const layout of ['cards', 'ledger', 'panels']) {
    await setPreference(page, 'runescape-calc-layout', layout);
    for (const arrangement of ['table', 'cards']) {
      for (const theme of ['light', 'dark']) {
        await setPreference(page, 'runescape-calc-theme', theme);
        await page.goto('/alch');
        await expect(page.locator('.data-table')).toBeVisible();
        await showArrangement(page, arrangement);
        await scan(page, '.high-alch-page');
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `high-alch-${layout}-${arrangement}-${theme}.png`),
          fullPage: true
        });
      }
    }
  }

  // The states without rows, once each. A filter that matches nothing says so
  // and carries the way out.
  await setPreference(page, 'runescape-calc-theme', 'light');
  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/alch');
  await page.getByRole('textbox', { name: 'Search items' }).fill('whip');
  await expect(page.getByText('No items match these filters')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(1);
  await scan(page, '.high-alch-page');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'high-alch-empty.png'), fullPage: true });

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows(page)).toHaveCount(ROWS.length);
  await expect(page.getByRole('textbox', { name: 'Search items' })).toHaveValue('');
});
