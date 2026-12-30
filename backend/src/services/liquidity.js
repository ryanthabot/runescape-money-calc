const livePrices = require('./livePrices');

// Traded volume and a liquidity verdict for a calculator row's output (#1515).
//
// The owner's question this answers (2026-12-29): "if they make 10k rune dart
// tips they're going to be able to sell them - because if the volume is 5 and
// someone makes a bunch it's a waste of time." Every calculator row that sells
// an output carries the output's traded volume and a verdict on whether the
// market absorbs what the player makes at their rate.
//
// The rule is the app's own, not the wiki's, and lives here alone:
// - volume: the items traded in the last hour and in the last 5-minute block,
//   both sides (instant-buy and instant-sell), from the reported-trade feed's
//   /1h and /5m snapshots (services/livePrices.js). The feed lists only the
//   items that traded in a block, so an item absent from a snapshot has no
//   volume: null with that reason, never a 0 in disguise.
// - sell_through_minutes: how long the market takes to absorb one hour of the
//   row's output at the player's rate: 60 x output_per_hour / one_hour_volume.
// - liquidity: 'liquid' when the hour's output is absorbed within the hour,
//   'slow' within a day, 'thin' longer than a day or with no volume data at
//   all.
//
// A row with no rate (a per-item table such as the Smithing calculator's)
// states its volume and no verdict: sell-through time needs a rate, and none
// is invented. A feed that is unavailable is not a thin market either: it
// answers no verdict with that reason, where an item that did not trade is a
// fact about the market and answers 'thin'.
//
// Everything here is pure - the feed snapshots and the row's figures go in as
// values and plain data comes out, no I/O, no clock - except readFeed() at the
// bottom, which reads the two block snapshots the live price client already
// caches (one bulk request per endpoint, shared with the item page and the
// scheduled refresh, never per item) and never throws.

const LIQUIDITY = Object.freeze({
  liquid: 'liquid',
  slow: 'slow',
  thin: 'thin'
});

// The thresholds, in minutes of sell-through time.
const LIQUID_WITHIN_MINUTES = 60;
const SLOW_WITHIN_MINUTES = 24 * 60;

const VOLUME_REASONS = Object.freeze({
  notTraded: 'not traded in the last hour',
  unavailable: 'live trade feed unavailable',
  noItem: 'output item not in the catalogue'
});

const LIQUIDITY_REASONS = Object.freeze({
  noRate: 'no actions-per-hour rate',
  unavailable: VOLUME_REASONS.unavailable,
  noItem: VOLUME_REASONS.noItem
});

// An item id as the feed keys it.
function feedKey(id) {
  return (typeof id === 'number' || typeof id === 'string') && /^\d+$/.test(String(id))
    ? String(id)
    : null;
}

// The items traded on both sides of a block entry; a side the feed left null
// traded nothing, and an entry with no volume on either side has none.
function blockVolume(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const buy = Number.isFinite(entry.buyVolume) ? entry.buyVolume : null;
  const sell = Number.isFinite(entry.sellVolume) ? entry.sellVolume : null;
  if (buy === null && sell === null) return null;
  return (buy || 0) + (sell || 0);
}

// One output item's traded volume from the two block snapshots. `feed` is
// { oneHour, fiveMinute } - a snapshot ({ fetchedAt, items }) or null when
// that endpoint is unavailable. Answers { volume, reason }: the volume is
// { one_hour, five_minute, fetched_at } - the hour's figure the verdict is
// computed from, the 5-minute figure (null when the item did not trade in that
// block) and the instant the /1h snapshot was fetched - or null with the
// reason it is not a figure.
function volumeFor(itemId, feed) {
  const key = feedKey(itemId);
  if (key === null) return { volume: null, reason: VOLUME_REASONS.noItem };
  const oneHour = feed && feed.oneHour;
  const fiveMinute = feed && feed.fiveMinute;
  if (!oneHour || !fiveMinute || typeof oneHour.items !== 'object') {
    return { volume: null, reason: VOLUME_REASONS.unavailable };
  }
  const entry = oneHour.items[key];
  const oneHourVolume = blockVolume(entry);
  if (!entry || oneHourVolume === null || oneHourVolume <= 0) {
    return { volume: null, reason: VOLUME_REASONS.notTraded };
  }
  return {
    volume: {
      one_hour: oneHourVolume,
      five_minute: blockVolume(fiveMinute.items && fiveMinute.items[key]),
      fetched_at: oneHour.fetchedAt || null
    },
    reason: null
  };
}

