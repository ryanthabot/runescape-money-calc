const { test: base, expect } = require('@playwright/test');

// 1x1 transparent PNG: wiki-hosted item icons still render while the browser
// never contacts runescape.wiki.
const STUB_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

// Extends the default test so every page only ever talks to the app and the
// local backend: anything else is answered locally (images) or aborted.
const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const appOrigin = new URL(baseURL).origin;
    await page.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const local =
        url.origin === appOrigin || url.hostname === '127.0.0.1' || url.hostname === 'localhost';
      if (local) return route.continue();
      if (request.resourceType() === 'image') {
        return route.fulfill({ status: 200, contentType: 'image/png', body: STUB_PNG });
      }
      return route.abort();
    });
    await use(page);
  },
});

module.exports = { test, expect };
