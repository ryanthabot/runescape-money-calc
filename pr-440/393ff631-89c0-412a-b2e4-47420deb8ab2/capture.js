'use strict';
// Evidence capture for the design direction's slices 3 (/alch) and 4 (/shops)
// — docs/design/direction.md, section 6.7's shape. Kept outside the repository.
//
// Starts the e2e backend (e2e/server.js: every upstream call answered by nock)
// and the Vite dev server on probed ports against a scratch data folder, drives
// headless Chromium at 1440x900 with reduced motion, answers item sprites
// locally, runs axe over the whole document for each screen, writes the
// screenshots and a summary.json into <outDir>, and exits 1 on any serious or
// critical violation.
//
//   node capture.js <repoRoot> <outDir> [--tag before|after] [--only alch|shops]
//
// The two list endpoints are answered with the routes' own response shapes
// and made-up figures, so every state (a loss, a flat profit, an unknown price,
// another currency) is on screen.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');

const args = process.argv.slice(2);
const root = path.resolve(args[0]);
const outDir = path.resolve(args[1]);
const tagIndex = args.indexOf('--tag');
const tag = tagIndex >= 0 ? args[tagIndex + 1] : 'untagged';
const onlyIndex = args.indexOf('--only');
const only = onlyIndex >= 0 ? args[onlyIndex + 1] : null;
if (!root || !outDir) {
  console.error('usage: node capture.js <repoRoot> <outDir> [--tag before|after] [--only alch|shops]');
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });

const { resolvePorts } = require(path.join(root, 'e2e', 'ports.js'));
const { backendPort, frontendPort, backendUrl, frontendUrl } = resolvePorts();
const { chromium } = require(path.join(root, 'node_modules', '@playwright', 'test'));
const axePath = path.join(root, 'node_modules', 'axe-core', 'axe.min.js');

const dataDir = path.join(os.tmpdir(), `rscalc-evidence-${process.pid}`);
fs.mkdirSync(dataDir, { recursive: true });

const VIEWPORT = { width: 1440, height: 900 };
const LAYOUTS = ['cards', 'ledger', 'panels'];
const THEMES = ['light', 'dark'];
const BLOCKING = new Set(['serious', 'critical']);

// 1x1 transparent PNG, as e2e/fixtures.js answers a wiki-hosted sprite.
const STUB_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

// --- The fixtures: the routes' own response shapes, made-up figures ----------

const NATURE = 184;
const FIRE = 21;
// [name, id, GE price (null: unknown), High Alch value, volume, buy limit, members]
const ALCH_ROWS = [
  ['Rune kiteshield', 1201, 31900, 38400, 4211, 70, true],
  ['Adamant platebody', 1123, 9800, 19200, 88342, 70, true],
  ['Rune med helm', 1147, 12800, 19200, 9120, 140, true],
  ['Battlestaff', 1391, 8120, 11520, 25410, 18000, true],
  ['Green dragonhide body', 1135, 4310, 3840, 3100, 500, true],
  ['Yew longbow', 855, 704, 768, 125000, 14000, false],
  ['Magic longbow', 861, 1728, 1536, 20480, 14000, true],
  ['Rune sword', 1289, 20985, 19200, 1550, 70, true],
  ['Uncut diamond', 1617, null, 1920, 6012, 11000, true],
  ['Rune battleaxe', 1361, 24300, 19200, 980, 70, true]
].map(([name, id, price, highalch, volume, limit, members]) => {
  const known = price !== null;
  const profit = known ? highalch - price - NATURE : null;
  return {
    id,
    name,
    icon: null,
    wiki_url: `https://runescape.wiki/w/${name.replace(/ /g, '_')}`,
    price,
    highalch,
    runeCost: NATURE,
    profit,
    profitPct: known && price > 0 ? Math.round((profit / price) * 10000) / 100 : null,
    volume,
    limit,
    members
  };
});

