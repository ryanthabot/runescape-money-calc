const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');

// Screenshots land in the git-ignored test-results folder; they are attached
// to the pull request as evidence, never committed.
const SCREENSHOT_DIR = path.join(__dirname, '..', 'test-results', 'item-page');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Every transition collapses to 0.01ms under reduced motion, so the scans
// below read settled colours (see table-row-links.spec.js).
test.use({ reducedMotion: 'reduce' });

// The two views' endpoints are answered here with each route's own response
// shapes, so the figures below can be asserted exactly. The prices are made
// up, and consistent: the suggested buy is the lower of the instant buy and
// the 5-minute buy average, the suggested sell the higher of the instant sell
// and the 5-minute sell average, and the margin after tax takes the 2% Grand
// Exchange sale tax (1500 on a 75,000 sell) off the 6,000 margin.
const WHIP_URL = 'https://runescape.wiki/w/Abyssal_whip';
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

const ITEM = {
  id: 4151,
  name: 'Abyssal whip',
  description: 'A weapon from the abyss.',
  members: true,
  icon: null,
  wiki_url: WHIP_URL,
  current: { price: 120000, trend: 'neutral' },
  highAlch: 72000,
  lowAlch: 48000,
  buyLimit: 10,
  volume: 80,
  exchange_status: null
};

const PARTYHAT = {
  id: 1038,
  name: 'Red partyhat',
  description: 'A nice hat from a cracker.',
  members: true,
  icon: null,
  wiki_url: 'https://runescape.wiki/w/Red_partyhat',
  current: { price: 2000000000, trend: 'neutral' },
  highAlch: 0,
  lowAlch: 0,
  buyLimit: 2,
  volume: 4,
  exchange_status: null
};

const LIVE = {
  fetchedAt: minutesAgo(0),
  stale: false,
  prices: {
    '4151': {
      buy: 69841,
      buyTime: minutesAgo(60),
      sell: 75000,
      sellTime: minutesAgo(2),
      avg5m: { buy: 69000, buyVolume: 40, sell: 74800, sellVolume: 55, blockTime: minutesAgo(4) },
      avg1h: { buy: 69500, buyVolume: 900, sell: 74700, sellVolume: 1100, blockTime: minutesAgo(50) },
      source: 'reported-trades'
    }
  }
};

// The offer hint as the margin change answers it: `margin` and
// `margin_after_tax` beside the two sides, each figure with its kind and age.
const HINT = {
  item: { id: 4151, name: 'Abyssal whip' },
  source: 'reported-trades',
  fetchedAt: minutesAgo(0),
  stale: false,
  buy: {
    suggestion: { value: 69000, kind: 'reported-trades', basis: '5m-average', time: minutesAgo(4), age_seconds: 240 },
    reason: null
  },
  sell: {
    suggestion: { value: 75000, kind: 'reported-trades', basis: 'instant', time: minutesAgo(2), age_seconds: 120 },
    reason: null
  },
  margin: { value: 6000, profit_kind: 'live-computed', time: minutesAgo(4), age_seconds: 240 },
  margin_after_tax: { value: 4500, profit_kind: 'live-computed', time: minutesAgo(4), age_seconds: 240 }
};

const SOURCES = {
  item_id: 4151,
  name: 'Abyssal whip',
  shops_harvested_at: minutesAgo(90),
  shops: [
    {
      shop_page: 'Lumber Yard',
      shop_wiki_url: 'https://runescape.wiki/w/Lumber_Yard',
      price: 72000,
      currency: 'coins',
      stock: 10,
      stock_infinite: false
    }
  ],
  recipes: [{ id: 7, name: 'Whip crafting', quantity: 1, wiki_url: null, source: 'custom', is_yours: true }]
};

const TABLES = {
  tables: [
    { id: 1, name: 'Ammo', item_count: 2 },
    { id: 2, name: 'Arrows', item_count: 0 },
    { id: 'rares', name: 'Rares', item_count: 2 },
    { id: 'dyes', name: 'Dyes', item_count: 1 },
    { id: 'boss:nex', name: 'Nex', item_count: 3 }
  ],
  harvest: { status: 'idle', last_harvest: null }
};

