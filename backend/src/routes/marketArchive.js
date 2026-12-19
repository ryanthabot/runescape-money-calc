const express = require('express');
const router = express.Router();
const { getDatabase } = require('../models/database');
const weirdgloop = require('../services/weirdgloop');
const { validationMessage } = require('../middleware/validate');

// Read side of the app's live-price archive (services/marketArchive.js):
// one item's stored hourly series, ascending, each point carrying its kind
// and age. A read never starts a harvest, a sync, a refresh or any upstream
// work: the catalogue is read only from its cache, and the archive is local.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const BOUND_MAX = 64;
const BOUND_HINT = 'must be a date (YYYY-MM-DD) or an ISO-8601 timestamp';

// from/to are optional. A date-only bound covers that whole UTC day: from
// starts at 00:00, to ends at 23:59:59.999. Anything unparseable is refused.
function parseBound(raw, fieldName, { endOfDay = false } = {}) {
  if (raw === undefined || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'string') {
    return { ok: false, message: `${fieldName} must be a single value` };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: `${fieldName} must not be empty` };
  }
  if (trimmed.length > BOUND_MAX) {
    return { ok: false, message: `${fieldName} must be at most ${BOUND_MAX} characters` };
  }
  if (DATE_ONLY.test(trimmed)) {
    const day = new Date(`${trimmed}T00:00:00.000Z`);
    // Date.parse would roll 2026-02-30 into March; a round trip catches that.
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== trimmed) {
      return { ok: false, message: `${fieldName} ${BOUND_HINT}` };
    }
    const ms = endOfDay ? day.getTime() + 24 * 60 * 60 * 1000 - 1 : day.getTime();
    return { ok: true, value: new Date(ms).toISOString() };
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, message: `${fieldName} ${BOUND_HINT}` };
  }
  return { ok: true, value: parsed.toISOString() };
}

// GET /api/market/archive/:itemId?from=&to=
// Stored hourly points for one item, ascending by hour. A gap is visible from
// the hours themselves (change-only storage writes nothing when a price holds).
router.get('/:itemId', (req, res, next) => {
  try {
    const rawId = req.params.itemId;
    const itemId = Number(rawId);
    if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(itemId) || itemId <= 0) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const from = parseBound(req.query.from, 'from');
    if (!from.ok) return res.status(422).json(validationMessage(from.message));
    const to = parseBound(req.query.to, 'to', { endOfDay: true });
    if (!to.ok) return res.status(422).json(validationMessage(to.message));
    if (from.value !== null && to.value !== null && from.value > to.value) {
      return res.status(422).json(validationMessage('from must not be after to'));
    }

    // Warm-or-nothing: never fetches the catalogue. With it warm an unknown id
    // is a 404; cold, the archive itself decides (rows -> serve, no rows -> 404).
    const mapping = weirdgloop.getItemMappingCached();
    const item = mapping ? mapping.find((entry) => entry.id === itemId) : null;
    if (mapping && !item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const where = ['item_id = ?'];
    const params = [itemId];
    if (from.value !== null) {
      where.push('hour >= ?');
      params.push(from.value);
    }
    if (to.value !== null) {
      where.push('hour <= ?');
      params.push(to.value);
    }
    const rows = getDatabase()
      .prepare(
        `SELECT hour, price, volume FROM live_price_archive
         WHERE ${where.join(' AND ')}
         ORDER BY hour ASC`
      )
      .all(params);

    if (!item && rows.length === 0) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const now = Date.now();
    const points = rows.map((row) => ({
      hour: row.hour,
      price: row.price,
      volume: row.volume,
      kind: 'live-computed archive',
      age_seconds: Math.max(0, Math.round((now - Date.parse(row.hour)) / 1000))
    }));

    res.json({
      itemId,
      name: item ? item.name : null,
      kind: 'live-computed archive',
      from: from.value,
      to: to.value,
      count: points.length,
      points
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
