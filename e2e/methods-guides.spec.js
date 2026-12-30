const { test, expect } = require('./fixtures');
const { scan } = require('./axe');
const path = require('path');
const { dataDir } = require('./data-dir');
const { resolvePorts } = require('./ports');

test.use({ reducedMotion: 'reduce' });

// Methods and Guides on the shared parts (docs/design/direction.md, section
// 6.16): the list as the shared table, the compare panel that pins over the
// foot of the page, the reading pane the address names, the editor dialog,
// each with an axe scan of the whole document.

// Resolves this run's probed ports: the config pins them into the
// environment before workers fork, so resolving here agrees with it.
resolvePorts();

// Guides have no create API: guide rows exist only after a wiki sync, and the
// mocked sync shapes in e2e/server.js answer an empty guide index. The flow
// below seeds two guide rows through the app's own database layer instead,
// shaped exactly like services/guideSync.upsertWikiGuide stores them (as
// keyboard-rows-axe.spec.js does), in this run's throwaway directory only.
if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
  throw new Error(
    `Refusing to seed guide rows: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`
  );
}
process.env.RS_CALC_DATA_DIR = dataDir;
const { run } = require('../backend/src/models/database');

const GUIDE_KEY_PREFIX = 'Money-making guide/E2E slice 6 ';

const SEEDED_GUIDES = [
  {
    wiki_key: `${GUIDE_KEY_PREFIX}cleaning herbs`,
    name: 'E2E cleaning herbs',
    category: 'Herblore',
    members: 0,
    profit_per_hour_stated: 912000,
    requirements: JSON.stringify([{ type: 'skill', label: 'Level 3 Herblore' }]),
    description: 'Buy grimy herbs, clean them, sell the clean ones.',
    wiki_url: 'https://runescape.wiki/w/Money-making_guide/E2E_cleaning_herbs',
    raw_wikitext: ''
  },
  {
    wiki_key: `${GUIDE_KEY_PREFIX}tan leather`,
    name: 'E2E tanning leather',
    category: 'Processing',
    members: 1,
    profit_per_hour_stated: null,
    requirements: '[]',
    description: null,
    wiki_url: null,
    raw_wikitext: ''
  }
];

