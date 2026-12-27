const express = require('express');

const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const shopHarvest = require('../services/shopHarvest');
const { taxOnSale } = require('../services/geTax');
const { pageUrl } = require('../services/wiki');
const { getDatabase } = require('../models/database');
const {
  badRequest,
  parseIntParam,
  parsePagination,
  parseMembersFilter
} = require('../middleware/queryParams');

// Shop-deals screener over the harvested storeline stock: buy from an NPC
// shop, sell on the GE. shop_lines stores what the wiki knows; the item
// catalogue is joined per request so GE prices/members flags stay current.
// A line the live catalogue no longer prices is unpriceable and skipped (a
// vanished item, or a vanished price): the screener never presents figures
// derived from a fabricated 0 gp price.

const RS3_WIKI_ICON_BASE = 'https://runescape.wiki/w/Special:FilePath';

const DEFAULT_MIN_PROFIT = 1;
const DEAL_SORTS = ['profit_per_unit', 'profit_per_stock', 'margin_pct', 'ge_price', 'shop_price'];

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

// The sort key for one filtered line: the same figure the decorated row
// carries, computed without building the row, so ordering and response
// figures cannot drift apart. One place per supported sort.
function sortKeyFor(sort, figures) {
  switch (sort) {
    case 'profit_per_unit':
      return figures.profit;
    case 'profit_per_stock':
      return figures.stock !== null && figures.stock !== undefined
        ? figures.profit * figures.stock
        : null;
    case 'margin_pct':
      return figures.gePrice > 0 ? round1((figures.profit / figures.gePrice) * 100) : null;
    case 'ge_price':
      return figures.gePrice;
    case 'shop_price':
      return figures.shopPrice;
    default:
      return figures.profit;
  }
}

// One line's figures: the GE sale pays the sale tax (2% of each sale, rounded
// down per item; under 50 gp and Bonds exempt), so the profit is the taxed
// sale minus the shop price, never the untaxed spread. The per-unit tax
// travels with the row so the figure can be explained. gePrice is a positive
// catalogue quote — the route's filter skips an unpriced item before this runs.
function dealFigures(gePrice, shopPrice, name) {
  const tax = taxOnSale({ unitPrice: gePrice, quantity: 1, name }).perItem;
  return { gePrice, shopPrice, tax, profit: gePrice - tax - shopPrice };
}

// The full response row: object, icon and wiki URLs are built only for the
// rows the page returns, never for the whole filtered store.
function decorateDeal(line, item, stock) {
  const { gePrice, shopPrice, tax, profit } = dealFigures(
    item.price,
    line.store_sell_price || 0,
    item.name
  );
  const shopPage = line.shop_page || '';
  return {
    item_id: line.item_id,
    name: item.name,
    icon: getIconUrl(item.icon, item.name),
    ge_price: gePrice,
    shop_price: shopPrice,
    currency: line.currency,
    stock,
    stock_infinite: line.stock_infinite === 1,
    profit_per_unit: profit,
    tax_per_unit: tax,
    margin_pct: gePrice > 0 ? round1((profit / gePrice) * 100) : null,
    profit_per_stock: stock !== null && stock !== undefined ? profit * stock : null,
    shop_page: shopPage,
    // The item's page comes from the official mapping name; the shop's
    // page is the harvested page title. Both go through pageUrl().
    wiki_url: pageUrl(item.name),
    shop_wiki_url: shopPage ? pageUrl(shopPage) : null
  };
}

// GET /api/shops/deals — profit screener over every harvested shop line.
// Defaults to profitable-only (min_profit=1) sorted by after-tax per-unit profit.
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
    const membersFilter = parseMembersFilter(req.query);
    if (!membersFilter.ok) return badRequest(res, membersFilter.message);
    const minProfit = parseIntParam(req.query.min_profit, 'min_profit', {
      min: -1000000000,
      allowNegative: true
    });
    if (!minProfit.ok) return badRequest(res, minProfit.message);
    const minPrice = parseIntParam(req.query.min_price, 'min_price', { min: 0 });
    if (!minPrice.ok) return badRequest(res, minPrice.message);
    const pagination = parsePagination(req.query);
    if (!pagination.ok) return badRequest(res, pagination.message);
    const { limit, offset } = pagination.value;

    const search =
      typeof req.query.search === 'string' && req.query.search.trim() !== ''
        ? req.query.search.trim().toLowerCase()
        : null;

    const db = getDatabase();
    const lines = db.prepare('SELECT * FROM shop_lines').all();

    // A read serves what is on disk; harvesting runs on the startup refresh
    // and on POST /api/shops/harvest, never per page view. The catalogue is
    // kept warm and its id -> item index is the service's shared one
    // (services/weirdgloop.js), built with the catalogue, never per request.
    await weirdgloop.getItemMapping();
    const itemById = weirdgloop.getItemIndexCached().byId;

    const profitFloor = minProfit.value === undefined ? DEFAULT_MIN_PROFIT : minProfit.value;
    const priceFloor = minPrice.value === undefined ? 0 : minPrice.value;

    // Filter plain rows and rank them on cheap sort keys first: the catalogue
    // join, the filters and the key math are scalar work, while the per-row
    // decoration (objects, icon and wiki URLs) waits for the returned page.
    const filtered = [];
    for (const line of lines) {
      const item = itemById.get(line.item_id);
      // Vanished from the catalogue, or the catalogue no longer prices it (a
      // delisting, or a dump glitch the catalogue answers as null):
      // unpriceable — skip, like the vanished item, until it is priced again.
      // Folding the null into 0 would invent a -shop_price loss and a 0 gp tax.
      if (!item || !item.name || !(item.price > 0)) continue;
      if (membersFilter.value === 'f2p' && item.members) continue;
      if (membersFilter.value === 'members' && !item.members) continue;
      const shopPage = line.shop_page || '';
      if (search && !item.name.toLowerCase().includes(search) && !shopPage.toLowerCase().includes(search)) {
        continue;
      }

      const { gePrice, shopPrice, profit } = dealFigures(
        item.price,
        line.store_sell_price || 0,
        item.name
      );
      if (gePrice < priceFloor) continue;
      if (profit < profitFloor) continue;

      const stock = line.stock_infinite === 1 ? null : line.store_stock;
      filtered.push({
        item_id: line.item_id,
        line,
        item,
        stock,
        key: sortKeyFor(sort, { gePrice, shopPrice, profit, stock })
      });
    }

    sortByKey(filtered, 'key', direction);

    const response = {
      items: filtered
        .slice(offset, offset + limit)
        .map((deal) => decorateDeal(deal.line, deal.item, deal.stock)),
      total: filtered.length,
      limit,
      offset
    };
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

// GET /api/shops/harvest-status — the latest run's lifecycle ({ status,
// failed_at, progress while running) and the last success under last_success.
router.get('/harvest-status', (req, res) => {
  res.json(shopHarvest.getShopHarvestStatus());
});

module.exports = router;
