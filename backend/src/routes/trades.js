const express = require('express');
const router = express.Router();
const { run, getAll, getOne, getDatabase } = require('../models/database');
const weirdgloop = require('../services/weirdgloop');
const {
  SOURCE_OFFER_READER,
  offerDedupeKey,
  isIso8601Timestamp,
  ensureTradeIngestColumns
} = require('../services/tradeIngest');
const {
  validationMessage,
  parsePositiveInteger,
  parseApiItemId,
  parseName,
  parseOptionalText,
  NOTES_MAX
} = require('../middleware/validate');

const VALID_DIRECTIONS = ['buy', 'sell'];
// Same list conventions as methods.js and guides.js: one bounded page by
// default, capped on request.
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_OFFSET = 1000000;
const ITEM_ID_MAX = 64;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseDirection(value, fieldName) {
  if (typeof value !== 'string') {
    return { ok: false, message: `${fieldName} must be "buy" or "sell"` };
  }
  const trimmed = value.trim().toLowerCase();
  if (!VALID_DIRECTIONS.includes(trimmed)) {
    return { ok: false, message: `${fieldName} must be "buy" or "sell"` };
  }
  return { ok: true, value: trimmed };
}

function parseTradedAt(value, fieldName) {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return { ok: false, message: `${fieldName} must be a string` };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: `${fieldName} must not be empty` };
  }
  if (trimmed.length > 64) {
    return { ok: false, message: `${fieldName} must be at most 64 characters` };
  }
  // Strict ISO-8601 (services/tradeIngest.js pins the grammar): Date.parse
  // alone accepted 'December 19, 2026' and ambiguous '01/02/2026', spellings
  // SQLite's date() cannot read, so a row stored verbatim fell silently out
  // of every from/to range below and the error message lied.
  if (!isIso8601Timestamp(trimmed)) {
    return { ok: false, message: `${fieldName} must be an ISO-8601 date or date-time` };
  }
  return { ok: true, value: trimmed };
}

// Whole-number query param. Returns {ok, value}; value is the fallback when
// the param is absent, and repeated (?limit=1&limit=2) params are rejected.
function parseIntegerQuery(raw, fieldName, { min, max, fallback }) {
  if (raw === undefined || raw === '') return { ok: true, value: fallback };
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) {
    return { ok: false, message: `${fieldName} must be a whole number` };
  }
  const value = Number(raw.trim());
  if (value < min || value > max) {
    return { ok: false, message: `${fieldName} must be between ${min} and ${max}` };
  }
  return { ok: true, value };
}

// api_item_id is stored as TEXT, so the filter is an exact string match.
function parseItemIdFilter(value) {
  if (value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string') {
    return { ok: false, message: 'api_item_id must be a single value' };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: 'api_item_id must not be empty' };
  }
  if (trimmed.length > ITEM_ID_MAX) {
    return { ok: false, message: `api_item_id must be at most ${ITEM_ID_MAX} characters` };
  }
  return { ok: true, value: trimmed };
}

// Read-time surfacing of rows stored under the old, looser traded_at grammar
// (#401). #387 stopped new writes, but rows written verbatim before it can
// still hold Date.parse spellings SQLite cannot read ('December 19, 2026',
// ambiguous '01/02/2026', rolled-over '2026-02-30'). They are never rewritten:
// every read classifies them with the same strict grammar the write paths
// enforce and reports them instead.
function splitTradedAt(rows) {
  const iso = [];
  const nonIso = [];
  for (const row of rows) {
    if (isIso8601Timestamp(row.traded_at)) {
      iso.push(row);
    } else {
      nonIso.push(row);
    }
  }
  // A leading letter sorts above every digit, so text order scrambles these to
  // the top; id order (newest first, like the default list) is honest.
  nonIso.sort((a, b) => b.id - a.id);
  return { iso, nonIso };
}

// The same inclusive range the filtered SQL used: a date-only end covers that
// whole day, so only its date part is compared.
function withinTradedAtRange(tradedAt, from, to) {
  if (from !== null && tradedAt < from) return false;
  if (to !== null) {
    if (DATE_ONLY.test(to)) {
      if (tradedAt.slice(0, 10) > to) return false;
    } else if (tradedAt > to) {
      return false;
    }
  }
  return true;
}

