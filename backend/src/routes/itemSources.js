const express = require('express');

const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { pageUrl } = require('../services/wiki');
const { getAll, getOne } = require('../models/database');
const { ensureSeeded } = require('../services/methodsSeed');

// Where the item comes from, from the app's own harvested data: the shops
// that sell it (the storeline harvest in shop_lines) and the visible methods
// that make it (methods.outputs). One local query per table plus the cached
// catalogue read the existence check needs; it never starts a harvest and
// never touches a price upstream.

const MAX_SHOPS = 25;
// Key harvest_meta stores the last completed storeline harvest under.
const SHOPS_HARVEST_KEY = 'shops_last_harvest';

function parseIdParam(raw) {
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

// GET /api/items/:itemId/sources — 404 when the catalogue does not hold the
// item, 502/504 when the catalogue cannot be loaded (shared handler).
router.get('/:itemId/sources', async (req, res, next) => {
  try {
    const itemId = parseIdParam(req.params.itemId);

    // The shipped seed methods are local (no network); the catalogue comes
    // from its cached bulk read.
    await ensureSeeded();
    const mapping = await weirdgloop.getItemMapping();
    const item = mapping.find((i) => i.id === itemId);

    if (!item) {
      return res.status(404).json({
        error: {
          message: 'Item not found',
          status: 404
        }
      });
    }

    // Shops that sell it: cheapest first, a deterministic page-title tiebreak,
    // capped for a panel-sized answer.
    const shops = getAll(
      `SELECT shop_page, store_sell_price, store_stock, stock_infinite, currency
         FROM shop_lines
        WHERE item_id = ? AND store_sell_price IS NOT NULL
        ORDER BY store_sell_price ASC, shop_page ASC
        LIMIT ?`,
      [itemId, MAX_SHOPS]
    ).map((line) => {
      const infinite = line.stock_infinite === 1;
      return {
        shop_page: line.shop_page || 'Unknown shop',
        shop_wiki_url: line.shop_page ? pageUrl(line.shop_page) : null,
        price: line.store_sell_price,
        currency: line.currency,
        stock: infinite ? null : line.store_stock,
        stock_infinite: infinite
      };
    });

    const harvestedAt = getOne('SELECT value FROM harvest_meta WHERE key = ?', [SHOPS_HARVEST_KEY]);

    // Methods that make it: the same rows GET /api/methods lists by default
    // (custom plus visible seeds and wiki imports, never hidden ones). The
    // quantity is that output entry's per-iteration yield. This reads the
    // table itself, so plain recipes stay listed even when they leave the
    // Methods list.
    const methodRows = getAll(
      `SELECT id, name, outputs, wiki_url, source
         FROM methods
        WHERE source = 'custom' OR is_seed_visible = 1
        ORDER BY name COLLATE NOCASE, id ASC`
    );
    const recipes = [];
    for (const row of methodRows) {
      let outputs = [];
      try { outputs = JSON.parse(row.outputs); } catch { outputs = []; }
      if (!Array.isArray(outputs)) continue;
      const entry = outputs.find((e) => e && Number(e.id) === itemId);
      if (!entry) continue;
      recipes.push({
        id: row.id,
        name: row.name,
        quantity: entry.quantity,
        wiki_url: row.wiki_url || null,
        source: row.source,
        is_yours: row.source === 'custom'
      });
    }

    res.json({
      item_id: itemId,
      name: item.name,
      shops_harvested_at: harvestedAt ? harvestedAt.value : null,
      shops,
      recipes
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
