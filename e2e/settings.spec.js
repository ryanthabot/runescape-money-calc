const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { resolvePorts } = require('./ports');
const {
  SETTINGS_VIEWPORT,
  LAYOUT_ARRANGEMENTS,
  SETTINGS_PAGE_VIEWPORT,
  SETTINGS_ARRANGEMENTS,
  normaliseTracks
} = require('./layout-arrangements');

// Screenshots land in the git-ignored test-results folder; they are attached to
// the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'settings');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const STYLES_DIR = path.join(__dirname, '..', 'frontend', 'src', 'styles', 'layouts');

const root = (page) => page.locator('html');
const optionList = (page) => page.locator('.settings-layout-options');
const pageRoot = (page) => page.locator('.settings-page');
const prices = (page) => page.locator('.settings-summary');

// The backend this run started, as the config pinned its port.
const API = resolvePorts().backendUrl;

const LAYOUTS = ['cards', 'ledger', 'panels'];

// The exact track list is the arrangement the layout stylesheet owns: a wrong
// arrangement changes the list, not just how many tracks it has.
function optionTracks(page) {
  return optionList(page)
    .evaluate((el) => getComputedStyle(el).gridTemplateColumns)
    .then(normaliseTracks);
}

async function expectArrangement(page, layout) {
  await expect(root(page)).toHaveAttribute('data-layout', layout);
  await expect.poll(() => optionTracks(page)).toBe(LAYOUT_ARRANGEMENTS[layout]);
}

function styleCount(page) {
  return page.evaluate(
    () => document.querySelectorAll('style, link[rel="stylesheet"]').length
  );
}

// Routes mount with a short opacity rise (Dashboard.css `page-rise`); axe must
// read the settled colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
}

// What the browser applies to the page: the gap between its regions, its
// Prices strip and its layout choices, in layout values only.
function arrangementOf(page) {
  return pageRoot(page).evaluate((element) => {
    const style = (node, property) => getComputedStyle(node).getPropertyValue(property);
    const strip = element.querySelector('.settings-summary');
    const options = element.querySelector('.settings-layout-options');
    const card = options.querySelector('.rs-choice-card');
    const selected = options.querySelector('.rs-choice-card.is-selected');
    return {
      gap: style(element, 'gap'),
      summaryTracks: getComputedStyle(strip).gridTemplateColumns,
      summaryPadding: style(strip, 'padding'),
      summaryBorderTopWidth: style(strip, 'border-top-width'),
      tileShadow: style(strip.querySelector('.stat'), 'box-shadow'),
      tilePaddingTop: style(strip.querySelector('.stat'), 'padding-top'),
      optionsDisplay: getComputedStyle(options).display,
      optionsTracks: getComputedStyle(options).gridTemplateColumns,
      optionsBorderTopWidth: style(options, 'border-top-width'),
      cardTracks: getComputedStyle(card).gridTemplateColumns,
      cardPaddingTop: style(card, 'padding-top'),
      cardBorderTopWidth: style(card, 'border-top-width'),
      cardRadius: style(card, 'border-top-left-radius'),
      selectedRule: getComputedStyle(selected).boxShadow
    };
  });
}

function expectSettingsArrangement(measured, layout, where) {
  const pins = SETTINGS_ARRANGEMENTS[layout];
  const check = (name) => {
    const expected = pins[name];
    const actual = name.endsWith('Tracks') ? normaliseTracks(measured[name]) : measured[name];
    if (expected === undefined) return;
    if (expected instanceof RegExp) {
      expect(actual, `${where}: ${name}`).toMatch(expected);
    } else {
      expect(actual, `${where}: ${name}`).toBe(expected);
    }
  };
  Object.keys(pins).forEach(check);
}

