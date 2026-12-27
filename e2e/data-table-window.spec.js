const { test, expect } = require('./fixtures');

// The windowed long list on the dev showcase (/components/data-table) is where
// issue 875's windowing meets a real layout, which jsdom cannot see. What only
// a real browser can catch — and what the review caught — is Chromium's scroll
// anchoring fighting the window: with the viewport resting on a spacer row
// (every jump past the overscan — a fast wheel flick, PageDown, a scrollbar
// drag), the browser anchors on that spacer and "keeps it in place" when the
// window swaps the rows and resizes the spacers, drifting the scroll position
// by one overscan (+8 rows) or oscillating it back to the top. The scroll
// frame therefore opts out (`overflow-anchor: none` in DataTable.css) and the
// component keeps the position itself: nothing but the player moves scrollTop.
// These tests fail on the unfixed table (measured drift 1200→1514, 3000→3314,
// 9000→9314; 500 oscillating to 0) and pass with the rule.
const LONG_LIST = '.data-table-scroll[aria-label="Long list (windowed)"]';
// Long enough for the window's re-render and any anchoring adjustment to
// settle; the unfixed oscillation ran over several frames.
const SETTLE_MS = 400;

async function longList(page) {
  await page.goto('/components/data-table');
  const scroll = page.locator(LONG_LIST);
  await scroll.waitFor();
  return scroll;
}

// Set scrollTop, wait until the mounted window has actually moved (the first
// mounted row no longer the previous position's), then let any anchoring
// adjustment settle, and return the scrollTop the browser ended at.
async function scrollTo(page, top) {
  return page.evaluate(
    ({ selector, top, settleMs }) =>
      new Promise((resolve) => {
        const scroll = document.querySelector(selector);
        const firstMounted = () =>
          scroll.closest('section').querySelector('tbody tr.data-table-row td')?.textContent;
        const before = firstMounted();
        scroll.scrollTop = top;
        const started = Date.now();
        const tick = () => {
          if (firstMounted() !== before && Date.now() - started < 5000) {
            setTimeout(() => resolve(scroll.scrollTop), settleMs);
            return;
          }
          if (Date.now() - started >= 5000) {
            resolve(scroll.scrollTop);
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { selector: LONG_LIST, top, settleMs: SETTLE_MS }
  );
}

test('the windowed long list keeps the scroll position the player chose', async ({ page }) => {
  await longList(page);
  // 1500 and 3000 are jumps past the overscan (the drift case); 500 is the
  // position the unfixed table oscillated away to the top from. Each target is
  // set from a settled state, as a wheel flick or PageDown arrives.
  for (const target of [1500, 500, 3000]) {
    const settled = await scrollTo(page, target);
    expect(settled).toBe(target);
  }
  // And the window is really at the rows the position names, not beside them.
  const aroundViewport = await page.evaluate((selector) => {
    const scroll = document.querySelector(selector);
    const rows = [...scroll.closest('section').querySelectorAll('tbody tr.data-table-row')];
    const numbers = rows.map((row) => Number(row.querySelector('td').textContent.replace(/\D/g, '')));
    const rowHeight = scroll.scrollHeight / 7312;
    const viewportRow = scroll.scrollTop / rowHeight;
    return (
      numbers[0] - 10 <= viewportRow && viewportRow <= numbers[numbers.length - 1] + 10
    );
  }, LONG_LIST);
  expect(aroundViewport).toBe(true);
});

test('the windowed long list keeps the position through a jump to the end', async ({ page }) => {
  const scroll = await longList(page);
  const settled = await scrollTo(page, 99999999);
  const max = await scroll.evaluate((node) => node.scrollHeight - node.clientHeight);
  // Fractional row heights: the settle lands within a pixel of the stop.
  expect(max - settled).toBeLessThan(1);

  const state = await page.evaluate((selector) => {
    const section = document.querySelector(selector).closest('section');
    const node = document.querySelector(selector);
    const rows = [...section.querySelectorAll('tbody tr.data-table-row')];
    return {
      atEnd: node.scrollTop >= node.scrollHeight - node.clientHeight - 1,
      lastItem: rows[rows.length - 1]?.querySelector('td')?.textContent,
      mounted: rows.length,
      topSpacerPx: parseFloat(section.querySelector('tr.data-table-spacer td').style.height),
    };
  }, LONG_LIST);
  expect(state.atEnd).toBe(true);
  expect(state.lastItem).toBe('Long list item 7312');
  expect(state.mounted).toBeLessThan(200);
  // The whole list above is still reserved: the scrollbar measures all 7,312.
  expect(state.topSpacerPx).toBeGreaterThan(200000);
});
