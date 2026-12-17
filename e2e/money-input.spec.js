const { test, expect } = require('./fixtures');

// A price filter takes what players type: 2.5m must reach the API as 2500000,
// and text that cannot be read must never be sent as a filter.
test('the Screener max price accepts short money', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/market/screener') requests.push(url);
  });

  await page.goto('/screener');
  const maxPrice = page.getByLabel('Max price');
  await expect(maxPrice).toBeVisible();

  await maxPrice.fill('2.5x');
  await expect(page.getByRole('alert')).toBeVisible();

  await maxPrice.fill('2.5m');
  await expect
    .poll(() => requests.some((url) => url.searchParams.get('max_price') === '2500000'))
    .toBe(true);

  // Nothing was ever sent for the unreadable text, and the number was not
  // truncated to 2 the way parseInt('2.5m') would.
  const withMaxPrice = requests.filter((url) => url.searchParams.has('max_price'));
  expect(withMaxPrice.every((url) => url.searchParams.get('max_price') === '2500000')).toBe(true);
});
