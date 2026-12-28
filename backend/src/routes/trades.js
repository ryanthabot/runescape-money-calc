const express = require('express');
const router = express.Router();
const { run, getAll, getOne, getDatabase } = require('../models/database');
const weirdgloop = require('../services/weirdgloop');
const {
  SOURCE_OFFER_READER,
  offerDedupeKey,
  isIso8601Timestamp,
  ISO_TRADED_AT_SQL,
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
const {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  parseIntegerParam,
  parseTimestampParam,
  parseIdParam
} = require('../middleware/queryParams');
const { csvField } = require('../services/csv');
const { canonicalItemId } = require('../services/itemIds');
const { pageUrl } = require('../services/wiki');
const { decorateTradeProduct } = require('../services/tradeProduct');
const { looksLikePng, decodePng, inspectPngHeader } = require('../services/offerReader/image');

const VALID_DIRECTIONS = ['buy', 'sell'];
// Same list conventions as methods.js and guides.js: one bounded page by
// default, capped on request.
const MAX_OFFSET = 1000000;
const ITEM_ID_MAX = 64;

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

// The portfolio replay (services/positions.js) multiplies quantity by
// price_each for a buy's cost and a sell's proceeds, then divides and
// multiplies the running average again. Its buy basis takes a flagged row's
// exact product (tradeProduct.js, below), but a sale's proceeds and retired
// basis stay float, so a stored product above Number.MAX_SAFE_INTEGER still
// loses precision in P/L. Every trade write path checks its pair with this
// one rule.
function parseTradeAmount(quantity, priceEach) {
  const product = quantity * priceEach;
  if (!Number.isSafeInteger(product)) {
    return {
      ok: false,
      message: `quantity * price_each must be at most ${Number.MAX_SAFE_INTEGER}`
    };
  }
  return { ok: true, value: product };
}

// The read half of the same rule: rows stored before the cap above still
// exist, and they are never rewritten — like the list's legacy traded_at
// spellings (traded_at_iso), they are surfaced at read time. Every trade the
// API serves (the list, the single-trade responses of create, update and
// ingest, and each CSV export row) carries unsafe_product, true when the
// stored quantity × price_each exceeds Number.MAX_SAFE_INTEGER (the product a
// float multiply rounds), and when it is true and both stored fields are
// whole numbers also carries quantity_times_price, the exact product as a
// decimal string; a row stored before the write validators can hold a rounded
// non-whole field, and then no exact product is derivable and the string is
// omitted rather than approximated (never a float guess). A consumer reads
// unsafe_product true with no string as "the exact product is unavailable";
// an older response shape carries no unsafe_product at all. The rule lives in
// services/tradeProduct.js: the portfolio replay (services/positions.js)
// takes a flagged buy's basis from that exact product by the same rule, so the
// reader's flag and the replay's exactness can never drift apart; a sale still
// retires a float amount, where the exact carry yields.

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
// enforce (in SQL, ISO_TRADED_AT_SQL, which mirrors isIso8601Timestamp) and
// reports them instead.
//
// Display order mixes grammars: strict ISO rows newest first, then legacy rows
// appended by id (a leading letter sorts above every digit, so text order
// scrambles them). SQL cannot order the two together meaningfully, so the read
// counts each set, pages the ISO ones in SQL, and fetches the legacy slice
// (bounded by the page size) only when no date filter is set.
const TRADE_COLUMNS =
  'id, api_item_id, item_name, direction, quantity, price_each, traded_at, note, created_at, updated_at';
const ISO_ROW = `COALESCE((${ISO_TRADED_AT_SQL}), 0) = 1`;
const NON_ISO_ROW = `COALESCE((${ISO_TRADED_AT_SQL}), 0) = 0`;

// api_item_id is TEXT and keeps whatever spelling a write carried: a legacy
// row may hold '0453' for item 453. Both sides of the filter compare through
// the one canonical form services/itemIds.js defines - trimmed, leading zeros
// dropped keeping one digit, a non-numeric id unchanged - so the list and the
// export match a row however it was stored, without rewriting the user's data.
// An empty stored id canonicalizes to '' and so never matches a numeric filter.
const CANONICAL_API_ITEM_ID_SQL = `CASE
    WHEN trim(api_item_id) = '' THEN ''
    WHEN trim(api_item_id) GLOB '*[^0-9]*' THEN trim(api_item_id)
    WHEN ltrim(trim(api_item_id), '0') = '' THEN '0'
    ELSE ltrim(trim(api_item_id), '0')
  END`;

function tradeWhere(itemId) {
  return itemId === null
    ? { sql: '', params: [] }
    : { sql: ` AND ${CANONICAL_API_ITEM_ID_SQL} = ?`, params: [canonicalItemId(itemId)] };
}

// The same inclusive range the filtered SQL always used. from/to arrive from
// the shared strict parser as written (a date-only `to` has already been
// extended to the end of its day), so plain string comparison is the range. It
// applies to ISO rows only, since a legacy spelling cannot be placed in the
// range.
function tradedAtRange(from, to) {
  let sql = '';
  const params = [];
  if (from !== null) {
    sql += ' AND traded_at >= ?';
    params.push(from);
  }
  if (to !== null) {
    sql += ' AND traded_at <= ?';
    params.push(to);
  }
  return { sql, params };
}

// The wiki page of a listed trade's item, for the link its row carries (the
// saved, frequent and collection lists answer the same field). It comes from
// the official mapping's exact name for the canonical item id, never from the
// stored text and never from a guessed slug. Only the warm catalogue is read
// (getItemIndexCached): a list is a GET, so it starts no upstream work, and
// answers null while the catalogue is cold or holds no such id.
function catalogueWikiUrl(apiItemId) {
  const text = canonicalItemId(apiItemId);
  if (!/^\d+$/.test(text)) return null;
  const index = weirdgloop.getItemIndexCached();
  const known = index && index.byId ? index.byId.get(Number(text)) : null;
  return known && typeof known.name === 'string' && known.name.trim() !== ''
    ? pageUrl(known.name)
    : null;
}

// Both grammars' totals in one pass. The range narrows only the ISO count.
function countTrades({ itemId, from, to }) {
  const where = tradeWhere(itemId);
  const range = tradedAtRange(from, to);
  const row = getOne(
    `SELECT
       COALESCE(SUM(CASE WHEN (${ISO_TRADED_AT_SQL})${range.sql} THEN 1 ELSE 0 END), 0) AS iso_count,
       COALESCE(SUM(CASE WHEN (${ISO_TRADED_AT_SQL}) THEN 0 ELSE 1 END), 0) AS non_iso_count
     FROM trades
     WHERE 1 = 1${where.sql}`,
    [...range.params, ...where.params]
  );
  return { isoCount: row.iso_count, nonIsoCount: row.non_iso_count };
}

// One page of the display order. The ISO page is limited in SQL; the legacy
// slice is only read when the page runs past the ISO rows, and is bounded by
// the page size.
function readTradesPage({ itemId, from, to, limit, offset }) {
  const where = tradeWhere(itemId);
  const range = tradedAtRange(from, to);
  const hasDateFilter = from !== null || to !== null;
  const { isoCount, nonIsoCount } = countTrades({ itemId, from, to });

  if (hasDateFilter) {
    const trades = getAll(
      `SELECT ${TRADE_COLUMNS}
       FROM trades
       WHERE 1 = 1${where.sql} AND ${ISO_ROW}${range.sql}
       ORDER BY traded_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [...where.params, ...range.params, limit, offset]
    );
    return { trades, count: isoCount, nonIsoCount };
  }

  const count = isoCount + nonIsoCount;
  const trades = [];
  if (offset < count) {
    let remaining = limit;
    let legacyOffset = 0;
    if (offset < isoCount) {
      const isoLimit = Math.min(remaining, isoCount - offset);
      trades.push(
        ...getAll(
          `SELECT ${TRADE_COLUMNS}
           FROM trades
           WHERE 1 = 1${where.sql} AND ${ISO_ROW}
           ORDER BY traded_at DESC, id DESC
           LIMIT ? OFFSET ?`,
          [...where.params, isoLimit, offset]
        )
      );
      remaining -= isoLimit;
    } else {
      legacyOffset = offset - isoCount;
    }
    if (remaining > 0) {
      trades.push(
        ...getAll(
          `SELECT ${TRADE_COLUMNS}
           FROM trades
           WHERE 1 = 1${where.sql} AND ${NON_ISO_ROW}
           ORDER BY id DESC
           LIMIT ? OFFSET ?`,
          [...where.params, remaining, legacyOffset]
        )
      );
    }
  }
  return { trades, count, nonIsoCount };
}

// The export is deliberately unbounded: the whole filtered set, in the same
// display order, as RFC 4180 CSV.
function readTradesForExport({ itemId, from, to }) {
  const where = tradeWhere(itemId);
  const range = tradedAtRange(from, to);
  const hasDateFilter = from !== null || to !== null;
  const { nonIsoCount } = countTrades({ itemId, from, to });

  const iso = getAll(
    `SELECT ${TRADE_COLUMNS}
     FROM trades
     WHERE 1 = 1${where.sql} AND ${ISO_ROW}${range.sql}
     ORDER BY traded_at DESC, id DESC`,
    [...where.params, ...range.params]
  );
  if (hasDateFilter) {
    return { visible: iso, excludedNonIso: nonIsoCount };
  }
  const nonIso = getAll(
    `SELECT ${TRADE_COLUMNS}
     FROM trades
     WHERE 1 = 1${where.sql} AND ${NON_ISO_ROW}
     ORDER BY id DESC`,
    where.params
  );
  return { visible: [...iso, ...nonIso], excludedNonIso: 0 };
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
  'updated_at',
  // The derived pair the JSON list serves, appended so every existing column
  // keeps its position. unsafe_product is always true or false;
  // quantity_times_price is the exact product when it is derivable and empty
  // otherwise, so a spreadsheet never has to trust quantity × price_each.
  'unsafe_product',
  'quantity_times_price'
];

// Export the whole filtered trade set as RFC 4180 CSV (no pagination).
// ?api_item_id=&from=&to=  (same filters and validators as the list route)
// The app's exports are named /export (the portfolio's is
// GET /api/portfolio/export); /export.csv stays as the older spelling so an
// existing consumer keeps working.
router.get(['/export', '/export.csv'], (req, res, next) => {
  try {
    const itemId = parseItemIdFilter(req.query.api_item_id);
    if (!itemId.ok) return res.status(422).json(validationMessage(itemId.message));

    const from = parseTimestampParam(req.query.from, 'from', { strict: true });
    if (!from.ok) return res.status(422).json(validationMessage(from.message));

    const to = parseTimestampParam(req.query.to, 'to', { strict: true, endOfDay: true });
    if (!to.ok) return res.status(422).json(validationMessage(to.message));

    const { visible: trades, excludedNonIso } = readTradesForExport({
      itemId: itemId.value,
      from: from.value === undefined ? null : from.value,
      to: to.value === undefined ? null : to.value
    });

    // A CSV file cannot carry a note without corrupting the data, so the
    // export names what a date filter dropped in a header.
    res.setHeader('X-Trades-Excluded-Non-Iso', String(excludedNonIso));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="trades.csv"');

    res.write(CSV_COLUMNS.join(',') + '\r\n');
    for (const trade of trades) {
      // The export is the list's filtered set, so a row carries the list's
      // derived fields too, by the same rule and the same decorator.
      const decorated = decorateTradeProduct(trade);
      const row = CSV_COLUMNS.map((col) => csvField(decorated[col])).join(',');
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
    const limit = parseIntegerParam(req.query.limit, 'limit', {
      min: 1,
      max: MAX_LIMIT,
      fallback: DEFAULT_LIMIT
    });
    if (!limit.ok) return res.status(422).json(validationMessage(limit.message));

    const offset = parseIntegerParam(req.query.offset, 'offset', {
      min: 0,
      max: MAX_OFFSET,
      fallback: 0
    });
    if (!offset.ok) return res.status(422).json(validationMessage(offset.message));

    const itemId = parseItemIdFilter(req.query.api_item_id);
    if (!itemId.ok) return res.status(422).json(validationMessage(itemId.message));

    const from = parseTimestampParam(req.query.from, 'from', { strict: true });
    if (!from.ok) return res.status(422).json(validationMessage(from.message));

    const to = parseTimestampParam(req.query.to, 'to', { strict: true, endOfDay: true });
    if (!to.ok) return res.status(422).json(validationMessage(to.message));

    const { trades: page, count, nonIsoCount } = readTradesPage({
      itemId: itemId.value,
      from: from.value === undefined ? null : from.value,
      to: to.value === undefined ? null : to.value,
      limit: limit.value,
      offset: offset.value
    });

    // A from/to filter cannot place a non-ISO row, so it is excluded and
    // non_iso_count is how many were dropped that way; without a filter the
    // rows are served (flagged, after the ISO ones) and the same count says
    // how many there are. wiki_url links the row's item to the wiki when the
    // warm catalogue knows its id (the Trades page's item link), else null.
    const trades = page.map((trade) => ({
      ...decorateTradeProduct(trade),
      traded_at_iso: isIso8601Timestamp(trade.traded_at),
      wiki_url: catalogueWikiUrl(trade.api_item_id)
    }));

    res.json({ count, trades, non_iso_count: nonIsoCount });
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

    const amount = parseTradeAmount(qty.value, price.value);
    if (!amount.ok) return res.status(422).json(validationMessage(amount.message));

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
        trade: decorateTradeProduct(existing),
        duplicate: true
      });
    }

    const newTrade = getOne('SELECT * FROM trades WHERE id = ?', [Number(result.lastInsertRowid)]);

    res.status(201).json({
      message: 'Offer recorded successfully',
      trade: decorateTradeProduct(newTrade),
      duplicate: false
    });
  } catch (error) {
    next(error);
  }
});

// Read an open Grand Exchange offer the player chose to show the app (Vision
// Goal 9, the parse half). The desktop capture half posts the screenshot
// bytes; this route runs the offer reader (services/offerReader) and answers
// either the trade fields - which the page shows for the player to confirm
// and then posts to /ingest itself - or the reason nothing was read. The
// route stores nothing: no trades row, no file. The buffer lives in memory
// for the one parse and is dropped, the OCR model is the one bundled inside
// the app (engine.js resolves it from this install's own node_modules), and
// the reader has no network path at all - the screenshot is never saved and
// never sent anywhere. It is opt-in by construction: nothing here captures a
// screen, and only a request the desktop half makes on the player's click
// ever reaches it.
//
// The body must be a PNG (Content-Type image/png) and is capped at 8 MB -
// several times what a full offer-panel crop at any UI scale needs. (The
// issue pointed at "the icon cache's limit" for this cap; no icon cache
// exists in the codebase yet, so the reader sets its own stated bound.)
// Above the cap body-parser answers 413; a body whose PNG header declares
// more than 4096 x 4096 pixels, or carries a second IHDR header chunk, is
// refused 413 before the decode, and an interlaced body 415, all by the
// walk over the chunk list (pngjs honours the last IHDR and caps no
// interlaced inflate - see services/offerReader/image.js); a non-PNG
// payload or content type answers 415, and a foreign Origin is refused by
// the local API guard before this route runs - same as every write in the
// app.
const OFFER_READER_MAX_BYTES = 8 * 1024 * 1024;

router.post(
  '/offer-reader',
  express.raw({ type: 'image/png', limit: OFFER_READER_MAX_BYTES }),
  async (req, res, next) => {
    try {
      if (!req.is('image/png')) {
        return res.status(415).json({
          error: { message: 'the offer reader reads image/png requests only', status: 415 }
        });
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(415).json({
          error: { message: 'the request body must hold the PNG bytes of the offer screenshot', status: 415 }
        });
      }
      // A body that is not a readable PNG is a non-image payload: 415, like
      // the wrong content type. (readOffer itself answers the same verdict
      // as { ok: false, reason } for a direct caller; the route's contract
      // is the status code.)
      if (!looksLikePng(req.body)) {
        return res.status(415).json({
          error: { message: 'the request body is not a PNG image', status: 415 }
        });
      }
      // The header is validated before the decode, by the walk over the
      // chunk list that readOffer shares: pngjs honours the LAST IHDR (a
      // tiny honest header followed by a huge one walked straight past the
      // old fixed-offset check) and inflates an interlaced image with no
      // length bound at all, so a duplicated header or an interlaced body
      // must be refused before pngjs sizes any of its decode work - inflate
      // chunk size, filter and bitmapper buffers - inside this request. The
      // bound and its reasoning are stated with the walk in
      // services/offerReader/image.js; the 413 here is the same shape as
      // the byte cap above, and an interlaced image is 415 like the other
      // undecodable PNG answers.
      const header = inspectPngHeader(req.body);
      if (header !== null && header.ok === false) {
        const status = header.refusal === 'interlaced' ? 415 : 413;
        return res.status(status).json({
          error: { message: header.reason, status }
        });
      }
      try {
        decodePng(req.body);
      } catch {
        return res.status(415).json({
          error: { message: 'the request body could not be decoded as a PNG image', status: 415 }
        });
      }

      const { readOffer } = require('../services/offerReader');
      const result = await readOffer(req.body);
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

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

    const amount = parseTradeAmount(qty.value, price.value);
    if (!amount.ok) return res.status(422).json(validationMessage(amount.message));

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
      [name.value, canonicalItemId(apiItemId.value), dir.value, qty.value, price.value, tradedAt, noteParsed.value]
    );

    const newTrade = getOne('SELECT * FROM trades WHERE id = ?', [Number(result.lastInsertRowid)]);

    res.status(201).json({
      message: 'Trade recorded successfully',
      trade: decorateTradeProduct(newTrade)
    });
  } catch (error) {
    next(error);
  }
});

// Update a trade.
router.put('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Trade not found',
          status: 404
        }
      });
    }
    const { item_name, api_item_id, direction, quantity, price_each, traded_at, note } = req.body;

    const existing = getOne('SELECT * FROM trades WHERE id = ?', [id]);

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
      params.push(canonicalItemId(parsedApiItemId.value));
    }

    if (direction !== undefined) {
      const dir = parseDirection(direction, 'direction');
      if (!dir.ok) return res.status(422).json(validationMessage(dir.message));
      updates.push('direction = ?');
      params.push(dir.value);
    }

    // The pair is checked as the row will be after the update: a field on its
    // own may be small while its product with the stored other one is not.
    let nextQuantity = existing.quantity;
    let nextPriceEach = existing.price_each;

    if (quantity !== undefined) {
      const qty = parsePositiveInteger(quantity, 'quantity');
      if (!qty.ok) return res.status(422).json(validationMessage(qty.message));
      nextQuantity = qty.value;
      updates.push('quantity = ?');
      params.push(qty.value);
    }

    if (price_each !== undefined) {
      const price = parsePositiveInteger(price_each, 'price_each');
      if (!price.ok) return res.status(422).json(validationMessage(price.message));
      nextPriceEach = price.value;
      updates.push('price_each = ?');
      params.push(price.value);
    }

    if (quantity !== undefined || price_each !== undefined) {
      const amount = parseTradeAmount(nextQuantity, nextPriceEach);
      if (!amount.ok) return res.status(422).json(validationMessage(amount.message));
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
    params.push(id);

    run(`UPDATE trades SET ${updates.join(', ')} WHERE id = ?`, params);

    const updatedTrade = getOne('SELECT * FROM trades WHERE id = ?', [id]);

    res.json({
      message: 'Trade updated successfully',
      trade: decorateTradeProduct(updatedTrade)
    });
  } catch (error) {
    next(error);
  }
});

// Delete a trade.
router.delete('/:id', (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id);
    if (id === null) {
      return res.status(404).json({
        error: {
          message: 'Trade not found',
          status: 404
        }
      });
    }

    const existing = getOne('SELECT * FROM trades WHERE id = ?', [id]);

    if (!existing) {
      return res.status(404).json({
        error: {
          message: 'Trade not found',
          status: 404
        }
      });
    }

    run('DELETE FROM trades WHERE id = ?', [id]);

    res.json({
      message: 'Trade deleted successfully',
      id
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;