const { test, expect } = require('./fixtures');

// The shorthand a player types must reach the real backend as a plain number.
test('a shorthand max price is sent as max_price=2500000', async ({ page }) => {
  await page.goto('/screener');

  const maxPrice = page.getByLabel('Max price');
  await expect(maxPrice).toBeVisible();

  const requestPromise = page.waitForRequest((request) => {
    if (!request.url().includes('/api/market/screener')) return false;
    return new URL(request.url()).searchParams.get('max_price') === '2500000';
  });

  await maxPrice.fill('2.5m');
  await requestPromise;

  // The typed shorthand stays visible; it is never rewritten to the number.
  await expect(maxPrice).toHaveValue('2.5m');
});
