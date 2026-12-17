const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const { validationMessage, parseBoolean } = require('../middleware/validate');

// Get all frequent items (pinned first, then by recency)
router.get('/', (req, res, next) => {
  try {
    const items = getAll(`
      SELECT id, item_name, api_item_id, last_searched, is_pinned, search_count, created_at
      FROM frequent_items
      ORDER BY is_pinned DESC, last_searched DESC
    `);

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
    const { id } = req.params;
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
    const existing = getOne('SELECT * FROM frequent_items WHERE id = ?', [parseInt(id)]);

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
      [pinned.value ? 1 : 0, parseInt(id)]
    );

    const updatedItem = getOne('SELECT * FROM frequent_items WHERE id = ?', [parseInt(id)]);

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
    const { id } = req.params;

    // Check if item exists
    const existing = getOne('SELECT * FROM frequent_items WHERE id = ?', [parseInt(id)]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Frequent item not found',
          status: 404
        }
      });
    }

    run('DELETE FROM frequent_items WHERE id = ?', [parseInt(id)]);

    res.json({
      message: 'Item deleted successfully',
      id: parseInt(id)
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
