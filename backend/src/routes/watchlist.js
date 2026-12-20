const express = require('express');
const router = express.Router();
const { run, getAll, getOne } = require('../models/database');
const { withItemWikiUrls } = require('../services/itemWikiLinks');
const weirdgloop = require('../services/weirdgloop');
const {
  validationMessage,
  parsePositiveInteger,
  parseOptionalText,
  NOTES_MAX
} = require('../middleware/validate');

function badRequest(res, message) {
  return res.status(400).json({ error: { message, status: 400 } });
}

function parseItemId(raw) {
  if (raw === undefined || raw === null) {
    return { ok: false, message: 'api_item_id is required' };
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return { ok: false, message: 'api_item_id must be a positive whole number' };
  }
  const value = Number(str);
  if (value <= 0) {
    return { ok: false, message: 'api_item_id must be a positive whole number' };
  }
  return { ok: true, value };
}

function parseRouteId(raw) {
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) return null;
  const value = Number(str);
  if (!Number.isInteger(value) || value <= 0) return null;
  return value;
}

function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

// The instant a meta describes, from a feed timestamp (the ISO instant the
// /latest entry carries) or a ms epoch. An unparseable instant yields NaN so
// the caller falls back instead of showing a wrong age.
function instantMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '') {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

// Same price path as GET /api/prices: /latest first, then the catalogue price,
// then null/'unknown' when no source has a number (#257). Never fabricate 0.
// A row whose item is no longer in the catalogue mapping is reported as
// unknown (honest, no crash) rather than guessing.
//
// Each branch ages the figure it actually used: a latest price carries the
// feed's own instant (services/weirdgloop.js keeps it beside the price as the
// wiki attribution line for that trade), a catalogue price the catalogue's
// fetch time. Values never change - only the meta that describes them. A feed
// entry without a readable instant keeps the catalogue's meta, the only age
// the app then knows, rather than an invented one.
function buildPrice(item, latestEntry, fetchedAt, latestAt) {
  if (!item) {
    return { value: null, kind: 'unknown', ...priceMeta(fetchedAt) };
  }
  const dumpPrice = item.price || item.value || null;
  if (typeof latestEntry === 'number') {
    const instant = instantMs(latestAt);
    return {
      value: latestEntry,
      kind: 'latest',
      ...priceMeta(Number.isFinite(instant) ? instant : fetchedAt)
    };
  }
  if (dumpPrice === null) {
    return { value: null, kind: 'unknown', ...priceMeta(fetchedAt) };
  }
  return { value: dumpPrice, kind: 'dump', ...priceMeta(fetchedAt) };
}

// GET /api/watchlist
router.get('/', async (req, res, next) => {
  try {
    const rows = await withItemWikiUrls(getAll(`
      SELECT id, item_name, api_item_id, note, position, created_at
      FROM watchlist
      ORDER BY position ASC, id ASC
    `));

    const ids = rows.map((r) => String(r.api_item_id));
    const [mapping, latest] = await Promise.all([
      weirdgloop.getItemMapping(),
      weirdgloop.getLatestPrices(ids)
    ]);
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    // The feed's own instants beside the prices: a latest-priced row labels
    // its age with them, not with the catalogue's.
    const latestTimestamps = weirdgloop.getLatestTimestamps(ids);
    const byId = new Map(mapping.map((item) => [String(item.id), item]));

    const items = rows.map((row) => {
      const key = String(row.api_item_id);
      const item = byId.get(key);
      return {
        ...row,
        price: buildPrice(item, latest[key], fetchedAt, latestTimestamps[key])
      };
    });

    res.json({ count: items.length, items });
  } catch (error) {
    next(error);
  }
});

// POST /api/watchlist
router.post('/', async (req, res, next) => {
  try {
    const { api_item_id, note = null } = req.body || {};

    const parsedId = parseItemId(api_item_id);
    if (!parsedId.ok) return badRequest(res, parsedId.message);

    const noteParsed = parseOptionalText(note, 'note', NOTES_MAX);
    if (!noteParsed.ok) return res.status(422).json(validationMessage(noteParsed.message));

    const mapping = await weirdgloop.getItemMapping();
    const item = mapping.find((i) => i.id === parsedId.value);
    if (!item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const existing = getOne('SELECT id FROM watchlist WHERE api_item_id = ?', [String(item.id)]);
    if (existing) {
      return res.status(409).json({ error: { message: 'Item is already in watchlist', status: 409 } });
    }

    const maxRow = getOne('SELECT MAX(position) AS max_pos FROM watchlist');
    const position = (maxRow && Number.isFinite(maxRow.max_pos) ? maxRow.max_pos : 0) + 1;

    const result = run(
      'INSERT INTO watchlist (item_name, api_item_id, note, position) VALUES (?, ?, ?, ?)',
      [item.name, String(item.id), noteParsed.value, position]
    );

    const newItem = getOne(
      'SELECT id, item_name, api_item_id, note, position, created_at FROM watchlist WHERE id = ?',
      [Number(result.lastInsertRowid)]
    );

    res.status(201).json({ message: 'Item added to watchlist', item: newItem });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/watchlist/:id
router.patch('/:id', (req, res, next) => {
  try {
    const id = parseRouteId(req.params.id);
    if (id === null) {
      return res.status(404).json({ error: { message: 'Watchlist item not found', status: 404 } });
    }

    const existing = getOne(
      'SELECT id, item_name, api_item_id, note, position, created_at FROM watchlist WHERE id = ?',
      [id]
    );
    if (!existing) {
      return res.status(404).json({ error: { message: 'Watchlist item not found', status: 404 } });
    }

    const body = req.body || {};
    const hasNote = Object.prototype.hasOwnProperty.call(body, 'note');
    const hasPosition = Object.prototype.hasOwnProperty.call(body, 'position');
    if (!hasNote && !hasPosition) {
      return badRequest(res, 'No fields to update');
    }

    const updates = [];
    const params = [];

    if (hasNote) {
      const noteParsed = parseOptionalText(body.note, 'note', NOTES_MAX);
      if (!noteParsed.ok) return res.status(422).json(validationMessage(noteParsed.message));
      updates.push('note = ?');
      params.push(noteParsed.value);
    }

    if (hasPosition) {
      const pos = parsePositiveInteger(body.position, 'position');
      if (!pos.ok) return res.status(422).json(validationMessage(pos.message));
      updates.push('position = ?');
      params.push(pos.value);
    }

    params.push(id);
    run(`UPDATE watchlist SET ${updates.join(', ')} WHERE id = ?`, params);

    const updated = getOne(
      'SELECT id, item_name, api_item_id, note, position, created_at FROM watchlist WHERE id = ?',
      [id]
    );

    res.json({ message: 'Watchlist item updated', item: updated });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/watchlist/:id
router.delete('/:id', (req, res, next) => {
  try {
    const id = parseRouteId(req.params.id);
    if (id === null) {
      return res.status(404).json({ error: { message: 'Watchlist item not found', status: 404 } });
    }

    const existing = getOne('SELECT id FROM watchlist WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: { message: 'Watchlist item not found', status: 404 } });
    }

    run('DELETE FROM watchlist WHERE id = ?', [id]);
    res.json({ message: 'Item removed from watchlist', id });
  } catch (error) {
    next(error);
  }
});

module.exports = router;

