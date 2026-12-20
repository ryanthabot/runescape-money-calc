const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const { taxOnSale } = require('../services/geTax');
const positions = require('../services/positions');
const { getAll } = require('../models/database');
const { pageUrl } = require('../services/wiki');
const { isIso8601Timestamp } = require('../services/tradeIngest');
const { validationMessage } = require('../middleware/validate');
const { parseDayParam } = require('../middleware/queryParams');

const TRADES_SELECT = `SELECT id, api_item_id, item_name, direction, quantity, price_each, traded_at
 FROM trades`;

function priceMeta(fetchedAt) {
  const fetched = Number.isFinite(fetchedAt) ? fetchedAt : null;
  return {
    kind: 'guide price (daily)',
    fetched_at: fetched === null ? null : new Date(fetched).toISOString(),
    age_seconds: fetched === null ? null : Math.max(0, Math.round((Date.now() - fetched) / 1000))
  };
}

function currentPriceView(item, latestEntry, fetchedAt) {
  const meta = priceMeta(fetchedAt);
  if (!item) return { value: null, kind: 'unknown', ...meta };
  if (typeof latestEntry === 'number') return { value: latestEntry, kind: 'latest', ...meta };
  const dumpPrice = item.price || item.value || null;
  if (dumpPrice === null) return { value: null, kind: 'unknown', ...meta };
  return { value: dumpPrice, kind: 'dump', ...meta };
}

// Minimal integer sale price that clears the held cost basis after GE tax.
function breakEvenPrice(avgCost, itemName) {
  if (!Number.isFinite(avgCost) || avgCost <= 0) return avgCost <= 0 ? 0 : null;
  // Exempt sales (under 50 gp or bonds): no tax, so cost itself.
  // Taxable: find smallest integer P with (P - tax) * 1 >= avgCost.
  let p = Math.floor(avgCost);
  // guard: scan upward a bounded amount.
  const limit = Math.ceil(avgCost * 2) + 100;
  while (p <= limit) {
    const sale = taxOnSale({ unitPrice: p, quantity: 1, name: itemName });
    const netPerUnit = sale.net == null ? p : sale.net;
    if (netPerUnit >= avgCost) return p;
    p += 1;
  }
  return null;
}

// Live snapshot: per-item positions from the stored trades, valued at the
// current catalogue price, through the shared replay (services/positions.js).
router.get('/', async (req, res, next) => {
  try {
    const trades = getAll(TRADES_SELECT, []);

    // Group trades by item.
    const byItem = new Map();
    for (const t of trades) {
      const key = String(t.api_item_id);
      if (!byItem.has(key)) byItem.set(key, { name: t.item_name, trades: [] });
      byItem.get(key).trades.push(t);
      if (t.item_name) byItem.get(key).name = t.item_name;
    }

    const mapping = await weirdgloop.getItemMapping();
    const byId = new Map(mapping.map((item) => [String(item.id), item]));
    const fetchedAt = weirdgloop.getCatalogueFetchedAt();
    const ids = [...byItem.keys()];
    const latest = await weirdgloop.getLatestPrices(ids);

    const positionsOut = [];
    let totalInvested = 0;
    let totalRealized = 0;
    let totalUnrealized = 0;

    for (const [itemId, info] of byItem) {
      const itemTrades = [...info.trades].sort(positions.byTradedAt);
      const state = positions.replayTrades(itemTrades, info.name);

      const heldQty = state.heldQty;
      const avgCost = state.avgCost;
      const invested = positions.investedOf(state);
      const realizedPnl = state.realizedPnl;

      const item = byId.get(itemId);
      const cp = currentPriceView(item, latest[itemId], fetchedAt);
      const priceKnown = cp.value !== null;
      const unrealizedValue = priceKnown && heldQty !== 0 ? heldQty * cp.value : (heldQty === 0 ? 0 : null);
      const unrealizedPnl = priceKnown && heldQty !== 0 ? unrealizedValue - invested : (heldQty === 0 ? 0 : null);
      const be = heldQty > 0 ? breakEvenPrice(avgCost, info.name) : null;

      const pricesKnown = priceKnown || heldQty === 0;

      if (heldQty !== 0) {
        totalInvested += invested;
        if (priceKnown) totalUnrealized += (unrealizedValue - invested);
      }
      totalRealized += realizedPnl;

      positionsOut.push({
        api_item_id: itemId,
        item_name: info.name || (item && item.name) || itemId,
        wiki_url: item && item.name ? pageUrl(item.name) : (info.name ? pageUrl(info.name) : null),
        quantity_held: heldQty,
        average_cost_basis: avgCost,
        cost_basis: invested,
        realized_pnl: realizedPnl,
        price: cp.value,
        current_price: cp,
        prices_known: pricesKnown,
        unrealized_value: priceKnown ? (heldQty === 0 ? 0 : unrealizedValue) : (heldQty === 0 ? 0 : null),
        unrealized_pnl: priceKnown ? (heldQty === 0 ? 0 : unrealizedPnl) : (heldQty === 0 ? 0 : null),
        break_even_price: priceKnown ? be : (heldQty === 0 ? null : null)
      });
      // break-even depends on cost, not price; but unknown price => null per spec
      if (!priceKnown && heldQty > 0) positionsOut[positionsOut.length - 1].break_even_price = null;
    }

    // If no held position but unknown price? prices_known true.
    const totalNetWorth = totalRealized + totalUnrealized;

    res.json({
      positions: positionsOut,
      price: priceMeta(fetchedAt),
      totals: {
        invested: totalInvested,
        realized: totalRealized,
        unrealized: totalUnrealized,
        net_worth: totalNetWorth
      }
    });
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
// - Read-only and stored-only: no upstream call, no harvest.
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
    // Within a day: chronological (two spellings of one instant keep id
    // order), then id — record order wins ties.
    for (const dayTrades of tradesByDay.values()) {
      dayTrades.sort((a, b) => {
        const diff = Date.parse(a.traded_at) - Date.parse(b.traded_at);
        return diff !== 0 ? diff : a.id - b.id;
      });
    }

    // Stored prices for the traded items, ascending, bounded by the served
    // end (later days are never valued).
    const itemIds = [...new Set(trades.map((t) => String(t.api_item_id)))].filter((id) => /^\d+$/.test(id));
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
    const applyAll = (dayTrades) => {
      for (const trade of dayTrades) {
        const key = String(trade.api_item_id);
        if (!statesByItem.has(key)) statesByItem.set(key, positions.newState());
        positions.applyTrade(statesByItem.get(key), trade, trade.item_name);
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