const MEMBERS = {
  rares: [
    { item_id: 1038, name: 'Red partyhat', icon: null, wiki_url: PARTYHAT.wiki_url, members: true, price: 2000000000, prices_known: true },
    // A member the catalogue cannot price is listed, not dropped.
    { item_id: 1040, name: 'Yellow partyhat', icon: null, wiki_url: 'https://runescape.wiki/w/Yellow_partyhat', members: true, price: null, prices_known: false }
  ],
  dyes: [
    { item_id: 1763, name: 'Red dye', icon: null, wiki_url: 'https://runescape.wiki/w/Red_dye', members: true, price: 9000, prices_known: true }
  ],
  'boss:nex': [
    { item_id: 20125, name: 'Nex drop', icon: null, wiki_url: 'https://runescape.wiki/w/Nex', members: true, price: 500000, prices_known: true }
  ],
  1: [
    { item_id: 884, name: 'Iron arrow', icon: null, wiki_url: 'https://runescape.wiki/w/Iron_arrow', members: false, price: 45, prices_known: true },
    { item_id: 40, name: 'Iron arrowheads', icon: null, wiki_url: 'https://runescape.wiki/w/Iron_arrowheads', members: false, price: 8, prices_known: true }
  ]
};

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
// Forty-five days of a series, so every range chip has its own window.
const HISTORY = Array.from({ length: 45 }, (_, index) => {
  const date = new Date(Date.UTC(2026, 10, 6));
  date.setUTCDate(date.getUTCDate() + index);
  return {
    day: date.toISOString().slice(0, 10),
    price: Math.round(120000 + Math.sin(index / 5) * 6000),
    volume: 40 + ((index * 977) % 60)
  };
});

// Answers everything the item page reads, and returns the counters its
// assertions need. `live` and `hint` may be replaced; `failLive` fails the
// live prices once. (In the development server React runs effects twice on
// mount, so the chart's reads are counted from the moment it is on screen;
// `counts.days` holds the `?days=` each history read asked for, null for the
// legacy last-90 view.)
async function answerItemPage(page, { live = LIVE, hint = HINT, failLive = false } = {}) {
  const counts = { history: 0, days: [] };
  await page.route('**/api/search/4151', (route) => route.fulfill(json(200, ITEM)));
  await page.route('**/api/search/1038', (route) => route.fulfill(json(200, PARTYHAT)));
  await page.route('**/api/prices/live*', (route) => {
    if (failLive) return route.fulfill(json(502, { error: { message: 'Upstream unavailable', status: 502 } }));
    return route.fulfill(json(200, live));
  });
  await page.route('**/api/market/offer_hint*', (route) => route.fulfill(json(200, hint)));
  await page.route('**/api/items/4151/sources', (route) => route.fulfill(json(200, SOURCES)));
  await page.route('**/api/market/history/*', (route) => {
    counts.history += 1;
    // The ranged read answers the asked window out of the same 45 stored
    // days, in the route's own shape; no `days` is the legacy last-90 view.
    const asked = Number(new URL(route.request().url()).searchParams.get('days'));
    const ranged = Number.isInteger(asked) && asked > 0;
    const points = ranged ? HISTORY.slice(-asked) : HISTORY;
    const last = points[points.length - 1];
    counts.days.push(ranged ? asked : null);
    return route.fulfill(
      json(200, {
        itemId: 4151,
        name: ITEM.name,
        ...(ranged
          ? {
              range: { days: asked, from: `${points[0].day}T00:00:00.000Z`, to: `${last.day}T00:00:00.000Z` },
              gaps: [],
              sources: {
                archive: { points: 0, first: null, last: null },
                daily: { points: points.length, first: points[0].day, last: last.day }
              }
            }
          : { days: HISTORY.length }),
        points,
        days_stored: HISTORY.length,
        overlays: {
          ma30: points.map(() => null),
          ma90: points.map(() => null),
          ma200: points.map(() => null),
          median90: points.map(() => null)
        }
      })
    );
  });
  return counts;
}

