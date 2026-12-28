const path = require('path');
const { test, expect } = require('./fixtures');
const { request: apiRequest } = require('@playwright/test');
const { scan } = require('./axe');
const { dataDir } = require('./data-dir');
const { resolvePorts } = require('./ports');

test.use({ reducedMotion: 'reduce' });

// The Alerts page end to end (issue #1314, Goal 6's done-when): for each of
// the five kinds, the player sets an alert through the shared dialog, a
// snapshot that crosses it lands in the store, the evaluation the hourly
// poller runs marks it triggered, the page shows it with the price it
// crossed at — and Re-arm returns it to active. One test, one kind's flow.
//
// The backend is the real one with upstream mocked. The evaluation itself is
// the poller's own half (services/priceAlerts.js, runAlerts); the spec runs
// it through POST /api/price_alerts/evaluate, the route that runs that same
// evaluation on demand — the poller's next tick is an hour away. The
// crossing snapshot is seeded through the app's own database layer, shaped
// exactly as the poller stores it, as screener-signals.spec.js seeds its
// rows. Items: the whip (4151) for the price kinds — its guide price
// (1,523,456) never crosses the armed thresholds, only the seeded day does —
// and Snape grass (231) for stops_falling, which needs a stored close before
// today that the whip's recorded 90-day series would decide for it.

// The backend this run started. The config pins the probed ports into the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

// axe over the whole document (the page and the shell around it): the
// serious and critical violations, as the shared scan's nodes shape.
const scanDocument = (page) => scan(page, null, { assert: false, shape: 'nodes' });

async function setTheme(page, theme) {
  await page.evaluate((value) => window.localStorage.setItem('runescape-calc-theme', value), theme);
}

// The spec writes rows: refuse to touch anything that is not this run's
// scratch directory (the config pins it in E2E_DATA_DIR), then point the
// app's own database layer at it — the same guard and pattern
// screener-signals.spec.js seeds its rows through.
if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
  throw new Error(`Refusing to seed snapshots: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`);
}
process.env.RS_CALC_DATA_DIR = dataDir;
const { run, getOne } = require('../backend/src/models/database');

const today = () => new Date().toISOString().slice(0, 10);
const dayAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

const INSERT_ROW = 'INSERT OR REPLACE INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)';
const WHIP = 4151;
const SNAP_GRASS = 231;

// Today's rows the backend's own snapshot wrote, remembered so the spec can
// leave the store exactly as it found it: the later specs' figures move
// against these rows (screener-signals pins the whip as a mover).
const remembered = new Map();

function rememberTodayRow(id) {
  remembered.set(
    id,
    getOne('SELECT item_id, day, price, volume FROM price_history WHERE item_id = ? AND day = ?', [
      id,
      today()
    ]) || null
  );
}

function restoreStore() {
  for (const [id, row] of remembered.entries()) {
    if (row) run(INSERT_ROW, [row.item_id, row.day, row.price, row.volume]);
    else run('DELETE FROM price_history WHERE item_id = ? AND day = ?', [id, today()]);
  }
  // The stored close before today that stops_falling was measured against:
  // the snapshot never writes a past day, so this row is the spec's own.
  run('DELETE FROM price_history WHERE item_id = ? AND day < ?', [SNAP_GRASS, today()]);
}

// One shared throwaway database: start from no alerts at all, and leave
// neither an alert nor a seeded row behind.
async function clearAlerts(request) {
  const listed = await (await request.get(`${API}/api/price_alerts`)).json();
  for (const alert of (listed && listed.alerts) || []) {
    await request.delete(`${API}/api/price_alerts/${alert.id}`);
  }
}

test.beforeAll(async () => {
  // The first snapshot writes today's row for every priced item; seed only
  // once it is stored, and remember the rows the store came with.
  const context = await apiRequest.newContext();
  try {
    await expect
      .poll(async () => Boolean((await (await context.get(`${API}/api/market/summary`)).json()).refresh), {
        timeout: 60_000
      })
      .toBe(true);
  } finally {
    await context.dispose();
  }
  rememberTodayRow(WHIP);
  rememberTodayRow(SNAP_GRASS);
});