function seedGuides() {
  const statement = `INSERT INTO guides
    (wiki_key, origin, name, category, members, profit_per_hour_stated, requirements,
     description, wiki_url, raw_wikitext, wiki_fetched_at)
    VALUES (?, 'wiki', ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  for (const guide of SEEDED_GUIDES) {
    run(statement, [
      guide.wiki_key,
      guide.name,
      guide.category,
      guide.members,
      guide.profit_per_hour_stated,
      guide.requirements,
      guide.description,
      guide.wiki_url,
      guide.raw_wikitext,
      new Date().toISOString()
    ]);
  }
}

// The guides are this file's only rows in the shared database: a failed
// cleanup fails the run (#1159) instead of warning and leaving them behind
// for the later specs and the next run's fixtures.
function deleteSeededGuides() {
  run('DELETE FROM guides WHERE wiki_key LIKE ?', [`${GUIDE_KEY_PREFIX}%`]);
}

test.afterAll(async () => {
  // One shared database: leave it as the specs after this file found it.
  deleteSeededGuides();
});

// axe over the whole document (e2e/axe.js's scan, no selector): the serious
// and critical violations only, asserted by the tests below.

// A list row by the text it holds (a card in the Cards layout, a table row in
// the others), and the button in it that opens the row.
const rowOf = (page, text) =>
  page.locator('.data-table-card, .data-table-row', { hasText: text }).first();

test('Methods: the list ranks the methods, and the compare panel holds several without moving the list', async ({ page }) => {
  await page.goto('/methods');
  const list = page.locator('.methods-list');
  await expect(list.locator('.data-table-card, .data-table-row').first()).toBeVisible();

  // The header: the harvest's chip, the count and the one action.
  const header = page.locator('.page-header');
  await expect(header.getByText('Wiki methods')).toBeVisible();
  await expect(header.getByText(/\d+ methods?/)).toBeVisible();
  await expect(header.getByRole('button', { name: 'Harvest from wiki' })).toBeVisible();
  // The price basis (issue #1513): the recorded feed's trades are older than
  // the 15-minute window, so every figure here is on the guide price and the
  // header says so — a Guide prices badge and the one-sentence note under it.
  await expect(header.locator('.rs-badge', { hasText: 'Guide prices' })).toHaveAttribute('data-basis', 'guide');
  await expect(
    page.getByText(/Guide prices: no item had a trade in the last 15 minutes, so every figure uses the daily guide price\./)
  ).toBeVisible();

  // In the table arrangement every figure column carries its unit, and the
  // wiki's stated figure stands beside the live ones.
  await list.getByRole('radio', { name: 'Table', exact: true }).check();
  for (const name of [
    'Profit / hour after tax (gp)',
    'Profit / hour (gp)',
    'Wiki stated / hour (gp)'
  ]) {
    await expect(page.getByRole('columnheader', { name })).toBeVisible();
  }

  // Two methods open as tabs; the panel is pinned and the list is unmoved.
  await rowOf(page, 'Headless shafts').getByRole('button', { name: 'Open this method' }).click();
  await rowOf(page, 'Iron arrows').getByRole('button', { name: 'Open this method' }).click();
  const panel = page.locator('.methods-compare');
  await expect(panel).toHaveClass(/is-open/);
  await expect(panel.getByRole('tab')).toHaveCount(2);
  await expect(panel.getByRole('tab', { name: 'Iron arrows' })).toHaveAttribute('aria-selected', 'true');
  const panelBox = await panel.boundingBox();
  // Pinned to the foot of the window: its foot is a step above the bottom.
  expect(panelBox.y + panelBox.height).toBeGreaterThan(page.viewportSize().height - 24);
  await expect(panel.locator('.method-detail').getByRole('link', { name: 'View on wiki' })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/Fletching'
  );
  await expect(panel.getByText('live-computed', { exact: true })).toBeVisible();
  await expect(panel.getByText('wiki-stated', { exact: true })).toBeVisible();
  expect(await scan(page, null, { assert: false })).toEqual([]);

  // Closing hands the seat to the neighbour, then unpins the region.
  await panel.getByRole('button', { name: 'Close tab' }).click();
  await expect(panel.getByRole('tab')).toHaveCount(1);
  await expect(panel.getByRole('tab', { name: 'Headless shafts' })).toHaveAttribute('aria-selected', 'true');
  await panel.getByRole('button', { name: 'Close tab' }).click();
  await expect(panel).not.toHaveClass(/is-open/);
  await expect(panel.getByText('Nothing open yet')).toBeVisible();

  // The sort is the table's own, by one key: the header click reaches the
  // route, the header says which way it sorts, and the best XP leads (the
  // seeds' highest is Green dragonhide bodies).
  await page.getByRole('button', { name: /^XP \/ hour/i }).click();
  await expect(page.getByRole('columnheader', { name: /^XP \/ hour/i })).toHaveAttribute(
    'aria-sort',
    'descending'
  );
  await expect(list.locator('.data-table-row').first()).toContainText('Green dragonhide bodies');
});

test('Guides: the address names the open guide, the editor is a dialog, and an address naming none says so', async ({ page }) => {
  deleteSeededGuides();
  seedGuides();

  await page.goto('/guides');
  await expect(page.locator('.guides-page .data-table-card, .guides-page .data-table-row')).toHaveCount(2);
  await expect(page.locator('.page-header').getByRole('button', { name: 'Sync from wiki' })).toBeVisible();
  // A guide that states no profit shows the em dash, never 0.
  const silent = page.locator('.guides-page .data-table-card, .guides-page .data-table-row', {
    hasText: 'E2E tanning leather'
  });
  await expect(silent).toContainText('—');

  await rowOf(page, 'E2E cleaning herbs').getByRole('button', { name: 'Open this guide' }).click();
  await expect(page).toHaveURL(/\/guides\?guide=\d+/);
  const pane = page.locator('.guide-detail');
  await expect(pane.getByRole('heading', { name: 'E2E cleaning herbs' })).toBeVisible();
  await expect(pane.getByRole('link', { name: 'View on wiki' })).toHaveAttribute(
    'href',
    'https://runescape.wiki/w/Money-making_guide/E2E_cleaning_herbs'
  );
  await expect(pane.getByText('912,000 gp')).toBeVisible();
  await expect(pane.getByText('skill · Level 3 Herblore')).toBeVisible();
  expect(await scan(page, null, { assert: false })).toEqual([]);

  // The editor is the shared dialog; Cancel leaves the guide as it was.
  await pane.getByRole('button', { name: 'Edit' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit guide' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Name')).toHaveValue('E2E cleaning herbs');
  expect(await scan(page, null, { assert: false })).toEqual([]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pane.getByRole('heading', { name: 'E2E cleaning herbs' })).toBeVisible();

  // An address that names no guide keeps the page and says so.
  await page.goto('/guides?guide=not-an-id');
  await expect(page.getByText('Guide not found.')).toBeVisible();
  await expect(page.getByLabel('Search guides')).toBeVisible();
  expect(await scan(page, null, { assert: false })).toEqual([]);
});
