const express = require('express');
const router = express.Router();
const { getDatabase, run, getAll, getOne } = require('../models/database');
const { withItemWikiUrls } = require('../services/itemWikiLinks');
const {
  validationMessage,
  parsePositiveInteger,
  parseApiItemId,
  parseName,
  parseOptionalText,
  parseItemOrders,
  NOTES_MAX
} = require('../middleware/validate');
const { parseIdParam } = require('../middleware/queryParams');

// Get all collections
router.get('/', (req, res, next) => {
  try {
    const collections = getAll(`
      SELECT id, collection_name, notes, created_at, updated_at
      FROM collections
      ORDER BY created_at DESC
    `);

    // Each collection's items in one read, slim: the item id and the
    // quantity, in the collection's own order. The page prices them once
    // through GET /api/prices to total every collection (and the count comes
    // from the same rows, instead of one COUNT per collection).
    const itemRows = getAll(`
      SELECT collection_id, api_item_id, quantity
      FROM collection_items
      ORDER BY collection_id ASC, sort_order ASC, created_at ASC
    `);
    const itemsByCollection = new Map();
    for (const row of itemRows) {
      if (!itemsByCollection.has(row.collection_id)) itemsByCollection.set(row.collection_id, []);
      itemsByCollection.get(row.collection_id).push({
        api_item_id: row.api_item_id,
        quantity: row.quantity
      });
    }

    const collectionsWithCount = collections.map((collection) => {
      const items = itemsByCollection.get(collection.id) || [];
      return {
        ...collection,
        item_count: items.length,
        items
      };
    });

    res.json({
      count: collections.length,
      collections: collectionsWithCount
    });
  } catch (error) {
    next(error);
  }
});

// Get a single collection with its items
router.get('/:id', async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }

    const collection = getOne(
      'SELECT id, collection_name, notes, created_at, updated_at FROM collections WHERE id = ?',
      [id]
    );

    if (!collection) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }

    const items = await withItemWikiUrls(
      getAll(
        `SELECT id, collection_id, item_name, api_item_id, quantity, sort_order, created_at, updated_at
         FROM collection_items
         WHERE collection_id = ?
         ORDER BY sort_order ASC, created_at ASC`,
        [id]
      )
    );

    res.json({
      ...collection,
      items: items
    });
  } catch (error) {
    next(error);
  }
});

// Create a new collection
router.post('/', (req, res, next) => {
  try {
    const { collection_name, notes = null } = req.body;

    const name = parseName(collection_name, 'collection_name');
    if (!name.ok) return res.status(422).json(validationMessage(name.message));

    const noteText = parseOptionalText(notes, 'notes', NOTES_MAX);
    if (!noteText.ok) return res.status(422).json(validationMessage(noteText.message));

    const result = run(
      'INSERT INTO collections (collection_name, notes) VALUES (?, ?)',
      [name.value, noteText.value]
    );

    const newCollection = getOne('SELECT * FROM collections WHERE id = ?', [Number(result.lastInsertRowid)]);

    res.status(201).json({
      message: 'Collection created successfully',
      collection: {
        ...newCollection,
        items: []
      }
    });
  } catch (error) {
    next(error);
  }
});

// Update a collection
router.put('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }
    const { collection_name, notes } = req.body;

    // Check if collection exists
    const existing = getOne('SELECT * FROM collections WHERE id = ?', [id]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }

    // Build update query dynamically (validate everything before writing)
    const updates = [];
    const params = [];

    if (collection_name !== undefined) {
      const name = parseName(collection_name, 'collection_name');
      if (!name.ok) return res.status(422).json(validationMessage(name.message));
      updates.push('collection_name = ?');
      params.push(name.value);
    }

    if (notes !== undefined) {
      const noteText = parseOptionalText(notes, 'notes', NOTES_MAX);
      if (!noteText.ok) return res.status(422).json(validationMessage(noteText.message));
      updates.push('notes = ?');
      params.push(noteText.value);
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

    run(`UPDATE collections SET ${updates.join(', ')} WHERE id = ?`, params);

    const updatedCollection = getOne('SELECT * FROM collections WHERE id = ?', [id]);

    res.json({
      message: 'Collection updated successfully',
      collection: updatedCollection
    });
  } catch (error) {
    next(error);
  }
});

// Delete a collection
router.delete('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }

    // Check if collection exists
    const existing = getOne('SELECT * FROM collections WHERE id = ?', [id]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }

    // Delete collection items first (CASCADE is enabled, but this keeps the
    // route independent of pragma state)
    run('DELETE FROM collection_items WHERE collection_id = ?', [id]);
    run('DELETE FROM collections WHERE id = ?', [id]);

    res.json({
      message: 'Collection deleted successfully',
      id
    });
  } catch (error) {
    next(error);
  }
});

