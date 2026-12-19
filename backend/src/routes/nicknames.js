const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const weirdgloop = require('../services/weirdgloop');
const {
  validationMessage,
  parsePositiveInteger,
  parseName
} = require('../middleware/validate');

const NICKNAME_COLUMNS = 'id, api_item_id, nickname, created_at';

// Get the player's nicknames, newest first
router.get('/', (req, res, next) => {
  try {
    const items = getAll(`
      SELECT ${NICKNAME_COLUMNS}
      FROM item_nicknames
      ORDER BY created_at DESC, id DESC
    `);

    res.json({
      count: items.length,
      items: items
    });
  } catch (error) {
    next(error);
  }
});

// Add a nickname for an item that exists in the catalogue
router.post('/', async (req, res, next) => {
  try {
    const { api_item_id, nickname } = req.body || {};

    const itemId = parsePositiveInteger(api_item_id, 'api_item_id');
    if (!itemId.ok) return res.status(422).json(validationMessage(itemId.message));

    const name = parseName(nickname, 'nickname');
    if (!name.ok) return res.status(422).json(validationMessage(name.message));

    const mapping = await weirdgloop.getItemMapping();
    const item = mapping.find((entry) => entry && Number(entry.id) === itemId.value);
    if (!item) {
      return res.status(404).json({
        error: {
          message: `Item ${itemId.value} not found in the item catalogue`,
          status: 404
        }
      });
    }

    const existing = getOne(
      'SELECT id, api_item_id, nickname FROM item_nicknames WHERE nickname = ? COLLATE NOCASE',
      [name.value]
    );
    if (existing) {
      return res.status(422).json(
        validationMessage(`nickname "${name.value}" is already used for item ${existing.api_item_id}`)
      );
    }

    let result;
    try {
      result = run(
        'INSERT INTO item_nicknames (api_item_id, nickname) VALUES (?, ?)',
        [String(itemId.value), name.value]
      );
    } catch (error) {
      if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
        return res.status(422).json(
          validationMessage(`nickname "${name.value}" is already used for another item`)
        );
      }
      throw error;
    }

    const created = getOne(`SELECT ${NICKNAME_COLUMNS} FROM item_nicknames WHERE id = ?`, [
      Number(result.lastInsertRowid)
    ]);

    res.status(201).json({
      message: 'Nickname saved successfully',
      item: created
    });
  } catch (error) {
    next(error);
  }
});

// Delete one of the player's nicknames
router.delete('/:nicknameId', (req, res, next) => {
  try {
    const id = parsePositiveInteger(req.params.nicknameId, 'nicknameId');
    if (!id.ok) return res.status(422).json(validationMessage(id.message));

    const existing = getOne('SELECT id FROM item_nicknames WHERE id = ?', [id.value]);
    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Nickname not found',
          status: 404
        }
      });
    }

    run('DELETE FROM item_nicknames WHERE id = ?', [id.value]);

    res.json({
      message: 'Nickname deleted successfully',
      id: id.value
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
