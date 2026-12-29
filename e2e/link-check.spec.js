// Goal 3's done-check, offline: every view the e2e fixtures can open is walked,
// every rendered link to runescape.wiki is checked against the canonical
// pageUrl() form and the recorded titles, and clicking one is proved to open
// outside the app. No live request is made: upstream is intercepted by
// e2e/server.js and any wiki navigation is recorded and aborted here.
const { test, expect } = require('./fixtures');
const { request } = require('@playwright/test');
const { resolvePorts } = require('./ports');
const { checkWikiLink, expectedHref } = require('./link-check');
const MethodCodec = require('../shared/methodCodec');

const mapping = require('./fixtures/rs-mapping.json');
const recordedTitles = require('./fixtures/wiki-titles.json');

// The backend the e2e suite started, as the config pinned its port. (PR #99's
// original hardcoded 3103; today's config probes a free pair per run.)
const API_ORIGIN = resolvePorts().backendUrl;

// Every title a view may link to: items of the recorded catalogue mapping and
// the wiki pages recorded in wiki-titles.json.
const KNOWN_TITLES = new Set([
  ...mapping.map((item) => item.name),
  ...recordedTitles.titles
]);

// The href every Market Watch index link shares, and the tiles the index strip
// renders once its answer has landed.
const INDEX_HREF_PREFIX = expectedHref('RuneScape:Grand Exchange Market Watch') + '/';
const INDEX_TILES = 6;

const WHIP = mapping.find((item) => item.id === 4151);

// This spec creates its own rows so it never depends on another spec's state.
const RUN = Date.now().toString(36);
const CUSTOM_NAME = `E2E link check ${RUN}`;
const TRADE_NOTE = `E2E link check trade ${RUN}`;

// Every route today's shell can open: the walk covers each of them in the
// default layout. The other two layouts differ in arrangement only, and an
// arrangement renders the same anchors a page's data rows carry, so no layout
// carries a link the default one lacks.
const LIST_VIEWS = [
  '/search',
  '/saved',
  '/watchlist',
  '/alerts',
  '/frequent',
  '/collections',
  '/methods',
  '/guides',
  '/screener',
  '/alch',
  '/calculators',
  '/shops',
  '/news',
  '/my-methods',
  '/share',
  '/trades',
  '/settings'
];

let api;
let customMethod;
let collection;
let seedMethods;
// The market home's curated tables with members, in served order: the walk
// opens each one, by chip for the wiki's named sets and through the category
// select for Jagex's Grand Exchange categories.
let walkTables = [];

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: API_ORIGIN });

  const createdMethod = await api.post('/api/methods', {
    data: {
      name: CUSTOM_NAME,
      skill: 'Fletching',
      category: 'processing',
      members: false,
      description: 'Created by the offline wiki link check.',
      requirements: [],
      inputs: [{ id: 53, name: 'Headless shaft', quantity: 1 }],
      outputs: [{ id: 884, name: 'Iron arrow', quantity: 1 }],
      base_xp: 0,
      iterations_per_hour: 1,
      wiki_url: expectedHref('Fletching')
    }
  });
  expect(createdMethod.ok(), await createdMethod.text()).toBeTruthy();
  customMethod = (await createdMethod.json()).method;

  const createdCollection = await api.post('/api/collections', {
    data: { collection_name: `E2E link check ${RUN}` }
  });
  expect(createdCollection.ok(), await createdCollection.text()).toBeTruthy();
  collection = (await createdCollection.json()).collection;

  const addedItem = await api.post(`/api/collections/${collection.id}/items`, {
    data: { item_name: WHIP.name, api_item_id: WHIP.id, quantity: 1 }
  });
  expect(addedItem.ok(), await addedItem.text()).toBeTruthy();

  // One trade: the trades list is the one Yours view whose rows link their
  // item to the wiki, so the walk checks that link on its own row.
  const createdTrade = await api.post('/api/trades', {
    data: {
      item_name: WHIP.name,
      api_item_id: WHIP.id,
      direction: 'buy',
      quantity: 1,
      price_each: 1000,
      note: TRADE_NOTE
    }
  });
  expect(createdTrade.ok(), await createdTrade.text()).toBeTruthy();

  // One alert: the Alerts page's rows link their item to the wiki (the route
  // resolves the page from the catalogue), so the walk checks that link on
  // its own row. A threshold the whip never crosses keeps the row armed.
  const createdAlert = await api.post('/api/price_alerts', {
    data: { item_id: WHIP.id, kind: 'above', threshold: 2000000 }
  });
  expect(createdAlert.ok(), await createdAlert.text()).toBeTruthy();

  const seeds = await api.get('/api/methods?origin=seed&limit=200');
  expect(seeds.ok(), await seeds.text()).toBeTruthy();
  seedMethods = (await seeds.json()).methods.filter((method) => method.wiki_url);

  // The market home's curated tables, so the walk opens each one by name.
  const tables = await api.get('/api/market/tables');
  expect(tables.ok(), await tables.text()).toBeTruthy();
  walkTables = (await tables.json())
    .tables.filter((table) => table.item_count > 0)
    .map((table) => ({
      name: table.name,
      // Jagex's categories are picked through the select, whose option label
      // carries the count; the wiki's named sets are chips by name.
      count: table.item_count,
      isCategory: /^\d+$/.test(String(table.id))
    }));
});

