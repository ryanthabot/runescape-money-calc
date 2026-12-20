const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { pageUrl } = require('../services/wiki');
const { getDatabase } = require('../models/database');
const { ensureSeeded } = require('../services/methodsSeed');
const { parseIdParam } = require('../middleware/queryParams');

// Where an item comes from, part 1: the shops that sell it and the methods
// that make it, read from the app's own harvested data — shop_lines from the
// wiki's storeline bucket and methods.outputs from the seeds plus the wiki
// harvest. One cached catalogue read resolves the item (404 when unknown);
// everything else is local, and no harvest is ever started here (unlike
// /api/shops/deals). Drops are harvested into the local drop store
// (services/dropHarvest.js) but no route serves them yet.

// Same rows GET /api/methods lists by default: custom methods plus visible
// seeds (wiki-imported rows ship visible) and never hidden ones.
const CHEAPEST_SHOPS_LIMIT = 25;

// Cheapest shop first; id breaks ties deterministically. Rows without a sell
// price are not purchases, so they never list.
function loadShops(db, itemId) {
  const rows = db
    .prepare(
      `SELECT shop_page, store_sell_price, store_stock, stock_infinite, currency
         FROM shop_lines
        WHERE item_id = ? AND store_sell_price IS NOT NULL
        ORDER BY store_sell_price ASC, id ASC
        LIMIT ?`
    )
    .all(itemId, CHEAPEST_SHOPS_LIMIT);
  return rows.map((row) => {
    const infinite = row.stock_infinite === 1;
    return {
      shop_page: row.shop_page,
      shop_wiki_url: row.shop_page ? pageUrl(row.shop_page) : null,
      price: row.store_sell_price,
      currency: row.currency,
      stock: infinite ? null : row.store_stock,
      stock_infinite: infinite
    };
  });
}

// The visible methods whose outputs hold the item, with that output's
// quantity. The table is read directly, so plain recipes keep counting even
// if they move out of the Methods list later.
function loadRecipes(db, itemId) {
  const rows = db
    .prepare(
      `SELECT id, name, outputs, source, wiki_url
         FROM methods
        WHERE source = 'custom' OR is_seed_visible = 1
        ORDER BY name COLLATE NOCASE, id ASC`
    )
    .all();
  const recipes = [];
  for (const row of rows) {
    let outputs = [];
    try {
      outputs = JSON.parse(row.outputs);
    } catch {
      outputs = [];
    }
    if (!Array.isArray(outputs)) continue;
    const output = outputs.find((entry) => entry && Number(entry.id) === itemId);
    if (!output) continue;
    recipes.push({
      id: row.id,
      name: row.name,
      quantity: output.quantity == null ? null : output.quantity,
      wiki_url: row.wiki_url || null,
      source: row.source,
      is_yours: row.source === 'custom'
    });
  }
  return recipes;
}

// GET /api/items/:itemId/sources — local join only. The catalogue lookup is
// the shared one-hour cache every route uses; a failure goes to next() and
// the shared error handler answers 502/504.
router.get('/:itemId/sources', async (req, res, next) => {
  try {
    const itemId = parseIdParam(req.params.itemId);
    const [mapping] = await Promise.all([weirdgloop.getItemMapping(), ensureSeeded()]);
    const item = itemId === null ? undefined : mapping.find((i) => i.id === itemId);

    if (!item) {
      return res.status(404).json({
        error: {
          message: 'Item not found',
          status: 404
        }
      });
    }

    const db = getDatabase();
    const harvestAt = db
      .prepare("SELECT value FROM harvest_meta WHERE key = 'shops_last_harvest'")
      .get();

    res.json({
      item_id: item.id,
      name: item.name,
      shops_harvested_at: harvestAt ? harvestAt.value : null,
      shops: loadShops(db, item.id),
      recipes: loadRecipes(db, item.id)
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/items/:itemId/bonuses - the stored equipment-bonuses row(s) for one
// item (equipment_bonuses, keyed by api_item_id), read straight from the
// local store. No upstream call and no harvest is started here: the catalogue
// is not even consulted, so a missing entry answers a clean empty rather than
// a 404. The harvest's kind (wiki-stated) and age ride along on the whole
// row so the honest-numbers rule holds without annotating every field.
router.get('/:itemId/bonuses', (req, res, next) => {
  try {
    const itemId = parseIdParam(req.params.itemId);
    if (itemId === null) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const db = getDatabase();
    const rows = db
      .prepare('SELECT * FROM equipment_bonuses WHERE api_item_id = ? ORDER BY id ASC')
      .all(String(itemId));

    const harvestRow = db
      .prepare("SELECT value FROM harvest_meta WHERE key = 'bonuses_last_harvest'")
      .get();
    const harvestedAt = harvestRow ? harvestRow.value : null;
    const fetched = harvestedAt ? Date.parse(harvestedAt) : NaN;
    const ageSeconds = Number.isFinite(fetched)
      ? Math.max(0, Math.round((Date.now() - fetched) / 1000))
      : null;

    res.json({
      item_id: itemId,
      kind: 'wiki-stated',
      bonuses_kind: 'wiki-stated',
      harvested_at: harvestedAt,
      bonuses_harvested_at: harvestedAt,
      age_seconds: ageSeconds,
      bonuses_age_seconds: ageSeconds,
      harvest_age_seconds: ageSeconds,
      bonuses: rows
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
