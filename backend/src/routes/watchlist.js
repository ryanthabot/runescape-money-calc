const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const {
  validationMessage,
  parsePositiveInteger,
  parseOptionalText,
  NOTES_MAX
} = require('../middleware/validate');
const weirdgloop = require('../services/weirdgloop');
const { getItemPriceViews, priceMeta } = require('../services/itemPrices');

// The watchlist is one flat ordered list of tracked items (Vision Goal 6):
// each item appears once, `position` is the manual order key and `note` is the
// player's own text. It is not a collection (no quantities) and not saved
// items (quick search access).

const WATCH_COLUMNS = 'api_item_id, note, position, created_at';

function itemNotFound(res) {
  return res.status(404).json({
    error: { message: 'Item not found', status: 404 }
  });
}

function watchEntryNotFound(res) {
  return res.status(404).json({
    error: { message: 'Watchlist item not found', status: 404 }
  });
}

// One price figure with its kind and age. A row whose item left the
// catalogue still lists, saying the price is unknown rather than inventing
// one.
function decoratePrice(view, fetchedAt) {
  if (!view) {
    return {
      price: null,
      source: 'unknown',
      kind: 'unknown',
      fetched_at: null,
      age_seconds: null
    };
  }
  return { ...view, ...priceMeta(view.source, fetchedAt) };
}

// GET /api/watchlist
// { count, items: [{ api_item_id, note, position, created_at, price }] }
// ordered by position, then creation. Each price comes through the same batch
// view as GET /api/prices, carrying its kind and age. A GET starts no harvest
// and no upstream work beyond that normal price path.
router.get('/', async (req, res, next) => {
  try {
    const rows = getAll(`
      SELECT ${WATCH_COLUMNS}
      FROM watchlist
      ORDER BY position ASC, created_at ASC, api_item_id ASC
    `);

    const { prices, fetchedAt } = await getItemPriceViews(rows.map((row) => row.api_item_id));

    const items = rows.map((row) => ({
      ...row,
      price: decoratePrice(prices[row.api_item_id], fetchedAt[row.api_item_id])
    }));

    res.json({ count: items.length, items });
  } catch (error) {
    next(error);
  }
});

// POST /api/watchlist { api_item_id, note? } -> 201
// The item must exist in the catalogue (404 otherwise); adding it twice is a
// 409 because the list holds each item once.
router.post('/', async (req, res, next) => {
  try {
    const { api_item_id, note = null } = req.body;

    const itemId = parsePositiveInteger(api_item_id, 'api_item_id');
    if (!itemId.ok) return res.status(422).json(validationMessage(itemId.message));

    const noteText = parseOptionalText(note, 'note', NOTES_MAX);
    if (!noteText.ok) return res.status(422).json(validationMessage(noteText.message));

    const mapping = await weirdgloop.getItemMapping();
    if (!mapping.some((item) => item.id === itemId.value)) return itemNotFound(res);

    const key = String(itemId.value);
    if (getOne('SELECT api_item_id FROM watchlist WHERE api_item_id = ?', [key])) {
      return res.status(409).json({
        error: { message: 'Item is already on the watchlist', status: 409 }
      });
    }

    const maxOrder = getOne('SELECT MAX(position) AS max_position FROM watchlist');
    const position = Number.isInteger(maxOrder?.max_position) ? maxOrder.max_position + 1 : 1;

    run('INSERT INTO watchlist (api_item_id, note, position) VALUES (?, ?, ?)', [
      key,
      noteText.value,
      position
    ]);

    const item = getOne(`SELECT ${WATCH_COLUMNS} FROM watchlist WHERE api_item_id = ?`, [key]);

    res.status(201).json({
      message: 'Item added to the watchlist',
      item
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/watchlist/:itemId { note?, position? } -> 200
// :itemId is the item's api_item_id. At least one field is required.
router.patch('/:itemId', (req, res, next) => {
  try {
    const key = String(req.params.itemId).trim();
    const existing = getOne('SELECT api_item_id FROM watchlist WHERE api_item_id = ?', [key]);
    if (!existing) return watchEntryNotFound(res);

    const { note, position } = req.body;
    const updates = [];
    const params = [];

    if (note !== undefined) {
      const noteText = parseOptionalText(note, 'note', NOTES_MAX);
      if (!noteText.ok) return res.status(422).json(validationMessage(noteText.message));
      updates.push('note = ?');
      params.push(noteText.value);
    }

    if (position !== undefined) {
      const order = parsePositiveInteger(position, 'position');
      if (!order.ok) return res.status(422).json(validationMessage(order.message));
      updates.push('position = ?');
      params.push(order.value);
    }

    if (updates.length === 0) {
      return res.status(400).json({
        error: { message: 'No fields to update', status: 400 }
      });
    }

    params.push(key);
    run(`UPDATE watchlist SET ${updates.join(', ')} WHERE api_item_id = ?`, params);

    const item = getOne(`SELECT ${WATCH_COLUMNS} FROM watchlist WHERE api_item_id = ?`, [key]);

    res.json({
      message: 'Watchlist item updated',
      item
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/watchlist/:itemId -> 200, or 404 when the entry is missing.
router.delete('/:itemId', (req, res, next) => {
  try {
    const key = String(req.params.itemId).trim();
    const existing = getOne('SELECT api_item_id FROM watchlist WHERE api_item_id = ?', [key]);
    if (!existing) return watchEntryNotFound(res);

    run('DELETE FROM watchlist WHERE api_item_id = ?', [key]);

    res.json({
      message: 'Item removed from the watchlist',
      api_item_id: key
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
