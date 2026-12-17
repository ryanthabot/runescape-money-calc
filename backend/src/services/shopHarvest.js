// Harvests the wiki's structured `storeline` bucket (every shop's stock
// lines) into shop_lines, joined against the RS3 item catalogue. Powers the
// shop-deals screener: buy from an NPC shop, sell on the GE.
//
// Status/counters live in harvest_meta under shops_* keys; runs are
// fire-and-forget safe (errors are logged and recorded, never thrown).

const { fetchAllRows } = require('./wikiBucket');
const weirdgloop = require('./weirdgloop');
const { getDatabase } = require('../models/database');

// Field names verified live against the Bucket:Storeline dataset. Prices
// arrive as strings ("3", "not"), store_currency as a single-element array
// (["coins"], ["RuneCoins"], ...) and store_stock_infinite as '' when true
// (Bucket BOOLEAN serialization; false/null rows simply omit the key).
const STORELINE_SELECT = [
  'sold_item',
  'store_sell_price',
  'store_buy_price',
  'store_stock',
  'store_stock_infinite',
  'store_currency',
  'page_name'
];

const UPSERT_CHUNK = 500;

let currentRun = null;

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function getMetaInt(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  const parsed = row ? Number(row.value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

// Catalogue names and bucket names disagree on casing/whitespace; compare on a
// collapsed lowercase form.
function normalizeName(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

// A row is coin-priced when the currency list is absent/empty (the template
// default) or exactly "coins". Anything else (RuneCoins, chimes, Slayer
// points, ...) is a different economy and never GE-arbitrageable.
function isCoinsCurrency(raw) {
  if (raw === null || raw === undefined) return true;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) return true;
  return list.length === 1 && String(list[0]).trim().toLowerCase() === 'coins';
}

// Bucket booleans serialize true as '' and omit the key when false/null.
function isInfiniteStock(raw) {
  if (raw === undefined || raw === null || raw === false) return false;
  const s = String(raw).trim().toLowerCase();
  return s === '' || s === 'true' || s === 'yes' || s === '1';
}

// Bucket numbers arrive as strings; free-text like 'not' becomes null.
function toNumberOrNull(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

async function performHarvest() {
  const db = getDatabase();
  setMeta(db, 'shops_status', 'running');

  const rows = await fetchAllRows('storeline', STORELINE_SELECT, {}, (done) => {
    setMeta(db, 'shops_progress', done);
  });
  const mapping = await weirdgloop.getItemMapping();
  const catalogByName = new Map();
  for (const item of mapping) {
    if (item && item.name) catalogByName.set(normalizeName(item.name), item);
  }

  // Dedupe on (item_name, shop_page) in-memory first so the upsert's
  // UNIQUE constraint sees one row per pair; later occurrences win.
  const staged = new Map();
  let skipped = 0;
  for (const row of rows) {
    const itemName = row.sold_item ? String(row.sold_item).trim() : '';
    const item = itemName ? catalogByName.get(normalizeName(itemName)) : null;
    if (!item || !(item.price > 0)) {
      skipped++; // not a priced GE item: nothing to resell
      continue;
    }
    if (!isCoinsCurrency(row.store_currency)) {
      skipped++; // non-coin economies don't convert to a GE profit
      continue;
    }
    const sellPrice = toNumberOrNull(row.store_sell_price);
    if (!(sellPrice > 0)) {
      skipped++; // not actually purchasable ("not", 0, empty)
      continue;
    }
    const infinite = isInfiniteStock(row.store_stock_infinite);
    staged.set(`${itemName}\u0000${row.page_name || ''}`, {
      item_id: item.id,
      item_name: itemName,
      shop_page: row.page_name || '',
      store_sell_price: sellPrice,
      store_buy_price: toNumberOrNull(row.store_buy_price),
      store_stock: infinite ? null : toNumberOrNull(row.store_stock),
      stock_infinite: infinite ? 1 : 0,
      currency: 'coins'
    });
  }

  const stagedRows = [...staged.values()];
  const insert = db.prepare(
    `INSERT OR REPLACE INTO shop_lines
       (item_id, item_name, shop_page, store_sell_price, store_buy_price,
        store_stock, stock_infinite, currency)
     VALUES (@item_id, @item_name, @shop_page, @store_sell_price,
             @store_buy_price, @store_stock, @stock_infinite, @currency)`
  );
  const insertAll = db.transaction((batch) => {
    for (let i = 0; i < batch.length; i += UPSERT_CHUNK) {
      for (const line of batch.slice(i, i + UPSERT_CHUNK)) insert.run(line);
    }
  });
  insertAll(stagedRows);

  setMeta(db, 'shops_imported', stagedRows.length);
  setMeta(db, 'shops_skipped', skipped);
  setMeta(db, 'shops_last_harvest', new Date().toISOString());
  setMeta(db, 'shops_status', 'done');
}

// Kicks (or joins) the single in-flight run. The returned promise always
// resolves — failures are logged and recorded as status 'error'.
function runShopHarvest() {
  if (currentRun) return currentRun;
  currentRun = performHarvest()
    .catch((error) => {
      console.error('Shop harvest failed:', error && error.message);
      try {
        setMeta(getDatabase(), 'shops_status', 'error');
      } catch (metaError) {
        console.error('Shop harvest status update failed:', metaError && metaError.message);
      }
    })
    .finally(() => {
      currentRun = null;
    });
  return currentRun;
}

function isRunning() {
  return currentRun !== null;
}

function getShopHarvestStatus() {
  const db = getDatabase();
  if (isRunning()) {
    return {
      status: 'running',
      imported: getMetaInt(db, 'shops_imported'),
      skipped: getMetaInt(db, 'shops_skipped'),
      last_harvest: getMetaValue(db, 'shops_last_harvest')
    };
  }
  const row = db.prepare("SELECT value FROM harvest_meta WHERE key = 'shops_status'").get();
  return {
    status: row ? row.value : 'idle',
    imported: getMetaInt(db, 'shops_imported'),
    skipped: getMetaInt(db, 'shops_skipped'),
    last_harvest: getMetaValue(db, 'shops_last_harvest')
  };
}

function getMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

module.exports = { runShopHarvest, isRunning, getShopHarvestStatus };