// Answers the market home: the item search, the list of tables and every
// table's members, in the route's shapes.
async function answerHome(page) {
  await page.route('**/api/search?*', (route) => route.fulfill(json(200, { query: 'whip', count: 1, items: [ITEM] })));
  await page.route('**/api/market/tables', (route) => route.fulfill(json(200, TABLES)));
  await page.route(/\/api\/market\/tables\/[^/]+\?/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    const items = MEMBERS[id] || [];
    const table = TABLES.tables.find((entry) => String(entry.id) === id) || { id, name: id };
    return route.fulfill(
      json(200, {
        table: { id: table.id, name: table.name, kind: 'category' },
        category: { id: table.id, name: table.name },
        total: items.length,
        limit: 200,
        offset: 0,
        // price_meta, not price: each member row's price is a bare number.
        price_meta: { kind: 'guide price (daily)', fetched_at: minutesAgo(60), age_seconds: 3600 },
        items
      })
    );
  });
}

async function setPreference(page, key, value) {
  await page.addInitScript(
    ([preferenceKey, preferenceValue]) => window.localStorage.setItem(preferenceKey, preferenceValue),
    [key, value]
  );
}

// axe over the whole document: the brief's gate is zero serious or critical
// violations on every screen.
async function scan(page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const results = await window.axe.run(document);
    return results.violations
      .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        targets: violation.nodes.map((node) => node.target),
        summaries: violation.nodes.map((node) => node.failureSummary)
      }));
  });
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

const detail = (page) => page.locator('.item-detail');

