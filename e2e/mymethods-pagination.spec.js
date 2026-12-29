const { test, expect } = require('./fixtures');
const { request: apiRequest } = require('@playwright/test');
const { resolvePorts } = require('./ports');

const API = resolvePorts().backendUrl;
const PREFIX = 'E2E paged method';
const pageRoot = (page) => page.locator('.my-methods-page');

// jsdom cannot see CSS, so the frame's scope (direction.md 6.11: the player's
// short lists scroll with the page; only a list longer than one server page
// takes the shared scroll frame) is pinned here on the computed style, beside
// the class pins in MyMethods.test.js.

async function seedMethods(count) {
  const context = await apiRequest.newContext();
  try {
    for (let i = 1; i <= count; i++) {
      const created = await context.post(`${API}/api/methods`, {
        data: {
          name: `${PREFIX} ${String(i).padStart(3, '0')}`,
          skill: 'Fletching',
          category: 'other',
          members: true,
          intensity: 'Low',
          description: 'Seeded by mymethods-pagination.spec.js.',
          requirements: [],
          inputs: [],
          outputs: [],
          base_xp: 0,
          iterations_per_hour: 500
        }
      });
      expect(created.status()).toBe(201);
    }
  } finally {
    await context.dispose();
  }
}

// Leftovers from an earlier attempt (a retried run) would change the totals
// the caption names, so every seeded row goes before and after each test.
// One shared database: only this spec's rows are touched.
async function deleteSeededMethods() {
  const context = await apiRequest.newContext();
  try {
    for (;;) {
      const list = await (await context.get(`${API}/api/methods?origin=custom&limit=200`)).json();
      const mine = (list.methods || []).filter((method) => method.name.startsWith(PREFIX));
      if (!mine.length) return;
      for (const method of mine) await context.delete(`${API}/api/methods/${method.id}`);
    }
  } finally {
    await context.dispose();
  }
}

test.beforeEach(async () => {
  await deleteSeededMethods();
});

test.afterEach(async () => {
  await deleteSeededMethods();
});

// The frame is the table's scroll container in Ledger and Panels, the cards
// wrapper in Cards (which only carries it when the sentinel is on); without
// a frame max-height computes to its initial 'none'.
const frameHeight = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.data-table-scroll, .data-table-cards-wrap');
    return el ? getComputedStyle(el).maxHeight : null;
  });

test('a list within one page scrolls with the page, with no sentinel or count line', async ({
  page
}) => {
  await seedMethods(15);
  await page.goto('/my-methods');
  await expect(page.getByText(`${PREFIX} 001`).first()).toBeVisible();
  await expect(pageRoot(page)).not.toHaveClass(/my-methods-page--paged/);
  expect(await frameHeight(page)).toBe('none');
  await expect(page.getByText(/^Showing /)).toHaveCount(0);
});

test('a list longer than one page takes the frame, and the sentinel loads the rest on scroll', async ({
  page
}) => {
  await seedMethods(201);
  await page.goto('/my-methods');
  // One shared database: other specs' custom methods may sit in the list too,
  // so the caption's total is pinned by shape, not by number.
  await expect(page.getByText(/^Showing 200 of \d+ methods$/)).toBeVisible();
  await expect(pageRoot(page)).toHaveClass(/my-methods-page--paged/);
  expect(await frameHeight(page)).not.toBe('none');

  // The player scrolls the list's frame to its end; the next page is fetched
  // and the rest of the list lands.
  await page.evaluate(() => {
    const frame = document.querySelector('.data-table-scroll, .data-table-cards-wrap');
    frame.scrollTop = frame.scrollHeight;
  });
  await expect(page.getByText(`${PREFIX} 201`)).toBeVisible();
  // The frame stays for the visit even though the list is complete now, and
  // the count line is gone.
  await expect(pageRoot(page)).toHaveClass(/my-methods-page--paged/);
  await expect(page.getByText(/^Showing /)).toHaveCount(0);
});

// #1245: the save-chase used to end at list membership, but the frame holds
// hundreds of rows below its fold — the chased row must be brought into
// view, not merely loaded. The created method sorts after every seeded name
// (code-unit order ties of the all-null profits), so it lands on the second
// page; the chase loads it and the row ends up inside the frame's viewport.
test('a method created past the first page is chased and brought into view', async ({
  page
}) => {
  await seedMethods(205);
  await page.goto('/my-methods');
  await expect(page.getByText(/^Showing 200 of \d+ methods$/)).toBeVisible();

  await page.locator('.page-header').getByRole('button', { name: 'New Method' }).click();
  const editor = page.getByRole('dialog', { name: 'New Method' });
  await editor.getByLabel(/^Name/).fill(`${PREFIX} created`);
  await editor.getByRole('button', { name: 'Create Method' }).click();
  await expect(page.getByText(`Created "${PREFIX} created".`)).toBeVisible();

  const createdName = `${PREFIX} created`;
  await expect
    .poll(() =>
      page.evaluate((rowName) => {
        const frame = document.querySelector('.data-table-scroll, .data-table-cards-wrap');
        if (!frame) return null;
        const row = [...frame.querySelectorAll('[data-row-key]')].find((el) =>
          el.textContent.includes(rowName)
        );
        if (!row) return null;
        const frameBox = frame.getBoundingClientRect();
        const rowBox = row.getBoundingClientRect();
        return {
          scrolled: frame.scrollTop > 0,
          rowInsideFrame:
            rowBox.top >= frameBox.top - 1 && rowBox.bottom <= frameBox.bottom + 1
        };
      }, createdName)
    )
    .toEqual({ scrolled: true, rowInsideFrame: true });
});
