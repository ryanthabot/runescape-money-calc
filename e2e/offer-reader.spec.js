const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { request: apiRequest } = require('@playwright/test');
const { setPreference, settle, scan } = require('./axe');
const { resolvePorts } = require('./ports');

// The offer reader's page (issue #1355) over the real backend: one press on
// the Trades page reads a screenshot file of one Grand Exchange offer slot
// (the parse half's own fixture), shows the fields for confirmation, and logs
// exactly one trade; repeating the same offer logs nothing — the ingest's
// dedupe answers duplicate. A screenshot that is no offer answers the
// backend's reason and records nothing. The bridge (issue #1354) is not part
// of a browser run, so these flows exercise the file path.
//
// The harness shares one database across the suite, so the count assertions
// run against baselines taken in the test, and the player's one input — the
// instant the offer was placed — is entered as the same fixed value on both
// passes, which is what makes the second pass "the same offer" to the dedupe.

const API = resolvePorts().backendUrl;
const FIXTURES_DIR = path.join(__dirname, '..', 'backend', 'test', 'fixtures', 'offer-reader');
const OFFER_FILE = path.join(FIXTURES_DIR, 'offer-sell-100.png');
const NOT_AN_OFFER_FILE = path.join(FIXTURES_DIR, 'not-an-offer.png');

// The fixture's offer: a sell of 5 Abyssal whip at 137,000,000 gp each.
// Abyssal whip (4151) is in the e2e fixture catalogue, so the reader resolves
// its id through the warm mapping.
const OFFER_ITEM = 'Abyssal whip';
const OFFER_QUANTITY = 5;
const OFFER_PRICE = 137000000;

// The player's one input, fixed across both passes.
const PLACED_ON = '2026-12-24';
const PLACED_AT = '09:30';

let NOT_AN_OFFER_REASON;

// One read of each fixture through the parse half, before any UI. The first
// warms the OCR worker the backend keeps for its process (a first read
// otherwise pays the worker start inside the page's own request timeout); the
// second captures the exact reason the non-offer fixture draws, which the UI
// test asserts verbatim. A read that lands while the item catalogue is still
// warming answers its own honest reason — the startup refresh runs just after
// the health check — so the warm read polls until the fixture reads.
test.beforeAll(async () => {
  test.setTimeout(180_000);
  const context = await apiRequest.newContext();
  try {
    const bytes = fs.readFileSync(OFFER_FILE);
    let warm = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const res = await context.post(`${API}/api/trades/offer-reader`, {
        headers: { 'Content-Type': 'image/png' },
        data: bytes,
      });
      expect(res.status()).toBe(200);
      warm = await res.json();
      if (warm.ok) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    expect(warm.ok, `the fixture never read: ${warm && warm.reason}`).toBe(true);

    const refused = await context.post(`${API}/api/trades/offer-reader`, {
      headers: { 'Content-Type': 'image/png' },
      data: fs.readFileSync(NOT_AN_OFFER_FILE),
    });
    expect(refused.status()).toBe(200);
    const answer = await refused.json();
    expect(answer.ok).toBe(false);
    NOT_AN_OFFER_REASON = answer.reason;
  } finally {
    await context.dispose();
  }
});

async function offerTradeCount() {
  const context = await apiRequest.newContext();
  try {
    const res = await context.get(`${API}/api/trades?api_item_id=4151&limit=200`);
    const { trades } = await res.json();
    return trades.filter(
      (trade) =>
        trade.direction === 'sell' &&
        trade.quantity === OFFER_QUANTITY &&
        trade.price_each === OFFER_PRICE
    ).length;
  } finally {
    await context.dispose();
  }
}

