const { test, expect } = require('./fixtures');
const { buildShareUrl } = require('../shared/methodCodec');

test('a share link whose wiki_url is not a runescape.wiki page imports the method and drops the address', async ({ page, baseURL }) => {
  for (const bad of ['javascript:alert(1)', 'https://example.com/x']) {
    const shareUrl = buildShareUrl(
      { name: 'Bad wiki method', wiki_url: bad, inputs: [], outputs: [] },
      baseURL
    );

    // Force a full document load for each hash-only URL so the ShareImport
    // page decodes the new hash instead of reusing the previous mount.
    await page.goto('about:blank');
    await page.goto(shareUrl);
    await expect(page.getByLabel(/^Name/)).toHaveValue('Bad wiki method');

    // No anchor anywhere in the document points at the untrusted address.
    await expect(page.locator(`a[href="${bad}"]`)).toHaveCount(0);

    // The page says the address was not imported, as the field's own error.
    await expect(
      page.getByRole('alert').filter({ hasText: 'The wiki address in this link is not a runescape.wiki page, so it was not imported' })
    ).toBeVisible();

    // The method itself still imports successfully.
    await page.getByRole('button', { name: 'Save to My Methods' }).click();
    await expect(page.getByText('"Bad wiki method" is now in My Methods.')).toBeVisible();
  }
});
