const { test, expect } = require('./fixtures');
const { buildShareUrl } = require('../shared/methodCodec');

const FRONTEND = 'http://127.0.0.1:5199';

test('a share link whose wiki_url is not a runescape.wiki page imports the method and drops the address', async ({ page }) => {
  for (const bad of ['javascript:alert(1)', 'https://example.com/x']) {
    const shareUrl = buildShareUrl(
      { name: 'Bad wiki method', wiki_url: bad, inputs: [], outputs: [] },
      FRONTEND
    );

    // Force a full document load for each hash-only URL so the ShareImport
    // page decodes the new hash instead of reusing the previous mount.
    await page.goto('about:blank');
    await page.goto(shareUrl);
    const preview = page.locator('.share-preview');
    await expect(preview).toBeVisible();

    // No anchor anywhere in the document points at the untrusted address.
    await expect(page.locator(`a[href="${bad}"]`)).toHaveCount(0);

    // The page says the address was not imported.
    await expect(
      page.getByText('The wiki address in this link is not a runescape.wiki page, so it was not imported')
    ).toBeVisible();

    // The method itself still imports successfully.
    await page.getByRole('button', { name: 'Save to My Methods' }).click();
    await expect(page.getByText('"Bad wiki method" is now in My Methods.')).toBeVisible();
  }
});