test.afterEach(async ({ request }) => {
  await clearAlerts(request);
  restoreStore();
});

// The player's flow: the Alerts page's Add alert, the shared dialog, the
// kind's own fields. Returns the armed row as the route answered it.
async function armAlert(page, { term, kind, fields, selects }) {
  await page.goto('/alerts');
  await page.getByRole('button', { name: 'Add alert' }).click();
  const dialog = page.getByRole('dialog', { name: 'Set an alert' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Search items').fill(term);
  await dialog.getByRole('button', { name: 'Search' }).click();
  await dialog.getByRole('button', { name: 'Alert on this item' }).click();
  if (kind) await dialog.getByLabel('Kind of alert').selectOption(kind);
  for (const [label, value] of Object.entries(fields || {})) {
    await dialog.getByLabel(label).fill(value);
  }
  for (const [label, value] of Object.entries(selects || {})) {
    await dialog.getByLabel(label).selectOption(value);
  }
  await dialog.getByRole('button', { name: 'Set alert' }).click();
  await expect(dialog).toHaveCount(0);

  const listed = await (await page.request.get(`${API}/api/price_alerts`)).json();
  expect(listed.count).toBe(1);
  return listed.alerts[0];
}

// The evaluation the poller runs after each snapshot, now: exactly one armed
// alert, so exactly one fires.
async function evaluate(page) {
  const res = await page.request.post(`${API}/api/price_alerts/evaluate`);
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.fired).toBe(1);
}

// One row on screen, whatever arrangement the page opened on (the default
// layout renders the list as cards).
const rowFor = (page, name) =>
  page
    .locator('.alerts-table .data-table-card, .alerts-table .data-table-row')
    .filter({ hasText: name });

async function expectTriggeredOnPage(page, { rule, trigger, item }) {
  await page.goto('/alerts');
  const row = rowFor(page, item);
  await expect(row).toBeVisible();
  await expect(row).toContainText(rule);
  if (trigger) await expect(row).toContainText(`fired at ${trigger}`);
  await expect(row).toContainText('Triggered');
  // The Fired column says when, so the waiting rows' "Not yet" is gone.
  await expect(row).not.toContainText('Not yet');
}

async function rearmOnPage(page, { item }) {
  await page.getByRole('button', { name: `Re-arm the alert for ${item}` }).click();
  await expect(page.getByRole('status')).toHaveText(
    `Alert re-armed — ${item} watches from today's guide price.`
  );
  // The row is read again: active, waiting, no trigger price beside its rule.
  const row = rowFor(page, item);
  await expect(row).toContainText('Active');
  await expect(row).toContainText('Not yet');
  await expect(row).not.toContainText(/fired at/);
}

test('above: the price rising past the target fires the alert, and re-arming waits again', async ({ page }) => {
  const alert = await armAlert(page, {
    term: 'whip',
    kind: 'above',
    fields: { 'Alert me above (gp)': '1.6m' }
  });
  // The alert was armed with the catalogue's guide price as its base.
  expect(alert.base_price).toBe(1523456);
  expect(alert.state).toBe('active');

  // A snapshot that crosses it: today's guide price at 1,700,000.
  run(INSERT_ROW, [WHIP, today(), 1700000, 500]);
  await evaluate(page);

  await expectTriggeredOnPage(page, { rule: 'Above 1.6m gp', trigger: '1.7m gp', item: 'Abyssal whip' });
  await rearmOnPage(page, { item: 'Abyssal whip' });
});

test('below: the price falling under the target fires the alert, and re-arming waits again', async ({ page }) => {
  const alert = await armAlert(page, {
    term: 'whip',
    kind: 'below',
    fields: { 'Alert me below (gp)': '1.4m' }
  });
  expect(alert.base_price).toBe(1523456);

  // A snapshot that crosses it: today's guide price at 1,300,000.
  run(INSERT_ROW, [WHIP, today(), 1300000, 500]);
  await evaluate(page);

  await expectTriggeredOnPage(page, { rule: 'Below 1.4m gp', trigger: '1.3m gp', item: 'Abyssal whip' });
  await rearmOnPage(page, { item: 'Abyssal whip' });
});

test('percent move: a rise past the percent from the armed price fires, and re-arming re-bases', async ({ page }) => {
  const alert = await armAlert(page, {
    term: 'whip',
    kind: 'percent_move',
    fields: { 'Move (%)': '5' },
    selects: { Direction: 'Rises' }
  });
  // The armed price is what the move is measured from.
  expect(alert.base_price).toBe(1523456);
  expect(alert.direction).toBe('up');

  // A snapshot 10% above the armed price crosses the 5% move.
  const crossed = Math.round(alert.base_price * 1.1);
  run(INSERT_ROW, [WHIP, today(), crossed, 500]);
  await evaluate(page);

  await expectTriggeredOnPage(page, {
    rule: 'Moves 5% up',
    trigger: '1.68m gp',
    item: 'Abyssal whip'
  });
  // Re-arming is re-basing: the rule watches from today's guide price again.
  await rearmOnPage(page, { item: 'Abyssal whip' });
  const rearmed = await (await page.request.get(`${API}/api/price_alerts`)).json();
  expect(rearmed.alerts[0].base_price).toBe(1523456);
  expect(rearmed.alerts[0].state).toBe('active');
});

test('stops falling: a fall past the percent that ticks back up fires, and re-arming waits again', async ({ page }) => {
  const alert = await armAlert(page, {
    term: 'snape',
    kind: 'stops_falling',
    fields: { 'Fall (%)': '10' }
  });
  // Snape grass prices at 330 in the recorded catalogue; that is the base.
  expect(alert.base_price).toBe(330);

  // A fall past 10% that has ticked back up: yesterday closed at 250, today
  // sits at 280 — 15% below the armed price and above yesterday's close.
  run(INSERT_ROW, [SNAP_GRASS, dayAgo(1), 250, 100]);
  run(INSERT_ROW, [SNAP_GRASS, today(), 280, 120]);
  await evaluate(page);

  await expectTriggeredOnPage(page, {
    rule: 'Stops falling 10%',
    trigger: '280 gp',
    item: 'Snape grass'
  });
  await rearmOnPage(page, { item: 'Snape grass' });
});

test('on a date: the day arriving fires the alert whatever the price, and re-arming waits again', async ({ page }) => {
  const alert = await armAlert(page, {
    term: 'whip',
    kind: 'on_date',
    fields: { Date: today() }
  });
  expect(alert.target_date).toBe(today());
  expect(alert.threshold).toBeNull();

  // No snapshot to cross: the day is what fires it.
  await evaluate(page);

  await page.goto('/alerts');
  const row = rowFor(page, 'Abyssal whip');
  await expect(row).toBeVisible();
  await expect(row).toContainText(`On ${today()}`);
  await expect(row).toContainText('Triggered');
  await expect(row).toContainText('1.52m gp');
  await expect(row).not.toContainText('Not yet');

  await rearmOnPage(page, { item: 'Abyssal whip' });
  // Re-armed, the day has still passed: the page keeps its active row — the
  // next evaluation fires it again, which is the re-arm route's contract.
  await expect(row).toContainText('Active');
});

test('the Alerts page reads cleanly in both themes, list and dialog', async ({ page }) => {
  await armAlert(page, { term: 'whip', kind: 'above', fields: { 'Alert me above (gp)': '1.6m' } });
  await page.goto('/alerts');

  // The theme flip animates colours; axe reads computed styles.
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await page.reload();
    await expect(rowFor(page, 'Abyssal whip')).toBeVisible();
    const violations = await scanDocument(page);
    expect(violations, `${theme}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
  }

  // The dialog, over the list, in the default layout.
  await page.getByRole('button', { name: 'Add alert' }).click();
  const dialog = page.getByRole('dialog', { name: 'Set an alert' });
  await expect(dialog).toBeVisible();
  const violations = await scanDocument(page);
  expect(violations, `dialog: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
});