test.afterAll(async () => {
  await api?.dispose();
});

// Open a page and wait until its data has landed: every page carries a title,
// and a loading page shows the shared skeleton rows.
async function open(page, path) {
  await page.goto(path);
  await expect(page.locator('.page-title').first()).toBeVisible();
  await expect(page.locator('.skeleton-list')).toHaveCount(0);
}

// Collect every rendered anchor to runescape.wiki exactly as written (the
// attribute, not the browser-normalized property, so a raw space survives).
async function collectWikiLinks(page) {
  return page.locator('a[href*="runescape.wiki"]').evaluateAll((anchors) =>
    anchors.map((anchor) => ({
      href: anchor.getAttribute('href'),
      target: anchor.getAttribute('target'),
      rel: anchor.getAttribute('rel'),
      text: (anchor.textContent || '').trim()
    }))
  );
}

// Check every wiki link on the current page; fail with the view, the link text
// and the reason — and, for an unrecorded title, the detail that names the
// fixture the title would be recorded in. Returns the links for callers that
// need to click one.
async function checkWikiLinks(page, view, { requireLink = false, requireIndexLinks = false } = {}) {
  const links = await collectWikiLinks(page);
  if (requireLink) {
    expect(links.length, `${view}: expected at least one wiki link`).toBeGreaterThan(0);
  }
  if (requireIndexLinks) {
    const indexLinks = links.filter((link) => link.href.startsWith(INDEX_HREF_PREFIX));
    expect(
      indexLinks.length,
      `${view}: expected the ${INDEX_TILES} Market Watch index pages to be linked`
    ).toBe(INDEX_TILES);
  }
  for (const link of links) {
    const result = checkWikiLink(link.href, link, KNOWN_TITLES);
    expect(
      result.ok,
      `${view}: "${link.text}" -> ${link.href} (${
        result.ok ? 'ok' : [result.reason, result.detail].filter(Boolean).join(': ')
      })`
    ).toBe(true);
  }
  return links;
}

// The screener's index strip lands with the market refresh, after the page's
// own data: wait for the six tiles so the same spec never passes on one run
// and fails on the next.
async function openScreener(page) {
  await open(page, '/screener');
  await expect(page.locator('.market-index-tile')).toHaveCount(INDEX_TILES, { timeout: 30_000 });
}

// A curated price table on the market home: opened by its chip, or through the
// category select for Jagex's Grand Exchange categories. The table's rows are
// a chunked list, so the wait is its rendered table, captioned for the table.
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function openPriceTable(page, table) {
  // The chip's accessible name carries the count ("Rares 21"); the category
  // select's option is "Ammunition (3)".
  const chip = page
    .locator('.home-tables')
    .getByRole('button', { name: new RegExp(`^${escapeRegExp(table.name)} \\d+$`) });
  if (await chip.count()) {
    await chip.click();
  } else {
    await page
      .getByLabel("Jagex's category")
      .selectOption({ label: `${table.name} (${table.count})` });
  }
  await expect(
    page.getByRole('table', { name: new RegExp(`^${escapeRegExp(table.name)} price table$`) })
  ).toBeVisible();
}

