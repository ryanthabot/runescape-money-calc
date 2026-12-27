const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const exchangeStatus = require('../services/exchangeStatus');
const { pageUrl } = require('../services/wiki');
const { getAll, getDatabase } = require('../models/database');
const { ensureSeeded } = require('../services/methodsSeed');
const {
  loadCommunityNicknames,
  resolveNicknameMatches
} = require('../services/itemNicknames');
const { parseIdParam } = require('../middleware/queryParams');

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

function toSearchResult(item, matchedBy, statusMap) {
  return {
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
    volume: item.volume || null,
    // Additive: the item's GE exchange status from the catalogue membership
    // walk (services/exchangeStatus.js) — 'active' or 'removed' with the
    // sweep's timestamp and stated reason, null when no successful sweep
    // ever covered the item. Says the item left the EXCHANGE, not the game.
    exchange_status: exchangeStatus.view(statusMap && statusMap.get(item.id)),
    // How this entry matched: 'nickname' (community or player short name) or
    // 'name' (the catalogue name contains the query).
    matched_by: matchedBy
  };
}

// Ordered, deduped matches for one query: exact nicknames first (the query
// equals a community or player short name), then nickname prefixes, then the
// catalogue-name matches. Every result carries the matched_by flag so the
// answer is honest about how it matched. Local reads only: the community
// nicknames are a shipped file and the player's live in item_nicknames.
async function findItemsByQuery(query, limit) {
  const searchTerm = query.trim().toLowerCase();
  const mapping = await weirdgloop.getItemMapping();
  const playerRows = getAll('SELECT api_item_id, nickname FROM item_nicknames');
  const { exact, prefix } = resolveNicknameMatches(
    query,
    weirdgloop.getItemIndexCached(),
    loadCommunityNicknames(),
    playerRows
  );

  const matched = new Map();
  const addMatches = (items, matchedBy) => {
    for (const item of items) {
      const id = Number(item.id);
      if (!matched.has(id)) matched.set(id, { item, matched_by: matchedBy });
    }
  };
  addMatches(exact, 'nickname');
  addMatches(prefix, 'nickname');
  addMatches(
    mapping.filter((item) => item.name && item.name.toLowerCase().includes(searchTerm)),
    'name'
  );

  return [...matched.values()].slice(0, limit);
}

// Search for items. Read-only: frequent-items tracking happens on item
// detail (GET /api/search/:itemId), not here.
router.get('/', async (req, res, next) => {
  try {
    const query = typeof req.query.query === 'string' ? req.query.query : '';

    if (query.trim() === '') {
      return res.status(400).json({
        error: {
          message: 'Search query is required',
          status: 400
        }
      });
    }

    const results = await findItemsByQuery(query, 50); // Limit to 50 results
    const statusMap = exchangeStatus.getStatusMap(
      getDatabase(),
      results.map((result) => result.item.id)
    );
    const items = results.map((result) =>
      toSearchResult(result.item, result.matched_by, statusMap)
    );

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
// catalogue, the shipped community nicknames, the player's item_nicknames
// table and the methods and guides tables. It seeds the shipped methods
// (local file, no network) but never starts a wiki harvest or a guide sync.
router.get('/all', async (req, res, next) => {
  try {
    const query = typeof req.query.query === 'string' ? req.query.query : '';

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

    // The catalogue read and the shipped methods seed (local file, no
    // network) share no data, so run them together instead of paying both
    // costs back-to-back on every palette open. The seed still settles before
    // the methods and guides queries below, so the palette finds the seeds
    // before /methods has ever been visited.
    const [results] = await Promise.all([
      findItemsByQuery(searchTerm, GLOBAL_SEARCH_LIMIT),
      ensureSeeded()
    ]);

    const items = results.map((result) => ({
      id: result.item.id,
      name: result.item.name,
      matched_by: result.matched_by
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
    // Digits only: parseInt let '4151abc' serve item 4151's details. The
    // index never holds a non-integer anyway, so the answer is the same 404
    // an unknown id gets.
    const itemId = parseIdParam(req.params.itemId);
    if (itemId === null) {
      return res.status(404).json({
        error: {
          message: 'Item not found',
          status: 404
        }
      });
    }

    // Resolve one id through the service's shared catalogue index (built with
    // the catalogue, never per request) instead of scanning the whole mapping.
    await weirdgloop.getItemMapping();
    const item = weirdgloop.getItemIndexCached().byId.get(itemId);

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

    const statusMap = exchangeStatus.getStatusMap(getDatabase(), [item.id]);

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
      priceHistory: priceHistory,
      // Additive, same labelling as the list view (services/exchangeStatus.js).
      exchange_status: exchangeStatus.view(statusMap.get(item.id))
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
