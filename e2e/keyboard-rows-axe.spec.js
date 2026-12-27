const { test, expect } = require('./fixtures');
const { request: apiRequest } = require('@playwright/test');
const path = require('path');
const { dataDir } = require('./data-dir');
const { resolvePorts } = require('./ports');
const { deleteSeededUrls } = require('./tradesCleanup');

test.use({ reducedMotion: 'reduce' });

// The backend this run started. The config pins the probed ports into the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

// Guides have no create API: guide rows exist only after a wiki sync, and the
// mocked sync shapes in e2e/server.js answer an empty guide index. The scans
// below seed stored guide rows through the app's own database layer instead,
// shaped exactly like services/guideSync.upsertWikiGuide stores them. The
// config pins this run's throwaway directory in E2E_DATA_DIR (workers would
// otherwise derive one from their own pid); refuse to seed anywhere that is
// not that scratch directory, then point the app's database layer at it.
if (!path.basename(dataDir).startsWith('rscalc-e2e-')) {
  throw new Error(
    `Refusing to seed guide rows: E2E_DATA_DIR is not the e2e scratch directory (${dataDir})`
  );
}
process.env.RS_CALC_DATA_DIR = dataDir;
const { run } = require('../backend/src/models/database');

async function scan(page, selector) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async (rootSelector) => {
    const root = rootSelector ? document.querySelector(rootSelector) : document;
    const results = await window.axe.run(root);
    return results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ id: v.id, impact: v.impact, help: v.help }));
  }, selector);
}

const COLLECTION_NAME = 'E2E keyboard rows set';
const METHOD_NAME = 'E2E keyboard rows method';
const GUIDE_KEY_PREFIX = 'Money-making guide/E2E ';

// Three shapes the Guides list renders: badges plus a wiki link, a
// free-to-play row with no requirements, and a row with nothing stated (no
// category, members or profit, no wiki link).
const SEEDED_GUIDES = [
  {
    wiki_key: `${GUIDE_KEY_PREFIX}hide tanning`,
    name: 'E2E hide tanning',
    category: 'Processing',
    members: 1,
    profit_per_hour_stated: 912000,
    requirements: JSON.stringify([{ type: 'skill', label: 'Level 40 Crafting' }]),
    description: 'Tan dragonhides at the Al Kharid tannery and sell the leathers.',
    wiki_url: 'https://runescape.wiki/w/Money-making_guide/E2E_hide_tanning',
    raw_wikitext: '{{Mmgtable|activity = E2E hide tanning|category = Processing|members = yes|profit = 912000}}',
    wiki_fetched_at: new Date().toISOString()
  },
  {
    wiki_key: `${GUIDE_KEY_PREFIX}flax picking`,
    name: 'E2E flax picking',
    category: 'Gathering',
    members: 0,
    profit_per_hour_stated: 180000,
    requirements: '[]',
    description: 'Pick flax behind the Lletya bank and sell it raw.',
    wiki_url: 'https://runescape.wiki/w/Money-making_guide/E2E_flax_picking',
    raw_wikitext: '{{Mmgtable|activity = E2E flax picking|category = Gathering|members = no|profit = 180000}}',
    wiki_fetched_at: new Date().toISOString()
  },
  {
    wiki_key: `${GUIDE_KEY_PREFIX}mystery row`,
    name: 'E2E mystery row',
    category: null,
    members: null,
    profit_per_hour_stated: null,
    requirements: '[]',
    description: null,
    wiki_url: null,
    raw_wikitext: '',
    wiki_fetched_at: new Date().toISOString()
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
      guide.wiki_fetched_at
    ]);
  }
}

function deleteSeededGuides() {
  run('DELETE FROM guides WHERE wiki_key LIKE ?', [`${GUIDE_KEY_PREFIX}%`]);
}

// Seed through the app's own API so the rows are exactly what the app stores.
async function createCollectionWithItems(request) {
  const created = await request.post(`${API}/api/collections`, {
    data: { collection_name: COLLECTION_NAME, notes: 'Seeded by keyboard-rows-axe.spec.js.' }
  });
  expect(created.status()).toBe(201);
  const { collection } = await created.json();
  for (const item of [
    { item_name: 'Abyssal whip', api_item_id: 4151, quantity: 2 },
    { item_name: 'Nature rune', api_item_id: 562, quantity: 100 }
  ]) {
    const added = await request.post(`${API}/api/collections/${collection.id}/items`, {
      data: item
    });
    expect(added.status()).toBe(201);
  }
  return collection.id;
}

async function createCustomMethod(request) {
  const created = await request.post(`${API}/api/methods`, {
    data: {
      name: METHOD_NAME,
      skill: 'Fletching',
      category: 'production',
      members: true,
      intensity: 'Low',
      description: 'Seeded by keyboard-rows-axe.spec.js so the scan sees the method rows.',
      requirements: [{ type: 'skill', label: 'Level 1 Fletching' }],
      inputs: [{ id: 53, quantity: 1 }],
      outputs: [{ id: 884, quantity: 1 }],
      base_xp: 1,
      iterations_per_hour: 500
    }
  });
  expect(created.status()).toBe(201);
}

