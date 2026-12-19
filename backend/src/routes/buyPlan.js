const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { pageUrl } = require('../services/wiki');

// Buy planner: split a target purchase across an item's 4-hour Grand Exchange
// buy-limit windows. It reads only what the catalogue already stores - the
// item's buy limit and its price - so a GET here does no upstream work beyond
// the normal catalogue lookup.
//
// The plan is what to buy in each window, not a promise of fills: the price is
// the catalogue's guide price and the limit is the wiki's stated one.

const MAX_QUANTITY = 1000000000; // keeps a plan's cost an exact integer estimate
const RS3_WIKI_ICON_BASE = 'https://runescape.wiki/w/Special:FilePath';

function getIconUrl(iconName, itemName) {
  if (iconName && iconName.endsWith('.png')) {
    return `${RS3_WIKI_ICON_BASE}/${iconName.replace(/ /g, '_')}`;
  }
  if (itemName) {
    return `${RS3_WIKI_ICON_BASE}/${itemName.replace(/ /g, '_')}.png`;
  }
  return null;
}

function badRequest(res, message) {
  return res.status(400).json({ error: { message, status: 400 } });
}

function notFound(res, message) {
  return res.status(404).json({ error: { message, status: 404 } });
}

function unprocessable(res, message) {
  return res.status(422).json({ error: { message, status: 422 } });
}

// Required positive whole number. `max` bounds it when the figure is later
// multiplied (the quantity).
function parsePositiveInt(raw, name, max) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: false, message: `${name} is required` };
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return { ok: false, message: `${name} must be a positive whole number` };
  }
  const value = Number(str);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return { ok: false, message: `${name} must be a positive whole number` };
  }
  if (max !== undefined && value > max) {
    return { ok: false, message: `${name} must be at most ${max}` };
  }
  return { ok: true, value };
}

// A guide price's kind and age, the same labels routes/calculators.js uses:
// the catalogue is the price source, its fetch time is the age, and the wiki's
// guide prices themselves are daily.
function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    kind: 'guide price (daily)',
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

// GET /api/buy_plan?itemId=4151&quantity=100
// One item, one target quantity: how many 4-hour buy-limit windows it takes,
// what to buy in each, and what it should cost at the current guide price.
router.get('/', async (req, res, next) => {
  try {
    const itemId = parsePositiveInt(req.query.itemId, 'itemId');
    if (!itemId.ok) return badRequest(res, itemId.message);
    const quantity = parsePositiveInt(req.query.quantity, 'quantity', MAX_QUANTITY);
    if (!quantity.ok) return badRequest(res, quantity.message);

    const mapping = await weirdgloop.getItemMapping();
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();

    const item = mapping.find((entry) => entry.id === itemId.value);
    if (!item) return notFound(res, 'Item not found');

    // An unknown limit is answered, never assumed: with no stored limit the
    // planner cannot say how many windows a purchase takes.
    const limit = Number.isFinite(item.limit) && item.limit > 0 ? item.limit : null;
    if (limit === null) {
      return unprocessable(
        res,
        `The Grand Exchange buy limit of ${item.name} is unknown, so this purchase cannot be planned; no default limit is assumed`
      );
    }

    const price = item.price;
    if (!(price > 0)) return unprocessable(res, 'No Grand Exchange price for this item');

    const target = quantity.value;
    const windows = Math.ceil(target / limit);
    const lastWindowQuantity = target - (windows - 1) * limit;
    const costPerWindow = limit * price;
    const totalCost = target * price;

    // Honest numbers: refuse a plan whose cost cannot be represented exactly
    // rather than answer a silently rounded figure.
    if (!Number.isSafeInteger(costPerWindow) || !Number.isSafeInteger(totalCost)) {
      return unprocessable(res, 'The requested quantity is too large to price exactly');
    }

    res.json({
      item: {
        id: item.id,
        name: item.name,
        icon: getIconUrl(item.icon, item.name),
        wiki_url: item.name ? pageUrl(item.name) : null,
        members: item.members
      },
      target_quantity: target,
      buy_limit: {
        value: limit,
        kind: 'wiki-stated',
        source: 'RuneScape Wiki item mapping'
      },
      price: {
        value: price,
        ...priceMeta(fetchedAt)
      },
      plan: {
        buy_now: Math.min(target, limit),
        per_window: limit,
        windows,
        last_window_quantity: lastWindowQuantity,
        estimated_cost_per_window: costPerWindow,
        estimated_total_cost: totalCost,
        cost_kind: 'live-computed'
      },
      assumptions: {
        price: 'guide price from the item catalogue; actual purchase prices may differ',
        buy_limit: "the item's 4-hour Grand Exchange buy limit from the RuneScape Wiki item mapping",
        tax: 'none: the Grand Exchange tax is paid on sales, not purchases',
        window: '4 hours; a window starts at the first purchase in it and this plan assumes a fresh window'
      },
      wiki: {
        page: item.name,
        url: item.name ? pageUrl(item.name) : null
      }
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