// Loads the page with the layout (and the theme) already chosen and waits
// until the layout's attribute is on <html> (every one of its arrangement
// files is in the document by then) and the page has both of its answers.
async function openIn(page, layout, theme = 'light') {
  await page.setViewportSize(SETTINGS_PAGE_VIEWPORT);
  await page.addInitScript(
    ([layoutKey, themeKey, layoutValue, themeValue]) => {
      window.localStorage.setItem(layoutKey, layoutValue);
      window.localStorage.setItem(themeKey, themeValue);
    },
    ['runescape-calc-layout', 'runescape-calc-theme', layout, theme]
  );
  await page.goto('/settings');
  await expect(root(page)).toHaveAttribute('data-layout', layout);
  await prices(page).locator('.rs-data-status-text').first().waitFor();
  await page.getByRole('button', { name: 'Copy data folder' }).waitFor();
  await settle(page);
}

// ---- The footer's chip grammar, answered with a fixed status ----------------
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// A fixed local clock the page is given (page.clock), so the chips' words are
// exact and never depend on when the suite runs.
const NOW = new Date(2026, 11, 20, 12, 0);
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();
const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

const FRESH = {
  last_snapshot: ago(4 * MINUTE),
  last_live_prices: ago(2 * MINUTE),
  last_guide_prices: ago(9 * MINUTE),
  last_refresh_failed: false
};

async function answerStatus(page, status) {
  // The last route registered wins, so each state replaces the one before.
  await page.route('**/api/market/status', (route) => route.fulfill(json(200, status)));
}

test('the layout applies at once, loads on demand and persists across a reload', async ({ page }) => {
  await page.setViewportSize(SETTINGS_VIEWPORT);
  await page.goto('/settings');
  await expectArrangement(page, 'cards');

  // Ledger: its stylesheet is fetched on first use and the choices become a
  // dense list.
  await page.getByRole('radio', { name: /Ledger/ }).check();
  await expectArrangement(page, 'ledger');
  await expect(page.getByRole('radio', { name: /Ledger/ })).toBeChecked();

  // The choice survives a restart: the inline script restores it before the
  // first paint and the provider fetches the arrangement again.
  await page.reload();
  await expectArrangement(page, 'ledger');
  await expect(page.getByRole('radio', { name: /Ledger/ })).toBeChecked();

  // Panels: choosing it adds its arrangement stylesheet(s) to the document and
  // the choices become tiles again. A layout holds one file per arranged
  // page, so the count only has to grow; the computed style proves the Panels
  // rules actually applied.
  const before = await styleCount(page);
  await page.getByRole('radio', { name: /Panels/ }).check();
  await expect.poll(() => styleCount(page)).toBeGreaterThan(before);
  await expectArrangement(page, 'panels');

  // Back to the default.
  await page.getByRole('radio', { name: /Cards/ }).check();
  await expectArrangement(page, 'cards');
});

