// The flip finder's per-item evaluation (Goal 6, part 1). Pure: no I/O, so
// routes and tests share it and the thresholds stay pinned in one place.
//
// A flip buys at the instant-sell side of the reported-trade feed (the price
// sellers take now — a buy offer there fills instantly) and sells at the
// instant-buy side (the price buyers pay now — a sell offer there fills
// instantly). The margin is that spread minus the Grand Exchange sale tax on
// the sale (services/geTax.js), the quantity per window is the item's
// wiki-stated 4-hour buy limit from the item catalogue, and the window profit
// is margin × limit.
//
// Figures are named by the FEED's sides (instant_buy = the feed's buy/high
// side, instant_sell = its sell/low side), the same naming GET
// /api/prices/live and /api/market/offer_hint serve; the flip rule itself
// (which side we buy at, which we sell at) is the route's stated assumption.
//
// Honest numbers: an item with no stored buy limit, a missing quote side or a
// non-positive quote price is excluded with a labelled reason — never ranked
// on a fabricated number. Every figure in a ranked record carries its kind,
// and every price its trade time (age comes from the caller's `now`).
//
// Inputs are the livePrices.js snapshot shapes:
// - latestEntry: { buy, buyTime, sell, sellTime } (buy = instant-buy, sell =
//   instant-sell; the parser keeps price and time together);
// - avg5mEntry / avg1hEntry: { buy, sell, buyVolume, sellVolume } | null
//   (per-side block averages and volumes).

const { taxOnSale } = require('./geTax');

// Risk thresholds, exported so tests pin them and the route can state them.
// stale: a side last traded more than one live-refresh interval (15 minutes)
// ago — its quote predates the current snapshot cycle (the same staleness
// /api/prices/live and the offer hint report).
const STALE_SECONDS = 15 * 60;
// thin: a side cannot fill the buy limit within one 4-hour limit window at
// recent volume (or its volume is unknown).
const THIN_WINDOW_HOURS = 4;
// erratic: a block average disagrees with that side's instant quote by more
// than 20%.
const ERRATIC_FRACTION = 0.2;
// The response's excluded list is capped; the per-reason counts stay exact.
const EXCLUDED_CAP = 50;

// Every price figure in a record is an instant quote from the reported-trade
// feed (the same kind string /api/market/offer_hint uses).
const QUOTE_KIND = 'reported-trade';

// Canonical risk order (as listed in the vision's Goal 6): thin, erratic, stale.
const RISKS = ['thin', 'erratic', 'stale'];

// Exclusion reasons, in evaluation order. Both quote sides missing answers
// no_buy_quote (the first check), never a made-up half-quote.
const EXCLUSION_REASONS = ['no_limit', 'no_buy_quote', 'no_sell_quote', 'no_known_price'];

function round2(value) {
  return value === null || value === undefined ? null : Math.round(value * 100) / 100;
}

function toAgeSeconds(time, now) {
  if (typeof time !== 'string') return null;
  const ms = Date.parse(time);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((now - ms) / 1000));
}

// One side of the feed, with its kind and age. A price always arrives with a
// trade time (livePrices.js keeps them together); a null age would mean an
// entry that broke that contract and is treated as stale — freshness we
// cannot prove is not claimed.
function quoteSide(price, time, now) {
  return { price, time, age_seconds: toAgeSeconds(time, now), kind: QUOTE_KIND };
}

// Recent hourly volume on one side: the 5-minute block scaled to an hour (the
// freshest activity) or the 1-hour block, whichever is higher. Volumes of 0
// (and absent entries) contribute nothing; no evidence at all answers null —
// an unknown rate is honest, a guessed one is not.
function hourlyRate(avg5mEntry, avg1hEntry, volumeKey) {
  const candidates = [];
  if (avg5mEntry && Number.isFinite(avg5mEntry[volumeKey]) && avg5mEntry[volumeKey] > 0) {
    candidates.push(avg5mEntry[volumeKey] * 12);
  }
  if (avg1hEntry && Number.isFinite(avg1hEntry[volumeKey]) && avg1hEntry[volumeKey] > 0) {
    candidates.push(avg1hEntry[volumeKey]);
  }
  if (candidates.length === 0) return null;
  return Math.max(...candidates);
}

// The erratic check for one side: any block whose average carries volume and
// disagrees with the instant quote by more than ERRATIC_FRACTION. A zero-
// volume block average is "no trades", not a price, and is ignored.
function sideIsErratic(instantPrice, blocks) {
  for (const block of blocks) {
    if (!block || !Number.isFinite(block.avg) || !(block.volume > 0)) continue;
    if (Math.abs(block.avg - instantPrice) / instantPrice > ERRATIC_FRACTION) return true;
  }
  return false;
}

