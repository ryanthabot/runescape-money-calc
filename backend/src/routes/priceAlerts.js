const express = require('express');
const router = express.Router();
const { run, getAll, getOne, getDatabase } = require('../models/database');
const { validationMessage, parsePositiveNumber, parseApiItemId } = require('../middleware/validate');
const { badRequest, parseIdParam, parseDayParam } = require('../middleware/queryParams');
const weirdgloop = require('../services/weirdgloop');
const { pageUrl } = require('../services/wiki');
const { KINDS, runAlerts } = require('../services/priceAlerts');

// Price alerts (Goal 6, issue #81 re-entered by #1291): the player's own
// alert rules on stored items. Evaluation is the poller's job
// (services/priceAlerts.js, after each hourly snapshot); these routes arm,
// list, disarm and re-arm the rules themselves. Writes go through the local
// API guard like every other write.

// The kinds that watch the price need a threshold: gp for above/below (the
// Grand Exchange's highest price is a signed 32-bit int), a percent for the
// move kinds. on_date needs only its day.
const KINDS_WITH_THRESHOLD = ['above', 'below', 'percent_move', 'stops_falling'];
const MAX_GP_THRESHOLD = 2147483647;
const MAX_PERCENT_THRESHOLD = 1000000;
const STATES = ['active', 'triggered'];

// The alert row as the API serves it: the stored columns plus the item's
// catalogue name. Reads use the cached catalogue only (never a fetch), so a
// list answered before the first successful fetch names items null — the
// stored rows themselves never change.
function catalogueIndex() {
  return weirdgloop.getItemIndexCached();
}

function decorate(row, index) {
  const item = index && index.byId.get(Number(row.item_id));
  return {
    ...row,
    item_name: (item && item.name) || null,
    // The item's wiki page, by the one rule every route uses: the official
    // mapping carries no page-title field, so the catalogue's current item
    // name is the title and pageUrl() does the canonical encoding. Null
    // before the catalogue has warmed, like the name.
    wiki_url: item && item.name ? pageUrl(item.name) : null
  };
}

function getAlert(id) {
  return getOne('SELECT * FROM price_alerts WHERE id = ?', [id]);
}

// The item's current guide price (the catalogue value the snapshot stores),
// or null when nothing prices the item — the alert is still armed, it just
// has no reference point yet.
function guidePriceOf(index, itemId) {
  const item = index && index.byId.get(Number(itemId));
  return item && Number.isFinite(item.price) && item.price > 0 ? item.price : null;
}

// List alerts, newest first, optionally narrowed to one state.
router.get('/', (req, res, next) => {
  try {
    const state = req.query.state;
    let where = '';
    let params = [];
    if (state !== undefined) {
      if (!STATES.includes(state)) {
        return badRequest(res, 'state must be one of active|triggered');
      }
      where = ' WHERE state = ?';
      params = [state];
    }
    const index = catalogueIndex();
    const rows = getAll(
      `SELECT * FROM price_alerts${where} ORDER BY created_at DESC, id DESC`,
      params
    );
    res.json({ count: rows.length, alerts: rows.map((row) => decorate(row, index)) });
  } catch (error) {
    next(error);
  }
});

// Arm a new alert. The item must be a catalogue item (same 404 as the
// watchlist); base_price records the item's guide price at the moment of
// arming, which percent_move and stops_falling measure from.
router.post('/', async (req, res, next) => {
  try {
    const body = req.body || {};

    const itemId = parseApiItemId(body.item_id, 'item_id');
    if (!itemId.ok) return res.status(422).json(validationMessage(itemId.message));

    if (!KINDS.includes(body.kind)) {
      return res
        .status(422)
        .json(validationMessage(`kind must be one of ${KINDS.join('|')}`));
    }

    let threshold = null;
    if (KINDS_WITH_THRESHOLD.includes(body.kind)) {
      if (body.threshold === undefined || body.threshold === null) {
        return res
          .status(422)
          .json(validationMessage(`threshold is required for ${KINDS_WITH_THRESHOLD.join('|')} alerts`));
      }
      const max = body.kind === 'above' || body.kind === 'below' ? MAX_GP_THRESHOLD : MAX_PERCENT_THRESHOLD;
      const parsed = parsePositiveNumber(body.threshold, 'threshold', max);
      if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));
      threshold = parsed.value;
    }

    let direction = null;
    if (body.kind === 'percent_move') {
      if (body.direction !== 'up' && body.direction !== 'down') {
        return res.status(422).json(validationMessage('direction must be one of up|down'));
      }
      direction = body.direction;
    }

    let targetDate = null;
    if (body.kind === 'on_date') {
      const parsed = parseDayParam(body.target_date, 'target_date');
      if (!parsed.ok) return res.status(422).json(validationMessage(parsed.message));
      if (parsed.value === undefined) {
        return res
          .status(422)
          .json(validationMessage('target_date is required for on_date alerts (YYYY-MM-DD)'));
      }
      targetDate = parsed.value;
    }

    await weirdgloop.getItemMapping();
    const index = catalogueIndex();
    const item = index && index.byId.get(itemId.value);
    if (!item) {
      return res.status(404).json({
        error: {
          message: 'Item not found',
          status: 404
        }
      });
    }

    const info = run(
      'INSERT INTO price_alerts (item_id, kind, threshold, direction, target_date, base_price) VALUES (?, ?, ?, ?, ?, ?)',
      [itemId.value, body.kind, threshold, direction, targetDate, guidePriceOf(index, itemId.value)]
    );
    const row = getAlert(Number(info.lastInsertRowid));
    res.status(201).json({ message: 'Price alert created', alert: decorate(row, index) });
  } catch (error) {
    next(error);
  }
});

// Disarm (delete) an alert. A missing or malformed id is 404.
router.delete('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null || !getAlert(id)) {
      return res.status(404).json({
        error: {
          message: 'Price alert not found',
          status: 404
        }
      });
    }
    run('DELETE FROM price_alerts WHERE id = ?', [id]);
    res.json({ message: 'Price alert deleted', id });
  } catch (error) {
    next(error);
  }
});

// Re-arm: back to active with today's guide price as the new base_price and
// the trigger fields cleared, so the same rule can fire again from here.
router.post('/:id/rearm', async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null || !getAlert(id)) {
      return res.status(404).json({
        error: {
          message: 'Price alert not found',
          status: 404
        }
      });
    }

    await weirdgloop.getItemMapping();
    const index = catalogueIndex();
    const existing = getAlert(id);
    run(
      "UPDATE price_alerts SET state = 'active', base_price = ?, triggered_at = NULL, trigger_price = NULL WHERE id = ?",
      [guidePriceOf(index, existing.item_id), id]
    );

    const row = getAlert(id);
    res.json({ message: 'Price alert re-armed', alert: decorate(row, index) });
  } catch (error) {
    next(error);
  }
});

// Run the evaluation the hourly poller runs after each snapshot, now — the
// on-demand form of the same work, as the harvest routes are for theirs
// (POST /api/methods/harvest and friends). The same once-only guard applies:
// an alert that has already fired is never re-marked by a second caller.
// It answers how many alerts fired; the rows' new states are read back
// through GET. No GET route reaches here (reads stay read-only).
router.post('/evaluate', async (req, res, next) => {
  try {
    const fired = await runAlerts(getDatabase());
    res.json({ message: `Price alerts evaluated: ${fired} fired`, fired });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
