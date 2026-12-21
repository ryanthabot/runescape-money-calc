const express = require('express');
const path = require('path');
const router = express.Router();
const { getDbPath } = require('../models/database');

// GET /api/storage - the folder the app keeps the player's own data in: the
// directory models/database.js resolved its SQLite file to (RS_CALC_DATA_DIR,
// else %APPDATA%\runescape-calc\data). The Settings page shows it, so a
// player can find the folder and back it up (docs/design/direction.md,
// section 6.20).
//
// A plain read of a path the process resolved at start: nothing is written and
// no upstream is called, whatever the caches are doing. It answers nothing
// about the player's data, and nothing the README does not already say about
// the default location; the loopback binding and the local API guard keep it
// to this machine, as every route is.
router.get('/', (req, res, next) => {
  try {
    res.json({ data_dir: path.dirname(getDbPath()) });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
