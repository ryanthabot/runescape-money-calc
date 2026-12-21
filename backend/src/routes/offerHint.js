const express = require('express');
const router = express.Router();
const weirdgloop = require('../services/weirdgloop');
const livePrices = require('../services/livePrices');
const { taxOnSale } = require('../services/geTax');
const { badRequest, parseIntParam } = require('../middleware/queryParams');

// What-to-offer hint for one item, computed only from the reported-trade feed
// the app already holds (services/livePrices.js): the per-side instant quotes
// with their trade times and the 5-minute / 1-hour block averages.
//
// The rule (pinned exactly in backend/test/offerHint.test.js):
// - suggested buy  = min(instant buy,  5-minute buy average)
// - suggested sell = max(instant sell, 5-minute sell average)
// so a buy is never above its block average and a sell never below it, while
// an instant quote already inside the average is used unchanged (equal too).
//
// A side answers suggestion: null with a reason instead of a guessed price
// when it has no instant trade, no 5-minute average for that side, or its
// instant trade is older than the idle refresh interval (15 minutes). That
// last limit is the age of the trade itself, not of the snapshot: each
// snapshot's freshness is judged by its endpoint's own in-use interval below.
//
// margin and margin_after_tax are derived from the two suggestions and are
// null while either side is: the same rule, never a second tax rule.

const SIDE = {
  buy: { instant: 'buy', instantTime: 'buyTime', average: 'buy', label: 'buy' },
  sell: { instant: 'sell', instantTime: 'sellTime', average: 'sell', label: 'sell' }
};

function ageSeconds(time, now) {
  if (!time) return null;
  const ms = Date.parse(time);
  return Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null;
}

// One feed figure with its kind and age. A non-numeric value is absent data,
// never a figure: the caller gets null.
function figure(value, kind, time, now) {
  if (!Number.isFinite(value)) return null;
  return { value, kind, time: time || null, age_seconds: ageSeconds(time, now) };
}

function buildSide(spec, latestEntry, fiveMinEntry, oneHourEntry, blockTimes, now) {
  const instant = latestEntry
    ? figure(latestEntry[spec.instant], 'reported-trade', latestEntry[spec.instantTime], now)
    : null;
  const avg5m = fiveMinEntry
    ? figure(fiveMinEntry[spec.average], '5m-average', blockTimes['5m'], now)
    : null;
  const avg1h = oneHourEntry
    ? figure(oneHourEntry[spec.average], '1h-average', blockTimes['1h'], now)
    : null;

  let suggestion = null;
  let reason = null;
  if (!instant) {
    reason = `no instant ${spec.label} trade`;
  } else if (!avg5m) {
    reason = `no 5-minute ${spec.label} average`;
  } else if (now - Date.parse(instant.time) >= livePrices.REFRESH_INTERVAL_MS) {
    reason = `instant ${spec.label} trade is stale`;
  } else {
    const value =
      spec.label === 'buy'
        ? Math.min(instant.value, avg5m.value)
        : Math.max(instant.value, avg5m.value);
    const basis = value === instant.value ? 'instant' : '5m-average';
    suggestion = {
      value,
      kind: 'reported-trades',
      basis,
      time: basis === 'instant' ? instant.time : avg5m.time,
      age_seconds: basis === 'instant' ? instant.age_seconds : avg5m.age_seconds
    };
  }

  return { suggestion, reason, instant, avg5m, avg1h };
}

// The age shared by a figure derived from both sides: the older of the two.
// An age either side does not know makes the derived age unknown, never one
// side's age passed off as the pair's.
function olderAge(a, b) {
  if (a.age_seconds === null || b.age_seconds === null) {
    return { time: null, age_seconds: null };
  }
  return a.age_seconds >= b.age_seconds
    ? { time: a.time, age_seconds: a.age_seconds }
    : { time: b.time, age_seconds: b.age_seconds };
}

// The margin (suggested sell - suggested buy) and the margin after tax, both
// null unless both sides have a suggestion: an unavailable side is never read
// as 0. The tax is the one-unit Grand Exchange sale tax on the suggested sell,
// taken from services/geTax.js so the rule lives in one place. Each figure
// carries its profit kind and the older of the two sides' ages.
function buildMargins(buy, sell, itemName) {
  if (!buy.suggestion || !sell.suggestion) {
    return { margin: null, margin_after_tax: null };
  }
  const margin = sell.suggestion.value - buy.suggestion.value;
  const tax = taxOnSale({ unitPrice: sell.suggestion.value, quantity: 1, name: itemName }).total;
  const age = olderAge(buy.suggestion, sell.suggestion);
  const profitFigure = (value) => ({
    value,
    profit_kind: 'live-computed',
    time: age.time,
    age_seconds: age.age_seconds
  });
  return { margin: profitFigure(margin), margin_after_tax: profitFigure(margin - tax) };
}

// GET /api/market/offer_hint?itemId=4151
// Read-only: it makes no upstream call beyond the ones the live price path
// already makes on a read (getLatest and the two block averages).
router.get('/', async (req, res, next) => {
  try {
    const parsedId = parseIntParam(req.query.itemId, 'itemId', { min: 1 });
    if (!parsedId.ok) return badRequest(res, parsedId.message);
    if (parsedId.value === undefined) return badRequest(res, 'itemId is required');

    const mapping = await weirdgloop.getItemMapping();
    const item = mapping.find((entry) => entry.id === parsedId.value);
    if (!item) {
      return res.status(404).json({ error: { message: 'Item not found', status: 404 } });
    }

    const id = String(item.id);
    const [latest, fiveMin, oneHour] = await Promise.all([
      livePrices.getLatest(),
      livePrices.getAverages('5m'),
      livePrices.getAverages('1h')
    ]);

    const now = Date.now();
    const fetchedAtMs = Math.min(
      Date.parse(latest.fetchedAt),
      Date.parse(fiveMin.fetchedAt),
      Date.parse(oneHour.fetchedAt)
    );
    const fetchedAt = Number.isFinite(fetchedAtMs) ? new Date(fetchedAtMs).toISOString() : null;
    // Each snapshot against its own interval: /latest one minute, the block
    // averages five.
    const stale =
      fetchedAt === null
        ? null
        : livePrices.isStale('latest', latest.fetchedAt) ||
          livePrices.isStale('5m', fiveMin.fetchedAt) ||
          livePrices.isStale('1h', oneHour.fetchedAt);

    const latestEntry = (latest.items || {})[id];
    const fiveMinEntry = (fiveMin.items || {})[id];
    const oneHourEntry = (oneHour.items || {})[id];
    const blockTimes = { '5m': fiveMin.blockTime || null, '1h': oneHour.blockTime || null };

    const buy = buildSide(SIDE.buy, latestEntry, fiveMinEntry, oneHourEntry, blockTimes, now);
    const sell = buildSide(SIDE.sell, latestEntry, fiveMinEntry, oneHourEntry, blockTimes, now);

    res.json({
      item: { id: item.id, name: item.name },
      source: 'reported-trades',
      fetchedAt,
      stale,
      buy,
      sell,
      ...buildMargins(buy, sell, item.name)
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
