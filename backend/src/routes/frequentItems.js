const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const { validationMessage, parseBoolean } = require('../middleware/validate');
const { parseIdParam } = require('../middleware/queryParams');
const { withItemWikiUrls } = require('../services/itemWikiLinks');
const weirdgloop = require('../services/weirdgloop');

// Record the item the user actually opened (upsert by api_item_id; the pin
// state is never touched here). Called by POST /:itemId/view, never by a GET.
function trackFrequentItem(item) {
  const existing = getOne('SELECT id FROM frequent_items WHERE api_item_id = ?', [
    item.id.toString()
  ]);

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

// Record an item view. The item must exist in the catalogue (same 404 as
// GET /api/search/:itemId); the response is the updated frequent-items row.
router.post('/:itemId/view', async (req, res, next) => {
  try {
    const itemId = parseIdParam(req.params.itemId);
    if (itemId === null) {
      return res.status(404).json({
        error: {
          message: 'Item not found',
          status: 404
        }
      });
    }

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

    trackFrequentItem(item);

    const row = getOne(
      `SELECT id, item_name, api_item_id, last_searched, is_pinned, search_count, created_at
       FROM frequent_items WHERE api_item_id = ?`,
      [item.id.toString()]
    );

    res.json({
      message: 'Item view recorded',
      item: { ...row, is_pinned: Boolean(row.is_pinned) }
    });
  } catch (error) {
    next(error);
  }
});

// Get all frequent items (pinned first, then by recency)
router.get('/', async (req, res, next) => {
  try {
    const items = await withItemWikiUrls(getAll(`
      SELECT id, item_name, api_item_id, last_searched, is_pinned, search_count, created_at
      FROM frequent_items
      ORDER BY is_pinned DESC, last_searched DESC
    `));

    res.json({
      count: items.length,
      items: items.map((item) => ({
        ...item,
        is_pinned: Boolean(item.is_pinned)
      }))
    });
  } catch (error) {
    next(error);
  }
});

// Pin/unpin an item
router.put('/:id/pin', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Frequent item not found',
          status: 404
        }
      });
    }
    const { is_pinned } = req.body;

    if (is_pinned === undefined) {
      return res.status(400).json({
        error: {
          message: 'is_pinned field is required',
          status: 400
        }
      });
    }

    const pinned = parseBoolean(is_pinned, 'is_pinned');
    if (!pinned.ok) return res.status(422).json(validationMessage(pinned.message));

    // Check if item exists
    const existing = getOne('SELECT * FROM frequent_items WHERE id = ?', [id]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Frequent item not found',
          status: 404
        }
      });
    }

    run(
      'UPDATE frequent_items SET is_pinned = ? WHERE id = ?',
      [pinned.value ? 1 : 0, id]
    );

    const updatedItem = getOne('SELECT * FROM frequent_items WHERE id = ?', [id]);

    res.json({
      message: pinned.value ? 'Item pinned successfully' : 'Item unpinned successfully',
      item: {
        ...updatedItem,
        is_pinned: Boolean(updatedItem.is_pinned)
      }
    });
  } catch (error) {
    next(error);
  }
});

// Delete a frequent item
router.delete('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Frequent item not found',
          status: 404
        }
      });
    }

    // Check if item exists
    const existing = getOne('SELECT * FROM frequent_items WHERE id = ?', [id]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Frequent item not found',
          status: 404
        }
      });
    }

    run('DELETE FROM frequent_items WHERE id = ?', [id]);

    res.json({
      message: 'Item deleted successfully',
      id
    });
  } catch (error) {
    next(error);
  }
});

// Clear all frequent items (except pinned)
router.delete('/', (req, res, next) => {
  try {
    // Count items to be deleted
    const countResult = getOne('SELECT COUNT(*) as count FROM frequent_items WHERE is_pinned = 0');
    const deletedCount = countResult?.count || 0;

    run('DELETE FROM frequent_items WHERE is_pinned = 0');

    res.json({
      message: 'Frequent items cleared successfully',
      deleted_count: deletedCount
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
