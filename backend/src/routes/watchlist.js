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
const { parseIdParam } = require('../middleware/queryParams');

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

function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

// The honest no-instant shape - the unknown price's own meta, the same answer
// GET /api/prices serves an unknown: null/null, never the catalogue's instant,
// which describes the guide prices, never the figure it would be stamped on.
const NO_INSTANT_META = { fetched_at: null, age_seconds: null };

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
// The first rung needs no catalogue: a row's id maps to its /latest entry
// directly, so a live quote is served even when the catalogue read failed and
// the degraded answer holds no mapping (#1168). Unknown — never a guessed
// number — only when no source has one: no /latest quote and no catalogue
// entry (a warm read whose item vanished, or the degraded mapping).
//
// Each branch ages the figure it actually used: a latest price carries the
// feed's own instant (services/weirdgloop.js keeps it beside the price as the
// wiki attribution line for that trade), a catalogue price the catalogue's
// fetch time. Values never change - only the meta that describes them. A feed
// entry without a readable instant gives the price no instant at all - the
// catalogue's describes the guide prices, never this figure (#1192's
// calculators rule) - so its meta is the honest unknowns with the kind kept.
function buildPrice(item, latestEntry, fetchedAt, latestAt) {
  if (typeof latestEntry === 'number') {
    const instant = instantMs(latestAt);
    return Number.isFinite(instant)
      ? { value: latestEntry, kind: 'latest', ...priceMeta(instant) }
      : { value: latestEntry, ...NO_INSTANT_META, kind: 'latest' };
  }
  const meta = priceMeta(fetchedAt);
  if (!item) {
    return { value: null, kind: 'unknown', ...meta };
  }
  const dumpPrice = item.price || item.value || null;
  if (dumpPrice === null) {
    return { value: null, kind: 'unknown', ...meta };
  }
  return { value: dumpPrice, kind: 'dump', ...meta };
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
    // Offline-first: the rows are stored, so the list must open even when the
    // catalogue cannot be read (#1135). A failed catalogue read degrades to
    // an empty mapping — rows without a /latest quote answer unknown (never
    // 0), and one with a quote is still priced from it (#1168) — instead of
    // raising the read's 502 over the stored list. With a warm catalogue
    // nothing changes: getItemMapping already serves stale on a failed
    // refresh and only rejects cold. getLatestPrices never rejects (its own
    // failures mean "use catalogue prices").
    const [mapping, latest] = await Promise.all([
      weirdgloop.getItemMapping().catch(() => []),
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

    await weirdgloop.getItemMapping();
    const item = weirdgloop.getItemIndexCached().byId.get(parsedId.value);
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
    const id = parseIdParam(req.params.id);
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
    const id = parseIdParam(req.params.id);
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