// Leftovers from an earlier attempt (a retried run) would defeat the
// empty-state scans below, so every seeded row is removed before seeding and
// again when this file finishes. The cleanup is asserted (e2e/tradesCleanup.js,
// #1159): a list GET that fails fails the run, and a cleanup DELETE that
// fails fails the run with the failed URL in the message, every DELETE
// attempted even after one fails — a cleanup that warns and carries on would
// leave its rows in the shared throwaway database silently.
async function deleteSeededRows() {
  try {
    const context = await apiRequest.newContext();
    try {
      // 200 is the list route's max limit (parsePagination): a larger limit
      // answers 422, which the asserted GET below would turn into a failure
      // — the cleanup must really list every row it might have to remove.
      const methodsRes = await context.get(`${API}/api/methods?limit=200`);
      expect(methodsRes.status()).toBe(200);
      const urls = [];
      for (const method of (await methodsRes.json()).methods || []) {
        if (method.source === 'custom' && method.name === METHOD_NAME) {
          urls.push(`${API}/api/methods/${method.id}`);
        }
      }
      const collectionsRes = await context.get(`${API}/api/collections`);
      expect(collectionsRes.status()).toBe(200);
      for (const collection of (await collectionsRes.json()).collections || []) {
        if (collection.collection_name === COLLECTION_NAME) {
          urls.push(`${API}/api/collections/${collection.id}`);
        }
      }
      await deleteSeededUrls({ request: context, urls, label: 'keyboard-rows-axe' });
    } finally {
      await context.dispose();
    }
  } finally {
    // The guides are removed even when the API cleanup fails above: a seeded
    // guide row left behind leaks the same way.
    deleteSeededGuides();
  }
}

test('changed pages are accessible in default layout: empty states and the converted row lists', async ({ page }) => {
  test.setTimeout(120_000);

  await deleteSeededRows();

  // Search: the results render for a real query, as the shared DataTable (a
  // card grid in the default layout, a table in the others).
  await page.goto('/search');
  await page.getByLabel('Search items').fill('Abyssal whip');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.locator('.data-table-card, .data-table-row').first().waitFor();
  await expect(page.locator('.search-page .data-table-card, .search-page .data-table-row').first()).toBeVisible();
  expect(await scan(page, '.search-page')).toEqual([]);

  // Guides, designed empty state (kept as an additional case).
  await page.goto('/guides');
  await page.locator('.guides-page').waitFor();
  await expect(page.locator('.guides-page .empty-state')).toBeVisible();
  expect(await scan(page, '.guides-page')).toEqual([]);

  // Guides, the list on the shared DataTable (a card in the default layout):
  // the row's own button plus the name as the isolated wiki link #212 must be
  // inside the scanned root.
  seedGuides();
  await page.goto('/guides');
  await page.locator('.guides-page .data-table-card').first().waitFor();
  await expect(page.locator('.guides-page .data-table-card')).toHaveCount(3);
  await expect(page.locator('.guides-page').getByRole('button', { name: 'Open this guide' })).toHaveCount(3);
  await expect(page.locator('.guides-page .data-table-card a.wiki-link')).toHaveCount(2);
  expect(await scan(page, '.guides-page')).toEqual([]);

  // CollectionDetail, not-found error state (kept as an additional case) on
  // an id that exists in no spec's data.
  await page.goto('/collections/999999');
  await page.locator('.collection-detail-page').waitFor();
  await expect(page.getByText('Collection not found')).toBeVisible();
  expect(await scan(page, '.collection-detail-page')).toEqual([]);

  // CollectionDetail, the rendered item rows, then the add-item picker in its
  // dialog (the shared ItemPicker).
  const collectionId = await createCollectionWithItems(page.request);
  await page.goto(`/collections/${collectionId}`);
  await page.locator('.collection-detail-page .data-table-card, .collection-detail-page .data-table-row').first().waitFor();
  await expect(page.locator('.collection-detail-page .data-table-card, .collection-detail-page .data-table-row')).toHaveCount(2);
  expect(await scan(page, '.collection-detail-page')).toEqual([]);

  await page.getByRole('button', { name: 'Add item' }).first().click();
  const addDialog = page.getByRole('dialog', { name: 'Add item' });
  await addDialog.getByLabel('Search items').fill('rune');
  await addDialog.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(addDialog.getByRole('button', { name: 'Choose this item' })).toHaveCount(2);
  expect(await scan(page, '.collection-detail-page')).toEqual([]);

  // MyMethods, designed empty state with the dialog closed (kept as an
  // additional case).
  await page.goto('/my-methods');
  await page.locator('.my-methods-page').waitFor();
  await expect(page.locator('.my-methods-page .empty-state')).toBeVisible();
  expect(await scan(page, '.my-methods-page')).toEqual([]);

  // MyMethods, the list as the shared table: a card in the default layout.
  await createCustomMethod(page.request);
  await page.goto('/my-methods');
  await page.locator('.my-methods-page .data-table-card').first().waitFor();
  await expect(page.locator('.my-methods-page .data-table-card')).toHaveCount(1);
  expect(await scan(page, '.my-methods-page')).toEqual([]);

  // MyMethods, the editor dialog with an item picker open: the picker's rows
  // render only after a search inside it. The dialog renders into <body>,
  // outside the page root, so this scan covers the whole document.
  await page.locator('.my-methods-page').getByRole('button', { name: 'Edit' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  const inputs = dialog.getByRole('tabpanel', { name: /^Inputs \(/ });
  await inputs.getByRole('button', { name: 'Add item' }).click();
  const picker = inputs.locator('.item-picker');
  await picker.getByPlaceholder('Search for an item…').fill('arrow');
  await picker.getByRole('button', { name: 'Search' }).click();
  // The header and the two rows "arrow" matches.
  await expect(picker.getByRole('row')).toHaveCount(3);
  expect(await scan(page, null)).toEqual([]);
});

test.afterAll(async () => {
  // One shared database: leave it as the specs after this file found it.
  await deleteSeededRows();
});
