const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { pageUrl } = require('../services/wiki');
const { run, getOne } = require('../models/database');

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

// Track the item the user actually opened in frequent_items
// (upsert by api_item_id; pin state is never touched here).
function trackFrequentItem(item) {
  const existing = getOne(
    'SELECT id FROM frequent_items WHERE api_item_id = ?',
    [item.id.toString()]
  );

  if (existing) {
    run(
      'UPDATE frequent_items SET last_searched = CURRENT_TIMESTAMP, search_count = search_count + 1 WHERE id = ?',
      [existing.id]
    );
  } else {
    run(
      'INSERT INTO frequent_items (item_name, api_item_id, last_searched) VALUES (?, ?, CURRENT_TIMESTAMP)',
      [item.name, item.id.toString()]
    );
  }
}

function toSearchResult(item) {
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
    volume: item.volume || null
  };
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

    const searchTerm = query.trim().toLowerCase();
    const mapping = await weirdgloop.getItemMapping();

    const items = mapping
      .filter((item) => item.name && item.name.toLowerCase().includes(searchTerm))
      .slice(0, 50) // Limit to 50 results
      .map(toSearchResult);

    res.json({
      query: query.trim(),
      count: items.length,
      items: items
    });
  } catch (error) {
    next(error);
  }
});

// Get item details by ID. This is the view action that upserts
// frequent_items for the item the user actually looked at.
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

    trackFrequentItem(item);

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
