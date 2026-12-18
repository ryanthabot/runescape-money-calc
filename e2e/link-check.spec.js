// Goal 3's done-check, offline: every view the e2e fixtures can open is walked,
// every rendered link to runescape.wiki is checked against the canonical
// pageUrl() form and the recorded titles, and clicking one is proved to open
// outside the app. No live request is made: upstream is intercepted by
// e2e/server.js and any wiki navigation is recorded and aborted here.
const { test, expect } = require('./fixtures');
const { request } = require('@playwright/test');
const { checkWikiLink, expectedHref } = require('./link-check');
const MethodCodec = require('../shared/methodCodec');

const mapping = require('./fixtures/rs-mapping.json');
const recordedTitles = require('./fixtures/wiki-titles.json');

// The backend the e2e suite starts (playwright.config.js: BACKEND_PORT).
const API_ORIGIN = 'http://127.0.0.1:3103';

// Every title a view may link to: items of the recorded catalogue mapping and
// the wiki pages recorded in wiki-titles.json.
const KNOWN_TITLES = new Set([
  ...mapping.map((item) => item.name),
  ...recordedTitles.titles
]);

const WHIP = mapping.find((item) => item.id === 4151);

// This spec creates its own rows so it never depends on another spec's state.
const RUN = Date.now().toString(36);
const CUSTOM_NAME = `E2E link check ${RUN}`;

const LIST_VIEWS = [
  '/search',
  '/saved',
  '/frequent',
  '/collections',
  '/methods',
  '/guides',
  '/screener',
  '/alch',
  '/shops',
  '/my-methods',
  '/share'
];

let api;
let customMethod;
let collection;
let seedMethods;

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

  const seeds = await api.get('/api/methods?origin=seed&limit=200');
  expect(seeds.ok(), await seeds.text()).toBeTruthy();
  seedMethods = (await seeds.json()).methods.filter((method) => method.wiki_url);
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
// and the reason. Returns the links for callers that need to click one.
async function checkWikiLinks(page, view, { requireLink = false } = {}) {
  const links = await collectWikiLinks(page);
  if (requireLink) {
    expect(links.length, `${view}: expected at least one wiki link`).toBeGreaterThan(0);
  }
  for (const link of links) {
    const result = checkWikiLink(link.href, link, KNOWN_TITLES);
    expect(
      result.ok,
      `${view}: "${link.text}" -> ${link.href} (${result.ok ? 'ok' : result.reason})`
    ).toBe(true);
  }
  return links;
}

test('every view links only to canonical recorded wiki pages', async ({ page, baseURL }) => {
  test.setTimeout(180_000);

  for (const view of LIST_VIEWS) {
    await open(page, view);
    await checkWikiLinks(page, view);
  }

  // Item page, opened by its deep link.
  await open(page, '/search?item=4151');
  await expect(page.locator('.item-detail')).toBeVisible();
  await checkWikiLinks(page, '/search?item=4151', { requireLink: true });

  // Market Screener row drawer.
  await open(page, '/screener');
  await page.locator('.market-table tbody tr').first().click();
  await expect(page.locator('.detail-drawer')).toBeVisible();
  await checkWikiLinks(page, 'screener drawer', { requireLink: true });
  await page.locator('.drawer-close').click();

  // High Alch row drawer (the whip is in the recorded catalogue).
  await open(page, '/alch');
  await page.locator('.market-table tbody tr').first().click();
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
    .locator('.my-method-card')
    .filter({ hasText: CUSTOM_NAME })
    .getByRole('button', { name: 'Edit' })
    .click();
  await expect(page.locator('.method-form')).toBeVisible();
  await expect(page.locator('.field-wiki-link')).toBeVisible();
  await checkWikiLinks(page, 'my methods editor', { requireLink: true });

  // A collection holding the whip.
  await open(page, `/collections/${collection.id}`);
  await checkWikiLinks(page, `collection ${collection.id}`);

  // The share preview of a link this spec builds itself.
  await page.goto(MethodCodec.buildShareUrl(customMethod, baseURL));
  await expect(page.locator('.share-preview')).toBeVisible();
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
  await open(page, '/screener');
  await page.locator('.market-table tbody tr').first().click();
  await expect(page.locator('.detail-drawer')).toBeVisible();
  await expectOpensOutside(page.locator('.detail-drawer a.wiki-link').first(), 'screener drawer');
  await page.locator('.drawer-close').click();

  // High Alch drawer.
  await open(page, '/alch');
  await page.locator('.market-table tbody tr').first().click();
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
    .locator('.my-method-card')
    .filter({ hasText: CUSTOM_NAME })
    .getByRole('button', { name: 'Edit' })
    .click();
  await expect(page.locator('.field-wiki-link')).toBeVisible();
  await expectOpensOutside(page.locator('.field-wiki-link').first(), 'my methods editor');

  // Share preview.
  await page.goto(MethodCodec.buildShareUrl(customMethod, baseURL));
  await expect(page.locator('.share-preview')).toBeVisible();
  await expectOpensOutside(page.locator('.preview-wiki-link').first(), 'share preview');
});
