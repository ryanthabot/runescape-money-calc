const { test, expect } = require('./fixtures');

const root = (page) => page.locator('html');

// The footer's status chip shimmers while the status is read, and a route
// rises as it mounts; axe reads computed styles, so every scan below must
// read settled colours. The app's own prefers-reduced-motion rule collapses
// each transition to 0.01ms.
test.use({ reducedMotion: 'reduce' });

// Routes mount with a short rise (Dashboard.css `page-rise`); axe must read
// the settled colours, not a frame of the animation.
function settle(page) {
  return page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})))
  );
}

// Every other spec scans one page root. The shell is on every page, so a fault
// in it is a fault everywhere and none of those scans would ever see it: this
// one scans the whole document, navigation and footer included.
async function scanDocument(page) {
  return page.evaluate(async () => {
    const results = await window.axe.run(document);
    return results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })),
      }));
  });
}

test('the shell, navigation included, has no serious or critical axe violation in either theme', async ({ page }) => {
  for (const theme of ['dark', 'light']) {
    await page.goto('/');
    await page.evaluate((value) => {
      window.localStorage.setItem('runescape-calc-theme', value);
    }, theme);
    await page.goto('/settings');
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    await expect(root(page)).toHaveAttribute('data-theme', theme);
    await settle(page);
    expect(await scanDocument(page), `${theme} axe violations`).toEqual([]);
  }
});

test('the first tab stop is a skip link that hands the focus to the page content', async ({ page }) => {
  await page.goto('/settings');
  await settle(page);

  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
  expect(new URL(page.url()).hash).toBe('#main-content');
});

// The footer's data-status chip (components/DataStatus.js): the shell reads
// GET /api/market/status and every page carries the answer. The endpoint is
// answered here with a fixed status, so the chip's wording is exact in each
// of its states; the dot is amber for anything that needs the player's eye.
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

// The chip names the day when the fetch was not today, and the e2e suite runs
// on the real clock: accept either form, but keep the time asserted.
const LIVE_UPDATED = /^Live · updated (\d{2}:\d{2}|\d{1,2} \w{3}, \d{2}:\d{2})$/;

const CHIP_STATES = [
  {
    name: 'live',
    status: {
      last_snapshot: ago(4 * MINUTE),
      last_live_prices: ago(70 * MINUTE),
      last_guide_prices: ago(9 * MINUTE),
      last_archive_capture: ago(35 * MINUTE),
      archive_capture_failed_at: null,
      last_refresh_failed: false
    },
    text: LIVE_UPDATED,
    state: 'live',
    tone: 'neutral',
    // The archive's own chip, aged by its own capture.
    archive: { text: /Live · updated/, state: 'live', tone: 'neutral' }
  },
  {
    name: 'archive failed',
    status: {
      last_snapshot: ago(4 * MINUTE),
      last_live_prices: ago(70 * MINUTE),
      last_guide_prices: ago(9 * MINUTE),
      // A failure newer than the last success: the archive chip warns, and
      // ages by the last successful capture it still has.
      last_archive_capture: ago(3 * HOUR),
      archive_capture_failed_at: ago(HOUR),
      last_refresh_failed: false
    },
    text: LIVE_UPDATED,
    state: 'live',
    tone: 'neutral',
    archive: { text: /Refresh failed · /, state: 'failed', tone: 'warning' }
  },
  {
    name: 'archive stale',
    status: {
      last_snapshot: ago(4 * MINUTE),
      last_live_prices: ago(70 * MINUTE),
      last_guide_prices: ago(9 * MINUTE),
      // The archive's own capture is 3 days old while the prices stay live:
      // its chip ages on its own clock, and the price chip does not.
      last_archive_capture: ago(3 * DAY),
      archive_capture_failed_at: null,
      last_refresh_failed: false
    },
    text: LIVE_UPDATED,
    state: 'live',
    tone: 'neutral',
    archive: { text: /^Stale · /, state: 'stale', tone: 'warning' }
  },
  {
    name: 'stale',
    status: {
      last_snapshot: ago(3 * DAY + 5 * HOUR),
      last_live_prices: ago(3 * DAY),
      last_guide_prices: ago(3 * DAY),
      last_refresh_failed: false
    },
    text: /^Stale · 3 days$/,
    state: 'stale',
    tone: 'warning'
  },
  {
    name: 'failed',
    status: {
      last_snapshot: ago(62 * MINUTE),
      last_live_prices: ago(63 * MINUTE),
      last_guide_prices: ago(61 * MINUTE),
      last_refresh_failed: true
    },
    text: /^Refresh failed · 1 hr old$/,
    state: 'failed',
    tone: 'warning'
  }
];

test('the data-status chip renders in the footer, above Settings, in both themes', async ({ page }) => {
  expect(
    await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ).toBe(true);

  for (const chip of CHIP_STATES) {
    // The last route registered wins, so each state replaces the one before.
    await page.route('**/api/market/status', (route) => route.fulfill(json(200, chip.status)));

    for (const theme of ['light', 'dark']) {
      await page.goto('/');
      await page.evaluate((value) => {
        window.localStorage.setItem('runescape-calc-theme', value);
      }, theme);
      await page.goto('/settings');
      await expect(root(page)).toHaveAttribute('data-theme', theme);
      await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
      await settle(page);

      const footer = page.locator('.sidebar-footer');
      // The price chip first, then the archive's own chip when the status
      // carries it (an older backend sends no archive fields).
      const status = footer.locator('.sidebar-status .rs-data-status').first();
      await expect(status).toHaveText(chip.text);
      await expect(status).toHaveAttribute('data-state', chip.state);
      await expect(status).toHaveClass(new RegExp(`rs-data-status--${chip.tone}`));
      // The dot is decoration; the words carry the state.
      await expect(status.locator('.rs-data-status-dot')).toHaveAttribute('aria-hidden', 'true');

      const archiveChip = footer.locator('.sidebar-status .rs-data-status').nth(1);
      if (chip.archive) {
        await expect(archiveChip).toContainText('Archive');
        // The status text alone, so an anchored regex pins the chip's own
        // wording rather than the 'Archive' label in front of it.
        await expect(archiveChip.locator('.rs-data-status-text')).toContainText(chip.archive.text);
        await expect(archiveChip).toHaveAttribute('data-state', chip.archive.state);
        await expect(archiveChip).toHaveClass(new RegExp(`rs-data-status--${chip.archive.tone}`));
      } else {
        await expect(footer.locator('.sidebar-status .rs-data-status')).toHaveCount(1);
      }

      // Above Settings: the footer's first element is the chip's slot, and
      // the Settings link follows it.
      await expect(footer.locator(':scope > *').first()).toHaveClass(/sidebar-status/);
      await expect(footer.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');

      // The whole document, chip included, on every page's shell.
      expect(await scanDocument(page), `${chip.name}, ${theme}: axe violations`).toEqual([]);
    }
  }
});
