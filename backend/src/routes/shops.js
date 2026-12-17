const express = require('express');

const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const shopHarvest = require('../services/shopHarvest');
const { pageUrl } = require('../services/wiki');
const { getDatabase } = require('../models/database');

// Shop-deals screener over the harvested storeline stock: buy from an NPC
// shop, sell on the GE. shop_lines stores what the wiki knows; the item
// catalogue is joined per request so GE prices/members flags stay current.

const RS3_WIKI_ICON_BASE = 'https://runescape.wiki/w/Special:FilePath';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const DEFAULT_MIN_PROFIT = 1;
const DEAL_SORTS = ['profit_per_unit', 'profit_per_stock', 'margin_pct', 'ge_price', 'shop_price'];
const MEMBERS_FILTERS = ['all', 'f2p', 'members'];

function badRequest(res, message) {
  return res.status(400).json({ error: { message, status: 400 } });
}

// Whole-number query param. Returns {ok, value}; value is undefined when
// absent. Floats and junk strings are rejected.
function parseIntParam(raw, fieldName, { min, max, allowNegative = false } = {}) {
  if (raw === undefined) return { ok: true, value: undefined };
  const str = String(raw).trim();
  const pattern = allowNegative ? /^-?\d+$/ : /^\d+$/;
  if (!pattern.test(str)) {
    return { ok: false, message: `${fieldName} must be a whole number` };
  }
  const value = Number(str);
  if (min !== undefined && value < min) {
    return { ok: false, message: `${fieldName} must be at least ${min}` };
  }
  if (max !== undefined && value > max) {
    return { ok: false, message: `${fieldName} must be at most ${max}` };
  }
  return { ok: true, value };
}

function parsePagination(query, res) {
  const limit = parseIntParam(query.limit, 'limit', { min: 1, max: MAX_LIMIT });
  if (!limit.ok) {
    badRequest(res, limit.message);
    return null;
  }
  const offset = parseIntParam(query.offset, 'offset', { min: 0 });
  if (!offset.ok) {
    badRequest(res, offset.message);
    return null;
  }
  return {
    limit: limit.value === undefined ? DEFAULT_LIMIT : limit.value,
    offset: offset.value === undefined ? 0 : offset.value
  };
}

function parseMembersFilter(query, res) {
  const value = query.members === undefined ? 'all' : String(query.members);
  if (!MEMBERS_FILTERS.includes(value)) {
    badRequest(res, `members must be one of ${MEMBERS_FILTERS.join('|')}`);
    return null;
  }
  return value;
}

function round1(value) {
  return value === null || value === undefined ? null : Math.round(value * 10) / 10;
}

// Item icon URL: the catalogue's icon filename when present, else the item
// name (same rule as routes/market.js).
function getIconUrl(iconName, itemName) {
  if (iconName && iconName.endsWith('.png')) {
    return `${RS3_WIKI_ICON_BASE}/${iconName.replace(/ /g, '_')}`;
  }
  if (itemName) {
    return `${RS3_WIKI_ICON_BASE}/${itemName.replace(/ /g, '_')}.png`;
  }
  return null;
}

// Sort by a possibly-null numeric key; nulls always sink to the bottom
// regardless of direction, item_id breaks ties deterministically.
function sortByKey(items, key, direction) {
  items.sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    const aNull = av === null || av === undefined;
    const bNull = bv === null || bv === undefined;
    if (aNull || bNull) {
      if (aNull && bNull) return a.item_id - b.item_id;
      return aNull ? 1 : -1;
    }
    const cmp = av - bv;
    if (cmp !== 0) return direction === 'asc' ? cmp : -cmp;
    return a.item_id - b.item_id;
  });
}