// The filtered trade set in display order: strict ISO rows newest first, then
// (when no date filter is set) the non-ISO rows by id. A from/to filter cannot
// place a non-ISO row, so it drops it; the caller reports how many.
function readTrades({ itemId, from, to }) {
  const where = [];
  const params = [];
  if (itemId !== null) {
    where.push('api_item_id = ?');
    params.push(itemId);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = getAll(
    `SELECT id, api_item_id, item_name, direction, quantity, price_each, traded_at, note, created_at, updated_at
     FROM trades
     ${whereSql}
     ORDER BY traded_at DESC, id DESC`,
    params
  );

  const { iso, nonIso } = splitTradedAt(rows);
  const hasDateFilter = from !== null || to !== null;
  const visible = hasDateFilter
    ? iso.filter((row) => withinTradedAtRange(row.traded_at, from, to))
    : [...iso, ...nonIso];
  return { visible, nonIsoCount: nonIso.length, excludedNonIso: hasDateFilter ? nonIso.length : 0 };
}

// RFC 4180 field escaper: quote when the value contains a comma, double quote,
// CR or LF; double any embedded double quotes.
//
// Formula-injection guard: a cell whose text begins with =, +, -, @, a tab
// (0x09) or a carriage return (0x0D) is evaluated as a formula when the
// export opens in Excel or LibreOffice, and those characters reach this
// writer from player-entered notes and from wiki-sourced item names
// (upstream-controlled catalogue text). Any such cell is prefixed with a
// single quote — Excel's own text-prefix character, the standard remedy for
// OWASP's CSV-injection class — so it imports as plain text and cannot
// execute. The write validators trim leading whitespace today, so no current
// writer stores a tab- or CR-leading value, but this guard is the exported
// file's last line of defence and must not depend on every current and
// future writer trimming correctly. The trade-off: a neutralized cell
// carries that leading apostrophe if the file is imported or read by a tool
// that does not hide the prefix character; re-parsing an export strips
// nothing. The numeric and timestamp columns are never affected: quantity,
// price_each and id are validated positive integers and the timestamps
// begin with the year.
const FORMULA_PREFIX = /^[\t\r=+@-]/;

function csvField(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const CSV_COLUMNS = [
  'id',
  'api_item_id',
  'item_name',
  'direction',
  'quantity',
  'price_each',
  'traded_at',
  'note',
  'created_at',
  'updated_at'
];

// Export the whole filtered trade set as RFC 4180 CSV (no pagination).
// ?api_item_id=&from=&to=  (same filters and validators as the list route)
router.get('/export.csv', (req, res, next) => {
  try {
    const itemId = parseItemIdFilter(req.query.api_item_id);
    if (!itemId.ok) return res.status(422).json(validationMessage(itemId.message));

    const from = parseTradedAt(req.query.from, 'from');
    if (!from.ok) return res.status(422).json(validationMessage(from.message));

    const to = parseTradedAt(req.query.to, 'to');
    if (!to.ok) return res.status(422).json(validationMessage(to.message));

    const { visible: trades, excludedNonIso } = readTrades({
      itemId: itemId.value,
      from: from.value,
      to: to.value
    });

    // A CSV file cannot carry a note without corrupting the data, so the
    // export names what a date filter dropped in a header.
    res.setHeader('X-Trades-Excluded-Non-Iso', String(excludedNonIso));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="trades.csv"');

    res.write(CSV_COLUMNS.join(',') + '\r\n');
    for (const trade of trades) {
      const row = CSV_COLUMNS.map((col) => csvField(trade[col])).join(',');
      res.write(row + '\r\n');
    }
    res.end();
  } catch (error) {
    next(error);
  }
});

// List trades, newest first, as one bounded page.
// ?api_item_id=&from=&to=&limit=&offset=
// from/to are an inclusive traded_at range; a date-only `to` covers that whole
// day. `count` is the filter-matching total so a pager can size itself.
router.get('/', (req, res, next) => {
  try {
    const limit = parseIntegerQuery(req.query.limit, 'limit', {
      min: 1,
      max: MAX_LIMIT,
      fallback: DEFAULT_LIMIT
    });
    if (!limit.ok) return res.status(422).json(validationMessage(limit.message));

    const offset = parseIntegerQuery(req.query.offset, 'offset', {
      min: 0,
      max: MAX_OFFSET,
      fallback: 0
    });
    if (!offset.ok) return res.status(422).json(validationMessage(offset.message));

    const itemId = parseItemIdFilter(req.query.api_item_id);
    if (!itemId.ok) return res.status(422).json(validationMessage(itemId.message));

    const from = parseTradedAt(req.query.from, 'from');
    if (!from.ok) return res.status(422).json(validationMessage(from.message));

    const to = parseTradedAt(req.query.to, 'to');
    if (!to.ok) return res.status(422).json(validationMessage(to.message));

    const { visible, nonIsoCount } = readTrades({
      itemId: itemId.value,
      from: from.value,
      to: to.value
    });

    // A from/to filter cannot place a non-ISO row, so it is excluded and
    // non_iso_count is how many were dropped that way; without a filter the
    // rows are served (flagged, after the ISO ones) and the same count says
    // how many there are.
    const trades = visible.slice(offset.value, offset.value + limit.value).map((trade) => ({
      ...trade,
      traded_at_iso: isIso8601Timestamp(trade.traded_at)
    }));

    res.json({ count: visible.length, trades, non_iso_count: nonIsoCount });
  } catch (error) {
    next(error);
  }
});

// Log a parsed Grand Exchange offer once. The offer reader's capture half runs
// on the desktop and sends only these parsed fields - never the screenshot.
// The deterministic dedupe key means re-reading an open offer, or reading it
// again after a restart, answers the existing row instead of logging a second
// trade; a changed price or quantity is a distinct offer and logs normally.
router.post('/ingest', (req, res, next) => {
  try {
    const { api_item_id, direction, quantity, price_each, offer_placed_at, item_name } = req.body || {};

    if (api_item_id === undefined || api_item_id === null) {
      return res.status(400).json({
        error: { message: 'api_item_id is required', status: 400 }
      });
    }
    if (price_each === undefined || price_each === null) {
      return res.status(400).json({
        error: { message: 'price_each is required', status: 400 }
      });
    }
    if (offer_placed_at === undefined || offer_placed_at === null) {
      return res.status(400).json({
        error: { message: 'offer_placed_at is required', status: 400 }
      });
    }

    const apiItemId = parseApiItemId(api_item_id, 'api_item_id');
    if (!apiItemId.ok) return res.status(422).json(validationMessage(apiItemId.message));

    const dir = parseDirection(direction, 'direction');
    if (!dir.ok) return res.status(422).json(validationMessage(dir.message));

    const qty = parsePositiveInteger(quantity, 'quantity');
    if (!qty.ok) return res.status(422).json(validationMessage(qty.message));

    const price = parsePositiveInteger(price_each, 'price_each');
    if (!price.ok) return res.status(422).json(validationMessage(price.message));

    const when = parseTradedAt(offer_placed_at, 'offer_placed_at');
    if (!when.ok) return res.status(422).json(validationMessage(when.message));

    // One canonical spelling of the instant: it is both part of the key and
    // what the trade shows.
    const placedAt = new Date(Date.parse(when.value)).toISOString();

    // The capture half may send the name it read; otherwise the warm catalogue
    // is consulted without ever starting a fetch, and the item id stands in.
    let itemName;
    if (item_name !== undefined && item_name !== null) {
      const name = parseName(item_name, 'item_name');
      if (!name.ok) return res.status(422).json(validationMessage(name.message));
      itemName = name.value;
    } else {
      const catalogue = weirdgloop.getItemMappingCached();
      const known = Array.isArray(catalogue)
        ? catalogue.find((item) => String(item.id) === apiItemId.value.toString())
        : null;
      itemName =
        known && typeof known.name === 'string' && known.name.trim() !== ''
          ? known.name.trim()
          : apiItemId.value.toString();
    }

    const dedupeKey = offerDedupeKey({
      api_item_id: apiItemId.value.toString(),
      direction: dir.value,
      quantity: qty.value,
      price_each: price.value,
      offer_placed_at: placedAt
    });

    ensureTradeIngestColumns(getDatabase());

    const result = run(
      `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, source, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      [
        itemName,
        apiItemId.value.toString(),
        dir.value,
        qty.value,
        price.value,
        placedAt,
        SOURCE_OFFER_READER,
        dedupeKey
      ]
    );

    if (result.changes === 0) {
      const existing = getOne('SELECT * FROM trades WHERE dedupe_key = ?', [dedupeKey]);
      return res.status(200).json({
        message: 'Offer already recorded',
        trade: existing,
        duplicate: true
      });
    }

    const newTrade = getOne('SELECT * FROM trades WHERE id = ?', [Number(result.lastInsertRowid)]);

    res.status(201).json({
      message: 'Offer recorded successfully',
      trade: newTrade,
      duplicate: false
    });
  } catch (error) {
    next(error);
  }
});

// Record a new trade.
router.post('/', (req, res, next) => {
  try {
    const {
      item_name,
      api_item_id,
      direction,
      quantity = 1,
      price_each,
      traded_at,
      note = null
    } = req.body;

    if (api_item_id === undefined || api_item_id === null) {
      return res.status(400).json({
        error: {
          message: 'item_name and api_item_id are required',
          status: 400
        }
      });
    }
    if (price_each === undefined || price_each === null) {
      return res.status(400).json({
        error: {
          message: 'price_each is required',
          status: 400
        }
      });
    }

    const name = parseName(item_name, 'item_name');
    if (!name.ok) return res.status(422).json(validationMessage(name.message));

    const apiItemId = parseApiItemId(api_item_id, 'api_item_id');
    if (!apiItemId.ok) return res.status(422).json(validationMessage(apiItemId.message));

    const dir = parseDirection(direction, 'direction');
    if (!dir.ok) return res.status(422).json(validationMessage(dir.message));

    const qty = parsePositiveInteger(quantity, 'quantity');
    if (!qty.ok) return res.status(422).json(validationMessage(qty.message));

    const price = parsePositiveInteger(price_each, 'price_each');
    if (!price.ok) return res.status(422).json(validationMessage(price.message));

    const when = parseTradedAt(traded_at, 'traded_at');
    if (!when.ok) return res.status(422).json(validationMessage(when.message));

    const noteParsed = parseOptionalText(note, 'note', NOTES_MAX);
    if (!noteParsed.ok) return res.status(422).json(validationMessage(noteParsed.message));

    // The default is written in the same strict ISO spelling the route
    // accepts: SQLite's CURRENT_TIMESTAMP is 'YYYY-MM-DD HH:MM:SS', which the
    // read-side classification (and a future edit of the row's grammar) would
    // rightly call loose.
    const tradedAt = when.value !== null ? when.value : new Date().toISOString();

    const result = run(
      `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, note)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [name.value, apiItemId.value.toString(), dir.value, qty.value, price.value, tradedAt, noteParsed.value]
    );

    const newTrade = getOne('SELECT * FROM trades WHERE id = ?', [Number(result.lastInsertRowid)]);

    res.status(201).json({
      message: 'Trade recorded successfully',
      trade: newTrade
    });
  } catch (error) {
    next(error);
  }
});

// Update a trade.
router.put('/:id', (req, res, next) => {
  try {
    const { id } = req.params;
    const { item_name, api_item_id, direction, quantity, price_each, traded_at, note } = req.body;

    const existing = getOne('SELECT * FROM trades WHERE id = ?', [parseInt(id)]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Trade not found',
          status: 404
        }
      });
    }

    const updates = [];
    const params = [];

    if (item_name !== undefined) {
      const name = parseName(item_name, 'item_name');
      if (!name.ok) return res.status(422).json(validationMessage(name.message));
      updates.push('item_name = ?');
      params.push(name.value);
    }

    if (api_item_id !== undefined) {
      if (api_item_id === null) {
        return res.status(400).json({
          error: { message: 'api_item_id is required', status: 400 }
        });
      }
      const parsedApiItemId = parseApiItemId(api_item_id, 'api_item_id');
      if (!parsedApiItemId.ok) return res.status(422).json(validationMessage(parsedApiItemId.message));
      updates.push('api_item_id = ?');
      params.push(parsedApiItemId.value.toString());
    }

    if (direction !== undefined) {
      const dir = parseDirection(direction, 'direction');
      if (!dir.ok) return res.status(422).json(validationMessage(dir.message));
      updates.push('direction = ?');
      params.push(dir.value);
    }

    if (quantity !== undefined) {
      const qty = parsePositiveInteger(quantity, 'quantity');
      if (!qty.ok) return res.status(422).json(validationMessage(qty.message));
      updates.push('quantity = ?');
      params.push(qty.value);
    }

    if (price_each !== undefined) {
      const price = parsePositiveInteger(price_each, 'price_each');
      if (!price.ok) return res.status(422).json(validationMessage(price.message));
      updates.push('price_each = ?');
      params.push(price.value);
    }

    if (traded_at !== undefined) {
      const when = parseTradedAt(traded_at, 'traded_at');
      if (!when.ok) return res.status(422).json(validationMessage(when.message));
      if (when.value !== null) {
        updates.push('traded_at = ?');
        params.push(when.value);
      }
    }

    if (note !== undefined) {
      const noteParsed = parseOptionalText(note, 'note', NOTES_MAX);
      if (!noteParsed.ok) return res.status(422).json(validationMessage(noteParsed.message));
      updates.push('note = ?');
      params.push(noteParsed.value);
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
    params.push(parseInt(id));

    run(`UPDATE trades SET ${updates.join(', ')} WHERE id = ?`, params);

    const updatedTrade = getOne('SELECT * FROM trades WHERE id = ?', [parseInt(id)]);

    res.json({
      message: 'Trade updated successfully',
      trade: updatedTrade
    });
  } catch (error) {
    next(error);
  }
});

// Delete a trade.
router.delete('/:id', (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = getOne('SELECT * FROM trades WHERE id = ?', [parseInt(id)]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Trade not found',
          status: 404
        }
      });
    }

    run('DELETE FROM trades WHERE id = ?', [parseInt(id)]);

    res.json({
      message: 'Trade deleted successfully',
      id: parseInt(id)
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;