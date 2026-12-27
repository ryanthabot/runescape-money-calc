const { test, expect } = require('./fixtures');
const { buildShareUrl } = require('../shared/methodCodec');

// The #951 class of bug, guarded. The suite's other specs browse the Vite dev
// server, where a serve-only plugin (frontend/vite.config.js) publishes the
// shared UMD globals — so when the production build lost the interop of
// shared/methodCodec.js and shared/wikiUrl.js (#951, fixed by #984 through
// build.commonjsOptions.include), every dev-server spec and every component
// test stayed green while the packaged app rendered no wiki link and decoded
// no share link. This spec browses the BUILT bundle the way the shipped app
// runs it: the backend's webServer command builds frontend/dist once per run
// before starting the server (the build lives in the webServer's start, so a
// bare `npx playwright test` builds too — this Playwright version starts the
// web servers before global setup, and the backend mounts the folder only at
// its startup), the real backend (e2e/server.js, upstream mocked as everywhere
// else) serves it from its own origin, and the built app calls the API on
// that same origin through the relative base the build bakes in.
//
// What catches the regression is behaviour, not a globals probe: in BOTH the
// fixed bundle and the broken one the shared UMD files evaluate with a truthy
// `module`, so self.MethodCodec / self.WikiUrl are unset either way — the fix
// binds the seams through synthesized default exports instead of the globals.
// Two layers were pinned against the mutation in a local run:
// - Reverting build.commonjsOptions.include's SHARED_UMD_RE fails the build
//   itself on today's Vite ("default" is not exported by shared/wikiUrl.js):
//   the run is red before any test.
// - A change that still builds but binds the seams to nothing (what a future
//   Vite/Rollup interop change could do — the state the #951 bundle ran in)
//   stays green until this spec: the screener's a.wiki-link renders nothing
//   and the pasted share link answers the dialog's error instead of the
//   success notice. Those two assertions are the guard.

// The config pins this run's backend port in the environment (e2e/ports.js);
// workers load it after that, so the origin is the one the webServer started.
if (!process.env.E2E_BACKEND_PORT) {
  throw new Error('E2E_BACKEND_PORT is not set — run the spec through playwright.config.js');
}
const BACKEND_URL = `http://127.0.0.1:${process.env.E2E_BACKEND_PORT}`;

// Cold-cache answers queue behind the backend's startup work through its
// politeness budget, which on a slow runner can outlast the default 30s test
// budget; these two tests only ever wait, so give them headroom.
test.setTimeout(60_000);

// The backend serves the built frontend only when it booted with
// frontend/dist in place. Without it every page below would 404 and fail
// with page timeouts that name nothing — say the cause instead. Reaching
// this guard at all means the webServer's build already ran (a failed build
// kills the command before the server starts), so an unserved bundle means
// the build produced nothing usable.
test.beforeAll(async ({ request }) => {
  const response = await request.get(`${BACKEND_URL}/`);
  const body = await response.text();
  if (!response.ok() || !body.includes('/assets/index-')) {
    throw new Error(
      `The backend at ${BACKEND_URL} is not serving the built frontend (GET / answered ${response.status()}). ` +
        'The run builds frontend/dist in the backend webServer command before e2e/server.js starts — ' +
        'run npm run build --prefix frontend to see the build error.'
    );
  }
});

// The method the import test creates. One name, used for the assertions and
// the cleanup below.
const METHOD_NAME = 'Built bundle codec probe';

// Leaves the shared database as the spec found it. The suite runs its flows
// in file order against one database, and keyboard-rows-axe.spec.js later
// asserts this page is empty, so no imported row may survive the spec. A
// retried attempt imports the method a second time, so every copy goes.
test.afterAll(async ({ request }) => {
  const listed = await (await request.get(`${BACKEND_URL}/api/methods?origin=custom`)).json();
  for (const row of listed.methods || []) {
    if (row.name === METHOD_NAME) await request.delete(`${BACKEND_URL}/api/methods/${row.id}`);
  }
});

test('the built bundle renders wiki links on the market screener', async ({ page }) => {
  // A cold cache answers only after the backend's upstream refresh (paced
  // through its politeness budget, queued behind startup work), so wait for
  // the data instead of racing it, as market-indexes.spec.js does.
  const indexesReady = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/market/indexes' && response.ok(),
    { timeout: 30_000 }
  );
  await page.goto(`${BACKEND_URL}/screener`);
  await indexesReady;

  const strip = page.locator('.market-indexes');
  await expect(strip).toBeVisible();

  // Each of the six index tiles carries a WikiLink. This is the assertion
  // that bites when shared/wikiUrl.js's interop breaks: WikiLink renders
  // nothing unless isWikiPageUrl accepts the address, so a broken bundle
  // serves this page with zero wiki links.
  const links = strip.locator('a.wiki-link');
  await expect(links.first()).toBeVisible();
  await expect(links).toHaveCount(6);
  await expect(links.first()).toHaveAttribute('href', /^https:\/\/runescape\.wiki\/w\//);
});

test('the built bundle decodes and imports a pasted share link', async ({ page }) => {
  // Built in Node from the same codec the browser bundle must run: the link
  // carries the whole method (stable identity — never a database id), and its
  // item ids exist in the mocked catalogue, so the import POSTs cleanly.
  const shareUrl = buildShareUrl(
    {
      name: METHOD_NAME,
      skill: 'Fletching',
      members: true,
      description: 'Imported in the built bundle to pin the MethodCodec interop.',
      wiki_url: 'https://runescape.wiki/w/Iron_arrows',
      inputs: [{ id: 53, n: 'Headless shaft', q: 1 }],
      outputs: [{ id: 884, n: 'Iron arrow', q: 10 }],
    },
    BACKEND_URL
  );

  await page.goto(`${BACKEND_URL}/my-methods`);

  // My Methods' own import field, not the /share route: the paste path a
  // player uses on a method they received.
  await page.getByRole('button', { name: 'Import from link' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import from share link' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Share link or code').fill(shareUrl);
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  // The decode is the whole point. When shared/methodCodec.js's interop
  // breaks, MethodCodec is undefined in the bundle, the paste throws and the
  // dialog answers with an error — never this success notice. The notice is
  // the page's one status line, asserted by its exact words.
  await expect(page.locator('.success-message')).toHaveText(
    `Imported "${METHOD_NAME}" into My Methods.`
  );

  const list = page.locator('.my-methods-list');
  await expect(list).toContainText(METHOD_NAME);
  // The imported method's name links to the wiki page the share link carried:
  // the same bundle accepts that address through shared/wikiUrl.js, so both
  // shared UMD modules are proven on one surface.
  const imported = list.getByRole('link', { name: METHOD_NAME }).first();
  await expect(imported).toBeVisible();
  await expect(imported).toHaveAttribute('href', 'https://runescape.wiki/w/Iron_arrows');
});