test('every view links only to canonical recorded wiki pages', async ({ page, baseURL }) => {
  test.setTimeout(180_000);

  for (const view of LIST_VIEWS) {
    if (view === '/screener') {
      await openScreener(page);
      await checkWikiLinks(page, view, { requireLink: true, requireIndexLinks: true });
      continue;
    }
    await open(page, view);
    if (view === '/alerts') {
      // The armed alert's row has landed before collecting, so its wiki link
      // is what the walk checks, not an empty list's.
      await expect(
        page
          .locator('.alerts-table')
          .getByRole('link', { name: /on the RuneScape Wiki/ })
          .first()
      ).toBeVisible();
      await checkWikiLinks(page, view, { requireLink: true });
      continue;
    }
    if (view === '/calculators') {
      // The smithing calculator answers on mount, so its own wiki page is
      // linked before anything is picked.
      await expect(
        page.getByRole('link', { name: 'The Smithing profit calculator on the RuneScape Wiki' })
      ).toBeVisible();
      await checkWikiLinks(page, view, { requireLink: true });
      continue;
    }
    if (view === '/news') {
      // The four tabs carry their links one tab at a time: each tab's answer
      // has landed before its links are collected. The calendar is the tab
      // that carries wiki links while a window is current or upcoming; when
      // it has no rows at all the empty state must say so instead, so the
      // walk never passes on a silently missing calendar.
      for (const tab of ['Warnings', 'Feed', 'Updates', 'Seasonal']) {
        await page.getByRole('tab', { name: tab }).click();
        await expect(page.locator('.skeleton-list')).toHaveCount(0);
        await expect(page.getByRole('status')).toHaveCount(0);
        if (tab === 'Seasonal') {
          const empty = page.getByText('No windows coming up');
          const requireLink = (await empty.count()) === 0;
          if (!requireLink) await expect(empty).toBeVisible();
          await checkWikiLinks(page, `${view} (${tab})`, { requireLink });
          continue;
        }
        await checkWikiLinks(page, `${view} (${tab})`);
      }
      continue;
    }
    if (view === '/search') {
      // The home opens its first curated table; the walk requires its rows to
      // have landed before collecting, then walks every other table, so the
      // names every curated table links are checked.
      await openPriceTable(page, walkTables[0]);
      await checkWikiLinks(page, view, { requireLink: true });
      for (const table of walkTables.slice(1)) {
        await openPriceTable(page, table);
        await checkWikiLinks(page, `search table "${table.name}"`, { requireLink: true });
      }
      continue;
    }
    await checkWikiLinks(page, view);
  }

  // Item page, opened by its deep link.
  await open(page, '/search?item=4151');
  await expect(page.locator('.item-detail')).toBeVisible();
  await checkWikiLinks(page, '/search?item=4151', { requireLink: true });

  // Market Screener row drawer.
  await openScreener(page);
  await page.getByRole('button', { name: 'View details' }).first().click();
  await expect(page.locator('.detail-drawer')).toBeVisible();
  await checkWikiLinks(page, 'screener drawer', { requireLink: true });
  await page.locator('.drawer-close').click();

  // High Alch row drawer (the whip is in the recorded catalogue).
  await open(page, '/alch');
  await page.getByRole('button', { name: 'View details' }).first().click();
  await expect(page.locator('.detail-drawer')).toBeVisible();
  await checkWikiLinks(page, 'alch drawer', { requireLink: true });
  await page.locator('.drawer-close').click();

  // Every seed method's detail: this is where the recorded seed pages appear.
  for (const seed of seedMethods) {
    await open(page, `/methods?method=${seed.id}`);
    await expect(page.locator('.method-detail')).toBeVisible();
    await checkWikiLinks(page, `seed method "${seed.name}"`, { requireLink: true });
  }

  // A custom method, created through the API, in the Methods deep link...
  await open(page, `/methods?method=${customMethod.id}`);
  await expect(page.locator('.method-detail')).toBeVisible();
  await checkWikiLinks(page, 'custom method detail', { requireLink: true });

  // ...and in the My Methods editor's preview field.
  await open(page, '/my-methods');
  await page
    .locator('.data-table-table tbody tr, .data-table-card')
    .filter({ hasText: CUSTOM_NAME })
    .getByRole('button', { name: 'Edit' })
    .click();
  const editor = page.getByRole('dialog', { name: `Edit: ${CUSTOM_NAME}` });
  await expect(editor.locator('.method-form')).toBeVisible();
  // The editor shows two: the Wiki URL field's preview and the input row's
  // item link.
  await expect(editor.locator('a.wiki-link').first()).toBeVisible();
  await checkWikiLinks(page, 'my methods editor', { requireLink: true });

  // A collection holding the whip.
  await open(page, `/collections/${collection.id}`);
  await checkWikiLinks(page, `collection ${collection.id}`);

  // The share preview of a link this spec builds itself.
  await page.goto(MethodCodec.buildShareUrl(customMethod, baseURL));
  await expect(page.locator('.method-form')).toBeVisible();
  await checkWikiLinks(page, 'share preview', { requireLink: true });

  // The Ctrl+K palette, open on a query.
  await open(page, '/search');
  await page.getByRole('button', { name: 'Quick find' }).click();
  const palette = page.getByRole('dialog', { name: 'Global search' });
  await palette.getByRole('combobox').fill('whip');
  await expect(palette.getByRole('option').first()).toBeVisible();
  await checkWikiLinks(page, 'Ctrl+K palette');
});

