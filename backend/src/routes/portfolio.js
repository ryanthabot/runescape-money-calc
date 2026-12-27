const express = require('express');
const router = express.Router();
const positions = require('../services/positions');
const { getAll } = require('../models/database');
const { isIso8601Timestamp } = require('../services/tradeIngest');
const { validationMessage } = require('../middleware/validate');
const { parseDayParam } = require('../middleware/queryParams');
const { buildPortfolioSnapshot } = require('../services/portfolioSnapshot');
const { canonicalItemId } = require('../services/itemIds');
const weirdgloop = require('../services/weirdgloop');
const { csvField, csvNumber } = require('../services/csv');

const TRADES_SELECT = `SELECT id, api_item_id, item_name, direction, quantity, price_each, traded_at
 FROM trades
 ORDER BY id`;


// The export is the snapshot's own figures, one row per position and a final
// totals row. The four totals columns are empty on position rows; the totals
// row fills only them. Columns match the JSON field names so a reader can map
// a cell back to GET /api/portfolio without a second table.
const CSV_HEADER = [
  'row_type',
  'api_item_id',
  'item_name',
  'quantity_held',
  'average_cost_basis',
  'realized_pnl',
  'unrealized_value',
  'unrealized_pnl',
  'break_even_price',
  'price',
  'price_kind',
  'price_age_seconds',
  'prices_known',
  'invested',
  'realized',
  'unrealized',
  'net_worth'
];

function positionRow(position) {
  return [
    'position',
    position.api_item_id,
    position.item_name,
    position.quantity_held,
    position.average_cost_basis,
    position.realized_pnl,
    position.unrealized_value,
    position.unrealized_pnl,
    position.break_even_price,
    position.price,
    position.current_price.kind,
    position.current_price.age_seconds,
    position.prices_known,
    '',
    '',
    '',
    ''
  ];
}

function totalsRow(totals) {
  return [
    'totals',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    totals.invested,
    totals.realized,
    totals.unrealized,
    totals.net_worth
  ];
}

// Numbers are the figures themselves (a P/L can be negative, and a minus is a
// sign, not a formula), so they take the guard-free numeric path; text (the
// item name, the price kind) takes the formula-injection guard. Booleans and
// the string item id are text that never starts with a formula character.
function csvLine(cells) {
  return `${cells
    .map((value) => (typeof value === 'number' ? csvNumber(value) : csvField(value)))
    .join(',')}\r\n`;
}

// The whole portfolio snapshot as RFC 4180 CSV, attached as portfolio.csv.
// It shares buildPortfolioSnapshot with GET /api/portfolio, so every figure is
// the JSON route's figure: an unknown price leaves the price-dependent cells
// empty with prices_known false, never a 0.
router.get('/export', async (req, res, next) => {
  try {
    const snapshot = await buildPortfolioSnapshot();

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="portfolio.csv"');

    res.write(`${CSV_HEADER.join(',')}\r\n`);
    for (const position of snapshot.positions) {
      res.write(csvLine(positionRow(position)));
    }
    res.write(csvLine(totalsRow(snapshot.totals)));
    res.end();
  } catch (error) {
    next(error);
  }
});

// The portfolio JSON: positions and totals from the stored trades.
router.get('/', async (req, res, next) => {
  try {
    res.json(await buildPortfolioSnapshot());
  } catch (error) {
    next(error);
  }
});

// Net worth over time (Vision Goal 6). The stored trades replayed day by day
// through the same shared position logic as the snapshot above, each day's
// holdings valued at that day's stored price_history price:
// GET /api/portfolio/networth?from=&to=
//
// - from/to: optional UTC dates (YYYY-MM-DD). Defaults serve the stored
//   window — the earliest stored day (first trade or first stored price of a
//   traded item) through today, UTC — clamped to the newest
//   POINT_CAP days when nothing else bounds it; an explicit from whose served
//   window exceeds POINT_CAP days answers 422 naming the cap, so a too-wide
//   request is narrowed rather than silently truncated.
// - Each UTC day applies that day's trades (the UTC day of the trade's
//   instant; a timestamp without an offset reads as the machine's local time,
//   as Date.parse reads it; within a day, chronological then id) and values
//   the holdings at that day's stored price. A day with no stored price for a
//   held item carries the last stored price forward, with price_age_days
//   (0 = priced that day) labelling the oldest price used. A holding never
//   priced at or before a day makes that day's unrealized and net_worth null
//   with prices_known: false — invested and realized stay numeric, they are
//   trade-derived. Nothing held means no price is needed: unrealized 0,
//   prices_known true.
// - Rows whose traded_at is not strict ISO-8601 (legacy loose spellings)
//   cannot be placed on a day: they are excluded from the replay and counted
//   in non_iso_count, like the trades list route.
// - Read-only and stored-only: no upstream call, no harvest. The bond
//   exemption of each sale resolves through the cached catalogue when it is
//   warm (getItemMappingCached never fetches), the stored row name otherwise,
//   so realized P/L here agrees with the snapshot's break-even (#1001).
const NETWORTH_POINTS_CAP = 366;
const MS_PER_DAY = 86400000;

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function nextUtcDay(day) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + MS_PER_DAY).toISOString().slice(0, 10);
}