// From the header's press to the confirm form: choose the screenshot file,
// draw the crop box over the whole preview with two clicks (the fixture is
// one offer slot), and read it. The crop is keyboard-and-pointer work in a
// real browser, cut at the capture's native pixels by the page itself.
async function openReaderAndRead(page, fixture) {
  await page.getByRole('button', { name: 'Read an offer' }).click();
  let dialog = page.getByRole('dialog', { name: 'Read an offer' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/Screenshot file/).setInputFiles(fixture);

  const stage = dialog.locator('.offer-reader-stage');
  const img = stage.locator('img');
  await expect(img).toBeVisible();
  // The stage hugs the image: draw the box only once the browser has decoded
  // it, with a fresh measure before each corner click, so the two clicks land
  // on the real corners however the preview is scaled.
  await expect
    .poll(async () => img.evaluate((el) => el.complete && el.naturalWidth > 0), { timeout: 15_000 })
    .toBe(true);
  await img.click({ position: { x: 2, y: 2 } });
  const imgBox = await img.boundingBox();
  await img.click({ position: { x: imgBox.width - 3, y: imgBox.height - 3 } });
  // The crop's state is text, never a pointer's guess.
  await expect(dialog.locator('.offer-reader-rect')).toContainText(/Crop/);

  await dialog.getByRole('button', { name: 'Read this offer' }).click();
  dialog = page.getByRole('dialog', { name: 'Confirm the offer' });
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  return dialog;
}

async function confirmOffer(page, dialog) {
  await expect(dialog.getByLabel(/^Item/)).toHaveValue(OFFER_ITEM);
  await expect(dialog.getByLabel(/^Side/)).toHaveValue('sell');
  await expect(dialog.getByLabel(/^Quantity/)).toHaveValue(String(OFFER_QUANTITY));
  await expect(dialog.getByLabel(/^Price each/)).toHaveValue('137,000,000');
  // The one field the reader cannot see: when the offer was placed.
  await dialog.getByLabel(/^Placed on/).fill(PLACED_ON);
  await dialog.getByLabel(/^Time/).fill(PLACED_AT);
  await dialog.getByRole('button', { name: 'Log offer' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test.use({ reducedMotion: 'reduce', viewport: { width: 1280, height: 1000 } });

test('one press reads a fixture offer, the confirm logs exactly one trade', async ({ page }) => {
  const before = await offerTradeCount();

  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/trades');
  await expect(page.locator('.trades-page')).toBeVisible();

  const dialog = await openReaderAndRead(page, OFFER_FILE);

  // The dialog is axe clean at its most detailed step, and every figure in it
  // is labelled as read from the player's screen.
  await settle(page);
  await scan(page, '.modal-dialog');
  await expect(dialog.getByText(/read from your screenshot/i)).toBeVisible();

  await confirmOffer(page, dialog);

  await expect(
    page.getByText(/Recorded the sell of 5 × Abyssal whip .* from your screen\./)
  ).toBeVisible();
  // The trade is in the list, once — the count above is the exact proof.
  const rows = page.locator('tr.data-table-row, .data-table-card').filter({ hasText: OFFER_ITEM });
  await expect(rows.first()).toBeVisible();
  expect(await offerTradeCount()).toBe(before + 1);
});

test('repeating the same offer adds nothing: the dedupe answers duplicate', async ({ page }) => {
  const before = await offerTradeCount();

  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/trades');
  await expect(page.locator('.trades-page')).toBeVisible();

  // The same fixture, the same crop, the same placed-at instant: the same
  // offer to the ingest, which answers duplicate: true.
  const dialog = await openReaderAndRead(page, OFFER_FILE);
  await dialog.getByLabel(/^Placed on/).fill(PLACED_ON);
  await dialog.getByLabel(/^Time/).fill(PLACED_AT);
  await dialog.getByRole('button', { name: 'Log offer' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await expect(page.getByText(/already logged/)).toBeVisible();
  expect(await offerTradeCount()).toBe(before);
});

test('a screenshot that is no offer answers the reason and records nothing', async ({ page }) => {
  const before = await offerTradeCount();

  await setPreference(page, 'runescape-calc-layout', 'ledger');
  await page.goto('/trades');
  await expect(page.locator('.trades-page')).toBeVisible();

  await page.getByRole('button', { name: 'Read an offer' }).click();
  const dialog = page.getByRole('dialog', { name: 'Read an offer' });
  await dialog.getByLabel(/Screenshot file/).setInputFiles(NOT_AN_OFFER_FILE);
  const stage = dialog.locator('.offer-reader-stage');
  const img = stage.locator('img');
  await expect(img).toBeVisible();
  await expect
    .poll(async () => img.evaluate((el) => el.complete && el.naturalWidth > 0), { timeout: 15_000 })
    .toBe(true);
  await img.click({ position: { x: 2, y: 2 } });
  const imgBox = await img.boundingBox();
  await img.click({ position: { x: imgBox.width - 3, y: imgBox.height - 3 } });
  await dialog.getByRole('button', { name: 'Read this offer' }).click();

  // The backend's own reason, verbatim, and nothing recorded. The crop stays
  // on screen so the box can be adjusted and read again.
  await expect(dialog.getByText('Could not read this offer.')).toBeVisible({ timeout: 60_000 });
  await expect(dialog.getByText(NOT_AN_OFFER_REASON)).toBeVisible();
  await expect(dialog.locator('.offer-reader-stage')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Read this offer' })).toBeEnabled();
  await settle(page);
  await scan(page, '.modal-dialog');
  expect(await offerTradeCount()).toBe(before);
});

test.describe('the entry action under the three layouts', () => {
  for (const layout of ['cards', 'ledger', 'panels']) {
    test(`${layout}: the header offers Read an offer`, async ({ page }) => {
      await setPreference(page, 'runescape-calc-layout', layout);
      await page.goto('/trades');
      await expect(page.locator('.trades-page')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Read an offer' })).toBeVisible();
    });
  }
});