test('a result opens the item’s own page: both sides of the market, what to offer, the history, the facts, the sources and the calculator', async ({ page }) => {
  const counts = await answerItemPage(page);
  await answerHome(page);
  await page.goto('/search');
  await page.getByLabel('Search items').fill('whip');
  await page.getByRole('button', { name: 'Search' }).click();

  // The results are the shared table; a row opens the item's page, and the
  // address names the item.
  await page.locator('.data-table-card, .data-table-row', { hasText: 'Abyssal whip' }).first().click();
  await expect(page).toHaveURL(/\/search\?item=4151$/);
  await expect(detail(page).getByRole('heading', { name: 'Abyssal whip', exact: true })).toBeVisible();
  await expect(detail(page).locator('.item-header').getByText('Members', { exact: true })).toHaveClass(/rs-badge--neutral/);
  await expect(detail(page).getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', WHIP_URL);
  await expect(detail(page).getByRole('link', { name: 'View on wiki' })).toHaveAttribute('target', '_blank');
  await expect(detail(page).getByText('Data from the RuneScape Wiki').first()).toBeVisible();

  // The hero row: each side a figure with its trade age.
  await expect(detail(page).getByRole('heading', { name: 'Instant buy', exact: true })).toBeVisible();
  await expect(detail(page).locator('.live-prices-value', { hasText: '69,841 gp' })).toBeVisible();
  await expect(detail(page).locator('.live-prices-value', { hasText: '75,000 gp' })).toBeVisible();
  await expect(detail(page).getByText('traded 2 min ago')).toBeVisible();
  const averages = detail(page).getByRole('region', { name: 'Trade averages' });
  await expect(averages).toBeVisible();
  await expect(averages).toContainText('69k gp');
  await expect(averages).toContainText('74.8k gp');

  // What to offer: the margin after tax, the margin, the two offers.
  const offer = detail(page).getByRole('region', { name: 'What to offer' });
  await expect(offer).toContainText('+4.5k gp');
  await expect(offer).toContainText('+6k gp');
  await expect(offer).toContainText('69k gp');
  await expect(offer).toContainText('75k gp');
  await expect(offer).toContainText('live-computed');
  await expect(offer).toContainText('5-minute average');

  // The history, the facts, the sources, the calculator.
  await expect(detail(page).getByRole('heading', { name: 'Price history' })).toBeVisible();
  await expect(detail(page).locator('.history-chart-svg')).toBeVisible();
  const facts = detail(page).getByRole('region', { name: 'Facts' });
  await expect(facts).toContainText('120k gp');
  await expect(facts).toContainText('72k gp');
  await expect(facts).toContainText('10');
  const sources = detail(page).getByRole('region', { name: 'Where it comes from' });
  await expect(sources).toContainText('Sold by');
  await expect(sources).toContainText('Made by');
  await expect(sources).toContainText('Lumber Yard');
  await expect(detail(page).getByRole('heading', { name: 'Quantity calculator' })).toBeVisible();
  const reads = counts.history;
  expect(reads).toBeGreaterThan(0);

  // The way back is one step, and the results are still there.
  await detail(page).getByRole('button', { name: 'Search results' }).click();
  await expect(page).toHaveURL(/\/search$/);
  await expect(page.locator('.data-table-card, .data-table-row', { hasText: 'Abyssal whip' }).first()).toBeVisible();
  // Leaving the page asked for nothing more.
  expect(counts.history).toBe(reads);
});

test('each range chip fetches its own window and draws it', async ({ page }) => {
  const counts = await answerItemPage(page);
  await page.goto('/search?item=4151');
  const chart = detail(page).locator('.history-chart-svg');
  await expect(chart).toBeVisible();
  // The longest range is drawn first, asked with its own days.
  await expect(chart).toHaveAccessibleName(/last 45 days/);
  await expect(detail(page).locator('.history-vol-bar')).toHaveCount(45);
  const ranges = detail(page).getByRole('group', { name: 'Chart range' });
  await expect(ranges.getByRole('button', { name: '1Y' })).toHaveAttribute('aria-pressed', 'true');
  expect(counts.days[0]).toBe(365);

  // Each chip is its own read, of its own window, drawing that answer.
  await ranges.getByRole('button', { name: '7D' }).click();
  await expect(chart).toHaveAccessibleName(/last 7 days/);
  await expect(detail(page).locator('.history-vol-bar')).toHaveCount(7);
  await expect(ranges.getByRole('button', { name: '7D' })).toHaveAttribute('aria-pressed', 'true');
  await expect(ranges.getByRole('button', { name: '1Y' })).toHaveAttribute('aria-pressed', 'false');

  await ranges.getByRole('button', { name: '1M' }).click();
  await expect(detail(page).locator('.history-vol-bar')).toHaveCount(30);
  // StrictMode's double mount doubled the first read; since then one read
  // per asked window: 7D, then 1M.
  expect(counts.days.slice(-2)).toEqual([7, 30]);
});

test('the calculator takes a quantity or a budget, and Save Item keeps the quantity', async ({ page }) => {
  await answerItemPage(page);
  const saved = [];
  await page.route('**/api/saved_items', (route) => {
    saved.push(route.request().postDataJSON());
    return route.fulfill(json(201, { message: 'Item saved' }));
  });
  await page.goto('/search?item=4151');
  const calculator = detail(page).locator('.item-calculator');
  await expect(calculator).toBeVisible();
  await expect(calculator).toContainText('120k gp');

  await calculator.getByLabel('Quantity', { exact: true }).fill('2');
  await expect(calculator).toContainText('240k gp');
  await expect(calculator).toContainText('144k gp');

  // A budget, in the short forms, sets the quantity it buys at the guide price.
  await calculator.getByLabel('Spend (gp)').fill('1m');
  await expect(calculator.getByLabel('Quantity', { exact: true })).toHaveValue('8');
  await expect(calculator).toContainText('Within the limit of 10 per 4 hours');

  await calculator.getByRole('button', { name: 'Save Item' }).click();
  await expect(calculator.getByText('Item saved successfully!')).toBeVisible();
  expect(saved).toEqual([{ item_name: 'Abyssal whip', api_item_id: 4151, quantity: 8 }]);
});

test('an item whose figures are unknown shows the em dash and the reason, never a 0', async ({ page }) => {
  const unknown = {
    fetchedAt: minutesAgo(0),
    stale: false,
    prices: {
      '4151': { buy: null, buyTime: null, sell: null, sellTime: null, avg5m: null, avg1h: null, source: 'reported-trades' }
    }
  };
  const noHint = {
    item: { id: 4151, name: 'Abyssal whip' },
    source: 'reported-trades',
    fetchedAt: minutesAgo(0),
    stale: false,
    buy: { suggestion: null, reason: 'no instant buy trade' },
    sell: { suggestion: null, reason: 'no instant sell trade' },
    margin: null,
    margin_after_tax: null
  };
  await answerItemPage(page, { live: unknown, hint: noHint });
  await page.route('**/api/search/4151', (route) =>
    route.fulfill(json(200, { ...ITEM, current: { price: 0, trend: 'neutral' }, highAlch: 0, lowAlch: 0 }))
  );
  await page.goto('/search?item=4151');
  await expect(detail(page).getByText('never seen').first()).toBeVisible();
  const offer = detail(page).getByRole('region', { name: 'What to offer' });
  await expect(offer).toContainText('No instant buy trade');
  await expect(offer).toContainText('No instant sell trade');
  const facts = detail(page).getByRole('region', { name: 'Facts' });
  await expect(facts).toContainText('No guide price yet');
  // Never a zero standing in for an unknown: the whole text of no element.
  await expect(detail(page).getByText('0 gp', { exact: true })).toHaveCount(0);
  await expect(detail(page).locator('.rs-figure--unknown').first()).toBeVisible();
});

test('a failed region is an error with its own Retry, and the rest of the page stands', async ({ page }) => {
  await answerItemPage(page, { failLive: true });
  await page.goto('/search?item=4151');
  const live = detail(page).locator('.live-prices-panel');
  await expect(live.getByRole('alert')).toContainText('Upstream unavailable');
  // The rest of the page is on screen: it is the region that failed.
  await expect(detail(page).getByRole('region', { name: 'Facts' })).toBeVisible();
  await expect(detail(page).getByRole('heading', { name: 'Price history' })).toBeVisible();

  await page.unroute('**/api/prices/live*');
  await answerItemPage(page);
  await live.getByRole('button', { name: 'Retry' }).click();
  await expect(detail(page).locator('.live-prices-value', { hasText: '69,841 gp' })).toBeVisible();
});

test('the market home offers the curated tables as chips and Jagex’s categories as one select, and a table row opens its item', async ({ page }) => {
  await answerItemPage(page);
  await answerHome(page);
  await page.goto('/search');
  await expect(page.getByRole('heading', { name: 'Search', exact: true })).toBeVisible();

  // The first curated table with members is open; its chip is the pressed one.
  const rares = page.getByRole('button', { name: 'Rares 2' });
  await expect(rares).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Dyes 1' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Nex 3' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Rares price table' })).toBeVisible();
  // A member the catalogue cannot price is listed as the unknown it is.
  await expect(page.getByRole('row', { name: /Yellow partyhat/ })).toContainText('—');
  await expect(page.getByRole('row', { name: /Red partyhat/ })).toContainText('2b');
  await expect(page.getByText('guide price (daily)')).toHaveClass(/rs-badge/);

  // A chip opens its table; a category is chosen from the select; a category
  // the walk has not reached is not offered.
  await page.getByRole('button', { name: 'Dyes 1' }).click();
  await expect(page.getByRole('table', { name: 'Dyes price table' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dyes 1' })).toHaveAttribute('aria-pressed', 'true');
  const select = page.getByRole('combobox', { name: "Jagex's category" });
  await expect(select.getByRole('option', { name: 'Arrows (0)' })).toHaveCount(0);
  await select.selectOption({ label: 'Ammo (2)' });
  await expect(page.getByRole('table', { name: 'Ammo price table' })).toBeVisible();

  // A boss's table is asked for by the id the route spells it with.
  await page.getByRole('button', { name: 'Nex 3' }).click();
  await expect(page.getByRole('table', { name: 'Nex price table' })).toBeVisible();
  await expect(page.getByText('Nex drop')).toBeVisible();

  // A price table's row opens the item's page by its id.
  await page.getByRole('button', { name: 'Rares 2' }).click();
  await page.getByRole('row', { name: /Red partyhat/ }).getByRole('button', { name: 'Open this item' }).click();
  await expect(page).toHaveURL(/\/search\?item=1038$/);
  await expect(detail(page).getByRole('heading', { name: 'Red partyhat', exact: true })).toBeVisible();
});

test('the item page and the market home are accessible in both themes and every layout', async ({ page }) => {
  await answerItemPage(page);
  await answerHome(page);
  expect(
    await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ).toBe(true);

  for (const layout of ['cards', 'ledger', 'panels']) {
    await setPreference(page, 'runescape-calc-layout', layout);
    for (const theme of ['light', 'dark']) {
      await setPreference(page, 'runescape-calc-theme', theme);

      await page.goto('/search?item=4151');
      await expect(detail(page).locator('.history-chart-svg')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-layout', layout);
      await scan(page);
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `item-page-${layout}-${theme}.png`),
        fullPage: true
      });

      await page.goto('/search');
      await expect(page.getByRole('table', { name: 'Rares price table' })).toBeVisible();
      await scan(page);
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `market-home-${layout}-${theme}.png`),
        fullPage: true
      });
    }
  }
});