function daysBetween(fromDay, toDay) {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / MS_PER_DAY);
}

// The UTC day a stored trade belongs to, or null when it cannot be placed
// (non-ISO legacy spellings).
function tradeDay(trade) {
  if (!isIso8601Timestamp(trade.traded_at)) return null;
  const ms = Date.parse(trade.traded_at);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

// A stored price_history price is usable when it is a positive number: the
// daily snapshots write 0 for a listed-but-unpriced day, and valuing at that
// 0 would fabricate a figure.
function usablePrice(price) {
  return Number.isFinite(price) && price > 0;
}

router.get('/networth', (req, res, next) => {
  try {
    const from = parseDayParam(req.query.from, 'from');
    if (!from.ok) return res.status(422).json(validationMessage(from.message));
    const to = parseDayParam(req.query.to, 'to');
    if (!to.ok) return res.status(422).json(validationMessage(to.message));
    if (from.value !== undefined && to.value !== undefined && from.value > to.value) {
      return res.status(422).json(validationMessage('from must not be after to'));
    }

    const today = todayUtc();
    // Nothing exists after today: price_history is written up to today and a
    // future traded_at is not a trade that has happened. The served window
    // never runs past it.
    const end = to.value !== undefined && to.value < today ? to.value : today;

    // Load every trade once and bucket the placeable ones by UTC day.
    const trades = getAll(TRADES_SELECT, []);
    const tradesByDay = new Map();
    let firstTradeDay = null;
    let nonIsoCount = 0;
    for (const trade of trades) {
      const day = tradeDay(trade);
      if (day === null) {
        nonIsoCount += 1;
        continue;
      }
      if (day > end) continue;
      if (firstTradeDay === null || day < firstTradeDay) firstTradeDay = day;
      if (!tradesByDay.has(day)) tradesByDay.set(day, []);
      tradesByDay.get(day).push(trade);
    }
    // Within a day: the shared replay order (instant, then id; two spellings
    // of one instant keep record order), so the series and the snapshot
    // cannot drift apart on it.
    for (const dayTrades of tradesByDay.values()) {
      dayTrades.sort(positions.byTradedAt);
    }

    // Stored prices for the traded items, ascending, bounded by the served
    // end (later days are never valued). Ids are canonicalized first: a trade
    // stored as '019' is item 19, the spelling price_history.item_id uses.
    const itemIds = [...new Set(trades.map((t) => canonicalItemId(t.api_item_id)))].filter((id) => /^\d+$/.test(id));
    const pricesByItem = new Map();
    let firstPriceDay = null;
    if (itemIds.length > 0) {
      const placeholders = itemIds.map(() => '?').join(', ');
      const priceRows = getAll(
        `SELECT item_id, day, price FROM price_history
         WHERE item_id IN (${placeholders}) AND day <= ?
         ORDER BY item_id, day ASC`,
        [...itemIds, end]
      );
      for (const row of priceRows) {
        const key = String(row.item_id);
        if (!pricesByItem.has(key)) pricesByItem.set(key, []);
        pricesByItem.get(key).push({ day: row.day, price: row.price });
        if (firstPriceDay === null || row.day < firstPriceDay) firstPriceDay = row.day;
      }
    }

    // The stored window: the earliest day anything relevant was stored. Days
    // before it hold no trade and no price, so serving them would only spend
    // points on flat zeros.
    let firstStoredDay = null;
    if (firstTradeDay !== null && (firstStoredDay === null || firstTradeDay < firstStoredDay)) {
      firstStoredDay = firstTradeDay;
    }
    if (firstPriceDay !== null && (firstStoredDay === null || firstPriceDay < firstStoredDay)) {
      firstStoredDay = firstPriceDay;
    }

    let start;
    if (firstStoredDay === null || firstStoredDay > end) {
      // Nothing stored inside the window.
      return res.json({
        from: from.value !== undefined ? from.value : null,
        to: end,
        points_cap: NETWORTH_POINTS_CAP,
        price: { kind: 'guide price (daily)', source: 'price_history (daily catalogue snapshots)' },
        non_iso_count: nonIsoCount,
        series: []
      });
    }
    if (from.value !== undefined) {
      start = from.value > firstStoredDay ? from.value : firstStoredDay;
      if (daysBetween(start, end) + 1 > NETWORTH_POINTS_CAP) {
        return res.status(422).json(
          validationMessage(
            `from and to span more than ${NETWORTH_POINTS_CAP} daily points; narrow the window`
          )
        );
      }
    } else {
      // Without an explicit from, serve the newest POINT_CAP days of the
      // stored window.
      const earliest = nextUtcDay(
        new Date(Date.parse(`${end}T00:00:00Z`) - NETWORTH_POINTS_CAP * MS_PER_DAY).toISOString().slice(0, 10)
      );
      start = earliest > firstStoredDay ? earliest : firstStoredDay;
    }

    // Replay day by day through the shared position logic. Trades before the
    // window still count — the first served day must carry the holdings and
    // the cumulative realized P/L built up before it — so they are replayed
    // first, then the loop advances one UTC day at a time.
    const statesByItem = new Map();
    // The bond exemption resolves through the cached catalogue, never a
    // fetch: this route stays stored-only, and a cold catalogue falls back
    // to each row's stored name.
    const cachedMapping = weirdgloop.getItemMappingCached();
    const itemById = cachedMapping
      ? new Map(cachedMapping.map((item) => [canonicalItemId(item.id), item]))
      : null;
    const applyAll = (dayTrades) => {
      for (const trade of dayTrades) {
        const key = canonicalItemId(trade.api_item_id);
        if (!statesByItem.has(key)) statesByItem.set(key, positions.newState());
        positions.applyTrade(statesByItem.get(key), trade, positions.exemptionName(trade, itemById));
      }
    };
    const preWindowDays = [...tradesByDay.keys()].filter((d) => d < start).sort();
    for (const d of preWindowDays) applyAll(tradesByDay.get(d));

    const series = [];
    let day = start;
    // Per item, the index of the last stored row with a usable price at or
    // before the current day (-1 = none yet). Days ascend and rows ascend, so
    // each pointer only ever moves forward.
    const knownPriceIndex = new Map();

    while (day <= end) {
      applyAll(tradesByDay.get(day) || []);

      let invested = 0;
      let realized = 0;
      let heldCount = 0;
      let pricedCount = 0;
      let unrealized = 0;
      let oldestPriceAge = null;

      for (const [key, state] of statesByItem) {
        invested += positions.investedOf(state);
        realized += state.realizedPnl;
        if (state.heldQty === 0) continue;
        heldCount += 1;

        const rows = pricesByItem.get(key) || [];
        let idx = knownPriceIndex.has(key) ? knownPriceIndex.get(key) : -1;
        while (idx + 1 < rows.length && rows[idx + 1].day <= day) {
          idx += 1;
          if (usablePrice(rows[idx].price)) knownPriceIndex.set(key, idx);
        }
        if (!knownPriceIndex.has(key)) continue; // never priced at or before this day
        pricedCount += 1;
        const priceRow = rows[knownPriceIndex.get(key)];
        const age = daysBetween(priceRow.day, day);
        if (oldestPriceAge === null || age > oldestPriceAge) oldestPriceAge = age;
        unrealized += state.heldQty * priceRow.price - positions.investedOf(state);
      }

      const pricesKnown = pricedCount === heldCount;
      series.push({
        day,
        invested,
        realized,
        unrealized: pricesKnown ? (heldCount === 0 ? 0 : unrealized) : null,
        net_worth: pricesKnown ? realized + (heldCount === 0 ? 0 : unrealized) : null,
        prices_known: pricesKnown,
        price_age_days: pricesKnown && heldCount > 0 ? oldestPriceAge : null
      });
      day = nextUtcDay(day);
    }

    res.json({
      from: start,
      to: end,
      points_cap: NETWORTH_POINTS_CAP,
      price: { kind: 'guide price (daily)', source: 'price_history (daily catalogue snapshots)' },
      non_iso_count: nonIsoCount,
      series
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
