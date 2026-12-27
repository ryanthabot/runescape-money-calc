const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// Screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'market-indexes');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// The theme flip animates colours over 150ms; axe reads computed styles, so a
// scan landing mid-animation gets unjudged or blended colours. The app's own
// prefers-reduced-motion rule collapses every transition to 0.01ms, which
// makes each axe run below read settled values.
test.use({ reducedMotion: 'reduce' });

// Registers a wait for the indexes data before a navigation, so assertions
// only ever run against data that has actually landed. On a cold cache the
// backend answers only after its upstream refresh (paced through the shared
// politeness budget and queued behind its own startup work), which can
// outlast the default expect budget on a loaded machine.
function waitForIndexes(page) {
  return page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/market/indexes' && response.ok(),
    { timeout: 30_000 }
  );
}

// Runs axe over the indexes strip and returns a serializable summary.
async function scanStrip(page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('.market-indexes'));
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

test('the indexes strip is a strip of six stats with value, change, age and wiki links', async ({ page }) => {
  const indexesReady = waitForIndexes(page);
  await page.goto('/screener');
  await indexesReady;

  const strip = page.locator('.market-indexes');
  await expect(strip).toBeVisible();

  // A named strip on the shared stat strip, each index one Stat tile.
  await expect(strip.getByRole('heading', { name: 'Market indexes' })).toBeVisible();
  await expect(strip.locator('ul.stat-strip')).toHaveCount(1);
  // The figures' kind is said once, beside the strip's name.
  await expect(strip.locator('.rs-badge')).toHaveText('wiki index (daily guide prices)');

  const tiles = strip.locator('.market-index-tile');
  await expect(tiles).toHaveCount(6);

  const metal = tiles.filter({ hasText: 'Metal Index' });
  await expect(metal.locator('.stat-label')).toHaveText('Metal Index');
  // The value is the Stat's figure, set in the mono face.
  await expect(metal.locator('.stat-value')).toHaveText('298');
  await expect(metal.locator('.stat-value')).toHaveCSS('font-family', /Cascadia Mono/);
  // The day change is a Change: a sign and a percent in the trend colour.
  const change = metal.locator('.rs-change');
  await expect(change).toHaveText('+5 (+1.7%)');
  await expect(change).toHaveClass(/trend-positive/);
  // Each figure names its own age (#931): the day change's series fetch, then
  // the value's stamp.
  const ages = metal.locator('.market-index-age');
  await expect(ages).toHaveCount(2);
  await expect(ages.first()).toHaveText(/^day change (just now|.+ ago)$/);
  await expect(ages.last()).toHaveText(/^updated (just now|.+ ago)$/);
  await expect(metal.getByRole('link', { name: 'Wiki' })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/RuneScape:Grand%20Exchange%20Market%20Watch/Metal%20Index'
  );

  const food = tiles.filter({ hasText: 'Food Index' });
  await expect(food.locator('.rs-change')).toHaveClass(/trend-negative/);
});

// Regression test for #1008: the strip must age honestly. A day change whose
// series instant is 48 hours or more old is no day change any more — it takes
// the shared DataStatus stale chip — and a series that fetched with no usable
// previous point answers a dash with no age under it. The pipeline stamps
// series_fetched_at fresh on every landed series, so this test serves the two
// older shapes itself and screenshots them in both themes.
test('the strip ages a stale day change as stale and a changeless series with no age', async ({ page }) => {
  const hoursAgo = (hours) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  await page.route('**/api/market/indexes', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'wiki index (daily guide prices)',
        indexes: [
          {
            id: 'GE Common Trade Index',
            name: 'Common Trade Index',
            price: 1042.37,
            updated_at: hoursAgo(3),
            previous: 1030.1,
            change: 12.27,
            change_pct: 1.19,
            series_fetched_at: hoursAgo(72),
            wiki_url: 'https://runescape.wiki/w/RuneScape:Grand%20Exchange%20Market%20Watch/Common%20Trade%20Index'
          },
          {
            id: 'GE Rune Index',
            name: 'Rune Index',
            price: 64.8,
            updated_at: hoursAgo(3),
            previous: null,
            change: null,
            change_pct: null,
            series_fetched_at: hoursAgo(1),
            wiki_url: 'https://runescape.wiki/w/RuneScape:Grand%20Exchange%20Market%20Watch/Rune%20Index'
          }
        ]
      })
    });
  });

  await page.goto('/screener');
  const tiles = page.locator('.market-index-tile');
  await expect(tiles).toHaveCount(2);

  // A 3-day-old series instant: the shared stale chip, not 'day change 3 days ago'.
  const common = tiles.filter({ hasText: 'Common Trade Index' });
  const chip = common.locator('.rs-data-status');
  await expect(chip).toHaveAttribute('data-state', 'stale');
  await expect(chip).toHaveText('Stale · 3 days');
  await expect(common.getByText(/^day change/)).toHaveCount(0);
  await expect(common.locator('.market-index-age')).toHaveCount(1);
  await expect(common.locator('.market-index-age')).toHaveText(/^updated/);

  // A fetched series with no usable previous point: the dash carries no age.
  const rune = tiles.filter({ hasText: 'Rune Index' });
  await expect(rune.locator('.rs-change')).toHaveText('—');
  await expect(rune.getByText(/^day change/)).toHaveCount(0);
  await expect(rune.locator('.market-index-age')).toHaveCount(1);
  await expect(rune.locator('.market-index-age')).toHaveText(/^updated/);

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.reload();
    await expect(tiles).toHaveCount(2);

    const violations = await scanStrip(page);
    expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `market-indexes-ages-${theme}.png`)
    });
  }
});

// Regression test for the readiness gate above: with the answer delayed past
// the default expect budget, the assertions must still pass because they wait
// for the response instead of racing it. Without the gate this fails the same
// way the flaky first attempt did under CI load.
test('the index assertions survive a slow /api/market/indexes response', async ({ page }) => {
  await page.route('**/api/market/indexes', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    await route.continue();
  });

  const indexesReady = waitForIndexes(page);
  await page.goto('/screener');
  await indexesReady;

  const tiles = page.locator('.market-index-tile');
  await expect(tiles).toHaveCount(6);
  const metal = tiles.filter({ hasText: 'Metal Index' });
  await expect(metal.locator('.stat-value')).toHaveText('298');
  await expect(metal.locator('.rs-change')).toHaveText('+5 (+1.7%)');
});

test('the indexes strip is accessible and renders in both themes', async ({ page }) => {
  let indexesReady = waitForIndexes(page);
  await page.goto('/screener');
  await indexesReady;
  await expect(page.locator('.market-index-tile')).toHaveCount(6);

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    indexesReady = waitForIndexes(page);
    await page.reload();
    await indexesReady;
    await expect(page.locator('.market-index-tile')).toHaveCount(6);

    // The scans below are only honest because reduced motion is emulated for
    // this spec; fail loudly if that ever stops being true.
    expect(
      await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    ).toBe(true);

    const violations = await scanStrip(page);
    expect(blockingViolations(violations), JSON.stringify(violations, null, 2)).toEqual([]);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `market-indexes-${theme}.png`)
    });
  }
});
