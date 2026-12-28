const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { resolvePorts } = require('./ports');
const {
  YOURS_VIEWPORT,
  YOURS_ARRANGEMENTS,
  normaliseTracks
} = require('./layout-arrangements');

// The arrangement of the Yours pages, in the shape of the Settings
// arrangement pins (settings.spec.js and settings-arrangement-probe.spec.js):
// the computed track list is what a layout's stylesheet owns, and a broken
// arrangement changes the list, not just how many tracks it has.

test.use({ viewport: YOURS_VIEWPORT });

// The backend this run started, as the config pinned its port.
const API = resolvePorts().backendUrl;

const STYLES_DIR = path.join(__dirname, '..', 'frontend', 'src', 'styles', 'layouts');

const COLLECTION_NAME = 'Arrangement set';

// Rows enough for each page to show its list, and a collection with an item
// (so its page leads with a priced total), seeded through the app's own API
// (the e2e suite shares one database, so a page may already hold them).
async function seed(request) {
  const saved = await (await request.get(`${API}/api/saved_items`)).json();
  if (!saved || !saved.items || saved.items.length === 0) {
    await request.post(`${API}/api/saved_items`, {
      data: { item_name: 'Abyssal whip', api_item_id: 4151, quantity: 2 }
    });
  }
  await request.post(`${API}/api/frequent_items/4151/view`);
  // 201, or 409 when an earlier spec left it watched.
  await request.post(`${API}/api/watchlist`, { data: { api_item_id: 4151 } });
  // The Alerts page's list renders once anything is armed.
  const alerts = await (await request.get(`${API}/api/price_alerts`)).json();
  if (!alerts.alerts || alerts.alerts.length === 0) {
    await request.post(`${API}/api/price_alerts`, {
      data: { item_id: 4151, kind: 'above', threshold: 2000000 }
    });
  }

  const listed = await (await request.get(`${API}/api/collections`)).json();
  const mine = (listed.collections || []).find((c) => c.collection_name === COLLECTION_NAME);
  let collectionId;
  if (mine) {
    collectionId = mine.id;
  } else {
    const created = await request.post(`${API}/api/collections`, {
      data: { collection_name: COLLECTION_NAME }
    });
    collectionId = (await created.json()).collection.id;
  }
  if (!mine || mine.item_count === 0) {
    await request.post(`${API}/api/collections/${collectionId}/items`, {
      data: { item_name: 'Abyssal whip', api_item_id: 4151, quantity: 2 }
    });
  }
  return collectionId;
}

function pages(collectionId) {
  return [
    // Saved's and the Collections list's summary strips render once there is
    // anything to show.
    { route: '/saved', root: '.saved-page', ready: '.saved-page .saved-summary', summary: '.saved-summary' },
    { route: '/frequent', root: '.frequent-page', ready: '.frequent-page .data-table-row, .frequent-page .data-table-card' },
    { route: '/watchlist', root: '.watchlist-page', ready: '.watchlist-page .data-table-row, .watchlist-page .data-table-card' },
    { route: '/alerts', root: '.alerts-page', ready: '.alerts-page .data-table-row, .alerts-page .data-table-card' },
    { route: '/collections', root: '.collections-page', ready: '.collections-page .collections-summary', summary: '.collections-summary' },
    { route: `/collections/${collectionId}`, root: '.collection-detail-page', ready: '.collection-detail-page .collection-total-figure .rs-money' }
  ];
}

// What the browser applies to one page: the gap between its regions, and its
// summary strip's tracks, own padding, border and a tile's shadow. An empty
// object for the strip on a page with none.
function arrangementOf(page, root, summarySelector) {
  return page.evaluate(([rootSelector, stripSelector]) => {
    const style = (element, property) => getComputedStyle(element).getPropertyValue(property);
    const pageRoot = document.querySelector(rootSelector);
    const strip = stripSelector ? pageRoot.querySelector(stripSelector) : null;
    return {
      gap: style(pageRoot, 'gap'),
      summary: strip
        ? {
            tracks: getComputedStyle(strip).gridTemplateColumns,
            paddingTop: style(strip, 'padding-top'),
            borderTopWidth: style(strip, 'border-top-width'),
            tileShadow: style(strip.querySelector('.stat'), 'box-shadow')
          }
        : null
    };
  }, [root, summarySelector || null]);
}

