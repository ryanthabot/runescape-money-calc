const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const { withItemWikiUrls } = require('../services/itemWikiLinks');
const {
  validationMessage,
  parsePositiveInteger,
  parseApiItemId,
  parseName,
  parseOptionalText,
  NAME_MAX
} = require('../middleware/validate');
const { parseIdParam } = require('../middleware/queryParams');

// Get all saved items
router.get('/', async (req, res, next) => {
  try {
    const items = await withItemWikiUrls(getAll(`
      SELECT id, item_name, api_item_id, quantity, group_name, created_at, updated_at
      FROM saved_items
      ORDER BY group_name NULLS LAST, created_at DESC
    `));

    res.json({
      count: items.length,
      items: items
    });
  } catch (error) {
    next(error);
  }
});

// Get saved items by group
router.get('/groups', (req, res, next) => {
  try {
    const groups = getAll(`
      SELECT DISTINCT group_name
      FROM saved_items
      WHERE group_name IS NOT NULL
      ORDER BY group_name
    `);

    res.json({
      groups: groups.map((g) => g.group_name)
    });
  } catch (error) {
    next(error);
  }
});

// Save a new item (duplicates are allowed)
router.post('/', (req, res, next) => {
  try {
    const { item_name, api_item_id, quantity = 1, group_name = null } = req.body;

    if (api_item_id === undefined || api_item_id === null) {
      return res.status(400).json({
        error: {
          message: 'item_name and api_item_id are required',
          status: 400
        }
      });
    }

    const name = parseName(item_name, 'item_name');
    if (!name.ok) return res.status(422).json(validationMessage(name.message));

    const apiItemId = parseApiItemId(api_item_id, 'api_item_id');
    if (!apiItemId.ok) return res.status(422).json(validationMessage(apiItemId.message));

    const qty = parsePositiveInteger(quantity, 'quantity');
    if (!qty.ok) return res.status(422).json(validationMessage(qty.message));

    const group = parseOptionalText(group_name, 'group_name', NAME_MAX);
    if (!group.ok) return res.status(422).json(validationMessage(group.message));

    const result = run(
      'INSERT INTO saved_items (item_name, api_item_id, quantity, group_name) VALUES (?, ?, ?, ?)',
      [name.value, apiItemId.value.toString(), qty.value, group.value]
    );

    const newItem = getOne('SELECT * FROM saved_items WHERE id = ?', [Number(result.lastInsertRowid)]);

    res.status(201).json({
      message: 'Item saved successfully',
      item: newItem
    });
  } catch (error) {
    next(error);
  }
});

// Update a saved item
router.put('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Saved item not found',
          status: 404
        }
      });
    }
    const { quantity, group_name } = req.body;

    // Check if item exists
    const existing = getOne('SELECT * FROM saved_items WHERE id = ?', [id]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Saved item not found',
          status: 404
        }
      });
    }

    // Build update query dynamically
    const updates = [];
    const params = [];

    if (quantity !== undefined) {
      const qty = parsePositiveInteger(quantity, 'quantity');
      if (!qty.ok) return res.status(422).json(validationMessage(qty.message));
      updates.push('quantity = ?');
      params.push(qty.value);
    }

    if (group_name !== undefined) {
      const group = parseOptionalText(group_name, 'group_name', NAME_MAX);
      if (!group.ok) return res.status(422).json(validationMessage(group.message));
      updates.push('group_name = ?');
      params.push(group.value);
    }

    if (updates.length === 0) {
      return res.status(400).json({
        error: {
          message: 'No fields to update',
          status: 400
        }
      });
    }

    updates.push('updated_at = CURRENT_TIMESTAMP');
    params.push(id);

    run(`UPDATE saved_items SET ${updates.join(', ')} WHERE id = ?`, params);

    const updatedItem = getOne('SELECT * FROM saved_items WHERE id = ?', [id]);

    res.json({
      message: 'Item updated successfully',
      item: updatedItem
    });
  } catch (error) {
    next(error);
  }
});

// Delete a saved item
router.delete('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Saved item not found',
          status: 404
        }
      });
    }

    // Check if item exists
    const existing = getOne('SELECT * FROM saved_items WHERE id = ?', [id]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Saved item not found',
          status: 404
        }
      });
    }

    run('DELETE FROM saved_items WHERE id = ?', [id]);

    res.json({
      message: 'Item deleted successfully',
      id
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
