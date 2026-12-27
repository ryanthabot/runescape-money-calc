const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const weirdgloop = require('../services/weirdgloop');
const {
  validationMessage,
  parsePositiveInteger,
  parseName
} = require('../middleware/validate');
const { parseIdParam } = require('../middleware/queryParams');

// Get all player nicknames. Local read only: no upstream call, so the list
// also works offline.
router.get('/', (req, res, next) => {
  try {
    const nicknames = getAll(`
      SELECT id, api_item_id, nickname, created_at
      FROM item_nicknames
      ORDER BY created_at DESC, id DESC
    `);

    res.json({
      count: nicknames.length,
      nicknames: nicknames
    });
  } catch (error) {
    next(error);
  }
});

// Save a nickname for a catalogue item. The item must exist in the item
// catalogue; the same item may not carry one nickname twice (case-
// insensitive), and re-saving an existing pair answers with the stored row.
router.post('/', async (req, res, next) => {
  try {
    const { api_item_id, nickname } = req.body;

    const id = parsePositiveInteger(api_item_id, 'api_item_id');
    if (!id.ok) return res.status(422).json(validationMessage(id.message));

    const name = parseName(nickname, 'nickname');
    if (!name.ok) return res.status(422).json(validationMessage(name.message));

    // Same catalogue membership check as before, answered by the service's
    // shared id -> item index instead of a scan of the whole mapping. The
    // index is built from entries with a non-null id only, exactly the
    // entries the old predicate could match.
    await weirdgloop.getItemMapping();
    const item = weirdgloop.getItemIndexCached().byId.get(id.value);
    if (!item) {
      return res.status(404).json({
        error: {
          message: 'Item not found',
          status: 404
        }
      });
    }

    const existing = getOne(
      'SELECT id, api_item_id, nickname, created_at FROM item_nicknames WHERE api_item_id = ? AND lower(nickname) = lower(?)',
      [String(id.value), name.value]
    );
    if (existing) {
      return res.json({
        message: 'Nickname already saved',
        nickname: existing
      });
    }

    const result = run(
      'INSERT INTO item_nicknames (api_item_id, nickname) VALUES (?, ?)',
      [String(id.value), name.value]
    );

    const row = getOne('SELECT id, api_item_id, nickname, created_at FROM item_nicknames WHERE id = ?', [
      Number(result.lastInsertRowid)
    ]);

    res.status(201).json({
      message: 'Nickname saved',
      nickname: row
    });
  } catch (error) {
    next(error);
  }
});

// Delete a player nickname
router.delete('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Nickname not found',
          status: 404
        }
      });
    }

    const existing = getOne('SELECT id FROM item_nicknames WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Nickname not found',
          status: 404
        }
      });
    }

    run('DELETE FROM item_nicknames WHERE id = ?', [id]);

    res.json({
      message: 'Nickname deleted',
      id
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