const alchAnswer = (url) => {
  // The fire-rune assumption the page sends comes back as the rune cost.
  const fireRunes = Number(url.searchParams.get('fire_runes') || 0);
  const runeCost = NATURE + FIRE * fireRunes;
  const items = ALCH_ROWS.map((row) => {
    const known = row.price !== null;
    const profit = known ? row.highalch - row.price - runeCost : null;
    return {
      ...row,
      runeCost,
      profit,
      profitPct: known && row.price > 0 ? Math.round((profit / row.price) * 10000) / 100 : null
    };
  }).sort((a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity));
  return {
    items,
    total: items.length,
    natureRunePrice: NATURE,
    fireRunePrice: FIRE,
    fireRunes,
    sort: 'profit',
    direction: 'desc',
    limit: 200,
    offset: 0
  };
};

// Shop lines: [name, id, shop price, GE price, shop page, stock, infinite, currency]
const DEAL_ROWS = [
  ['Snape grass', 231, 2, 330, 'Nardah Herbologist', 10, false, 'coins'],
  ['Eye of newt', 221, 3, 74, "Betty's Magic Emporium", 50, false, 'coins'],
  ['Battlestaff', 1391, 700, 8120, "Zaff's Superior Staves", 5, false, 'coins'],
  ['Vial of water', 227, 6, 88, "Barker's Herbore", 1000, true, 'coins'],
  ['Feather', 10088, 2, 31, "Gerrant's Fishy Business", 10000, true, 'coins'],
  ['Air rune', 556, 17, 24, "Lundail's Arcane Rune Shop", 5000, true, 'coins'],
  ['Pink dye', 1773, 5, 9012, 'Aggie the witch', 10, false, 'coins'],
  ['Caviar', 11319, 42, 59, 'The Grand Tree grocer', 40, false, 'coins'],
  ['Obsidian cape', 6568, 90000, 90000, 'TzHaar-Hur-Tel\u2019s Equipment Store', 10, false, 'tokkul']
].map(([name, item_id, shop_price, ge_price, shop_page, stock, stock_infinite, currency]) => ({
  item_id,
  name,
  icon: null,
  shop_price,
  ge_price,
  shop_page,
  stock,
  stock_infinite,
  currency,
  profit_per_unit: ge_price - shop_price,
  margin_pct: ge_price > 0 ? Math.round(((ge_price - shop_price) / ge_price) * 1000) / 10 : null,
  profit_per_stock: stock_infinite ? null : (ge_price - shop_price) * stock,
  wiki_url: `https://runescape.wiki/w/${name.replace(/ /g, '_')}`,
  shop_wiki_url: `https://runescape.wiki/w/${shop_page.replace(/ /g, '_')}`
}));
const dealsAnswer = () => ({ items: DEAL_ROWS, total: DEAL_ROWS.length, limit: 200, offset: 0 });

// A harvest that finished two hours ago, so the chip reads live at any date.
const HARVEST_AGO_MS = 2 * 60 * 60 * 1000;
const harvestStatus = (overrides = {}) => ({
  status: 'idle',
  imported: 64,
  last_harvest: new Date(Date.now() - HARVEST_AGO_MS).toISOString(),
  ...overrides
});

// Sixty days of a price series for the drawer's chart.
const historyAnswer = (url) => {
  const id = Number(url.pathname.split('/').pop());
  const row = ALCH_ROWS.find((item) => item.id === id);
  const base = row && row.price !== null ? row.price : 1000;
  const points = Array.from({ length: 60 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 9, 22));
    date.setUTCDate(date.getUTCDate() + index);
    const wave = Math.sin(index / 6) * base * 0.06;
    const drift = (index / 60) * base * 0.1;
    return {
      day: date.toISOString().slice(0, 10),
      price: Math.round(base + wave + drift),
      volume: 5000 + ((index * 977) % 4000)
    };
  });
  return {
    itemId: id,
    name: row ? row.name : 'Item',
    days: points.length,
    points,
    days_stored: points.length,
    overlays: { ma30: points.map(() => null), ma90: points.map(() => null), ma200: points.map(() => null), median90: points.map(() => null) }
  };
};