// The second half of the done-check: a wiki link never navigates the app
// itself. Clicking it must request exactly its href from a new page of the
// context while the app page stays where it was.
test('wiki links open outside the app', async ({ context, page, baseURL }) => {
  test.setTimeout(180_000);

  const wikiRequests = [];
  const appPageWikiRequests = [];
  const openedPages = [];
  // The popup's first navigation is issued before its frame exists, so it
  // cannot be attributed to a page object directly. Record it at the context
  // level, record what the app page itself requests, and count the pages the
  // context opens: only a new page can be the source.
  page.on('request', (request) => {
    if (request.url().startsWith('https://runescape.wiki/')) {
      appPageWikiRequests.push(request.url());
    }
  });
  await context.route('https://runescape.wiki/**', (route) => {
    wikiRequests.push(route.request().url());
    return route.abort();
  });
  context.on('page', (opened) => openedPages.push(opened));

  async function expectOpensOutside(link, view) {
    wikiRequests.length = 0;
    appPageWikiRequests.length = 0;
    openedPages.length = 0;
    const href = await link.getAttribute('href');
    const before = page.url();

    await link.click();
    await expect
      .poll(() => wikiRequests.length, { message: `${view}: no navigation requested` })
      .toBe(1);

    expect(wikiRequests[0], `${view}: requested the link's href`).toBe(href);
    expect(appPageWikiRequests, `${view}: the app's own frame requested nothing`).toEqual([]);
    await expect
      .poll(() => openedPages.length, { message: `${view}: the context opened a page` })
      .toBe(1);
    expect(page.url(), `${view}: the app page did not navigate`).toBe(before);
    await expect(page.locator('#root')).toBeVisible();

    for (const opened of openedPages) await opened.close().catch(() => {});
  }

  // Item page.
  await open(page, '/search?item=4151');
  await expect(page.locator('.item-detail')).toBeVisible();
  await expectOpensOutside(page.locator('.item-detail a.wiki-link').first(), 'item page');

  // Screener drawer.
  await openScreener(page);
  await page.getByRole('button', { name: 'View details' }).first().click();
  await expect(page.locator('.detail-drawer')).toBeVisible();
  await expectOpensOutside(page.locator('.detail-drawer a.wiki-link').first(), 'screener drawer');
  await page.locator('.drawer-close').click();

  // High Alch drawer.
  await open(page, '/alch');
  await page.getByRole('button', { name: 'View details' }).first().click();
  await expect(page.locator('.detail-drawer')).toBeVisible();
  await expectOpensOutside(page.locator('.detail-drawer a.wiki-link').first(), 'alch drawer');
  await page.locator('.drawer-close').click();

  // Seed method.
  await open(page, `/methods?method=${seedMethods[0].id}`);
  await expect(page.locator('.method-detail')).toBeVisible();
  await expectOpensOutside(page.locator('.method-detail a.wiki-link').first(), 'seed method');

  // Custom method deep link.
  await open(page, `/methods?method=${customMethod.id}`);
  await expect(page.locator('.method-detail')).toBeVisible();
  await expectOpensOutside(page.locator('.method-detail a.wiki-link').first(), 'custom method');

  // My Methods editor preview.
  await open(page, '/my-methods');
  await page
    .locator('.data-table-table tbody tr, .data-table-card')
    .filter({ hasText: CUSTOM_NAME })
    .getByRole('button', { name: 'Edit' })
    .click();
  const editor = page.getByRole('dialog', { name: `Edit: ${CUSTOM_NAME}` });
  await expect(editor.locator('a.wiki-link').first()).toBeVisible();
  await expectOpensOutside(editor.locator('a.wiki-link').first(), 'my methods editor');

  // Share preview.
  await page.goto(MethodCodec.buildShareUrl(customMethod, baseURL));
  await expect(page.locator('.method-form')).toBeVisible();
  await expect(page.locator('.method-form a.wiki-link').first()).toBeVisible();
  await expectOpensOutside(page.locator('.method-form a.wiki-link').first(), 'share preview');
});