function expectYoursArrangement(measured, layout, where) {
  const pins = YOURS_ARRANGEMENTS[layout];
  expect(measured.gap, `${where}: the gap between the page's regions`).toBe(pins.gap);
  if (pins.summaryTracks == null || measured.summary == null) return;
  expect(normaliseTracks(measured.summary.tracks), `${where}: the summary strip's track list`).toBe(
    pins.summaryTracks
  );
  expect(measured.summary.paddingTop, `${where}: the summary strip's own padding`).toBe(
    pins.summaryPaddingTop
  );
  expect(measured.summary.borderTopWidth, `${where}: the summary strip's own border`).toBe(
    pins.summaryBorderTopWidth
  );
  expect(measured.summary.tileShadow, `${where}: a summary tile's shadow`).toBe(pins.tileShadow);
}

// The layout's arrangement stylesheets are fetched on first use and injected
// in whatever order they arrive, so the cascade between two rules of the same
// weight is not fixed. This loads the page with the layout already chosen and
// waits until the layout's attribute is on <html> (every one of its files is
// in the document by then).
async function openIn(page, layout, route) {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    ['runescape-calc-layout', layout]
  );
  await page.goto(route);
  await expect(page.locator('html')).toHaveAttribute('data-layout', layout);
}

test('the Yours pages own their arrangement in Ledger and Panels', async ({ page }) => {
  const collectionId = await seed(page.request);

  for (const layout of ['ledger', 'panels']) {
    for (const { route, root, ready, summary } of pages(collectionId)) {
      await openIn(page, layout, route);
      await page.locator(ready).first().waitFor();

      const asLoaded = await arrangementOf(page, root, summary);
      expectYoursArrangement(asLoaded, layout, `${layout} ${route}, as loaded`);
    }
  }
});

// The regression this guards: Saved's one-band rule in Ledger
// (`html[data-layout='ledger'] .saved-page .saved-summary`) was first written
// without the page, at the same weight as the shared strip's own column rule
// (`html[data-layout='ledger'] .stat-strip`). The two tie, so whichever of
// the two stylesheets the browser loaded last won — the band in one capture,
// the third tile wrapped alone in the next. A rule of a page's arrangement
// file must hold wherever its file lands among the layout's others.
test('no arrangement stylesheet of the layout, wherever it lands, changes the Yours pages’ arrangement', async ({
  page
}) => {
  const collectionId = await seed(page.request);

  for (const layout of ['ledger', 'panels']) {
    // Every arrangement file of the layout but the Yours pages' own, each
    // appended as the document's last style tag in turn: after the loop each
    // of them has stood last at least once, as if it had loaded after
    // yours.css.
    const others = fs
      .readdirSync(path.join(STYLES_DIR, layout))
      .filter((file) => file.endsWith('.css') && file !== 'yours.css');
    expect(others.length, `${layout}: files to force`).toBeGreaterThan(1);

    for (const { route, root, ready, summary } of pages(collectionId)) {
      await openIn(page, layout, route);
      await page.locator(ready).first().waitFor();
      expectYoursArrangement(
        await arrangementOf(page, root, summary),
        layout,
        `${layout} ${route}, before forcing`
      );

      for (const file of others) {
        await page.addStyleTag({ content: fs.readFileSync(path.join(STYLES_DIR, layout, file), 'utf8') });
        expectYoursArrangement(
          await arrangementOf(page, root, summary),
          layout,
          `${layout} ${route}, with ${file} last`
        );
      }
    }
  }
});