// Evaluate one catalogue item as a flip candidate. Returns { ok: true, record }
// with every figure the route ranks and serves, or { ok: false, reason } with
// one of EXCLUSION_REASONS.
function evaluateFlip(item, { latestEntry, avg5mEntry, avg1hEntry, now } = {}) {
  const limit = Number.isFinite(item.limit) && item.limit > 0 ? item.limit : null;
  if (limit === null) return { ok: false, reason: 'no_limit' };

  const entry = latestEntry || null;
  if (!entry || entry.buy === null || entry.buy === undefined) {
    return { ok: false, reason: 'no_buy_quote' };
  }
  if (entry.sell === null || entry.sell === undefined) {
    return { ok: false, reason: 'no_sell_quote' };
  }
  if (!(entry.buy > 0) || !(entry.sell > 0)) {
    return { ok: false, reason: 'no_known_price' };
  }

  // Feed-named figures: instant_buy is the feed's buy side (where the flip
  // sells), instant_sell its sell side (where the flip buys).
  const instantBuy = quoteSide(entry.buy, entry.buyTime, now);
  const instantSell = quoteSide(entry.sell, entry.sellTime, now);

  // The sale tax lands on the sell: 2% of the instant-buy price, rounded down
  // per item, exempt under 50 gp and for bonds (services/geTax.js).
  const sale = taxOnSale({ unitPrice: entry.buy, quantity: 1, name: item.name });
  const marginPerItem = entry.buy - sale.perItem - entry.sell;

  // Fill time per side: buying fills at the rate sellers dump (the low-side
  // volume), selling at the rate buyers take (the high-side volume).
  const buyRate = hourlyRate(avg5mEntry, avg1hEntry, 'sellVolume');
  const sellRate = hourlyRate(avg5mEntry, avg1hEntry, 'buyVolume');
  const buyHours = buyRate === null ? null : limit / buyRate;
  const sellHours = sellRate === null ? null : limit / sellRate;
  const fill = {
    buy: { hours: buyHours === null ? null : round2(buyHours), per_hour: buyRate === null ? null : Math.round(buyRate) },
    sell: { hours: sellHours === null ? null : round2(sellHours), per_hour: sellRate === null ? null : Math.round(sellRate) }
  };

  const risks = [];
  // thin: either side cannot absorb the limit within one 4-hour window (the
  // check uses the unrounded hours; the record carries them rounded).
  if (buyHours === null || sellHours === null || buyHours > THIN_WINDOW_HOURS || sellHours > THIN_WINDOW_HOURS) {
    risks.push('thin');
  }
  const erratic =
    sideIsErratic(instantSell.price, [
      avg5mEntry ? { avg: avg5mEntry.sell, volume: avg5mEntry.sellVolume } : null,
      avg1hEntry ? { avg: avg1hEntry.sell, volume: avg1hEntry.sellVolume } : null
    ]) ||
    sideIsErratic(instantBuy.price, [
      avg5mEntry ? { avg: avg5mEntry.buy, volume: avg5mEntry.buyVolume } : null,
      avg1hEntry ? { avg: avg1hEntry.buy, volume: avg1hEntry.buyVolume } : null
    ]);
  if (erratic) risks.push('erratic');
  const stale =
    instantSell.age_seconds === null ||
    instantBuy.age_seconds === null ||
    instantSell.age_seconds > STALE_SECONDS ||
    instantBuy.age_seconds > STALE_SECONDS;
  if (stale) risks.push('stale');

  const record = {
    id: item.id,
    name: item.name,
    members: Boolean(item.members),
    instant_buy: instantBuy,
    instant_sell: instantSell,
    buy_limit: { value: limit, kind: 'wiki-stated', source: 'RuneScape Wiki item mapping' },
    tax: { per_item: sale.perItem, exempt: sale.exempt, kind: 'live-computed' },
    margin_per_item: marginPerItem,
    margin_pct: round2((marginPerItem / entry.sell) * 100),
    quantity: limit,
    window_profit: marginPerItem * limit,
    fill,
    risks
  };
  return { ok: true, record };
}

module.exports = {
  evaluateFlip,
  STALE_SECONDS,
  THIN_WINDOW_HOURS,
  ERRATIC_FRACTION,
  EXCLUDED_CAP,
  QUOTE_KIND,
  RISKS,
  EXCLUSION_REASONS
};