test('the theme is set from the page, persists across a reload, and the sidebar’s switch does the same', async ({
  page
}) => {
  await page.goto('/settings');
  const theme = page.getByRole('group', { name: 'Theme' });
  await expect(theme.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  await expect(root(page)).toHaveAttribute('data-theme', 'dark');

  await theme.getByRole('button', { name: 'Light' }).click();
  await expect(theme.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
  await expect(theme.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'false');
  await expect(root(page)).toHaveAttribute('data-theme', 'light');

  // The choice survives a restart.
  await page.reload();
  await expect(root(page)).toHaveAttribute('data-theme', 'light');
  await expect(theme.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');

  // The sidebar's switch flips it, and the page follows.
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(root(page)).toHaveAttribute('data-theme', 'dark');
  await expect(theme.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
});

test('the header’s chip and a tile for each kind of price age the app’s prices in the chip’s words', async ({
  page
}) => {
  await page.clock.setFixedTime(NOW);
  await answerStatus(page, FRESH);
  await page.goto('/settings');

  // The header: the app's prices as a whole (the newer of its last snapshot
  // and its last live-price fetch), named.
  const chip = page.locator('.page-meta .rs-data-status');
  await expect(chip).toHaveText(/^PricesLive · updated 11:58$/);
  await expect(chip).toHaveAttribute('data-state', 'live');

  // A tile per kind, each with what the kind is and how often it is read.
  const tiles = prices(page).locator('.stat');
  await expect(tiles).toHaveCount(3);
  await expect(tiles.nth(0)).toContainText('Live prices');
  await expect(tiles.nth(0).locator('.rs-data-status')).toHaveText('Live · updated 11:58');
  await expect(tiles.nth(0)).toContainText('Instant buy and sell · every 15 minutes');
  await expect(tiles.nth(1)).toContainText('Guide prices');
  await expect(tiles.nth(1).locator('.rs-data-status')).toHaveText('Live · updated 11:51');
  await expect(tiles.nth(2)).toContainText('Price history');
  await expect(tiles.nth(2).locator('.rs-data-status')).toHaveText('Live · updated 11:56');

  // Nothing to press: the page offers no refresh and no interval.
  await expect(page.locator('.page-actions')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /refresh|interval/i })).toHaveCount(0);
});

test('a failed refresh is said once, in the header, and explained under the strip', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await answerStatus(page, {
    last_snapshot: ago(62 * MINUTE),
    last_live_prices: ago(63 * MINUTE),
    last_guide_prices: ago(61 * MINUTE),
    last_refresh_failed: true
  });
  await page.goto('/settings');

  const chip = page.locator('.page-meta .rs-data-status');
  await expect(chip).toHaveText(/^PricesRefresh failed · 1 hr old$/);
  await expect(chip).toHaveAttribute('data-state', 'failed');
  await expect(chip).toHaveClass(/rs-data-status--warning/);

  // The route cannot say which kind failed, so no tile claims it: each keeps
  // the age of its last good read.
  const states = prices(page).locator('.stat .rs-data-status');
  await expect(states).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    await expect(states.nth(index)).toHaveAttribute('data-state', 'live');
  }
  const warning = page.locator('.settings-warning');
  await expect(warning).toContainText('Last refresh failed');
  await expect(warning).toContainText('The ages above are of the last good reads');
});

test('a kind the status cannot age is the em dash with its reason, never a 0', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await answerStatus(page, { ...FRESH, last_snapshot: null, last_guide_prices: null });
  await page.goto('/settings');

  const history = prices(page).locator('.stat').nth(2);
  await expect(history.locator('.rs-figure--unknown')).toHaveText('—');
  await expect(history.locator('.rs-data-status')).toHaveText('No data yet');
  // The guide prices fall back to the last snapshot; with none, they too are
  // not yet read.
  await expect(prices(page).locator('.stat').nth(1).locator('.rs-data-status')).toHaveText('No data yet');
  await expect(prices(page).locator('.stat').nth(0).locator('.rs-data-status')).toHaveText(
    'Live · updated 11:58'
  );
  // A count, a time and a price are figures; none here is a 0 standing in
  // for an age.
  await expect(page.locator('.settings-prices')).not.toContainText(/\b0\b/);
});

test('the data folder is the one the app answers; Copy puts it on the clipboard and says so', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // The backend this run started, as the config pinned its port.
  const storage = await (await page.request.get(`${API}/api/storage`)).json();
  expect(typeof storage.data_dir).toBe('string');

  await page.goto('/settings');
  const field = page.getByLabel('Data folder', { exact: true });
  await expect(field).toHaveValue(storage.data_dir);
  // Read, not typed.
  await expect(field).toHaveAttribute('readonly', '');

  await page.getByRole('button', { name: 'Copy data folder' }).click();
  await expect(page.locator('.settings-storage').getByRole('status')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(storage.data_dir);
  // The hint that says what the folder holds stays.
  await expect(page.locator('.settings-storage')).toContainText('Saved items, the watchlist, frequent items');
  await expect(page.locator('.settings-storage .rs-note')).toContainText(
    'close the app and copy this folder somewhere safe'
  );
});