// --- Servers -------------------------------------------------------------------

const children = [];
const log = fs.createWriteStream(path.join(outDir, 'servers.log'), { flags: 'w' });

function start(command, commandArgs, options) {
  const child = spawn(command, commandArgs, { ...options, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => log.write(`[out] ${chunk}`));
  child.stderr.on('data', (chunk) => log.write(`[err] ${chunk}`));
  children.push(child);
  return child;
}

function waitFor(url, timeoutMs) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const request = http.get(url, (response) => {
        response.resume();
        resolve();
      });
      request.on('error', () => {
        if (Date.now() - started > timeoutMs) reject(new Error(`${url} did not answer`));
        else setTimeout(attempt, 400);
      });
    };
    attempt();
  });
}

async function stopServers() {
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  await Promise.all(
    children.map(
      (child) => new Promise((resolve) => {
        if (child.exitCode !== null) resolve();
        else {
          child.once('exit', resolve);
          setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              /* already gone */
            }
            resolve();
          }, 3000);
        }
      })
    )
  );
  log.end();
  // The scratch folder is this script's own: it holds nothing of the player's.
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Could not remove ${dataDir}: ${error.message}`);
  }
}

// --- The browser side ------------------------------------------------------------

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function newPage(browser, { layout, theme, deals, alch, status = harvestStatus() }) {
  const context = await browser.newContext({ viewport: VIEWPORT, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.addInitScript(
    ([layoutKey, layoutValue, themeKey, themeValue]) => {
      window.localStorage.setItem(layoutKey, layoutValue);
      window.localStorage.setItem(themeKey, themeValue);
    },
    ['runescape-calc-layout', layout, 'runescape-calc-theme', theme]
  );
  // The app and the local backend pass; a sprite is answered locally; anything
  // else is aborted (e2e/fixtures.js).
  const appOrigin = new URL(frontendUrl).origin;
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const local = url.origin === appOrigin || url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (local) {
      if (url.pathname === '/api/market/alch') return route.fulfill(json(200, alchAnswer(url)));
      if (url.pathname === '/api/shops/deals') return route.fulfill(json(deals.error ? 502 : 200, deals));
      if (url.pathname === '/api/shops/harvest-status') return route.fulfill(json(200, status));
      if (url.pathname.startsWith('/api/market/history/')) return route.fulfill(json(200, historyAnswer(url)));
      return route.continue();
    }
    if (request.resourceType() === 'image') {
      return route.fulfill({ status: 200, contentType: 'image/png', body: STUB_PNG });
    }
    return route.abort();
  });
  return { context, page };
}

// Route transitions and hovers collapse under reduced motion; wait for the
// finite ones so axe and the screenshot read settled colours.
async function settle(page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect && animation.effect.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {}))
    )
  );
  await page.waitForTimeout(250);
}

const firstRow = (page) => page.locator('.high-alch-page tbody tr, .shop-deals-page tbody tr').first();
const firstCard = (page) => page.locator('.high-alch-page .data-table-card, .shop-deals-page .data-table-card').first();

async function loadedList(page) {
  await page.waitForLoadState('networkidle');
  const row = firstRow(page);
  const card = firstCard(page);
  await Promise.race([row.waitFor({ state: 'visible', timeout: 20000 }), card.waitFor({ state: 'visible', timeout: 20000 })]);
  await settle(page);
}

async function openDrawer(page) {
  if (await firstCard(page).count()) {
    await firstCard(page).locator('.data-table-card-emphasis-value, .data-table-card-lines dd').first().click();
  } else {
    await firstRow(page).locator('td').nth(1).click();
  }
  await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForLoadState('networkidle');
  await settle(page);
}

async function scan(page) {
  await page.addScriptTag({ path: axePath });
  return page.evaluate(async () => {
    const results = await window.axe.run(document);
    return results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({ target: node.target, summary: node.failureSummary }))
    }));
  });
}

// --- Main --------------------------------------------------------------------------

const screens = [];

async function capture(browser, id, route, options, prepare) {
  const { context, page } = await newPage(browser, options);
  const record = { id, route, layout: options.layout, theme: options.theme, file: `${id}.png` };
  try {
    await page.goto(`${frontendUrl}${route}`, { waitUntil: 'domcontentloaded' });
    if (prepare) await prepare(page);
    await settle(page);
    const violations = await scan(page);
    record.violations = violations;
    record.blocking = violations.filter((violation) => BLOCKING.has(violation.impact));
    await page.screenshot({ path: path.join(outDir, record.file), fullPage: false });
    const counts = violations.reduce((tally, violation) => ({ ...tally, [violation.impact]: (tally[violation.impact] || 0) + 1 }), {});
    console.log(`${record.blocking.length ? 'FAIL' : 'ok  '} ${id}  ${JSON.stringify(counts)}`);
  } catch (error) {
    record.error = error.message;
    console.log(`ERR  ${id}  ${error.message.split('\n')[0]}`);
  } finally {
    await context.close();
  }
  screens.push(record);
}

async function main() {
  start(process.execPath, [path.join('e2e', 'server.js')], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(backendPort),
      RS_CALC_HOST: '127.0.0.1',
      RS_CALC_DATA_DIR: dataDir,
      RS_CALC_ALLOWED_ORIGIN: frontendUrl
    }
  });
  await waitFor(`${backendUrl}/api/health`, 60000);

  start(process.execPath, [path.join(root, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(frontendPort), '--strictPort'], {
    cwd: path.join(root, 'frontend'),
    env: { ...process.env, VITE_API_URL: backendUrl }
  });
  await waitFor(frontendUrl, 60000);

  const browser = await chromium.launch();

  try {
    for (const layout of LAYOUTS) {
      for (const theme of THEMES) {
        const base = { layout, theme, deals: dealsAnswer(), alch: true };

        if (!only || only === 'alch') {
          await capture(browser, `alch-loaded-${layout}-${theme}`, '/alch', base, loadedList);
          await capture(browser, `alch-drawer-${layout}-${theme}`, '/alch', base, async (page) => {
            await loadedList(page);
            await openDrawer(page);
          });
        }

        if (!only || only === 'shops') {
          await capture(browser, `shops-loaded-${layout}-${theme}`, '/shops', base, loadedList);
          await capture(browser, `shops-empty-${layout}-${theme}`, '/shops', { ...base, deals: { items: [], total: 0 } }, async (page) => {
            await page.getByText('No shop prices yet').waitFor({ state: 'visible', timeout: 15000 });
          });
          await capture(browser, `shops-error-${layout}-${theme}`, '/shops', { ...base, deals: { error: { message: 'Upstream unavailable' } } }, async (page) => {
            await page.getByRole('alert').waitFor({ state: 'visible', timeout: 15000 });
          });
        }
      }
    }
  } finally {
    await browser.close();
    await stopServers();
  }

  const summary = {
    tag,
    capturedAt: new Date().toISOString(),
    viewport: VIEWPORT,
    pages: only ? [only] : ['alch', 'shops'],
    total: screens.length,
    failed: screens.filter((screen) => screen.error || (screen.blocking && screen.blocking.length > 0)).length,
    blockingRules: [...BLOCKING],
    screens
  };
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(`\n${screens.length} screens, ${summary.failed} with an error or a serious/critical violation`);
  process.exit(summary.failed > 0 ? 1 : 0);
}

main().catch(async (error) => {
  console.error(error);
  await stopServers();
  process.exit(1);
});
