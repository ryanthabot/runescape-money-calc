const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');

const MAX_IDS = 100;

// Batch price lookup: GET /api/prices?ids=4151,1342
// Returns {prices: {itemId: {price, highalch, lowalch, limit, volume, name, source}}}
// where price prefers the cached /latest value and falls back to the catalogue,
// with `source` saying which (`dump` is the historical label for the catalogue
// price). Ids not present in the item catalogue are omitted.
router.get('/', async (req, res, next) => {
  try {
    const raw = typeof req.query.ids === 'string' ? req.query.ids : '';
    const idList = raw.split(',').map((s) => s.trim()).filter(Boolean);

    if (idList.length === 0) {
      return res.status(400).json({
        error: { message: 'ids parameter is required (comma-separated item ids)', status: 400 }
      });
    }
    if (idList.length > MAX_IDS) {
      return res.status(400).json({
        error: { message: `Too many ids; maximum is ${MAX_IDS} per request`, status: 400 }
      });
    }
    if (idList.some((id) => !/^\d+$/.test(id))) {
      return res.status(400).json({
        error: { message: 'ids must be numeric item ids', status: 400 }
      });
    }

    const ids = [...new Set(idList)];

    const [mapping, latest] = await Promise.all([
      weirdgloop.getItemMapping(),
      weirdgloop.getLatestPrices(ids)
    ]);

    const byId = new Map(mapping.map((item) => [String(item.id), item]));

    const prices = {};
    for (const id of ids) {
      const item = byId.get(id);
      if (!item) continue; // unknown item id — not in the catalogue

      const live = latest[id];
      const hasLive = typeof live === 'number';
      prices[id] = {
        price: hasLive ? live : (item.price || item.value || 0),
        highalch: item.highalch || 0,
        lowalch: item.lowalch || 0,
        limit: item.limit || null,
        volume: item.volume || null,
        name: item.name,
        source: hasLive ? 'latest' : 'dump'
      };
    }

    res.json({ prices });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