// The verdict over a volume (volumeFor's answer) and the row's output per
// hour - the rate the player makes the item at, null when the row states none.
// Answers { sell_through_minutes, liquidity, liquidity_reason }.
function verdict({ volume, reason }, outputPerHour) {
  if (volume === null) {
    // An item the feed did not list did not trade: a fact about the market,
    // and the thinnest there is. An unavailable feed or an output the
    // catalogue cannot name is a gap in what we know, not a market.
    const unknown = reason === VOLUME_REASONS.unavailable || reason === VOLUME_REASONS.noItem;
    return {
      sell_through_minutes: null,
      liquidity: unknown ? null : LIQUIDITY.thin,
      liquidity_reason: unknown ? reason : null
    };
  }
  const rate = Number.isFinite(outputPerHour) && outputPerHour >= 0 ? outputPerHour : null;
  if (rate === null) {
    return {
      sell_through_minutes: null,
      liquidity: null,
      liquidity_reason: LIQUIDITY_REASONS.noRate
    };
  }
  const minutes = (60 * rate) / volume.one_hour;
  return {
    sell_through_minutes: round2(minutes),
    liquidity:
      minutes <= LIQUID_WITHIN_MINUTES
        ? LIQUIDITY.liquid
        : minutes <= SLOW_WITHIN_MINUTES
          ? LIQUIDITY.slow
          : LIQUIDITY.thin,
    liquidity_reason: null
  };
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

// A known rate rounded like the route's figures, so the page's tooltip can
// name the quantity it was computed for.
function knownRate(outputPerHour) {
  return Number.isFinite(outputPerHour) && outputPerHour >= 0 ? outputPerHour : null;
}

// The row fields every calculator row that sells an output carries: `item` is
// the output item ({ id, name }) or null, `outputPerHour` the rate the player
// makes it at (null when the row states none), `feed` readFeed()'s answer.
// Returns {
//   volume, volume_reason, volume_item, output_per_hour,
//   sell_through_minutes, liquidity, liquidity_reason
// }.
function assess({ item, outputPerHour, feed }) {
  const itemId = item && item.id !== undefined ? item.id : null;
  const read = volumeFor(itemId, feed);
  const rate = knownRate(outputPerHour);
  const judged = verdict(read, rate);
  return {
    volume: read.volume,
    volume_reason: read.reason,
    volume_item: item && feedKey(itemId) !== null ? { id: item.id, name: item.name ?? null } : null,
    output_per_hour: rate,
    sell_through_minutes: judged.sell_through_minutes,
    liquidity: judged.liquidity,
    liquidity_reason: judged.liquidity_reason
  };
}

// The fields above spread over each row: `itemOf(row)` and `rateOf(row)`
// answer the row's output item and rate.
function decorate(rows, { itemOf, rateOf, feed }) {
  return rows.map((row) => ({
    ...row,
    ...assess({ item: itemOf(row), outputPerHour: rateOf(row), feed })
  }));
}

// A row with several outputs (a method, a disassembled artefact) is judged on
// its lead output: the one that carries the most value. `outputs` is
// [{ item, quantity, unit_price }] in any one unit (per hour, per artefact);
// the lead is scale-invariant, so the caller's unit does not matter. An
// output whose value cannot be computed (an unknown price or quantity) never
// leads over one whose can; when none can, the first output the catalogue
// names answers, so its volume is still stated.
function leadOutput(outputs) {
  let best = null;
  let bestValue = -Infinity;
  let firstWithItem = null;
  for (const output of Array.isArray(outputs) ? outputs : []) {
    if (!output || !output.item) continue;
    if (!firstWithItem) firstWithItem = output;
    const value =
      Number.isFinite(output.quantity) && Number.isFinite(output.unit_price)
        ? output.quantity * output.unit_price
        : null;
    if (value !== null && value > bestValue) {
      best = output;
      bestValue = value;
    }
  }
  return best || firstWithItem || null;
}

// --- Ranking -------------------------------------------------------------------
// A thin row is never ranked above a liquid or slow one: the lists' default
// profit sort carries the verdict, and the thin rows rank last. Applied over
// a list already in its profit order, this is a stable partition - the thin
// rows move after the others, and each group keeps the route's own order.
// A row with no verdict (no rate, no feed, no item the catalogue names) is
// not a thin market and stays with the others: in a per-item table with no
// rate at all, every traded item would otherwise rank below the ones that did
// not trade. A row with no profit figure at all (an unpriced row) stays last
// as before: it cannot be ranked, thin or not - `unknownOf` names it.
function thinLast(rows, liquidityOf = (row) => row.liquidity, unknownOf = null) {
  const kept = [];
  const thin = [];
  const unknown = [];
  for (const row of rows) {
    if (unknownOf && unknownOf(row)) unknown.push(row);
    else (liquidityOf(row) === LIQUIDITY.thin ? thin : kept).push(row);
  }
  return [...kept, ...thin, ...unknown];
}

// --- The feed ------------------------------------------------------------------
// The two block snapshots the live price client caches (/1h and /5m), read
// once per calculator request: each read is that endpoint's one shared bulk
// refresh when its snapshot is older than its in-use interval, and no request
// at all inside it - the same cache the item page reads, never a request per
// item. An endpoint that cannot answer (never fetched, upstream failed with
// nothing cached) is null, and the caller's rows state the feed as
// unavailable. Never throws, never waits on the catalogue.
async function readFeed() {
  const [oneHour, fiveMinute] = await Promise.all([
    livePrices.getAverages('1h').catch(() => null),
    livePrices.getAverages('5m').catch(() => null)
  ]);
  return { oneHour, fiveMinute };
}

module.exports = {
  LIQUIDITY,
  LIQUID_WITHIN_MINUTES,
  SLOW_WITHIN_MINUTES,
  VOLUME_REASONS,
  LIQUIDITY_REASONS,
  volumeFor,
  verdict,
  assess,
  decorate,
  leadOutput,
  thinLast,
  readFeed
};