test('a folder that could not be read is the red plate with Retry, and the Retry reads it again', async ({
  page
}) => {
  const storage = await (await page.request.get(`${API}/api/storage`)).json();
  let fail = true;
  await page.route('**/api/storage', (route) =>
    fail
      ? route.fulfill(json(503, { error: { message: 'Storage unavailable', status: 503 } }))
      : route.continue()
  );
  await page.goto('/settings');

  const plate = page.locator('.settings-storage .error-state');
  await expect(plate).toHaveText(/Storage unavailable/);
  await expect(page.getByRole('button', { name: 'Copy data folder' })).toBeDisabled();
  // The folder is unknown: the em dash, never an empty field.
  await expect(page.locator('.settings-storage').getByLabel('Data folder', { exact: true })).toHaveCount(0);
  await expect(page.locator('.settings-storage .ds-field-row .rs-figure--unknown')).toHaveText('—');

  fail = false;
  await plate.getByRole('button', { name: 'Retry' }).click();

  await expect(plate).toHaveCount(0);
  await expect(page.getByLabel('Data folder', { exact: true })).toHaveValue(storage.data_dir);
  await expect(page.getByRole('button', { name: 'Copy data folder' })).toBeEnabled();
});

test('the sources open outside the app, and the wiki is credited once, where it is named', async ({ page }) => {
  await page.goto('/settings');
  const sources = page.locator('.settings-sources');
  await expect(sources).toContainText('It reads them, and writes to none of them');

  const links = sources.getByRole('link');
  await expect(links).toHaveCount(3);
  await expect(links.nth(0)).toHaveText('The RuneScape Wiki');
  await expect(links.nth(1)).toHaveText('Weird Gloop');
  await expect(links.nth(2)).toHaveText('Jagex');
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
  }

  const credit = page.getByText('Data from the RuneScape Wiki');
  await expect(credit).toHaveCount(1);
  await expect(credit).toHaveClass(/settings-source-attribution/);
});

test('the Settings page is accessible in every layout and both themes', async ({ page }) => {
  async function scan() {
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document);
      return results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary }))
      }));
    });
    return violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  }

  for (const layout of LAYOUTS) {
    for (const theme of ['light', 'dark']) {
      await openIn(page, layout, theme);
      await expect(root(page)).toHaveAttribute('data-theme', theme);
      await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
      await settle(page);
      expect(await scan(), `${layout} (${theme}) axe violations`).toEqual([]);
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `settings-${layout}-${theme}.png`),
        fullPage: true
      });
    }
  }
});

test('the Settings page owns its arrangement in every layout, and no arrangement stylesheet of the layout changes it', async ({
  page
}) => {
  for (const layout of LAYOUTS) {
    await openIn(page, layout);
    expectSettingsArrangement(await arrangementOf(page), layout, `${layout}, as loaded`);
  }

  // The regression this guards (the Yours pages' lesson, section 4.1 of the
  // direction): a page's rule written at a shared rule's own weight is won by
  // whichever of the layout's stylesheets the browser loaded last, and those
  // files are fetched on first use and injected in no fixed order. The
  // Prices strip carries the shared `.stat-strip` and the page's own class,
  // and Ledger's shared strip rule would wrap the third tile alone.
  for (const layout of ['ledger', 'panels']) {
    const others = fs
      .readdirSync(path.join(STYLES_DIR, layout))
      .filter((file) => file.endsWith('.css') && file !== 'settings.css');
    expect(others.length, `${layout}: files to force`).toBeGreaterThan(1);

    await openIn(page, layout);
    for (const file of others) {
      await page.addStyleTag({ content: fs.readFileSync(path.join(STYLES_DIR, layout, file), 'utf8') });
      expectSettingsArrangement(await arrangementOf(page), layout, `${layout}, with ${file} last`);
    }
  }
});
