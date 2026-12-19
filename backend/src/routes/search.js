const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { pageUrl } = require('../services/wiki');
const { getAll } = require('../models/database');
const { ensureSeeded } = require('../services/methodsSeed');
const { orderItemsForSearch } = require('../services/itemNicknames');

// Global search (Ctrl+K) returns a short preview of each kind; the pages hold
// the full lists.
const GLOBAL_SEARCH_LIMIT = 8;

// RS3 item images from the wiki (synthesized from the item name)
const RS3_WIKI_ICON_BASE = 'https://runescape.wiki/w/Special:FilePath';

// Helper function to get icon URL for RS3 items
// Prefer the catalogue's icon filename; fall back to the item name.
function getIconUrl(iconName, itemName) {
  // If iconName is provided (has .png extension), use it
  if (iconName && iconName.endsWith('.png')) {
    const encodedName = iconName.replace(/ /g, '_');
    return `${RS3_WIKI_ICON_BASE}/${encodedName}`;
  }
  // Otherwise generate from item name
  if (itemName) {
    const encodedName = itemName.replace(/ /g, '_') + '.png';
    return `${RS3_WIKI_ICON_BASE}/${encodedName}`;
  }
  return null;
}

// `query` is the long-standing parameter; `q` is accepted as a shortening.
// A repeated parameter arrives as an array and counts as missing.
function readSearchQuery(req) {
  if (typeof req.query.query === 'string') return req.query.query;
  if (typeof req.query.q === 'string') return req.query.q;
  return '';
}

function toSearchResult(item, matchedBy) {
  return {
    ...(matchedBy ? { matched_by: matchedBy } : {}),
    id: item.id,
    name: item.name,
    description: item.examine || '',
    members: item.members,
    icon: getIconUrl(item.icon, item.name),
    // The official mapping carries no page-title field, so the exact item
    // name is the wiki page title; pageUrl() does the canonical encoding.
    wiki_url: item.name ? pageUrl(item.name) : null,
    current: {
      price: item.price || item.value || 0,
      // The RS3 sources don't have trend data, default to neutral
      trend: 'neutral'
    },
    highAlch: item.highalch || 0,
    lowAlch: item.lowalch || 0,
    buyLimit: item.limit || null,
    volume: item.volume || null
  };
}

// Search for items. Read-only: frequent-items tracking happens on item
// detail (GET /api/search/:itemId), not here.
router.get('/', async (req, res, next) => {
  try {
    const query = readSearchQuery(req);

    if (query.trim() === '') {
      return res.status(400).json({
        error: {
          message: 'Search query is required',
          status: 400
        }
      });
    }

    const searchTerm = query.trim().toLowerCase();
    const mapping = await weirdgloop.getItemMapping();

    const items = orderItemsForSearch(mapping, searchTerm, { limit: 50 })
      .map(({ item, matchedBy }) => toSearchResult(item, matchedBy));

    res.json({
      query: query.trim(),
      count: items.length,
      items: items
    });
  } catch (error) {
    next(error);
  }
});

// Global search across items, methods and guides. Declared before /:itemId so
// "all" is never read as an item id. Reads local data only: the cached item
// catalogue plus the methods and guides tables. It seeds the shipped methods
// (local file, no network) but never starts a wiki harvest or a guide sync.
router.get('/all', async (req, res, next) => {
  try {
    const query = readSearchQuery(req);

    if (query.trim() === '') {
      return res.status(400).json({
        error: {
          message: 'Search query is required',
          status: 400
        }
      });
    }

    const searchTerm = query.trim();
    const needle = searchTerm.toLowerCase();

    const [mapping] = await Promise.all([weirdgloop.getItemMapping(), ensureSeeded()]);

    const items = orderItemsForSearch(mapping, needle, { limit: GLOBAL_SEARCH_LIMIT })
      .map(({ item, matchedBy }) => ({
        id: item.id,
        name: item.name,
        ...(matchedBy ? { matched_by: matchedBy } : {})
      }));

    // Same rows GET /api/methods lists by default: custom methods plus visible
    // seeds (wiki-imported rows ship visible) and never hidden ones.
    const methods = getAll(
      `SELECT id, name, skill, source
         FROM methods
        WHERE (source = 'custom' OR is_seed_visible = 1)
          AND instr(lower(name), ?) > 0
        ORDER BY name COLLATE NOCASE
        LIMIT ?`,
      [needle, GLOBAL_SEARCH_LIMIT]
    );

    const guides = getAll(
      `SELECT id, name
         FROM guides
        WHERE instr(lower(name), ?) > 0
        ORDER BY name COLLATE NOCASE
        LIMIT ?`,
      [needle, GLOBAL_SEARCH_LIMIT]
    );

    res.json({ query: searchTerm, items, methods, guides });
  } catch (error) {
    next(error);
  }
});

// Get item details by ID. Read-only: recording the view is a separate write,
// POST /api/frequent_items/:itemId/view.
router.get('/:itemId', async (req, res, next) => {
  try {
    const { itemId } = req.params;

    const mapping = await weirdgloop.getItemMapping();
    const item = mapping.find((i) => i.id === parseInt(itemId));

    if (!item) {
      return res.status(404).json({
        error: {
          message: 'Item not found',
          status: 404
        }
      });
    }

    // Live latest price (cached in the service) with catalogue fallback
    let latestPrice = item.price || item.value || 0;
    let priceHistory = null;

    try {
      const latest = await weirdgloop.getLatestPrices([itemId]);
      if (latest[itemId] !== undefined && latest[itemId] !== null) {
        latestPrice = latest[itemId] || latestPrice;
      }
    } catch {
      // Use the catalogue price if the API fails
    }

    // Price history (last 90 days) is optional
    try {
      const history = await weirdgloop.getLast90d(itemId);
      if (Array.isArray(history)) {
        priceHistory = history.slice(-30); // Last 30 data points
      }
    } catch {
      // Price history is optional
    }

    res.json({
      id: item.id,
      name: item.name,
      description: item.examine || '',
      members: item.members,
      icon: getIconUrl(item.icon, item.name),
      wiki_url: item.name ? pageUrl(item.name) : null,
      current: {
        price: latestPrice,
        trend: 'neutral' // RS3 API doesn't provide trend in same format
      },
      highAlch: item.highalch || 0,
      lowAlch: item.lowalch || 0,
      buyLimit: item.limit || null,
      volume: item.volume || null,
      priceHistory: priceHistory
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