// GET /api/shops/deals — profit screener over every harvested shop line.
// Defaults to profitable-only (min_profit=1) sorted by per-unit profit.
router.get('/deals', async (req, res, next) => {
  try {
    const sort = req.query.sort === undefined ? 'profit_per_unit' : String(req.query.sort);
    if (!DEAL_SORTS.includes(sort)) {
      return badRequest(res, `sort must be one of ${DEAL_SORTS.join('|')}`);
    }
    const direction = req.query.direction === undefined ? 'desc' : String(req.query.direction);
    if (direction !== 'asc' && direction !== 'desc') {
      return badRequest(res, 'direction must be asc or desc');
    }
    const membersFilter = parseMembersFilter(req.query, res);
    if (!membersFilter) return;
    const minProfit = parseIntParam(req.query.min_profit, 'min_profit', {
      min: -1000000000,
      allowNegative: true
    });
    if (!minProfit.ok) return badRequest(res, minProfit.message);
    const minPrice = parseIntParam(req.query.min_price, 'min_price', { min: 0 });
    if (!minPrice.ok) return badRequest(res, minPrice.message);
    const pagination = parsePagination(req.query, res);
    if (!pagination) return;

    const search =
      typeof req.query.search === 'string' && req.query.search.trim() !== ''
        ? req.query.search.trim().toLowerCase()
        : null;

    const db = getDatabase();
    const lines = db.prepare('SELECT * FROM shop_lines').all();

    let harvesting = false;
    if (lines.length === 0) {
      // Cold start: kick a background harvest and say so; the caller gets
      // an empty screen now and data on the next poll.
      harvesting = true;
      shopHarvest.runShopHarvest();
    }

    const mapping = await weirdgloop.getItemMapping();
    const itemById = new Map(mapping.map((item) => [item.id, item]));

    const profitFloor = minProfit.value === undefined ? DEFAULT_MIN_PROFIT : minProfit.value;
    const priceFloor = minPrice.value === undefined ? 0 : minPrice.value;

    const items = [];
    for (const line of lines) {
      const item = itemById.get(line.item_id);
      if (!item || !item.name) continue; // item vanished from the catalogue: unpriceable
      if (membersFilter === 'f2p' && item.members) continue;
      if (membersFilter === 'members' && !item.members) continue;
      const shopPage = line.shop_page || '';
      if (search && !item.name.toLowerCase().includes(search) && !shopPage.toLowerCase().includes(search)) {
        continue;
      }

      const gePrice = item.price || 0;
      if (gePrice < priceFloor) continue;
      const shopPrice = line.store_sell_price || 0;
      const profit = gePrice - shopPrice;
      if (profit < profitFloor) continue;

      const infinite = line.stock_infinite === 1;
      const stock = infinite ? null : line.store_stock;
      items.push({
        item_id: line.item_id,
        name: item.name,
        icon: getIconUrl(item.icon, item.name),
        ge_price: gePrice,
        shop_price: shopPrice,
        currency: line.currency,
        stock,
        stock_infinite: infinite,
        profit_per_unit: profit,
        margin_pct: gePrice > 0 ? round1((profit / gePrice) * 100) : null,
        profit_per_stock: stock !== null && stock !== undefined ? profit * stock : null,
        shop_page: shopPage,
        // The item's page comes from the official mapping name; the shop's
        // page is the harvested page title. Both go through pageUrl().
        wiki_url: pageUrl(item.name),
        shop_wiki_url: shopPage ? pageUrl(shopPage) : null
      });
    }

    sortByKey(items, sort, direction);

    const response = {
      items: items.slice(pagination.offset, pagination.offset + pagination.limit),
      total: items.length,
      limit: pagination.limit,
      offset: pagination.offset
    };
    if (harvesting) response.harvesting = true;
    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /api/shops/harvest — kick a background re-harvest of the bucket.
router.post('/harvest', (req, res) => {
  if (shopHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Shop harvest already running', status: 409 } });
  }
  shopHarvest.runShopHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/shops/harvest-status — lifecycle + counters of the last run.
router.get('/harvest-status', (req, res) => {
  res.json(shopHarvest.getShopHarvestStatus());
});

module.exports = router;