// Add item to collection
router.post('/:id/items', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }
    const { item_name, api_item_id, quantity = 1 } = req.body;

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

    // Check if collection exists
    const collection = getOne('SELECT * FROM collections WHERE id = ?', [id]);

    if (!collection) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }

    // Get max sort_order for the collection
    const maxOrderResult = getOne(
      'SELECT MAX(sort_order) as max_order FROM collection_items WHERE collection_id = ?',
      [id]
    );

    const sortOrder = (maxOrderResult?.max_order || 0) + 1;

    const result = run(
      'INSERT INTO collection_items (collection_id, item_name, api_item_id, quantity, sort_order) VALUES (?, ?, ?, ?, ?)',
      [id, name.value, apiItemId.value.toString(), qty.value, sortOrder]
    );

    const newItem = getOne('SELECT * FROM collection_items WHERE id = ?', [Number(result.lastInsertRowid)]);

    // Update collection's updated_at
    run('UPDATE collections SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);

    res.status(201).json({
      message: 'Item added to collection successfully',
      item: newItem
    });
  } catch (error) {
    next(error);
  }
});

// Update item in collection
router.put('/:id/items/:itemId', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    const itemId = parseIdParam(req.params.itemId);
    if (id === null || itemId === null) {
      return res.status(404).json({
        error: {
          message: 'Item not found in collection',
          status: 404
        }
      });
    }
    const { quantity, sort_order } = req.body;

    // Check if item exists in the collection
    const existing = getOne(
      'SELECT * FROM collection_items WHERE id = ? AND collection_id = ?',
      [itemId, id]
    );

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Item not found in collection',
          status: 404
        }
      });
    }

    // Build update query dynamically (validate everything before writing)
    const updates = [];
    const params = [];

    if (quantity !== undefined) {
      const qty = parsePositiveInteger(quantity, 'quantity');
      if (!qty.ok) return res.status(422).json(validationMessage(qty.message));
      updates.push('quantity = ?');
      params.push(qty.value);
    }

    if (sort_order !== undefined) {
      const order = parsePositiveInteger(sort_order, 'sort_order');
      if (!order.ok) return res.status(422).json(validationMessage(order.message));
      updates.push('sort_order = ?');
      params.push(order.value);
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
    params.push(itemId);

    run(`UPDATE collection_items SET ${updates.join(', ')} WHERE id = ?`, params);

    const updatedItem = getOne('SELECT * FROM collection_items WHERE id = ?', [itemId]);

    // Update collection's updated_at
    run('UPDATE collections SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);

    res.json({
      message: 'Item updated successfully',
      item: updatedItem
    });
  } catch (error) {
    next(error);
  }
});

// Remove item from collection
router.delete('/:id/items/:itemId', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    const itemId = parseIdParam(req.params.itemId);
    if (id === null || itemId === null) {
      return res.status(404).json({
        error: {
          message: 'Item not found in collection',
          status: 404
        }
      });
    }

    // Check if item exists in the collection
    const existing = getOne(
      'SELECT * FROM collection_items WHERE id = ? AND collection_id = ?',
      [itemId, id]
    );

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Item not found in collection',
          status: 404
        }
      });
    }

    run('DELETE FROM collection_items WHERE id = ?', [itemId]);

    // Update collection's updated_at
    run('UPDATE collections SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);

    res.json({
      message: 'Item removed from collection successfully',
      id: itemId
    });
  } catch (error) {
    next(error);
  }
});

// Reorder items in collection. The entire item_orders array is validated
// BEFORE any UPDATE runs, and the updates themselves run in a transaction,
// so a malformed payload can never produce a 500 or a partial reorder.
router.put('/:id/reorder', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }
    const { item_orders } = req.body;

    if (!item_orders || !Array.isArray(item_orders)) {
      return res.status(400).json({
        error: {
          message: 'item_orders array is required',
          status: 400
        }
      });
    }

    const parsed = parseItemOrders(item_orders);
    if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));

    // Check if collection exists
    const collection = getOne('SELECT * FROM collections WHERE id = ?', [id]);

    if (!collection) {
      return res.status(404).json({
        error: {
          message: 'Collection not found',
          status: 404
        }
      });
    }

    const applyReorder = getDatabase().transaction((entries) => {
      for (const entry of entries) {
        run(
          'UPDATE collection_items SET sort_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND collection_id = ?',
          [entry.sort_order, entry.item_id, id]
        );
      }
      run('UPDATE collections SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);
    });
    applyReorder(parsed.value);

    res.json({
      message: 'Items reordered successfully'
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
